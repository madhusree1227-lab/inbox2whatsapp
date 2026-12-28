import crypto from 'node:crypto';

interface VaultEntry {
  companyId: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  gmailAddress: string;
  connectedByUid: string;
  connectedByEmail: string;
  connectedAt: string;
  expiresAtMs: number;
}

const VALID_COMPANY_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;
const DEFAULT_TOKEN_TTL_MS = 55 * 60 * 1000; // Google OAuth access tokens typically expire in ~60 min

let fallbackKey: Buffer | null = null;
const vault = new Map<string, VaultEntry>();

function deriveEncryptionKey(rawSecret?: string): Buffer {
  const configured = (rawSecret ?? process.env.COMPANY_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (configured.length >= 16) {
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
  if (!fallbackKey) {
    fallbackKey = crypto.randomBytes(32);
  }
  return fallbackKey;
}

function assertCompanyId(companyId: string): string {
  const clean = String(companyId || '').trim();
  if (!VALID_COMPANY_ID_RE.test(clean)) {
    throw new Error('Invalid companyId format.');
  }
  return clean;
}

export function storeCompanyGmailToken(
  companyId: string,
  payload: {
    accessToken: string;
    gmailAddress: string;
    connectedByUid: string;
    connectedByEmail: string;
    ttlMs?: number;
  },
  secretOverride?: string
): {
  companyId: string;
  gmailAddress: string;
  connectedAt: string;
  expiresAt: string;
} {
  const safeCompanyId = assertCompanyId(companyId);
  const accessToken = String(payload.accessToken || '').trim();
  if (accessToken.length < 20) {
    throw new Error('Invalid Gmail OAuth access token.');
  }

  const key = deriveEncryptionKey(secretOverride);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(accessToken, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const nowMs = Date.now();
  const ttlMs = Math.max(60_000, Math.min(2 * 60 * 60 * 1000, payload.ttlMs ?? DEFAULT_TOKEN_TTL_MS));
  const connectedAt = new Date(nowMs).toISOString();
  const expiresAtMs = nowMs + ttlMs;

  vault.set(safeCompanyId, {
    companyId: safeCompanyId,
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    gmailAddress: String(payload.gmailAddress || '').trim().toLowerCase().slice(0, 254),
    connectedByUid: String(payload.connectedByUid || '').trim().slice(0, 128),
    connectedByEmail: String(payload.connectedByEmail || '').trim().toLowerCase().slice(0, 254),
    connectedAt,
    expiresAtMs,
  });

  return {
    companyId: safeCompanyId,
    gmailAddress: vault.get(safeCompanyId)!.gmailAddress,
    connectedAt,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function getCompanyGmailTokenStatus(
  companyId: string,
  nowMs: number = Date.now()
): {
  companyId: string;
  tokenActive: boolean;
  gmailAddress: string;
  expiresAt: string | null;
  connectedByEmail: string;
} {
  const safeCompanyId = assertCompanyId(companyId);
  const entry = vault.get(safeCompanyId);
  if (!entry) {
    return {
      companyId: safeCompanyId,
      tokenActive: false,
      gmailAddress: '',
      expiresAt: null,
      connectedByEmail: '',
    };
  }
  const active = entry.expiresAtMs > nowMs;
  if (!active) {
    vault.delete(safeCompanyId);
    return {
      companyId: safeCompanyId,
      tokenActive: false,
      gmailAddress: entry.gmailAddress,
      expiresAt: null,
      connectedByEmail: entry.connectedByEmail,
    };
  }
  return {
    companyId: safeCompanyId,
    tokenActive: true,
    gmailAddress: entry.gmailAddress,
    expiresAt: new Date(entry.expiresAtMs).toISOString(),
    connectedByEmail: entry.connectedByEmail,
  };
}

/**
 * Decrypts and returns the company Gmail token strictly for server-side Gmail API calls.
 * Never serialize the return value into API responses or logs.
 */
export function retrieveCompanyGmailToken(
  companyId: string,
  options: { nowMs?: number; secretOverride?: string } = {}
): {
  accessToken: string;
  gmailAddress: string;
  connectedByUid: string;
  connectedByEmail: string;
} | null {
  const safeCompanyId = assertCompanyId(companyId);
  const entry = vault.get(safeCompanyId);
  if (!entry) return null;

  const nowMs = options.nowMs ?? Date.now();
  if (entry.expiresAtMs <= nowMs) {
    vault.delete(safeCompanyId);
    return null;
  }

  try {
    const key = deriveEncryptionKey(options.secretOverride);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(entry.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(entry.authTag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(entry.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');

    return {
      accessToken: plaintext,
      gmailAddress: entry.gmailAddress,
      connectedByUid: entry.connectedByUid,
      connectedByEmail: entry.connectedByEmail,
    };
  } catch {
    vault.delete(safeCompanyId);
    return null;
  }
}

export function deleteCompanyGmailToken(companyId: string): boolean {
  const safeCompanyId = assertCompanyId(companyId);
  return vault.delete(safeCompanyId);
}

/** Exposed for unit tests only. */
export function inspectVaultEntryForTest(companyId: string): {
  ciphertext: string;
  iv: string;
  hasRawToken: (raw: string) => boolean;
} | null {
  const entry = vault.get(assertCompanyId(companyId));
  if (!entry) return null;
  const serialized = JSON.stringify(entry);
  return {
    ciphertext: entry.ciphertext,
    iv: entry.iv,
    hasRawToken: (raw: string) => serialized.includes(raw),
  };
}
