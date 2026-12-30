import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface VaultEntry {
  companyId: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  refreshCiphertext?: string;
  refreshIv?: string;
  refreshAuthTag?: string;
  gmailAddress: string;
  connectedByUid: string;
  connectedByEmail: string;
  connectedAt: string;
  expiresAtMs: number;
  lastError?: string;
}

interface EncryptedBlob {
  ciphertext: string;
  iv: string;
  authTag: string;
}

export interface CompanyGmailPublicStatus {
  companyId: string;
  tokenActive: boolean;
  hasRefreshToken: boolean;
  persistentVault: boolean;
  oauthRefreshConfigured: boolean;
  syncState: 'connected' | 'syncing' | 'failed' | 'disconnected';
  gmailAddress: string;
  expiresAt: string | null;
  connectedByEmail: string;
  lastError: string;
}

const VALID_COMPANY_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;
const DEFAULT_TOKEN_TTL_MS = 55 * 60 * 1000; // Google OAuth access tokens typically expire in ~60 min
const MIN_REFRESH_BUFFER_MS = 60 * 1000;

let fallbackKey: Buffer | null = null;
const vault = new Map<string, VaultEntry>();
let loadedVaultPath: string | null = null;

function resolveVaultFilePath(pathOverride?: string): string {
  const raw = (pathOverride ?? process.env.COMPANY_TOKEN_VAULT_PATH ?? '').trim();
  if (!raw) return '';
  // Guard: never write company Gmail vault into WhatsApp LocalAuth session directory
  if (raw.includes('/data/sessions') || raw.includes('.wwebjs_auth')) {
    return '';
  }
  return path.resolve(raw);
}

export function isOAuthRefreshConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() && process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim()
  );
}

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

function encryptSecret(plaintext: string, key: Buffer): EncryptedBlob {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

function decryptSecret(blob: EncryptedBlob, key: Buffer): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(blob.authTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function assertCompanyId(companyId: string): string {
  const clean = String(companyId || '').trim();
  if (!VALID_COMPANY_ID_RE.test(clean)) {
    throw new Error('Invalid companyId format.');
  }
  return clean;
}

function ensureLoadedFromDisk(vaultPathOverride?: string): void {
  const filePath = resolveVaultFilePath(vaultPathOverride);
  if (!filePath || loadedVaultPath === filePath) return;
  loadedVaultPath = filePath;
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, VaultEntry>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [key, entry] of Object.entries(parsed)) {
      if (VALID_COMPANY_ID_RE.test(key) && entry && entry.ciphertext && entry.iv && entry.authTag) {
        vault.set(key, entry);
      }
    }
  } catch {
    // Fail closed if vault file is unreadable or malformed
  }
}

function persistVaultToDisk(vaultPathOverride?: string): boolean {
  const filePath = resolveVaultFilePath(vaultPathOverride);
  if (!filePath) return false;
  // Require a configured encryption key before persisting encrypted tokens to disk
  const configuredSecret = (process.env.COMPANY_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (configuredSecret.length < 16 && !vaultPathOverride) {
    return false;
  }
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const obj: Record<string, VaultEntry> = {};
    for (const [k, v] of vault.entries()) {
      obj[k] = v;
    }
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(obj), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    return true;
  } catch {
    return false;
  }
}

export function reloadVaultFromDiskForTest(vaultPath: string): void {
  vault.clear();
  loadedVaultPath = null;
  ensureLoadedFromDisk(vaultPath);
}

export function storeCompanyGmailToken(
  companyId: string,
  payload: {
    accessToken: string;
    refreshToken?: string;
    gmailAddress: string;
    connectedByUid: string;
    connectedByEmail: string;
    ttlMs?: number;
  },
  secretOverride?: string,
  options?: { vaultPathOverride?: string }
): {
  companyId: string;
  gmailAddress: string;
  connectedAt: string;
  expiresAt: string;
  hasRefreshToken: boolean;
  persistentVault: boolean;
} {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const safeCompanyId = assertCompanyId(companyId);
  const accessToken = String(payload.accessToken || '').trim();
  if (accessToken.length < 20) {
    throw new Error('Invalid Gmail OAuth access token.');
  }

  const key = deriveEncryptionKey(secretOverride);
  const accessBlob = encryptSecret(accessToken, key);

  const existing = vault.get(safeCompanyId);
  const incomingRefresh = String(payload.refreshToken || '').trim();
  let refreshCiphertext = existing?.refreshCiphertext;
  let refreshIv = existing?.refreshIv;
  let refreshAuthTag = existing?.refreshAuthTag;
  if (incomingRefresh.length >= 16) {
    const refreshBlob = encryptSecret(incomingRefresh, key);
    refreshCiphertext = refreshBlob.ciphertext;
    refreshIv = refreshBlob.iv;
    refreshAuthTag = refreshBlob.authTag;
  }

  const nowMs = Date.now();
  const ttlMs = Math.max(60_000, Math.min(2 * 60 * 60 * 1000, payload.ttlMs ?? DEFAULT_TOKEN_TTL_MS));
  const connectedAt = new Date(nowMs).toISOString();
  const expiresAtMs = nowMs + ttlMs;
  const gmailAddress = String(payload.gmailAddress || '').trim().toLowerCase().slice(0, 254);

  vault.set(safeCompanyId, {
    companyId: safeCompanyId,
    ciphertext: accessBlob.ciphertext,
    iv: accessBlob.iv,
    authTag: accessBlob.authTag,
    ...(refreshCiphertext && refreshIv && refreshAuthTag
      ? { refreshCiphertext, refreshIv, refreshAuthTag }
      : {}),
    gmailAddress,
    connectedByUid: String(payload.connectedByUid || '').trim().slice(0, 128),
    connectedByEmail: String(payload.connectedByEmail || '').trim().toLowerCase().slice(0, 254),
    connectedAt,
    expiresAtMs,
    lastError: '',
  });

  const persistentVault = persistVaultToDisk(options?.vaultPathOverride);

  return {
    companyId: safeCompanyId,
    gmailAddress,
    connectedAt,
    expiresAt: new Date(expiresAtMs).toISOString(),
    hasRefreshToken: Boolean(refreshCiphertext && refreshIv && refreshAuthTag),
    persistentVault,
  };
}

export function setCompanyGmailLastError(companyId: string, errorMessage: string): void {
  const safeCompanyId = assertCompanyId(companyId);
  const entry = vault.get(safeCompanyId);
  if (!entry) return;
  entry.lastError = String(errorMessage || '').slice(0, 300);
}

export function getCompanyGmailTokenStatus(
  companyId: string,
  nowMs: number = Date.now(),
  options?: { isSyncing?: boolean; vaultPathOverride?: string }
): CompanyGmailPublicStatus {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const safeCompanyId = assertCompanyId(companyId);
  const entry = vault.get(safeCompanyId);
  const persistentVault = Boolean(resolveVaultFilePath(options?.vaultPathOverride));
  const oauthRefreshConfigured = isOAuthRefreshConfigured();

  if (!entry) {
    return {
      companyId: safeCompanyId,
      tokenActive: false,
      hasRefreshToken: false,
      persistentVault,
      oauthRefreshConfigured,
      syncState: options?.isSyncing ? 'syncing' : 'disconnected',
      gmailAddress: '',
      expiresAt: null,
      connectedByEmail: '',
      lastError: '',
    };
  }

  const hasRefreshToken = Boolean(entry.refreshCiphertext && entry.refreshIv && entry.refreshAuthTag);
  const accessActive = entry.expiresAtMs > nowMs;

  if (!accessActive && !hasRefreshToken) {
    vault.delete(safeCompanyId);
    persistVaultToDisk(options?.vaultPathOverride);
    return {
      companyId: safeCompanyId,
      tokenActive: false,
      hasRefreshToken: false,
      persistentVault,
      oauthRefreshConfigured,
      syncState: 'disconnected',
      gmailAddress: entry.gmailAddress,
      expiresAt: null,
      connectedByEmail: entry.connectedByEmail,
      lastError: entry.lastError || '',
    };
  }

  const tokenActive = accessActive || hasRefreshToken;
  const syncState: CompanyGmailPublicStatus['syncState'] = options?.isSyncing
    ? 'syncing'
    : entry.lastError
    ? 'failed'
    : tokenActive
    ? 'connected'
    : 'disconnected';

  return {
    companyId: safeCompanyId,
    tokenActive,
    hasRefreshToken,
    persistentVault,
    oauthRefreshConfigured,
    syncState,
    gmailAddress: entry.gmailAddress,
    expiresAt: accessActive ? new Date(entry.expiresAtMs).toISOString() : null,
    connectedByEmail: entry.connectedByEmail,
    lastError: entry.lastError || '',
  };
}

/**
 * Decrypts and returns the company Gmail token strictly for server-side Gmail API calls.
 * Never serialize the return value into API responses or logs.
 */
export function retrieveCompanyGmailToken(
  companyId: string,
  options: { nowMs?: number; secretOverride?: string; vaultPathOverride?: string } = {}
): {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  gmailAddress: string;
  connectedByUid: string;
  connectedByEmail: string;
} | null {
  ensureLoadedFromDisk(options.vaultPathOverride);
  const safeCompanyId = assertCompanyId(companyId);
  const entry = vault.get(safeCompanyId);
  if (!entry) return null;

  const nowMs = options.nowMs ?? Date.now();
  const hasRefreshToken = Boolean(entry.refreshCiphertext && entry.refreshIv && entry.refreshAuthTag);

  if (entry.expiresAtMs <= nowMs && !hasRefreshToken) {
    vault.delete(safeCompanyId);
    persistVaultToDisk(options.vaultPathOverride);
    return null;
  }

  try {
    const key = deriveEncryptionKey(options.secretOverride);
    const accessToken = decryptSecret(
      { ciphertext: entry.ciphertext, iv: entry.iv, authTag: entry.authTag },
      key
    );
    const refreshToken = hasRefreshToken
      ? decryptSecret(
          {
            ciphertext: entry.refreshCiphertext!,
            iv: entry.refreshIv!,
            authTag: entry.refreshAuthTag!,
          },
          key
        )
      : '';

    return {
      accessToken,
      refreshToken,
      expiresAtMs: entry.expiresAtMs,
      gmailAddress: entry.gmailAddress,
      connectedByUid: entry.connectedByUid,
      connectedByEmail: entry.connectedByEmail,
    };
  } catch {
    vault.delete(safeCompanyId);
    persistVaultToDisk(options.vaultPathOverride);
    return null;
  }
}

/**
 * Exchanges a stored encrypted OAuth refresh token for a fresh Google Gmail access token
 * strictly on the backend. Returns the updated access token or null if refresh isn't possible.
 */
export async function refreshCompanyGmailAccessToken(
  companyId: string,
  options: {
    secretOverride?: string;
    vaultPathOverride?: string;
    clientId?: string;
    clientSecret?: string;
    fetchImpl?: typeof fetch;
    forceRefresh?: boolean;
    nowMs?: number;
  } = {}
): Promise<{
  accessToken: string;
  gmailAddress: string;
  connectedByUid: string;
  connectedByEmail: string;
} | null> {
  const tokenEntry = retrieveCompanyGmailToken(companyId, {
    secretOverride: options.secretOverride,
    vaultPathOverride: options.vaultPathOverride,
    nowMs: options.nowMs,
  });
  if (!tokenEntry) return null;

  const nowMs = options.nowMs ?? Date.now();
  const stillValid = !options.forceRefresh && tokenEntry.expiresAtMs - nowMs > MIN_REFRESH_BUFFER_MS;
  if (stillValid) {
    return {
      accessToken: tokenEntry.accessToken,
      gmailAddress: tokenEntry.gmailAddress,
      connectedByUid: tokenEntry.connectedByUid,
      connectedByEmail: tokenEntry.connectedByEmail,
    };
  }

  if (!tokenEntry.refreshToken) {
    return null;
  }

  const clientId = (options.clientId ?? process.env.GOOGLE_OAUTH_CLIENT_ID ?? '').trim();
  const clientSecret = (options.clientSecret ?? process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) {
    setCompanyGmailLastError(
      companyId,
      'OAuth refresh credentials are not configured on the server. Reconnect shared Gmail.'
    );
    return null;
  }

  const doFetch = options.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: tokenEntry.refreshToken,
    grant_type: 'refresh_token',
  });

  const resp = await doFetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!resp.ok) {
    setCompanyGmailLastError(companyId, 'Shared Gmail authorization expired. Please reconnect.');
    return null;
  }

  const data = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!data.access_token || data.access_token.length < 20) {
    setCompanyGmailLastError(companyId, 'Google OAuth did not return a valid access token.');
    return null;
  }

  const ttlMs = Math.max(60_000, Math.min(2 * 60 * 60 * 1000, (Number(data.expires_in) || 3300) * 1000));
  storeCompanyGmailToken(
    companyId,
    {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || tokenEntry.refreshToken,
      gmailAddress: tokenEntry.gmailAddress,
      connectedByUid: tokenEntry.connectedByUid,
      connectedByEmail: tokenEntry.connectedByEmail,
      ttlMs,
    },
    options.secretOverride,
    { vaultPathOverride: options.vaultPathOverride }
  );

  return {
    accessToken: data.access_token,
    gmailAddress: tokenEntry.gmailAddress,
    connectedByUid: tokenEntry.connectedByUid,
    connectedByEmail: tokenEntry.connectedByEmail,
  };
}

/**
 * Exchanges a one-time Google OAuth authorization code for access + refresh tokens
 * strictly on the backend. Never returns tokens to the browser.
 */
export async function exchangeGoogleOAuthCode(
  authCode: string,
  redirectUri: string,
  options: {
    clientId?: string;
    clientSecret?: string;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<{ accessToken: string; refreshToken?: string; ttlMs: number }> {
  const clientId = (options.clientId ?? process.env.GOOGLE_OAUTH_CLIENT_ID ?? '').trim();
  const clientSecret = (options.clientSecret ?? process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('Server Google OAuth client credentials are not configured.');
  }

  const doFetch = options.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    code: authCode.trim(),
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri.trim(),
    grant_type: 'authorization_code',
  });

  const resp = await doFetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!resp.ok) {
    throw new Error('Failed to exchange Google OAuth authorization code.');
  }
  const data = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!data.access_token || data.access_token.length < 20) {
    throw new Error('Google OAuth did not return a valid access token.');
  }
  const ttlMs = Math.max(60_000, Math.min(2 * 60 * 60 * 1000, (Number(data.expires_in) || 3300) * 1000));
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    ttlMs,
  };
}

export function deleteCompanyGmailToken(
  companyId: string,
  options?: { vaultPathOverride?: string }
): boolean {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const safeCompanyId = assertCompanyId(companyId);
  const removed = vault.delete(safeCompanyId);
  persistVaultToDisk(options?.vaultPathOverride);
  return removed;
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
