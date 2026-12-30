import { getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';

export const VALID_USER_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export interface AuthUserContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdminClaim?: boolean;
  legacyGoogleSubIds: string[];
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUserContext;
  gmailAccessToken?: string;
}

function resolveFirebaseProjectId(): string {
  const envId = (process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '').trim();
  if (envId) return envId;

  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: unknown };
    if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
      return parsed.projectId.trim();
    }
  } catch {
    // Fallback handled below
  }

  throw new Error('Missing Firebase projectId configuration (FIREBASE_PROJECT_ID or firebase-applet-config.json).');
}

let cachedAdminApp: App | null = null;

export function getFirebaseAdminApp(): App {
  if (cachedAdminApp) return cachedAdminApp;
  const existing = getApps().find((a) => a.name === '[DEFAULT]');
  if (existing) {
    cachedAdminApp = existing;
    return existing;
  }
  const projectId = resolveFirebaseProjectId();
  cachedAdminApp = initializeApp({ projectId });
  return cachedAdminApp;
}

/**
 * Extracts Google OAuth `sub` IDs from the signed Firebase ID token's `firebase.identities` claim.
 * Used exclusively to migrate legacy WhatsApp sessions created before Firebase UID keying.
 */
export function extractLegacyGoogleSubIds(decoded: Partial<DecodedIdToken>): string[] {
  const identities = (decoded as { firebase?: { identities?: Record<string, unknown> } })?.firebase?.identities;
  const googleIds = identities?.['google.com'];
  if (!Array.isArray(googleIds)) return [];

  const result: string[] = [];
  for (const rawId of googleIds) {
    if (typeof rawId === 'string') {
      const cleaned = rawId.trim();
      if (VALID_USER_ID_RE.test(cleaned) && cleaned !== decoded.uid && !result.includes(cleaned)) {
        result.push(cleaned);
      }
    }
  }
  return result.slice(0, 5);
}

/**
 * Ensures callers cannot spoof another user's ID via query, body, params, or headers.
 * Always derives canonical ownership from req.authUser.uid.
 */
export function findSpoofedUserId(req: Pick<Request, 'body' | 'query' | 'params' | 'headers'>, authenticatedUid: string): string | null {
  const bodyObj = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const queryObj = (req.query && typeof req.query === 'object' ? req.query : {}) as Record<string, unknown>;
  const paramsObj = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>;

  const candidates: unknown[] = [
    bodyObj.userId,
    bodyObj.uid,
    queryObj.userId,
    queryObj.uid,
    paramsObj.userId,
    paramsObj.uid,
    req.headers?.['x-user-id'],
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '' && candidate.trim() !== authenticatedUid) {
      return candidate.trim();
    }
  }
  return null;
}

export async function verifyFirebaseAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Authentication required. Please sign in.',
      code: 'FIREBASE_AUTH_MISSING',
    });
    return;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || idToken.length < 20) {
    res.status(401).json({
      error: 'Invalid authentication token.',
      code: 'FIREBASE_AUTH_INVALID',
    });
    return;
  }

  try {
    const adminAuth = getFirebaseAdminApp();
    const decoded = await getAuth(adminAuth).verifyIdToken(idToken);
    const uid = (decoded.uid || '').trim();
    if (!VALID_USER_ID_RE.test(uid)) {
      res.status(401).json({
        error: 'Invalid user identifier in authentication token.',
        code: 'FIREBASE_AUTH_INVALID',
      });
      return;
    }

    if (decoded.email_verified !== true) {
      res.status(403).json({
        error: 'Please verify your email address before accessing this feature.',
        code: 'EMAIL_NOT_VERIFIED',
      });
      return;
    }

    const spoofed = findSpoofedUserId(req, uid);
    if (spoofed) {
      res.status(403).json({
        error: 'Cross-user access denied.',
        code: 'FORBIDDEN_CROSS_USER',
      });
      return;
    }

    req.authUser = {
      uid,
      email: typeof decoded.email === 'string' ? decoded.email : '',
      emailVerified: true,
      isAdminClaim: (decoded as { admin?: unknown }).admin === true,
      legacyGoogleSubIds: extractLegacyGoogleSubIds(decoded),
    };
    next();
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/id-token-expired' || code === 'auth/id-token-revoked') {
      res.status(401).json({
        error: 'Your session expired. Please sign in again.',
        code: 'FIREBASE_AUTH_EXPIRED',
      });
      return;
    }
    res.status(401).json({
      error: 'Authentication verification failed. Please sign in again.',
      code: 'FIREBASE_AUTH_INVALID',
    });
  }
}

export function requireGmailAccessToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const rawToken = req.headers['x-gmail-access-token'];
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!token || token.length < 20) {
    res.status(401).json({
      error: 'Connect your Gmail account to synchronize emails.',
      code: 'GMAIL_TOKEN_MISSING',
    });
    return;
  }
  req.gmailAccessToken = token;
  next();
}

const INVISIBLE_UNICODE_GLOBAL_RE = /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\u2060\uFEFF]/g;
const INVISIBLE_UNICODE_TEST_RE = /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\u2060\uFEFF]/;
const SURROUNDING_QUOTES_RE = /^["'`\u2018\u2019\u201C\u201D]+|["'`\u2018\u2019\u201C\u201D]+$/g;
const STRICT_ADMIN_EMAIL_RE = /^[^\s@"'`;,<>]+@[^\s@"'`;,<>]+\.[^\s@"'`;,<>]+$/;

function normalizeEmailToken(raw: string): string {
  return raw
    .replace(/\u00A0/g, ' ')
    .replace(INVISIBLE_UNICODE_GLOBAL_RE, '')
    .trim()
    .replace(SURROUNDING_QUOTES_RE, '')
    .trim()
    .toLowerCase();
}

export function parseAdminEmails(rawEnv: string | undefined = process.env.ADMIN_EMAILS): string[] {
  if (!rawEnv) return [];
  const cleanedEnv = rawEnv
    .replace(/\u00A0/g, ' ')
    .replace(INVISIBLE_UNICODE_GLOBAL_RE, '')
    .trim()
    .replace(SURROUNDING_QUOTES_RE, '');

  return cleanedEnv
    .split(/[,;\n\r]+/)
    .map((entry) => normalizeEmailToken(entry))
    .filter((entry) => entry.length <= 254 && STRICT_ADMIN_EMAIL_RE.test(entry));
}

export function isAdminUser(
  user: AuthUserContext | undefined,
  rawAdminEmails: string | undefined = process.env.ADMIN_EMAILS
): boolean {
  if (!user || !user.emailVerified) return false;
  if (user.isAdminClaim === true) return true;
  const normalizedEmail = normalizeEmailToken(user.email || '');
  if (!normalizedEmail) return false;
  const allowed = parseAdminEmails(rawAdminEmails);
  return allowed.includes(normalizedEmail);
}

/**
 * Returns non-PII structural flags only (never emails, tokens, or secrets)
 * to diagnose ADMIN_EMAILS mismatches in server logs.
 */
export function describeAdminAccessMismatch(
  user: AuthUserContext | undefined,
  rawEnv: string | undefined = process.env.ADMIN_EMAILS
): {
  rawPresent: boolean;
  rawLength: number;
  rawHadQuotes: boolean;
  rawHadSemicolon: boolean;
  rawHadInvisibleUnicode: boolean;
  rawHadWhitespace: boolean;
  parsedEntryCount: number;
  tokenEmailPresent: boolean;
  tokenEmailVerified: boolean;
  tokenEmailDomainMatches: boolean;
  tokenEmailHasGooglemail: boolean;
  isAdminClaim: boolean;
  exactMatch: boolean;
} {
  const raw = rawEnv ?? '';
  const allowed = parseAdminEmails(rawEnv);
  const tokenEmail = normalizeEmailToken(user?.email || '');
  const tokenDomain = tokenEmail.includes('@') ? tokenEmail.split('@')[1] || '' : '';
  const allowedDomains = new Set(allowed.map((e) => e.split('@')[1] || '').filter(Boolean));

  return {
    rawPresent: raw.length > 0,
    rawLength: raw.length,
    rawHadQuotes: /["'`\u2018\u2019\u201C\u201D]/.test(raw),
    rawHadSemicolon: raw.includes(';'),
    rawHadInvisibleUnicode: INVISIBLE_UNICODE_TEST_RE.test(raw) || raw.includes('\u00A0'),
    rawHadWhitespace: /\s/.test(raw),
    parsedEntryCount: allowed.length,
    tokenEmailPresent: tokenEmail.length > 0,
    tokenEmailVerified: Boolean(user?.emailVerified),
    tokenEmailDomainMatches: Boolean(tokenDomain && allowedDomains.has(tokenDomain)),
    tokenEmailHasGooglemail: tokenDomain === 'googlemail.com',
    isAdminClaim: user?.isAdminClaim === true,
    exactMatch: Boolean(tokenEmail && allowed.includes(tokenEmail)),
  };
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({
      error: 'Authentication required. Please sign in.',
      code: 'FIREBASE_AUTH_MISSING',
    });
    return;
  }

  if (user.isAdminClaim === true) {
    next();
    return;
  }

  const allowed = parseAdminEmails();
  if (allowed.length === 0) {
    res.status(403).json({
      error: 'Administrator access is not configured. Set ADMIN_EMAILS in server environment variables.',
      code: 'ADMIN_NOT_CONFIGURED',
    });
    return;
  }

  if (!isAdminUser(user)) {
    res.status(403).json({
      error: 'Administrator access is required for this action.',
      code: 'FORBIDDEN_ADMIN_ONLY',
    });
    return;
  }

  next();
}
