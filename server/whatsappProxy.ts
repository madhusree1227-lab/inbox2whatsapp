import type { WhatsAppLiveState } from '../src/types/app';

function validateWorkerUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function getWhatsAppConfig(): {
  configured: boolean;
  mode: 'external_service' | 'embedded_local' | 'unconfigured';
  baseUrl: string | null;
  secret: string;
} {
  const baseUrl = validateWorkerUrl(process.env.WHATSAPP_SERVICE_URL);
  const secret = (process.env.WHATSAPP_SERVICE_SECRET || '').trim();
  if (baseUrl) {
    return {
      configured: true,
      mode: 'external_service',
      baseUrl,
      secret,
    };
  }
  return {
    configured: false,
    mode: 'unconfigured',
    baseUrl: null,
    secret: '',
  };
}

function unconfiguredState(customMessage?: string): WhatsAppLiveState {
  return {
    available: false,
    mode: 'unconfigured',
    status: 'service_unconfigured',
    qrCodeDataUrl: null,
    qrExpiresAt: null,
    accountName: null,
    accountPhone: null,
    connectedAt: null,
    lastActiveAt: null,
    message:
      customMessage ||
      'Personal WhatsApp Web linking requires a persistent Node.js worker running whatsapp-web.js and Chromium. Deploy the included whatsapp-service/ folder and set WHATSAPP_SERVICE_URL and WHATSAPP_SERVICE_SECRET in your server environment.',
    error: null,
  };
}

async function callWorker<T>(
  path: string,
  options: { method: 'GET' | 'POST'; userId: string; body?: Record<string, unknown> }
): Promise<T> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured || !cfg.baseUrl) {
    throw new Error('SERVICE_UNCONFIGURED');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-User-Id': options.userId,
    };
    if (cfg.secret) {
      headers.Authorization = `Bearer ${cfg.secret}`;
    }

    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method: options.method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        (data as { error?: string; message?: string }).error ||
          (data as { message?: string }).message ||
          `WhatsApp worker error (${res.status})`
      );
    }
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function connectWhatsApp(userId: string): Promise<WhatsAppLiveState> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) return unconfiguredState();

  try {
    const data = await callWorker<Partial<WhatsAppLiveState>>('/internal/whatsapp/connect', {
      method: 'POST',
      userId,
      body: { userId },
    });
    return {
      available: true,
      mode: 'external_service',
      status: data.status || 'connecting',
      qrCodeDataUrl: data.qrCodeDataUrl || null,
      qrExpiresAt: data.qrExpiresAt || null,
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

export async function getWhatsAppStatus(userId: string): Promise<WhatsAppLiveState> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) return unconfiguredState();

  try {
    const data = await callWorker<Partial<WhatsAppLiveState>>(
      `/internal/whatsapp/status?userId=${encodeURIComponent(userId)}`,
      { method: 'GET', userId }
    );
    return {
      available: true,
      mode: 'external_service',
      status: data.status || 'disconnected',
      qrCodeDataUrl: data.qrCodeDataUrl || null,
      qrExpiresAt: data.qrExpiresAt || null,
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
      message: 'WhatsApp Web worker is unreachable.',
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
}> {
  const state = await getWhatsAppStatus(userId);
  return {
    available: state.available,
    status: state.status,
    qrCodeDataUrl: state.qrCodeDataUrl,
    qrExpiresAt: state.qrExpiresAt,
    message: state.error || state.message,
  };
}

export async function disconnectWhatsApp(userId: string, logout = false): Promise<WhatsAppLiveState> {
  const cfg = getWhatsAppConfig();
  if (!cfg.configured) return unconfiguredState();

  try {
    const data = await callWorker<Partial<WhatsAppLiveState>>('/internal/whatsapp/disconnect', {
      method: 'POST',
      userId,
      body: { userId, logout },
    });
    return {
      available: true,
      mode: 'external_service',
      status: data.status || 'disconnected',
      qrCodeDataUrl: null,
      qrExpiresAt: null,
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
        'SERVICE_UNCONFIGURED: Personal WhatsApp Web worker is not connected. Deploy whatsapp-service/ and set WHATSAPP_SERVICE_URL.',
    };
  }

  try {
    const res = await callWorker<{
      confirmed?: boolean;
      messageId?: string;
      recipient?: string;
      sentAt?: string;
      error?: string;
    }>('/internal/whatsapp/send', {
      method: 'POST',
      userId,
      body: {
        userId,
        recipientPhone: input.recipientPhone || '',
        message: input.message,
      },
    });

    if (res.confirmed) {
      return {
        confirmed: true,
        status: 'sent',
        messageId: res.messageId,
        recipient: res.recipient,
        sentAt: res.sentAt || new Date().toISOString(),
      };
    }

    return {
      confirmed: false,
      status: 'unknown',
      error: res.error || 'Delivery could not be confirmed by the WhatsApp Web worker.',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isTimeout = message.toLowerCase().includes('abort');
    return {
      confirmed: false,
      status: isTimeout ? 'unknown' : 'failed',
      error: isTimeout
        ? 'Request timed out waiting for WhatsApp Web send confirmation. Delivery status is unknown.'
        : message,
    };
  }
}
