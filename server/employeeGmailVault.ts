import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const EMPLOYEE_GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const EMPLOYEE_GMAIL_CALLBACK_PATH = '/api/employee/gmail/oauth/callback';

interface EncryptedBlob {
  ciphertext: string;
  iv: string;
  authTag: string;
}

interface EmployeeVaultEntry {
  userId: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  refreshCiphertext?: string;
  refreshIv?: string;
  refreshAuthTag?: string;
  gmailAddress: string;
  connectedAt: string;
  expiresAtMs: number;
  lastSyncTime: string;
  historyId: string;
  lastError: string;
}

export type EmployeeGmailSyncState =
  | 'connected'
  | 'syncing'
  | 'failed'
  | 'disconnected'
  | 'expired';

export interface EmployeeGmailPublicStatus {
  userId: string;
  connected: boolean;
  tokenActive: boolean;
  hasRefreshToken: boolean;
  persistentVault: boolean;
  oauthRedirectConfigured: boolean;
  syncState: EmployeeGmailSyncState;
  gmailAddress: string;
  connectedAt: string | null;
  expiresAt: string | null;
  lastSyncTime: string;
  historyId: string;
  lastError: string;
}

export interface AdminEmployeeGmailStatusSummary {
  userId: string;
  connected: boolean;
  hasRefreshToken: boolean;
  syncState: EmployeeGmailSyncState;
  gmailAddress: string;
  lastSyncTime: string;
  lastError: string;
}

export interface EmployeeOAuthStatePayload {
  uid: string;
  returnOrigin: string;
  nonce: string;
  expMs: number;
}

const VALID_UID_RE = /^[a-zA-Z0-9_-]{4,128}$/;
const DEFAULT_TOKEN_TTL_MS = 55 * 60 * 1000;
const MIN_REFRESH_BUFFER_MS = 60 * 1000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_USED_NONCES = 500;

let fallbackEncryptionKey: Buffer | null = null;
const employeeVault = new Map<string, EmployeeVaultEntry>();
let loadedVaultPath: string | null = null;
const consumedOAuthNonces = new Map<string, number>();

function resolveVaultFilePath(pathOverride?: string): string {
  const raw = (pathOverride ?? process.env.EMPLOYEE_TOKEN_VAULT_PATH ?? '').trim();
  if (!raw) return '';
  // Guard: never write employee Gmail tokens inside WhatsApp LocalAuth session storage.
  if (raw.includes('/data/sessions') || raw.includes('.wwebjs_auth')) {
    return '';
  }
  return path.resolve(raw);
}

function resolveConfiguredSecret(secretOverride?: string): string {
  if (secretOverride && secretOverride.trim().length >= 16) {
    return secretOverride.trim();
  }
  const employeeSecret = (process.env.EMPLOYEE_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (employeeSecret.length >= 16) return employeeSecret;
  const companySecret = (process.env.COMPANY_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (companySecret.length >= 16) return companySecret;
  return '';
}

function deriveEncryptionKey(secretOverride?: string): Buffer {
  const configured = resolveConfiguredSecret(secretOverride);
  if (configured) {
    return crypto.createHash('sha256').update(`employee-gmail:${configured}`, 'utf8').digest();
  }
  if (!fallbackEncryptionKey) {
    fallbackEncryptionKey = crypto.randomBytes(32);
  }
  return fallbackEncryptionKey;
}

function deriveStateSigningKey(secretOverride?: string): Buffer {
  const configured = resolveConfiguredSecret(secretOverride);
  if (configured) {
    return crypto.createHash('sha256').update(`employee-gmail-oauth-state:${configured}`, 'utf8').digest();
  }
  return crypto
    .createHash('sha256')
    .update('employee-gmail-oauth-state-ephemeral', 'utf8')
    .update(deriveEncryptionKey())
    .digest();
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

function assertUserId(userId: string): string {
  const clean = String(userId || '').trim();
  if (!VALID_UID_RE.test(clean)) {
    throw new Error('Invalid employee user identifier.');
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
    const parsed = JSON.parse(raw) as Record<string, EmployeeVaultEntry>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [key, entry] of Object.entries(parsed)) {
      if (VALID_UID_RE.test(key) && entry && entry.ciphertext && entry.iv && entry.authTag) {
        employeeVault.set(key, {
          ...entry,
          userId: key,
          lastSyncTime: String(entry.lastSyncTime || ''),
          historyId: String(entry.historyId || ''),
          lastError: String(entry.lastError || ''),
        });
      }
    }
  } catch {
    // Fail closed if vault file cannot be read or parsed.
  }
}

function persistVaultToDisk(vaultPathOverride?: string): boolean {
  const filePath = resolveVaultFilePath(vaultPathOverride);
  if (!filePath) return false;
  if (!resolveConfiguredSecret() && !vaultPathOverride) {
    return false;
  }
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const obj: Record<string, EmployeeVaultEntry> = {};
    for (const [k, v] of employeeVault.entries()) {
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

export function isEmployeeOAuthRedirectConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() && process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim()
  );
}

export function resolveEmployeeGmailRedirectUri(requestOrigin?: string): string {
  const explicit = (process.env.GOOGLE_OAUTH_REDIRECT_URI ?? '').trim();
  if (explicit) return explicit;

  const appUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (appUrl && /^https?:\/\//i.test(appUrl) && !appUrl.includes('MY_APP_URL')) {
    return `${appUrl}${EMPLOYEE_GMAIL_CALLBACK_PATH}`;
  }

  const origin = String(requestOrigin || '').trim().replace(/\/+$/, '');
  if (origin && /^https?:\/\//i.test(origin)) {
    return `${origin}${EMPLOYEE_GMAIL_CALLBACK_PATH}`;
  }

  return '';
}

function normalizeSafeOrigin(rawOrigin?: string): string {
  const candidate = String(rawOrigin || '').trim();
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function buildSafeEmployeeGmailReturnUrl(
  rawOrigin: string | undefined,
  status: 'connected' | 'error',
  reason?: string
): string {
  const params = new URLSearchParams({ employeeGmail: status });
  if (status === 'error' && reason) {
    params.set('reason', reason.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64));
  }
  const safeOrigin = normalizeSafeOrigin(rawOrigin);
  if (safeOrigin) {
    return `${safeOrigin}/?${params.toString()}`;
  }
  return `/?${params.toString()}`;
}

export function buildEmployeeGoogleOAuthUrl(params: {
  state: string;
  redirectUri: string;
  loginHint?: string;
  clientId?: string;
}): string {
  const clientId = (params.clientId ?? process.env.GOOGLE_OAUTH_CLIENT_ID ?? '').trim();
  if (!clientId) {
    throw new Error('GOOGLE_OAUTH_CLIENT_ID is not configured on the server.');
  }
  const redirectUri = String(params.redirectUri || '').trim();
  if (!redirectUri) {
    throw new Error('OAuth redirect URI could not be resolved.');
  }
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: EMPLOYEE_GMAIL_READONLY_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state: params.state,
  });
  const hint = String(params.loginHint || '').trim();
  if (hint && hint.includes('@')) {
    query.set('login_hint', hint.slice(0, 254));
  }
  return `https://accounts.google.com/o/oauth2/v2/auth?${query.toString()}`;
}

function pruneConsumedNonces(nowMs: number): void {
  for (const [nonce, expMs] of consumedOAuthNonces.entries()) {
    if (expMs <= nowMs) {
      consumedOAuthNonces.delete(nonce);
    }
  }
  if (consumedOAuthNonces.size > MAX_USED_NONCES) {
    const oldest = Array.from(consumedOAuthNonces.entries()).sort((a, b) => a[1] - b[1]);
    for (const [nonce] of oldest.slice(0, consumedOAuthNonces.size - MAX_USED_NONCES)) {
      consumedOAuthNonces.delete(nonce);
    }
  }
}

export function createEmployeeOAuthState(
  userId: string,
  options: { returnOrigin?: string; secretOverride?: string; nowMs?: number } = {}
): string {
  const safeUid = assertUserId(userId);
  const nowMs = options.nowMs ?? Date.now();
  const payload: EmployeeOAuthStatePayload = {
    uid: safeUid,
    returnOrigin: normalizeSafeOrigin(options.returnOrigin),
    nonce: crypto.randomBytes(16).toString('base64url'),
    expMs: nowMs + OAUTH_STATE_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const key = deriveStateSigningKey(options.secretOverride);
  const signature = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function consumeEmployeeOAuthState(
  rawState: string,
  options: { secretOverride?: string; nowMs?: number } = {}
): EmployeeOAuthStatePayload | null {
  const stateStr = String(rawState || '').trim();
  const dotIdx = stateStr.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== stateStr.lastIndexOf('.')) return null;

  const encoded = stateStr.slice(0, dotIdx);
  const providedSig = stateStr.slice(dotIdx + 1);
  if (!encoded || !providedSig) return null;

  const key = deriveStateSigningKey(options.secretOverride);
  const expectedSig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  let parsed: Partial<EmployeeOAuthStatePayload>;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<EmployeeOAuthStatePayload>;
  } catch {
    return null;
  }

  const nowMs = options.nowMs ?? Date.now();
  pruneConsumedNonces(nowMs);

  if (
    typeof parsed.uid !== 'string' ||
    !VALID_UID_RE.test(parsed.uid) ||
    typeof parsed.nonce !== 'string' ||
    parsed.nonce.length < 16 ||
    typeof parsed.expMs !== 'number' ||
    parsed.expMs <= nowMs
  ) {
    return null;
  }

  if (consumedOAuthNonces.has(parsed.nonce)) {
    return null;
  }
  consumedOAuthNonces.set(parsed.nonce, parsed.expMs);

  return {
    uid: parsed.uid,
    returnOrigin: normalizeSafeOrigin(parsed.returnOrigin),
    nonce: parsed.nonce,
    expMs: parsed.expMs,
  };
}

export function storeEmployeeGmailToken(
  userId: string,
  payload: {
    accessToken: string;
    refreshToken?: string;
    gmailAddress: string;
    ttlMs?: number;
    historyId?: string;
  },
  secretOverride?: string,
  options?: { vaultPathOverride?: string; nowMs?: number }
): {
  userId: string;
  gmailAddress: string;
  connectedAt: string;
  expiresAt: string;
  hasRefreshToken: boolean;
  persistentVault: boolean;
} {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const safeUid = assertUserId(userId);
  const accessToken = String(payload.accessToken || '').trim();
  if (accessToken.length < 20) {
    throw new Error('Invalid Gmail OAuth access token.');
  }

  const key = deriveEncryptionKey(secretOverride);
  const accessBlob = encryptSecret(accessToken, key);

  const existing = employeeVault.get(safeUid);
  const normalizedAddress = String(payload.gmailAddress || '').trim().toLowerCase().slice(0, 254);
  const sameAccount = !existing || !existing.gmailAddress || existing.gmailAddress === normalizedAddress;

  const incomingRefresh = String(payload.refreshToken || '').trim();
  let refreshCiphertext = sameAccount ? existing?.refreshCiphertext : undefined;
  let refreshIv = sameAccount ? existing?.refreshIv : undefined;
  let refreshAuthTag = sameAccount ? existing?.refreshAuthTag : undefined;
  if (incomingRefresh.length >= 16) {
    const refreshBlob = encryptSecret(incomingRefresh, key);
    refreshCiphertext = refreshBlob.ciphertext;
    refreshIv = refreshBlob.iv;
    refreshAuthTag = refreshBlob.authTag;
  }

  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = Math.max(60_000, Math.min(2 * 60 * 60 * 1000, payload.ttlMs ?? DEFAULT_TOKEN_TTL_MS));
  const connectedAt = new Date(nowMs).toISOString();
  const expiresAtMs = nowMs + ttlMs;

  employeeVault.set(safeUid, {
    userId: safeUid,
    ciphertext: accessBlob.ciphertext,
    iv: accessBlob.iv,
    authTag: accessBlob.authTag,
    ...(refreshCiphertext && refreshIv && refreshAuthTag
      ? { refreshCiphertext, refreshIv, refreshAuthTag }
      : {}),
    gmailAddress: normalizedAddress,
    connectedAt,
    expiresAtMs,
    lastSyncTime: sameAccount ? existing?.lastSyncTime || '' : '',
    historyId: String(payload.historyId ?? (sameAccount ? existing?.historyId || '' : '')).slice(0, 128),
    lastError: '',
  });

  const persistentVault = persistVaultToDisk(options?.vaultPathOverride);

  return {
    userId: safeUid,
    gmailAddress: normalizedAddress,
    connectedAt,
    expiresAt: new Date(expiresAtMs).toISOString(),
    hasRefreshToken: Boolean(refreshCiphertext && refreshIv && refreshAuthTag),
    persistentVault,
  };
}

export function setEmployeeGmailLastError(
  userId: string,
  errorMessage: string,
  options?: { vaultPathOverride?: string }
): void {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const safeUid = assertUserId(userId);
  const entry = employeeVault.get(safeUid);
  if (!entry) return;
  entry.lastError = String(errorMessage || '').slice(0, 300);
  persistVaultToDisk(options?.vaultPathOverride);
}

export function markEmployeeGmailSynced(
  userId: string,
  meta: { historyId?: string; syncedAt?: string; gmailAddress?: string },
  options?: { vaultPathOverride?: string }
): void {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const safeUid = assertUserId(userId);
  const entry = employeeVault.get(safeUid);
  if (!entry) return;
  entry.lastSyncTime = String(meta.syncedAt || new Date().toISOString()).slice(0, 64);
  if (meta.historyId) {
    entry.historyId = String(meta.historyId).slice(0, 128);
  }
  if (meta.gmailAddress) {
    entry.gmailAddress = String(meta.gmailAddress).trim().toLowerCase().slice(0, 254);
  }
  entry.lastError = '';
  persistVaultToDisk(options?.vaultPathOverride);
}

export function getEmployeeGmailStatus(
  userId: string,
  nowMs: number = Date.now(),
  options?: { isSyncing?: boolean; vaultPathOverride?: string }
): EmployeeGmailPublicStatus {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const safeUid = assertUserId(userId);
  const entry = employeeVault.get(safeUid);
  const persistentVault = Boolean(resolveVaultFilePath(options?.vaultPathOverride));
  const oauthRedirectConfigured = isEmployeeOAuthRedirectConfigured();

  if (!entry) {
    return {
      userId: safeUid,
      connected: false,
      tokenActive: false,
      hasRefreshToken: false,
      persistentVault,
      oauthRedirectConfigured,
      syncState: options?.isSyncing ? 'syncing' : 'disconnected',
      gmailAddress: '',
      connectedAt: null,
      expiresAt: null,
      lastSyncTime: '',
      historyId: '',
      lastError: '',
    };
  }

  const hasRefreshToken = Boolean(entry.refreshCiphertext && entry.refreshIv && entry.refreshAuthTag);
  const accessActive = entry.expiresAtMs > nowMs;
  const tokenActive = accessActive || hasRefreshToken;

  let syncState: EmployeeGmailSyncState;
  if (options?.isSyncing) {
    syncState = 'syncing';
  } else if (!tokenActive) {
    syncState = 'expired';
  } else if (entry.lastError) {
    syncState = 'failed';
  } else {
    syncState = 'connected';
  }

  return {
    userId: safeUid,
    connected: tokenActive,
    tokenActive,
    hasRefreshToken,
    persistentVault,
    oauthRedirectConfigured,
    syncState,
    gmailAddress: entry.gmailAddress,
    connectedAt: entry.connectedAt || null,
    expiresAt: accessActive ? new Date(entry.expiresAtMs).toISOString() : null,
    lastSyncTime: entry.lastSyncTime || '',
    historyId: entry.historyId || '',
    lastError: entry.lastError || '',
  };
}

/**
 * Returns non-content monitoring metadata ONLY for admin dashboards.
 * Never exposes access tokens, refresh tokens, history contents, or emails.
 */
export function listEmployeeGmailStatusesByUids(
  userIds: string[],
  syncingUids: ReadonlySet<string> = new Set(),
  nowMs: number = Date.now(),
  options?: { vaultPathOverride?: string }
): AdminEmployeeGmailStatusSummary[] {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const uniqueIds = Array.from(new Set(userIds.map((u) => String(u || '').trim()).filter((u) => VALID_UID_RE.test(u)))).slice(
    0,
    100
  );
  return uniqueIds.map((uid) => {
    const status = getEmployeeGmailStatus(uid, nowMs, {
      isSyncing: syncingUids.has(uid),
      vaultPathOverride: options?.vaultPathOverride,
    });
    return {
      userId: status.userId,
      connected: status.connected,
      hasRefreshToken: status.hasRefreshToken,
      syncState: status.syncState,
      gmailAddress: status.gmailAddress,
      lastSyncTime: status.lastSyncTime,
      lastError: status.lastError,
    };
  });
}

/**
 * Decrypts and returns an employee's Gmail token strictly for server-side Gmail API calls.
 * Never serialize the return value into API responses or logs.
 */
export function retrieveEmployeeGmailToken(
  userId: string,
  options: { nowMs?: number; secretOverride?: string; vaultPathOverride?: string } = {}
): {
  userId: string;
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  gmailAddress: string;
  historyId: string;
} | null {
  ensureLoadedFromDisk(options.vaultPathOverride);
  const safeUid = assertUserId(userId);
  const entry = employeeVault.get(safeUid);
  if (!entry) return null;

  const nowMs = options.nowMs ?? Date.now();
  const hasRefreshToken = Boolean(entry.refreshCiphertext && entry.refreshIv && entry.refreshAuthTag);

  if (entry.expiresAtMs <= nowMs && !hasRefreshToken) {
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
      userId: safeUid,
      accessToken,
      refreshToken,
      expiresAtMs: entry.expiresAtMs,
      gmailAddress: entry.gmailAddress,
      historyId: entry.historyId || '',
    };
  } catch {
    employeeVault.delete(safeUid);
    persistVaultToDisk(options.vaultPathOverride);
    return null;
  }
}

export async function refreshEmployeeGmailAccessToken(
  userId: string,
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
  userId: string;
  accessToken: string;
  gmailAddress: string;
  historyId: string;
} | null> {
  const tokenEntry = retrieveEmployeeGmailToken(userId, {
    secretOverride: options.secretOverride,
    vaultPathOverride: options.vaultPathOverride,
    nowMs: options.nowMs,
  });
  if (!tokenEntry) return null;

  const nowMs = options.nowMs ?? Date.now();
  const stillValid = !options.forceRefresh && tokenEntry.expiresAtMs - nowMs > MIN_REFRESH_BUFFER_MS;
  if (stillValid) {
    return {
      userId: tokenEntry.userId,
      accessToken: tokenEntry.accessToken,
      gmailAddress: tokenEntry.gmailAddress,
      historyId: tokenEntry.historyId,
    };
  }

  if (!tokenEntry.refreshToken) {
    return null;
  }

  const clientId = (options.clientId ?? process.env.GOOGLE_OAUTH_CLIENT_ID ?? '').trim();
  const clientSecret = (options.clientSecret ?? process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) {
    setEmployeeGmailLastError(
      userId,
      'OAuth refresh credentials are not configured on the server. Reconnect Gmail.',
      { vaultPathOverride: options.vaultPathOverride }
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
    setEmployeeGmailLastError(userId, 'Gmail authorization expired. Please reconnect your Google account.', {
      vaultPathOverride: options.vaultPathOverride,
    });
    return null;
  }

  const data = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!data.access_token || data.access_token.length < 20) {
    setEmployeeGmailLastError(userId, 'Google OAuth did not return a valid access token.', {
      vaultPathOverride: options.vaultPathOverride,
    });
    return null;
  }

  const ttlMs = Math.max(60_000, Math.min(2 * 60 * 60 * 1000, (Number(data.expires_in) || 3300) * 1000));
  storeEmployeeGmailToken(
    userId,
    {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || tokenEntry.refreshToken,
      gmailAddress: tokenEntry.gmailAddress,
      historyId: tokenEntry.historyId,
      ttlMs,
    },
    options.secretOverride,
    { vaultPathOverride: options.vaultPathOverride, nowMs }
  );

  return {
    userId: tokenEntry.userId,
    accessToken: data.access_token,
    gmailAddress: tokenEntry.gmailAddress,
    historyId: tokenEntry.historyId,
  };
}

export async function exchangeEmployeeGoogleOAuthCode(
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

export function deleteEmployeeGmailToken(
  userId: string,
  options?: { vaultPathOverride?: string }
): boolean {
  ensureLoadedFromDisk(options?.vaultPathOverride);
  const safeUid = assertUserId(userId);
  const removed = employeeVault.delete(safeUid);
  persistVaultToDisk(options?.vaultPathOverride);
  return removed;
}

/** Exposed strictly for unit tests. */
export function resetEmployeeVaultForTest(): void {
  employeeVault.clear();
  consumedOAuthNonces.clear();
  loadedVaultPath = null;
}

/** Exposed strictly for unit tests. */
export function inspectEmployeeVaultEntryForTest(userId: string): {
  ciphertext: string;
  iv: string;
  hasRawToken: (raw: string) => boolean;
} | null {
  const entry = employeeVault.get(assertUserId(userId));
  if (!entry) return null;
  const serialized = JSON.stringify(entry);
  return {
    ciphertext: entry.ciphertext,
    iv: entry.iv,
    hasRawToken: (raw: string) => serialized.includes(raw),
  };
}
