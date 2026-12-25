import type {
  AIClassificationResult,
  EmailAttachmentMeta,
  HealthStatus,
  ParsedGmailMessage,
  WhatsAppLiveState,
} from '../types/app';

export class ApiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiAuthError';
  }
}

async function apiRequest<T>(
  url: string,
  token: string | null,
  options: { method?: 'GET' | 'POST' | 'PUT'; body?: Record<string, unknown> } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401) {
    throw new ApiAuthError(String(data.error || 'Session expired. Please reconnect your Google account.'));
  }
  if (!res.ok) {
    throw new Error(String(data.error || data.message || `Request failed (${res.status})`));
  }
  return data as T;
}

export async function fetchHealth(): Promise<HealthStatus> {
  const res = await fetch('/api/health');
  if (!res.ok) {
    throw new Error('Unable to reach server health check.');
  }
  return (await res.json()) as HealthStatus;
}

export async function syncGmailInbox(
  token: string,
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
  return apiRequest('/api/gmail/sync', token, { method: 'POST', body: payload });
}

export async function classifyEmailApi(
  token: string,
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
  return apiRequest('/api/ai/classify', token, { method: 'POST', body: payload });
}

export async function fetchWhatsAppStatus(token: string): Promise<WhatsAppLiveState> {
  return apiRequest('/api/whatsapp/status', token);
}

export async function fetchWhatsAppQr(token: string): Promise<{
  available: boolean;
  status: WhatsAppLiveState['status'];
  qrCodeDataUrl: string | null;
  qrExpiresAt: string | null;
  message: string;
  error: string | null;
}> {
  return apiRequest('/api/whatsapp/qr', token);
}

export async function connectWhatsAppApi(token: string): Promise<WhatsAppLiveState> {
  return apiRequest('/api/whatsapp/connect', token, { method: 'POST', body: {} });
}

export async function disconnectWhatsAppApi(token: string, logout = false): Promise<WhatsAppLiveState> {
  return apiRequest('/api/whatsapp/disconnect', token, { method: 'POST', body: { logout } });
}

async function postWhatsAppSend(
  url: string,
  token: string,
  body: Record<string, unknown>
): Promise<{
  confirmed: boolean;
  status: 'sent' | 'failed' | 'unknown';
  messageId?: string;
  recipient?: string;
  sentAt?: string;
  error?: string;
}> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 90000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as {
      confirmed?: boolean;
      status?: 'sent' | 'failed' | 'unknown';
      messageId?: string;
      recipient?: string;
      sentAt?: string;
      error?: string;
    };
    if (res.status === 401) {
      throw new ApiAuthError(data.error || 'Session expired. Please reconnect your Google account.');
    }
    return {
      confirmed: Boolean(data.confirmed),
      status: data.status || (data.confirmed ? 'sent' : 'failed'),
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
  token: string,
  payload: { recipientPhone?: string; message: string }
): Promise<{
  confirmed: boolean;
  status: 'sent' | 'failed' | 'unknown';
  messageId?: string;
  recipient?: string;
  sentAt?: string;
  error?: string;
}> {
  return postWhatsAppSend('/api/whatsapp/send', token, payload);
}

export async function sendTestWhatsAppApi(
  token: string,
  recipientPhone?: string
): Promise<{
  confirmed: boolean;
  status: 'sent' | 'failed' | 'unknown';
  messageId?: string;
  recipient?: string;
  sentAt?: string;
  error?: string;
}> {
  return postWhatsAppSend('/api/whatsapp/test-message', token, { recipientPhone: recipientPhone || '' });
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

export async function fetchPushPublicKey(token: string): Promise<{
  configured: boolean;
  publicKey: string | null;
  message: string;
}> {
  return apiRequest('/api/push/public-key', token);
}

export async function registerPushSubscriptionApi(
  token: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string }; platform?: string }
): Promise<{ ok: boolean; registered: boolean }> {
  return apiRequest('/api/push/subscribe', token, { method: 'POST', body: subscription });
}

export async function syncPushSubscriptionsApi(
  token: string,
  subscriptions: Array<{ endpoint: string; keys: { p256dh: string; auth: string }; platform?: string }>
): Promise<{ ok: boolean; syncedCount: number }> {
  return apiRequest('/api/push/sync-subscriptions', token, {
    method: 'POST',
    body: { subscriptions },
  });
}

export async function unregisterPushSubscriptionApi(
  token: string,
  endpoint: string
): Promise<{ ok: boolean; removed: boolean }> {
  return apiRequest('/api/push/unsubscribe', token, { method: 'POST', body: { endpoint } });
}

export async function dispatchPushAlertApi(
  token: string,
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
  return apiRequest('/api/push/dispatch', token, { method: 'POST', body: payload });
}

export async function sendTestPushApi(
  token: string,
  subscriptions?: Array<{ endpoint: string; keys: { p256dh: string; auth: string }; platform?: string }>
): Promise<PushDispatchApiResult> {
  return apiRequest('/api/push/test', token, { method: 'POST', body: { subscriptions: subscriptions || [] } });
}

