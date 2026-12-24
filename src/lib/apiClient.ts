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
  payload: { historyId?: string; maxResults?: number; knownMessageIds?: string[] }
): Promise<{
  emailAddress: string;
  historyId: string;
  syncMode: 'incremental' | 'full_fallback' | 'initial';
  fetchedCount: number;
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

export async function connectWhatsAppApi(token: string): Promise<WhatsAppLiveState> {
  return apiRequest('/api/whatsapp/connect', token, { method: 'POST', body: {} });
}

export async function disconnectWhatsAppApi(token: string, logout = false): Promise<WhatsAppLiveState> {
  return apiRequest('/api/whatsapp/disconnect', token, { method: 'POST', body: { logout } });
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
  const res = await fetch('/api/whatsapp/send', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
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
  const res = await fetch('/api/whatsapp/test-message', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ recipientPhone: recipientPhone || '' }),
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
}
