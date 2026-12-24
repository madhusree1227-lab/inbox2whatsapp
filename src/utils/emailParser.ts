import type { EmailAttachmentMeta, ParsedGmailMessage } from '../types/app';

export interface GmailHeader {
  name?: string;
  value?: string;
}

export interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: {
    attachmentId?: string;
    size?: number;
    data?: string;
  };
  parts?: GmailMessagePart[];
}

export interface GmailRawMessage {
  id?: string;
  threadId?: string;
  internalDate?: string;
  snippet?: string;
  labelIds?: string[];
  payload?: GmailMessagePart;
}

const RISKY_EXTENSIONS = [
  '.exe',
  '.scr',
  '.bat',
  '.cmd',
  '.com',
  '.pif',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.msi',
  '.msp',
  '.hta',
  '.ps1',
  '.jar',
  '.apk',
  '.iso',
];

const SUSPICIOUS_TLDS = ['.zip', '.mov', '.xyz', '.top', '.click', '.gq', '.tk', '.ml', '.cf', '.work'];

const URGENCY_PHISHING_PATTERNS = [
  /verify your account/i,
  /account (will be |has been )?(suspended|locked|closed|terminated)/i,
  /confirm your (password|identity|banking|payment)/i,
  /unauthorized (login|sign-in|access) attempt/i,
  /claim your (prize|reward|lottery|inheritance)/i,
  /wire transfer|gift card|crypto wallet seed/i,
  /urgent action required.*password/i,
];

const TRUSTED_BRAND_KEYWORDS = ['paypal', 'google', 'apple', 'microsoft', 'amazon', 'bank', 'chase', 'netflix', 'irs'];

export function truncateText(value: string, maxLength: number): string {
  if (!value) return '';
  const cleaned = value.trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function sanitizeFirestoreId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || 'unknown';
}

export function getHeaderValue(headers: GmailHeader[] | undefined, targetName: string): string {
  if (!headers || headers.length === 0) return '';
  const lower = targetName.toLowerCase();
  const match = headers.find((h) => h.name?.toLowerCase() === lower);
  return match?.value?.trim() || '';
}

export function parseSenderHeader(rawFrom: string): { name: string; email: string } {
  const trimmed = (rawFrom || '').trim();
  if (!trimmed) {
    return { name: 'Unknown Sender', email: 'unknown@invalid' };
  }

  const angleMatch = trimmed.match(/^(?:"?([^"<]*)"?\s*)?<([^>]+)>$/);
  if (angleMatch) {
    const email = angleMatch[2].trim().toLowerCase();
    const rawName = (angleMatch[1] || '').trim().replace(/^"|"$/g, '');
    return {
      name: truncateText(rawName || email.split('@')[0] || email, 200),
      email: truncateText(email, 254),
    };
  }

  const emailOnly = trimmed.replace(/[<>]/g, '').trim().toLowerCase();
  if (emailOnly.includes('@')) {
    return {
      name: truncateText(emailOnly.split('@')[0] || emailOnly, 200),
      email: truncateText(emailOnly, 254),
    };
  }

  return {
    name: truncateText(trimmed, 200),
    email: 'unknown@invalid',
  };
}

export function decodeBase64Url(encoded: string | undefined): string {
  if (!encoded) return '';
  try {
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf-8');
    }
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
}

export function htmlToPlainText(html: string): string {
  if (!html) return '';
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const withBreaks = withoutScripts
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const stripped = withBreaks.replace(/<[^>]+>/g, ' ');
  const decoded = decodeHtmlEntities(stripped);
  return decoded
    .replace(/[ \t\r]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractBodyAndAttachments(
  payload: GmailMessagePart | undefined
): { plainText: string; htmlText: string; attachments: EmailAttachmentMeta[] } {
  const plainChunks: string[] = [];
  const htmlChunks: string[] = [];
  const attachments: EmailAttachmentMeta[] = [];

  const visit = (part: GmailMessagePart | undefined) => {
    if (!part) return;
    const filename = (part.filename || '').trim();
    const mimeType = (part.mimeType || 'application/octet-stream').toLowerCase();

    if (filename) {
      const lowerName = filename.toLowerCase();
      const riskyExt = RISKY_EXTENSIONS.find((ext) => lowerName.endsWith(ext));
      const hasDoubleExt = /\.(pdf|doc|docx|jpg|png|txt|xlsx)\.(exe|scr|bat|js|vbs|zip|cmd)$/i.test(lowerName);
      attachments.push({
        filename: truncateText(filename, 160),
        mimeType: truncateText(mimeType, 100),
        size: Number(part.body?.size || 0),
        risky: Boolean(riskyExt || hasDoubleExt),
        riskReason: hasDoubleExt
          ? 'Misleading double file extension'
          : riskyExt
          ? `Executable or script extension (${riskyExt})`
          : undefined,
      });
    } else if (mimeType === 'text/plain' && part.body?.data) {
      plainChunks.push(decodeBase64Url(part.body.data));
    } else if (mimeType === 'text/html' && part.body?.data) {
      htmlChunks.push(part.body.data ? decodeBase64Url(part.body.data) : '');
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        visit(child);
      }
    }
  };

  visit(payload);

  return {
    plainText: plainChunks.join('\n').trim(),
    htmlText: htmlChunks.join('\n').trim(),
    attachments: attachments.slice(0, 20),
  };
}

export function extractUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s<>"')]+/gi) || [];
  return Array.from(new Set(matches)).slice(0, 40);
}

export function analyzeSpamMetadata(input: {
  sender: string;
  senderEmail: string;
  subject: string;
  bodyText: string;
  rawHtml: string;
  attachments: EmailAttachmentMeta[];
  labelIds?: string[];
  replyTo?: string;
}): { signals: string[]; score: number; linksCount: number } {
  const signals: string[] = [];
  let score = 0;

  if (input.labelIds?.includes('SPAM')) {
    signals.push('Gmail marked this message as SPAM');
    score += 55;
  }

  const emailDomain = (input.senderEmail.split('@')[1] || '').toLowerCase();
  const displayLower = input.sender.toLowerCase();

  for (const brand of TRUSTED_BRAND_KEYWORDS) {
    if (displayLower.includes(brand) && emailDomain && !emailDomain.includes(brand)) {
      signals.push(`Display name mentions "${brand}" but sender domain is "${emailDomain}"`);
      score += 30;
      break;
    }
  }

  if (input.replyTo) {
    const replyParsed = parseSenderHeader(input.replyTo);
    const replyDomain = (replyParsed.email.split('@')[1] || '').toLowerCase();
    if (replyDomain && emailDomain && replyDomain !== emailDomain) {
      signals.push(`Reply-To domain (${replyDomain}) differs from sender domain (${emailDomain})`);
      score += 20;
    }
  }

  const urls = extractUrls(`${input.bodyText}\n${input.rawHtml}`);
  let ipUrlFound = false;
  let suspiciousTldFound = false;
  let shortenerFound = false;

  for (const rawUrl of urls) {
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.toLowerCase();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && !ipUrlFound) {
        ipUrlFound = true;
        signals.push(`Contains direct IP-address URL (${host})`);
        score += 35;
      }
      if (SUSPICIOUS_TLDS.some((tld) => host.endsWith(tld)) && !suspiciousTldFound) {
        suspiciousTldFound = true;
        signals.push(`Contains link on high-risk TLD (${host})`);
        score += 20;
      }
      if (['bit.ly', 'tinyurl.com', 't.co', 'rb.gy', 'shorturl.at'].includes(host) && !shortenerFound) {
        shortenerFound = true;
        signals.push('Contains shortened URL obscuring destination');
        score += 10;
      }
    } catch {
      // Ignore malformed URLs safely
    }
  }

  // Detect misleading HTML anchor where visible text looks like a different URL host
  if (input.rawHtml) {
    const anchorRegex = /<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null = null;
    while ((match = anchorRegex.exec(input.rawHtml)) !== null) {
      const href = match[1];
      const text = htmlToPlainText(match[2]).trim();
      const textDomainMatch = text.match(/^(?:https?:\/\/)?([a-z0-9.-]+\.[a-z]{2,})(?:\/|$)/i);
      if (textDomainMatch) {
        try {
          const hrefHost = new URL(href).hostname.toLowerCase().replace(/^www\./, '');
          const textHost = textDomainMatch[1].toLowerCase().replace(/^www\./, '');
          if (hrefHost !== textHost && !hrefHost.endsWith(`.${textHost}`)) {
            signals.push(`Misleading link: shows "${textHost}" but points to "${hrefHost}"`);
            score += 40;
            break;
          }
        } catch {
          // ignore
        }
      }
    }
  }

  const combinedText = `${input.subject}\n${input.bodyText}`;
  let patternHits = 0;
  for (const pattern of URGENCY_PHISHING_PATTERNS) {
    if (pattern.test(combinedText)) {
      patternHits += 1;
    }
  }
  if (patternHits > 0) {
    signals.push(`Contains ${patternHits} credential/urgency phishing phrase${patternHits > 1 ? 's' : ''}`);
    score += Math.min(40, patternHits * 18);
  }

  const riskyAttachments = input.attachments.filter((att) => att.risky);
  if (riskyAttachments.length > 0) {
    signals.push(
      `Suspicious attachment metadata: ${riskyAttachments.map((a) => `${a.filename} (${a.riskReason})`).join(', ')}`
    );
    score += 45;
  }

  return {
    signals: signals.slice(0, 15).map((s) => truncateText(s, 220)),
    score: Math.min(100, score),
    linksCount: urls.length,
  };
}

export function parseGmailMessage(raw: GmailRawMessage): ParsedGmailMessage {
  const headers = raw.payload?.headers || [];
  const fromHeader = getHeaderValue(headers, 'From');
  const toHeader = getHeaderValue(headers, 'To');
  const replyToHeader = getHeaderValue(headers, 'Reply-To');
  const subjectHeader = getHeaderValue(headers, 'Subject') || '(No subject)';
  const { name: sender, email: senderEmail } = parseSenderHeader(fromHeader);

  const { plainText, htmlText, attachments } = extractBodyAndAttachments(raw.payload);
  const fullBody = plainText || htmlToPlainText(htmlText) || decodeHtmlEntities(raw.snippet || '');
  const safeBody = truncateText(fullBody, 18000);
  const bodyPreview = truncateText(decodeHtmlEntities(raw.snippet || fullBody), 450);

  const ms = Number(raw.internalDate);
  const receivedAt = Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : new Date().toISOString();

  const spamMeta = analyzeSpamMetadata({
    sender,
    senderEmail,
    subject: subjectHeader,
    bodyText: safeBody,
    rawHtml: htmlText,
    attachments,
    labelIds: raw.labelIds,
    replyTo: replyToHeader,
  });

  return {
    gmailMessageId: sanitizeFirestoreId(raw.id || ''),
    threadId: truncateText(raw.threadId || '', 128),
    sender,
    senderEmail,
    recipient: truncateText(toHeader, 500),
    subject: truncateText(subjectHeader, 500),
    bodyText: safeBody,
    bodyPreview,
    receivedAt,
    attachments,
    spamSignals: spamMeta.signals,
    spamHeuristicScore: spamMeta.score,
    linksCount: spamMeta.linksCount,
  };
}

export function mergeUniqueMessageIds(existingIds: string[], incomingIds: string[]): string[] {
  const seen = new Set(existingIds);
  const result: string[] = [];
  for (const id of incomingIds) {
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function redactSensitiveSnippets(text: string): string {
  if (!text) return '';
  return text
    .replace(/\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g, '[redacted-card]')
    .replace(/\b(?:otp|code|pin)[:\s#-]*\d{4,8}\b/gi, '[redacted-code]');
}
