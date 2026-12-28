import type { AlertRulesPreferences, EmailRecord } from '../types/app';

export const MAX_ALERT_RULES_PER_LIST = 25;

export interface AlertRuleEvaluation {
  outcome: 'spam_blocked' | 'muted' | 'boosted' | 'neutral';
  matchedRuleType: 'vip_sender' | 'priority_keyword' | 'muted_domain' | 'mute_keyword' | null;
  matchedValue: string | null;
  reason: string;
}

function extractEmailAddress(raw: string): string {
  const trimmed = (raw || '').trim();
  const angleMatch = trimmed.match(/<([^<>@\s]+@[^<>@\s]+)>/);
  const candidate = angleMatch ? angleMatch[1] : trimmed;
  return candidate.toLowerCase();
}

export function extractSenderDomain(senderEmail: string): string {
  const addr = extractEmailAddress(senderEmail);
  const atIdx = addr.lastIndexOf('@');
  if (atIdx < 0) return '';
  return addr.slice(atIdx + 1).replace(/[>\s,;]+$/g, '');
}

export function normalizeVipSenderRule(raw: string): string | null {
  const cleaned = extractEmailAddress(raw);
  if (!cleaned || /\s/.test(cleaned) || cleaned.length > 120) return null;

  if (cleaned.startsWith('@')) {
    const domain = normalizeMutedDomainRule(cleaned);
    return domain ? `@${domain}` : null;
  }

  if (cleaned.includes('@')) {
    if (!/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(cleaned)) return null;
    return cleaned;
  }

  const domain = normalizeMutedDomainRule(cleaned);
  return domain ? `@${domain}` : null;
}

export function normalizeMutedDomainRule(raw: string): string | null {
  let cleaned = (raw || '').trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned.includes('<') && cleaned.includes('>')) {
    cleaned = extractEmailAddress(cleaned);
  }
  cleaned = cleaned.replace(/^mailto:/i, '').replace(/^https?:\/\//i, '');
  if (cleaned.includes('@')) {
    cleaned = cleaned.slice(cleaned.lastIndexOf('@') + 1);
  }
  cleaned = cleaned.split(/[/?#]/)[0].replace(/^\.+|\.+$/g, '').trim();
  if (!cleaned || cleaned.length > 120) return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(cleaned)) return null;
  return cleaned;
}

export function normalizeKeywordRule(raw: string): string | null {
  const collapsed = (raw || '').replace(/\s+/g, ' ').trim();
  if (collapsed.length < 2 || collapsed.length > 80) return null;
  return collapsed;
}

function dedupeCaseInsensitive(items: Array<string | null>, limit = MAX_ALERT_RULES_PER_LIST): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

export function sanitizeAlertRules(
  input?: Partial<AlertRulesPreferences> | null
): AlertRulesPreferences {
  const vipRaw = Array.isArray(input?.vipSenders) ? input.vipSenders : [];
  const mutedRaw = Array.isArray(input?.mutedDomains) ? input.mutedDomains : [];
  const priorityKwRaw = Array.isArray(input?.priorityKeywords) ? input.priorityKeywords : [];
  const muteKwRaw = Array.isArray(input?.muteKeywords) ? input.muteKeywords : [];

  return {
    vipSenders: dedupeCaseInsensitive(
      vipRaw.map((v) => (typeof v === 'string' ? normalizeVipSenderRule(v) : null))
    ),
    mutedDomains: dedupeCaseInsensitive(
      mutedRaw.map((v) => (typeof v === 'string' ? normalizeMutedDomainRule(v) : null))
    ),
    priorityKeywords: dedupeCaseInsensitive(
      priorityKwRaw.map((v) => (typeof v === 'string' ? normalizeKeywordRule(v) : null))
    ),
    muteKeywords: dedupeCaseInsensitive(
      muteKwRaw.map((v) => (typeof v === 'string' ? normalizeKeywordRule(v) : null))
    ),
  };
}

export function matchesDomainOrSubdomain(senderDomain: string, ruleDomain: string): boolean {
  if (!senderDomain || !ruleDomain) return false;
  const normalizedSender = senderDomain.toLowerCase();
  const normalizedRule = ruleDomain.replace(/^@/, '').toLowerCase();
  return normalizedSender === normalizedRule || normalizedSender.endsWith(`.${normalizedRule}`);
}

export function matchesVipSender(senderEmail: string, vipRule: string): boolean {
  const addr = extractEmailAddress(senderEmail);
  const rule = (vipRule || '').trim().toLowerCase();
  if (!addr || !rule) return false;
  if (rule.startsWith('@')) {
    return matchesDomainOrSubdomain(extractSenderDomain(addr), rule.slice(1));
  }
  return addr === rule;
}

export function evaluateAlertRules(
  email: Pick<EmailRecord, 'classification' | 'isSpam'> &
    Partial<Pick<EmailRecord, 'sender' | 'senderEmail' | 'subject' | 'bodyPreview' | 'aiSummary'>>,
  rawRules?: Partial<AlertRulesPreferences> | null
): AlertRuleEvaluation {
  if (email.isSpam || email.classification === 'SPAM') {
    return {
      outcome: 'spam_blocked',
      matchedRuleType: null,
      matchedValue: null,
      reason: 'Spam emails never trigger notifications.',
    };
  }

  const rules = sanitizeAlertRules(rawRules);
  const senderDomain = extractSenderDomain(email.senderEmail || '');

  for (const domain of rules.mutedDomains) {
    if (matchesDomainOrSubdomain(senderDomain, domain)) {
      return {
        outcome: 'muted',
        matchedRuleType: 'muted_domain',
        matchedValue: domain,
        reason: `Muted by domain rule (${domain}).`,
      };
    }
  }

  const searchableText = [email.subject, email.aiSummary, email.bodyPreview, email.sender]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();

  for (const keyword of rules.muteKeywords) {
    if (searchableText.includes(keyword.toLowerCase())) {
      return {
        outcome: 'muted',
        matchedRuleType: 'mute_keyword',
        matchedValue: keyword,
        reason: `Muted by keyword rule ("${keyword}").`,
      };
    }
  }

  for (const vip of rules.vipSenders) {
    if (matchesVipSender(email.senderEmail || '', vip)) {
      return {
        outcome: 'boosted',
        matchedRuleType: 'vip_sender',
        matchedValue: vip,
        reason: `Boosted by VIP sender rule (${vip}).`,
      };
    }
  }

  const contentForPriority = [email.subject, email.aiSummary, email.bodyPreview]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();

  for (const keyword of rules.priorityKeywords) {
    if (contentForPriority.includes(keyword.toLowerCase())) {
      return {
        outcome: 'boosted',
        matchedRuleType: 'priority_keyword',
        matchedValue: keyword,
        reason: `Boosted by priority keyword ("${keyword}").`,
      };
    }
  }

  return {
    outcome: 'neutral',
    matchedRuleType: null,
    matchedValue: null,
    reason: 'No custom alert rule matched.',
  };
}
