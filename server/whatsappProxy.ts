import type { WhatsAppLiveState } from '../src/types/app';

export function normalizeWorkerUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  // Strip accidental surrounding quotes or whitespace pasted into Secrets UI
  const cleaned = rawUrl.trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!cleaned) return null;

  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    let pathname = parsed.pathname.replace(/\/+$/, '');
    // Tolerate URLs pasted with /internal/whatsapp... or /health suffixes
    pathname = pathname
      .replace(/\/internal\/whatsapp(\/.*)?$/i, '')
      .replace(/\/health$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

export function getWhatsAppConfig(): {
  configured: boolean;
  mode: 'external_service' | 'embedded_local' | 'unconfigured';
  baseUrl: string | null;
  secret: string;
  configError: string | null;
} {
  const rawUrl = process.env.WHATSAPP_SERVICE_URL;
  const baseUrl = normalizeWorkerUrl(rawUrl);
  const secret = (process.env.WHATSAPP_SERVICE_SECRET || '').trim().replace(/^['"]+|['"]+$/g, '').trim();

  if (!rawUrl || !rawUrl.trim()) {
    return {
      configured: false,
      mode: 'unconfigured',
      baseUrl: null,
      secret: '',
      configError: null,
    };
  }

  if (!baseUrl) {
    return {
      configured: false,
      mode: 'unconfigured',
      baseUrl: null,
      secret: '',
      configError:
        'WHATSAPP_SERVICE_URL is invalid. Enter a full http:// or https:// base URL (for example https://your-worker.up.railway.app).',
    };
  }

  const appBaseUrl = normalizeWorkerUrl(process.env.APP_URL);
  const parsedWorker = new URL(baseUrl);
  const workerHost = parsedWorker.hostname.toLowerCase();

  if (appBaseUrl && baseUrl === appBaseUrl) {
    return {
      configured: true,
      mode: 'external_service',
      baseUrl,
      secret,
      configError: `WHATSAPP_SERVICE_URL (${parsedWorker.origin}) points to this main web app instead of the standalone whatsapp-service/ worker. Deploy whatsapp-service/ on a persistent host and update WHATSAPP_SERVICE_URL.`,
    };
  }

  if (workerHost === 'github.com' || workerHost === 'www.github.com') {
    return {
      configured: true,
      mode: 'external_service',
      baseUrl,
      secret,
      configError:
        'WHATSAPP_SERVICE_URL points to GitHub instead of a running whatsapp-service/ deployment. Deploy whatsapp-service/ first and paste the live https:// URL your host gives you.',
    };
  }

  if (workerHost === 'railway.com' || workerHost === 'www.railway.com' || workerHost === 'dashboard.render.com') {
    return {
      configured: true,
      mode: 'external_service',
      baseUrl,
      secret,
      configError:
        'WHATSAPP_SERVICE_URL points to your hosting dashboard instead of the deployed worker domain (for example https://your-service.up.railway.app or https://your-service.onrender.com).',
    };
  }

  if (
    workerHost === 'whatsapp.com' ||
    workerHost.endsWith('.whatsapp.com') ||
    workerHost === 'facebook.com' ||
    workerHost.endsWith('.facebook.com') ||
    workerHost === 'meta.com' ||
    workerHost.endsWith('.meta.com')
  ) {
    return {
      configured: true,
      mode: 'external_service',
      baseUrl,
      secret,
      configError: `WHATSAPP_SERVICE_URL (${parsedWorker.origin}) points to WhatsApp/Meta instead of your deployed whatsapp-service/ worker. Use your Railway worker https:// domain (for example https://your-service.up.railway.app).`,
    };
  }

  if (!secret || secret.length < 32) {
    return {
      configured: true,
      mode: 'external_service',
      baseUrl,
      secret,
      configError:
        'WHATSAPP_SERVICE_SECRET must be set and at least 32 characters long to match whatsapp-service/server.js.',
    };
  }

  return {
    configured: true,
    mode: 'external_service',
    baseUrl,
    secret,
    configError: null,
  };
}

function unconfiguredState(customMessage?: string, error?: string | null): WhatsAppLiveState {
  return {
    available: false,
    mode: 'unconfigured',
    status: error ? 'error' : 'service_unconfigured',
    qrCodeDataUrl: null,
    qrExpiresAt: null,
    accountName: null,
    accountPhone: null,
    connectedAt: null,
    lastActiveAt: null,
    message:
      customMessage ||
      'Personal WhatsApp Web linking requires a persistent Node.js worker running whatsapp-web.js and Chromium. Deploy the included whatsapp-service/ folder and set WHATSAPP_SERVICE_URL and WHATSAPP_SERVICE_SECRET in your server environment.',
    error: error || null,
  };
}

function redactSecret(text: string, secret: string): string {
  if (!text || !secret) return text;
  return text.split(secret).join('[redacted]');
}

function safeOrigin(urlString: string): string {
  try {
    return new URL(urlString).origin;
  } catch {
    return 'configured host';
  }
}

function extractHtmlTitle(rawBody: string): string | null {
  const match = rawBody.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match || !match[1]) return null;
  const cleaned = match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 80) : null;
}

export function describeNonJsonResponse(params: {
  status: number;
  contentType: string;
  baseUrl: string;
  finalUrl?: string;
  redirected?: boolean;
  rawBody: string;
  path: string;
  secret?: string;
}): string {
  const cleanPath = params.path.split('?')[0];
  const origin = safeOrigin(params.baseUrl);
  const contentType = (params.contentType || 'unknown').split(';')[0].trim();
  const body = redactSecret(params.rawBody || '', params.secret || '').trim();
  const title = extractHtmlTitle(body);
  const redirectOrigin =
    params.redirected && params.finalUrl && safeOrigin(params.finalUrl) !== origin
      ? safeOrigin(params.finalUrl)
      : null;

  const looksLikeMainApp =
    /inBox2Whatsapp/i.test(title || '') ||
    (body.includes('id="root"') && (/\/src\/main\.tsx/i.test(body) || /\/assets\/index-/i.test(body)));

  if (looksLikeMainApp) {
    return `WHATSAPP_SERVICE_URL (${origin}) returned the main inBox2Whatsapp web app HTML page (HTTP ${params.status}, ${contentType}) instead of JSON on ${cleanPath}. Deploy whatsapp-service/ as its own service (on Railway/Render, set Root Directory to "whatsapp-service") and point WHATSAPP_SERVICE_URL to that worker's URL.`;
  }

  const redirectNote = redirectOrigin ? `, redirected to ${redirectOrigin}` : '';
  const detailText = title
    ? ` (page title: "${title}")`
    : body
      ? `: "${body
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120)}"`
      : ' (empty response body)';

  return `WhatsApp worker at ${origin} returned non-JSON (HTTP ${params.status}, ${contentType}${redirectNote}) on ${cleanPath}${detailText}. Verify WHATSAPP_SERVICE_URL points directly to your running whatsapp-service/ deployment root URL.`;
}

export function extractWorkerErrorDetail(
  status: number,
  rawBody: string,
  path: string,
  baseUrl?: string
): string {
  const cleanPath = path.split('?')[0];
  const hostLabel = baseUrl ? ` at ${safeOrigin(baseUrl)}` : '';
  const trimmed = (rawBody || '').trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown; detail?: unknown };
      const msg = [parsed.error, parsed.message, parsed.detail].find(
        (val) => typeof val === 'string' && val.trim().length > 0
      ) as string | undefined;
      if (msg) {
        return `WhatsApp worker${hostLabel} HTTP ${status} on ${cleanPath}: ${msg.trim().slice(0, 260)}`;
      }
    } catch {
      // Non-JSON response (e.g., plain text or HTML from reverse proxy / Railway / Cloudflare)
    }

    const plain = trimmed
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);

    if (plain) {
      return `WhatsApp worker${hostLabel} HTTP ${status} on ${cleanPath}: ${plain}`;
    }
  }

  if (status === 400) {
    return `WhatsApp worker${hostLabel} rejected the request (HTTP 400 on ${cleanPath}). Verify WHATSAPP_SERVICE_URL points to the deployed worker root URL and uses the latest whatsapp-service/server.js.`;
  }
  if (status === 401 || status === 403) {
    return `WhatsApp worker${hostLabel} authentication failed (HTTP ${status}). Verify WHATSAPP_SERVICE_SECRET matches exactly on both AI Studio and your deployed worker.`;
  }
  if (status === 404) {
    return `WhatsApp worker${hostLabel} endpoint not found (HTTP 404 on ${cleanPath}). Verify WHATSAPP_SERVICE_URL points to the running whatsapp-service/ deployment root URL.`;
  }
  return `WhatsApp worker${hostLabel} error (HTTP ${status} on ${cleanPath}).`;
}

async function probeWorkerHealth(baseUrl: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) return `Worker /health returned HTTP ${res.status}.`;
    try {
      const parsed = JSON.parse(text) as { ok?: unknown; status?: unknown };
      if (parsed && typeof parsed.ok === 'boolean') {
        return parsed.ok
          ? 'Worker /health is reachable and healthy.'
          : 'Worker /health reported ok: false.';
      }
      if (parsed && parsed.status === 'ok') {
        return 'Worker /health returned {"status":"ok"} instead of {"ok":true} — Railway appears to be running an older or different build than whatsapp-service/server.js. Redeploy whatsapp-service/.';
      }
      return 'Worker /health returned unexpected JSON (not whatsapp-service/server.js).';
    } catch {
      const contentType = (res.headers.get('content-type') || 'unknown').split(';')[0].trim();
      return `Worker /health also returned non-JSON (${contentType}), so this URL is not serving whatsapp-service/.`;
    }
  } catch {
    return 'Worker /health could not be reached.';
  } finally {
    clearTimeout(timer);
  }
}

export type WorkerOperation = 'status' | 'connect' | 'pairing_code' | 'disconnect' | 'send';

export function getWorkerRequestTimeoutMs(operation: WorkerOperation): number {
  if (operation === 'send') return 100000;
  if (operation === 'pairing_code') return 125000;
  const rawOverride = Number(process.env.WHATSAPP_WORKER_TIMEOUT_MS);
  if (Number.isFinite(rawOverride) && rawOverride >= 10000) {
    return Math.min(120000, Math.floor(rawOverride));
  }
  return operation === 'connect' || operation === 'disconnect' ? 35000 : 20000;
}

export function formatWorkerNetworkError(
  err: unknown,
  baseUrl: string,
  path: string,
  timeoutMs: number,
  secret = ''
): string {
  const cleanPath = path.split('?')[0];
  const origin = safeOrigin(baseUrl);
  const errObj = err as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } } | null;
  const name = errObj?.name || '';
  const rawMessage = redactSecret(errObj?.message || String(err || 'Unknown worker error'), secret).trim();
  const causeCode = errObj?.cause?.code || errObj?.code || '';
  const causeMsg = redactSecret(errObj?.cause?.message || '', secret).trim();

  if (name === 'AbortError' || name === 'TimeoutError' || /aborted|timed out/i.test(rawMessage)) {
    return `Timed out waiting for WhatsApp worker at ${origin} on ${cleanPath} after ${Math.round(timeoutMs / 1000)}s (${rawMessage || name}).`;
  }

  const causeSuffix = [causeCode, causeMsg && causeMsg !== rawMessage ? causeMsg : ''].filter(Boolean).join(': ');
  return `Failed to reach WhatsApp worker at ${origin} on ${cleanPath}: ${rawMessage}${causeSuffix ? ` (${causeSuffix})` : ''}.`;
}

async function callWorker<T>(
  path: string,
  options: { method: 'GET' | 'POST'; userId: string; body?: Record<string, unknown>; timeoutMs?: number }
): Promise<T> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured || !cfg.baseUrl) {
    throw new Error(cfg.configError || 'SERVICE_UNCONFIGURED');
  }
  if (cfg.configError) {
    throw new Error(cfg.configError);
  }

  const safeUserId = (options.userId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(safeUserId)) {
    throw new Error('Invalid authenticated user identifier for WhatsApp session.');
  }

  const timeoutMs = options.timeoutMs ?? getWorkerRequestTimeoutMs('status');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Only set Content-Type on requests that actually include a JSON body.
    // Sending Content-Type: application/json on a bodyless GET triggers HTTP 400
    // on several reverse proxies and HTTP parsers.
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-User-Id': safeUserId,
      Authorization: `Bearer ${cfg.secret}`,
    };

    const hasBody = options.method === 'POST';
    const payload = hasBody ? JSON.stringify({ ...(options.body || {}), userId: safeUserId }) : undefined;
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method: options.method,
      headers,
      body: payload,
      signal: controller.signal,
    });

    const rawText = await res.text();
    if (!res.ok) {
      let detail = extractWorkerErrorDetail(res.status, rawText, path, cfg.baseUrl);
      if (res.status === 400 || res.status === 404) {
        const healthNote = await probeWorkerHealth(cfg.baseUrl);
        if (healthNote) {
          detail = `${detail} (${healthNote})`;
        }
      }
      throw new Error(detail);
    }

    if (!rawText.trim()) {
      throw new Error(
        describeNonJsonResponse({
          status: res.status,
          contentType: res.headers.get('content-type') || '',
          baseUrl: cfg.baseUrl,
          finalUrl: res.url,
          redirected: res.redirected,
          rawBody: rawText,
          path,
          secret: cfg.secret,
        })
      );
    }

    try {
      return JSON.parse(rawText) as T;
    } catch {
      let detail = describeNonJsonResponse({
        status: res.status,
        contentType: res.headers.get('content-type') || '',
        baseUrl: cfg.baseUrl,
        finalUrl: res.url,
        redirected: res.redirected,
        rawBody: rawText,
        path,
        secret: cfg.secret,
      });
      const healthNote = await probeWorkerHealth(cfg.baseUrl);
      if (healthNote) {
        detail = `${detail} (${healthNote})`;
      }
      throw new Error(detail);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (
      errMsg.startsWith('WhatsApp worker') ||
      errMsg.startsWith('WHATSAPP_SERVICE_URL') ||
      errMsg === 'SERVICE_UNCONFIGURED'
    ) {
      throw err;
    }
    throw new Error(formatWorkerNetworkError(err, cfg.baseUrl, path, timeoutMs, cfg.secret));
  } finally {
    clearTimeout(timer);
  }
}

export async function connectWhatsApp(userId: string): Promise<WhatsAppLiveState> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) return unconfiguredState(undefined, cfg.configError);
  if (cfg.configError) return unconfiguredState(cfg.configError, cfg.configError);

  try {
    const data = await callWorker<Partial<WhatsAppLiveState>>('/internal/whatsapp/connect', {
      method: 'POST',
      userId,
      body: { userId },
      timeoutMs: getWorkerRequestTimeoutMs('connect'),
    });
    return {
      available: true,
      mode: 'external_service',
      status: data.status || 'connecting',
      authMode: data.authMode === 'pairing_code' ? 'pairing_code' : 'qr',
      hibernated: Boolean(data.hibernated),
      hasPersistedSession: Boolean(data.hasPersistedSession),
      qrCodeDataUrl: data.authMode === 'pairing_code' ? null : data.qrCodeDataUrl || null,
      qrExpiresAt: data.authMode === 'pairing_code' ? null : data.qrExpiresAt || null,
      pairingCode: data.status === 'pairing_code_ready' ? data.pairingCode || null : null,
      pairingCodeExpiresAt: data.status === 'pairing_code_ready' ? data.pairingCodeExpiresAt || null : null,
      pairingPhoneMasked: data.pairingPhoneMasked || null,
      accountName: data.accountName || null,
      accountPhone: data.accountPhone || null,
      connectedAt: data.connectedAt || null,
      lastActiveAt: data.lastActiveAt || null,
      message: data.message || 'Starting personal WhatsApp Web session...',
      error: data.error || null,
    };
  } catch (err) {
    return {
      available: true,
      mode: 'external_service',
      status: 'error',
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      accountName: null,
      accountPhone: null,
      connectedAt: null,
      lastActiveAt: null,
      message: 'Failed to reach WhatsApp Web service.',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function requestWhatsAppPairingCode(
  userId: string,
  phoneNumber: string
): Promise<WhatsAppLiveState> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) return unconfiguredState(undefined, cfg.configError);
  if (cfg.configError) return unconfiguredState(cfg.configError, cfg.configError);

  try {
    const data = await callWorker<Partial<WhatsAppLiveState>>('/internal/whatsapp/pairing-code', {
      method: 'POST',
      userId,
      body: { userId, phoneNumber },
      timeoutMs: getWorkerRequestTimeoutMs('pairing_code'),
    });
    return {
      available: true,
      mode: 'external_service',
      status: data.status || 'pairing_code_ready',
      authMode: 'pairing_code',
      hibernated: Boolean(data.hibernated),
      hasPersistedSession: Boolean(data.hasPersistedSession),
      // Never return QR codes in pairing-code mode.
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      pairingCode: data.status === 'pairing_code_ready' ? data.pairingCode || null : null,
      pairingCodeExpiresAt: data.status === 'pairing_code_ready' ? data.pairingCodeExpiresAt || null : null,
      pairingPhoneMasked: data.pairingPhoneMasked || null,
      accountName: data.accountName || null,
      accountPhone: data.accountPhone || null,
      connectedAt: data.connectedAt || null,
      lastActiveAt: data.lastActiveAt || null,
      message:
        data.message ||
        'Enter this pairing code in WhatsApp Mobile → Linked Devices → Link a device → Link with phone number instead.',
      error: data.error || null,
    };
  } catch (err) {
    return {
      available: true,
      mode: 'external_service',
      status: 'error',
      authMode: 'pairing_code',
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      pairingPhoneMasked: null,
      accountName: null,
      accountPhone: null,
      connectedAt: null,
      lastActiveAt: null,
      message: 'Failed to request WhatsApp pairing code.',
      error: redactSecret(err instanceof Error ? err.message : String(err), cfg.secret),
    };
  }
}

export async function getWhatsAppStatus(userId: string): Promise<WhatsAppLiveState> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) return unconfiguredState(undefined, cfg.configError);
  if (cfg.configError) return unconfiguredState(cfg.configError, cfg.configError);

  try {
    const data = await callWorker<Partial<WhatsAppLiveState>>(
      `/internal/whatsapp/status?userId=${encodeURIComponent(userId)}`,
      { method: 'GET', userId }
    );
    const isPairingMode = data.authMode === 'pairing_code';
    const showCode = isPairingMode && data.status === 'pairing_code_ready';
    return {
      available: true,
      mode: 'external_service',
      status: data.status || 'disconnected',
      authMode: isPairingMode ? 'pairing_code' : 'qr',
      hibernated: Boolean(data.hibernated),
      hasPersistedSession: Boolean(data.hasPersistedSession),
      qrCodeDataUrl: isPairingMode ? null : data.qrCodeDataUrl || null,
      qrExpiresAt: isPairingMode ? null : data.qrExpiresAt || null,
      pairingCode: showCode ? data.pairingCode || null : null,
      pairingCodeExpiresAt: showCode ? data.pairingCodeExpiresAt || null : null,
      pairingPhoneMasked: isPairingMode ? data.pairingPhoneMasked || null : null,
      accountName: data.accountName || null,
      accountPhone: data.accountPhone || null,
      connectedAt: data.connectedAt || null,
      lastActiveAt: data.lastActiveAt || null,
      message: data.message || '',
      error: data.error || null,
    };
  } catch (err) {
    return {
      available: true,
      mode: 'external_service',
      status: 'error',
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      accountName: null,
      accountPhone: null,
      connectedAt: null,
      lastActiveAt: null,
      message: 'WhatsApp Web worker returned an error.',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getWhatsAppQr(userId: string): Promise<{
  available: boolean;
  status: WhatsAppLiveState['status'];
  qrCodeDataUrl: string | null;
  qrExpiresAt: string | null;
  message: string;
  error: string | null;
}> {
  const state = await getWhatsAppStatus(userId);
  if (state.authMode === 'pairing_code') {
    return {
      available: state.available,
      status: state.status,
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      message: state.error || state.message,
      error: state.error,
    };
  }
  return {
    available: state.available,
    status: state.status,
    qrCodeDataUrl: state.qrCodeDataUrl,
    qrExpiresAt: state.qrExpiresAt,
    message: state.error || state.message,
    error: state.error,
  };
}

export async function disconnectWhatsApp(userId: string, logout = false): Promise<WhatsAppLiveState> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) return unconfiguredState(undefined, cfg.configError);
  if (cfg.configError) return unconfiguredState(cfg.configError, cfg.configError);

  try {
    const data = await callWorker<Partial<WhatsAppLiveState>>('/internal/whatsapp/disconnect', {
      method: 'POST',
      userId,
      body: { userId, logout },
      timeoutMs: getWorkerRequestTimeoutMs('disconnect'),
    });
    return {
      available: true,
      mode: 'external_service',
      status: data.status || 'disconnected',
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      pairingPhoneMasked: null,
      accountName: null,
      accountPhone: null,
      connectedAt: null,
      lastActiveAt: null,
      message: data.message || 'Personal WhatsApp session disconnected.',
      error: data.error || null,
    };
  } catch (err) {
    return {
      available: true,
      mode: 'external_service',
      status: 'error',
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      accountName: null,
      accountPhone: null,
      connectedAt: null,
      lastActiveAt: null,
      message: 'Failed to disconnect WhatsApp session.',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendWhatsAppMessage(
  userId: string,
  input: { recipientPhone?: string; message: string }
): Promise<{
  confirmed: boolean;
  status: 'sent' | 'failed' | 'unknown';
  resumed?: boolean;
  resuming?: boolean;
  messageId?: string;
  recipient?: string;
  sentAt?: string;
  error?: string;
}> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) {
    return {
      confirmed: false,
      status: 'failed',
      error:
        cfg.configError ||
        'SERVICE_UNCONFIGURED: Personal WhatsApp Web worker is not connected. Deploy whatsapp-service/ and set WHATSAPP_SERVICE_URL.',
    };
  }
  if (cfg.configError) {
    return {
      confirmed: false,
      status: 'failed',
      error: cfg.configError,
    };
  }

  const startedAt = Date.now();
  const target = (input.recipientPhone || '').trim() ? 'phone' : 'self';
  console.log(`[whatsapp proxy] send_started target=${target} len=${input.message.length}`);

  try {
    const res = await callWorker<{
      confirmed?: boolean;
      status?: 'sent' | 'failed' | 'unknown';
      resumed?: boolean;
      resuming?: boolean;
      timedOut?: boolean;
      messageId?: string;
      recipient?: string;
      sentAt?: string;
      error?: string;
    }>('/internal/whatsapp/send', {
      method: 'POST',
      userId,
      timeoutMs: getWorkerRequestTimeoutMs('send'),
      body: {
        userId,
        recipientPhone: input.recipientPhone || '',
        message: input.message,
      },
    });

    const elapsedMs = Date.now() - startedAt;
    if (res.confirmed) {
      console.log(
        `[whatsapp proxy] send_completed messageId=${res.messageId || 'unknown'} resumed=${Boolean(res.resumed)} elapsedMs=${elapsedMs}`
      );
      return {
        confirmed: true,
        status: 'sent',
        resumed: Boolean(res.resumed),
        messageId: res.messageId,
        recipient: res.recipient,
        sentAt: res.sentAt || new Date().toISOString(),
      };
    }

    const status = res.status === 'failed' ? 'failed' : 'unknown';
    console.warn(`[whatsapp proxy] send_unconfirmed status=${status} elapsedMs=${elapsedMs}: ${res.error || 'none'}`);
    return {
      confirmed: false,
      status,
      resuming: Boolean(res.resuming),
      error: res.error || 'Delivery could not be confirmed by the WhatsApp Web worker.',
    };
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;
    const message = err instanceof Error ? err.message : String(err);
    const notSent = message.toLowerCase().includes('message was not sent');
    const isDeferred409 =
      /\bHTTP 409\b/.test(message) && /restarting|not connected|still finishing|not ready|resuming|qr re-linking/i.test(message);
    const isResuming = /\bHTTP 409\b/.test(message) && /resuming saved whatsapp session/i.test(message);
    const isTimeout = !notSent && (message.toLowerCase().includes('abort') || message.toLowerCase().includes('timed out'));
    if (isDeferred409) {
      console.warn(`[whatsapp proxy] send_deferred_409 elapsedMs=${elapsedMs}: ${message}`);
    } else {
      console.error(`[whatsapp proxy] ${isTimeout ? 'send_timeout' : 'send_failed'} elapsedMs=${elapsedMs}: ${message}`);
    }
    return {
      confirmed: false,
      status: isTimeout ? 'unknown' : 'failed',
      resuming: isResuming,
      error: isTimeout
        ? 'Request timed out waiting for WhatsApp Web send confirmation. Delivery status is unknown — check your chat before resending to avoid duplicates.'
        : message,
    };
  }
}

export async function migrateLegacyWhatsAppSession(
  userId: string,
  legacyUserIds: string[]
): Promise<{ migrated: boolean }> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured || cfg.configError || legacyUserIds.length === 0) {
    return { migrated: false };
  }

  const cleanLegacy = legacyUserIds
    .map((id) => id.trim())
    .filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id) && id !== userId)
    .slice(0, 5);
  if (cleanLegacy.length === 0) {
    return { migrated: false };
  }

  try {
    const res = await callWorker<{ migrated?: boolean }>('/internal/whatsapp/migrate-legacy', {
      method: 'POST',
      userId,
      body: { userId, legacyUserIds: cleanLegacy },
      timeoutMs: 10000,
    });
    return { migrated: Boolean(res.migrated) };
  } catch {
    return { migrated: false };
  }
}

export async function getWhatsAppAdminDiagnostics(options: {
  runNetworkProbe?: boolean;
  runBrowserProbe?: boolean;
} = {}): Promise<Record<string, unknown>> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured || !cfg.baseUrl) {
    throw new Error(cfg.configError || 'SERVICE_UNCONFIGURED');
  }
  if (cfg.configError) {
    throw new Error(cfg.configError);
  }

  const runNetworkProbe = options.runNetworkProbe !== false;
  const runBrowserProbe = options.runBrowserProbe === true;
  const timeoutMs = runBrowserProbe ? 55000 : 20000;
  const path = '/internal/admin/whatsapp/diagnostics';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.secret}`,
        'X-Admin-Request': 'true',
      },
      body: JSON.stringify({ runNetworkProbe, runBrowserProbe }),
      signal: controller.signal,
    });

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(redactSecret(extractWorkerErrorDetail(res.status, rawText, path, cfg.baseUrl), cfg.secret));
    }
    if (!rawText.trim()) {
      throw new Error(
        describeNonJsonResponse({
          status: res.status,
          contentType: res.headers.get('content-type') || '',
          baseUrl: cfg.baseUrl,
          finalUrl: res.url,
          redirected: res.redirected,
          rawBody: rawText,
          path,
          secret: cfg.secret,
        })
      );
    }
    try {
      return JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new Error(
        describeNonJsonResponse({
          status: res.status,
          contentType: res.headers.get('content-type') || '',
          baseUrl: cfg.baseUrl,
          finalUrl: res.url,
          redirected: res.redirected,
          rawBody: rawText,
          path,
          secret: cfg.secret,
        })
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.startsWith('WhatsApp worker') ||
      msg.startsWith('WHATSAPP_SERVICE_URL') ||
      msg === 'SERVICE_UNCONFIGURED'
    ) {
      throw err;
    }
    throw new Error(formatWorkerNetworkError(err, cfg.baseUrl, path, timeoutMs, cfg.secret));
  } finally {
    clearTimeout(timer);
  }
}

