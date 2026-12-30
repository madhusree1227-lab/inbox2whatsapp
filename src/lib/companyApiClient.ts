import type { EmailClassification, EmailUrgency, ParsedGmailMessage } from '../types/app';
import type { BackendCompanyGmailStatus } from '../types/company';
import { ApiAuthError } from './apiClient';

export interface ClassifiedCompanyMessage extends ParsedGmailMessage {
  classification: EmailClassification;
  importanceScore: number;
  urgency: EmailUrgency;
  aiSummary: string;
  actionRequired: string;
  deadline: string;
  isSpam: boolean;
  spamScore: number;
  suggestedDepartmentId?: string;
  suggestedDepartmentReason?: string;
}

async function companyApiRequest<T>(
  url: string,
  firebaseIdToken: string,
  options: { method?: 'GET' | 'POST' | 'DELETE'; body?: Record<string, unknown> } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${firebaseIdToken}`,
  };
  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const code = typeof data.code === 'string' ? data.code : undefined;
  if (res.status === 401 || (res.status === 403 && (code === 'EMAIL_NOT_VERIFIED' || code === 'FORBIDDEN_CROSS_USER'))) {
    throw new ApiAuthError(String(data.error || 'Authentication expired.'), code);
  }
  if (!res.ok) {
    throw new Error(String(data.error || `Request failed (${res.status})`));
  }
  return data as T;
}

export async function fetchCompanyGmailBackendStatus(
  firebaseIdToken: string,
  companyId: string
): Promise<BackendCompanyGmailStatus> {
  return companyApiRequest(`/api/company/${encodeURIComponent(companyId)}/gmail/status`, firebaseIdToken);
}

export async function connectCompanyGmailBackend(
  firebaseIdToken: string,
  companyId: string,
  accessToken: string,
  options?: { refreshToken?: string; expiresInSeconds?: number }
): Promise<{
  connected: boolean;
  companyId: string;
  gmailAddress: string;
  historyId: string;
  expiresAt: string;
  hasRefreshToken?: boolean;
  persistentVault?: boolean;
}> {
  return companyApiRequest(`/api/company/${encodeURIComponent(companyId)}/gmail/connect`, firebaseIdToken, {
    method: 'POST',
    body: {
      accessToken,
      ...(options?.refreshToken ? { refreshToken: options.refreshToken } : {}),
      ...(options?.expiresInSeconds ? { expiresInSeconds: options.expiresInSeconds } : {}),
    },
  });
}

export async function disconnectCompanyGmailBackend(
  firebaseIdToken: string,
  companyId: string
): Promise<{ ok: boolean; disconnected: boolean }> {
  return companyApiRequest(`/api/company/${encodeURIComponent(companyId)}/gmail/disconnect`, firebaseIdToken, {
    method: 'DELETE',
  });
}

export async function syncCompanyGmailBackend(
  firebaseIdToken: string,
  companyId: string,
  payload: {
    historyId?: string;
    maxResults?: number;
    knownMessageIds?: string[];
    forceFullSync?: boolean;
    classifyEmails?: boolean;
    spamDetectionEnabled?: boolean;
    departments?: Array<{ deptId: string; name: string; description?: string }>;
  }
): Promise<{
  emailAddress: string;
  historyId: string;
  syncMode: 'incremental' | 'full_fallback' | 'initial';
  candidateCount: number;
  fetchedCount: number;
  skippedCount: number;
  failedCount: number;
  apiErrors: string[];
  syncedAt: string;
  messages: ClassifiedCompanyMessage[];
}> {
  return companyApiRequest(`/api/company/${encodeURIComponent(companyId)}/gmail/sync`, firebaseIdToken, {
    method: 'POST',
    body: payload,
  });
}

export async function sendCompanyEmailNotificationApi(
  firebaseIdToken: string,
  companyId: string,
  payload: {
    toEmail: string;
    companyName: string;
    departmentName: string;
    priority: string;
    sender: string;
    subject: string;
    preview: string;
  }
): Promise<{ status: 'sent' | 'failed' | 'unconfigured'; error?: string; providerMessageId?: string }> {
  return companyApiRequest(
    `/api/company/${encodeURIComponent(companyId)}/alerts/notify-email`,
    firebaseIdToken,
    {
      method: 'POST',
      body: payload,
    }
  );
}
