import type {
  AdminAccessStatus,
  AIClassificationResult,
  EmailAttachmentMeta,
  HealthStatus,
  ParsedGmailMessage,
  WhatsAppAdminDiagnosticsReport,
  WhatsAppLiveState,
} from '../types/app';
import { buildApiUrl } from '../utils/apiBase';

export type ApiAuthErrorCode =
  | 'FIREBASE_AUTH_MISSING'
  | 'FIREBASE_AUTH_INVALID'
  | 'FIREBASE_AUTH_EXPIRED'
  | 'EMAIL_NOT_VERIFIED'
  | 'GMAIL_TOKEN_MISSING'
  | 'GMAIL_TOKEN_EXPIRED'
  | 'FORBIDDEN_CROSS_USER';

export class ApiAuthError extends Error {
  code?: ApiAuthErrorCode | string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'ApiAuthError';
    this.code = code;
  }
}

export function isGmailTokenError(err: unknown): boolean {
  return (
    err instanceof ApiAuthError &&
    (err.code === 'GMAIL_TOKEN_MISSING' || err.code === 'GMAIL_TOKEN_EXPIRED')
  );
}

async function apiRequest<T>(
  url: string,
  firebaseIdToken: string | null,
  options: {
    method?: 'GET' | 'POST' | 'PUT';
    body?: Record<string, unknown>;
    gmailAccessToken?: string | null;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (firebaseIdToken) {
    headers.Authorization = `Bearer ${firebaseIdToken}`;
  }
  if (options.gmailAccessToken) {
    headers['X-Gmail-Access-Token'] = options.gmailAccessToken;
  }
  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(buildApiUrl(url), {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const code = typeof data.code === 'string' ? data.code : undefined;

  if (res.status === 401 || (res.status === 403 && (code === 'EMAIL_NOT_VERIFIED' || code === 'FORBIDDEN_CROSS_USER'))) {
    throw new ApiAuthError(
      String(data.error || 'Authentication expired. Please sign in again.'),
      code
    );
  }
  if (!res.ok) {
    throw new Error(String(data.error || data.message || `Request failed (${res.status})`));
  }
  return data as T;
}

export async function fetchHealth(): Promise<HealthStatus> {
  const res = await fetch(buildApiUrl('/api/health'));
  if (!res.ok) {
    throw new Error('Unable to reach server health check.');
  }
  return (await res.json()) as HealthStatus;
}

export async function syncGmailInbox(
  firebaseIdToken: string,
  gmailAccessToken: string,
  payload: { historyId?: string; maxResults?: number; knownMessageIds?: string[]; forceFullSync?: boolean }
): Promise<{
  emailAddress: string;
  messagesTotal: number;
  historyId: string;
  syncMode: 'incremental' | 'full_fallback' | 'initial';
  candidateCount: number;
  fetchedCount: number;
  skippedCount: number;
  failedCount: number;
  apiErrors: string[];
  syncedAt: string;
  messages: ParsedGmailMessage[];
}> {
  return apiRequest('/api/gmail/sync', firebaseIdToken, {
    method: 'POST',
    body: payload,
    gmailAccessToken,
  });
}

export async function classifyEmailApi(
  firebaseIdToken: string,
  payload: {
    sender: string;
    senderEmail: string;
    subject: string;
    bodyText: string;
    receivedAt: string;
    attachmentsMeta: EmailAttachmentMeta[];
    metadataSpamSignals: string[];
    metadataSpamScore: number;
    summaryLength: 'short' | 'medium' | 'detailed';
    spamDetectionEnabled: boolean;
    correctionHints?: string[];
  }
): Promise<{ result: AIClassificationResult }> {
  return apiRequest('/api/ai/classify', firebaseIdToken, { method: 'POST', body: payload });
}

export async function fetchWhatsAppStatus(firebaseIdToken: string): Promise<WhatsAppLiveState> {
  return apiRequest('/api/whatsapp/status', firebaseIdToken);
}

export async function fetchWhatsAppQr(firebaseIdToken: string): Promise<{
  available: boolean;
  status: WhatsAppLiveState['status'];
  qrCodeDataUrl: string | null;
  qrExpiresAt: string | null;
  message: string;
  error: string | null;
}> {
  return apiRequest('/api/whatsapp/qr', firebaseIdToken);
}

export async function connectWhatsAppApi(firebaseIdToken: string): Promise<WhatsAppLiveState> {
  return apiRequest('/api/whatsapp/connect', firebaseIdToken, { method: 'POST', body: {} });
}

export async function requestWhatsAppPairingCodeApi(
  firebaseIdToken: string,
  phoneNumber: string
): Promise<WhatsAppLiveState> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 135000);
  try {
    const res = await fetch(buildApiUrl('/api/whatsapp/pairing-code'), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${firebaseIdToken}`,
      },
      body: JSON.stringify({ phoneNumber }),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const code = typeof data.code === 'string' ? data.code : undefined;
    if (res.status === 401 || (res.status === 403 && (code === 'EMAIL_NOT_VERIFIED' || code === 'FORBIDDEN_CROSS_USER'))) {
      throw new ApiAuthError(
        String(data.error || 'Authentication expired. Please sign in again.'),
        code
      );
    }
    if (!res.ok) {
      throw new Error(String(data.error || data.message || `Pairing code request failed (${res.status})`));
    }
    return data as unknown as WhatsAppLiveState;
  } catch (err) {
    if (err instanceof ApiAuthError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(
        'Timed out waiting for WhatsApp pairing code. If the browser is still starting up, check admin diagnostics.'
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function disconnectWhatsAppApi(
  firebaseIdToken: string,
  logout = false
): Promise<WhatsAppLiveState> {
  return apiRequest('/api/whatsapp/disconnect', firebaseIdToken, { method: 'POST', body: { logout } });
}

async function postWhatsAppSend(
  url: string,
  firebaseIdToken: string,
  body: Record<string, unknown>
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
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 110000);
  try {
    const res = await fetch(buildApiUrl(url), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${firebaseIdToken}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as {
      confirmed?: boolean;
      status?: 'sent' | 'failed' | 'unknown';
      resumed?: boolean;
      resuming?: boolean;
      messageId?: string;
      recipient?: string;
      sentAt?: string;
      error?: string;
      code?: string;
    };
    if (res.status === 401 || (res.status === 403 && data.code === 'EMAIL_NOT_VERIFIED')) {
      throw new ApiAuthError(data.error || 'Authentication expired. Please sign in again.', data.code);
    }
    return {
      confirmed: Boolean(data.confirmed),
      status: data.status || (data.confirmed ? 'sent' : 'failed'),
      resumed: Boolean(data.resumed),
      resuming: Boolean(data.resuming),
      messageId: data.messageId,
      recipient: data.recipient,
      sentAt: data.sentAt,
      error: data.error,
    };
  } catch (err) {
    if (err instanceof ApiAuthError) throw err;
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      confirmed: false,
      status: isAbort ? 'unknown' : 'failed',
      error: isAbort
        ? 'Timed out waiting for WhatsApp Web send confirmation. Delivery status is unknown — check your chat before resending.'
        : err instanceof Error
          ? err.message
          : 'Failed to reach WhatsApp send endpoint.',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function sendWhatsAppMessageApi(
  firebaseIdToken: string,
  payload: { recipientPhone?: string; message: string }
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
  return postWhatsAppSend('/api/whatsapp/send', firebaseIdToken, payload);
}

export async function sendTestWhatsAppApi(
  firebaseIdToken: string,
  recipientPhone?: string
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
  return postWhatsAppSend('/api/whatsapp/test-message', firebaseIdToken, {
    recipientPhone: recipientPhone || '',
  });
}

export async function fetchAdminAccess(firebaseIdToken: string): Promise<AdminAccessStatus> {
  return apiRequest('/api/admin/access', firebaseIdToken);
}

export async function fetchAdminWhatsAppDiagnostics(
  firebaseIdToken: string,
  options: { runNetworkProbe?: boolean; runBrowserProbe?: boolean } = {}
): Promise<WhatsAppAdminDiagnosticsReport> {
  return apiRequest('/api/admin/whatsapp/diagnostics', firebaseIdToken, {
    method: 'POST',
    body: {
      runNetworkProbe: options.runNetworkProbe !== false,
      runBrowserProbe: options.runBrowserProbe === true,
    },
  });
}

export interface PushDispatchApiResult {
  ok: boolean;
  configured: boolean;
  duplicate: boolean;
  sentCount: number;
  failedCount: number;
  expiredEndpoints: string[];
  status: 'sent' | 'skipped' | 'failed' | 'unconfigured' | 'no_subscription';
  error?: string;
}

export async function fetchPushPublicKey(firebaseIdToken: string): Promise<{
  configured: boolean;
  publicKey: string | null;
  message: string;
}> {
  return apiRequest('/api/push/public-key', firebaseIdToken);
}

export async function registerPushSubscriptionApi(
  firebaseIdToken: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string }; platform?: string }
): Promise<{ ok: boolean; registered: boolean }> {
  return apiRequest('/api/push/subscribe', firebaseIdToken, { method: 'POST', body: subscription });
}

export async function syncPushSubscriptionsApi(
  firebaseIdToken: string,
  subscriptions: Array<{ endpoint: string; keys: { p256dh: string; auth: string }; platform?: string }>
): Promise<{ ok: boolean; syncedCount: number }> {
  return apiRequest('/api/push/sync-subscriptions', firebaseIdToken, {
    method: 'POST',
    body: { subscriptions },
  });
}

export async function unregisterPushSubscriptionApi(
  firebaseIdToken: string,
  endpoint: string
): Promise<{ ok: boolean; removed: boolean }> {
  return apiRequest('/api/push/unsubscribe', firebaseIdToken, { method: 'POST', body: { endpoint } });
}

export async function dispatchPushAlertApi(
  firebaseIdToken: string,
  payload: {
    emailId: string;
    gmailMessageId: string;
    sender: string;
    subject: string;
    preview: string;
    priority: 'CRITICAL' | 'IMPORTANT' | 'NORMAL';
    receivedAt: string;
    subscriptions?: Array<{ endpoint: string; keys: { p256dh: string; auth: string }; platform?: string }>;
  }
): Promise<PushDispatchApiResult> {
  return apiRequest('/api/push/dispatch', firebaseIdToken, { method: 'POST', body: payload });
}

export async function sendTestPushApi(
  firebaseIdToken: string,
  subscriptions?: Array<{ endpoint: string; keys: { p256dh: string; auth: string }; platform?: string }>
): Promise<PushDispatchApiResult> {
  return apiRequest('/api/push/test', firebaseIdToken, {
    method: 'POST',
    body: { subscriptions: subscriptions || [] },
  });
}
