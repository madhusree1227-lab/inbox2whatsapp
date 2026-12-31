import type { AIClassificationResult, ParsedGmailMessage } from '../types/app';
import type {
  AdminEmployeeGmailStatusSummary,
  BackendEmployeeGmailStatus,
} from '../types/company';
import { buildApiUrl } from '../utils/apiBase';
import { ApiAuthError } from './apiClient';

export interface EmployeeSyncedGmailMessage extends ParsedGmailMessage {
  aiClassification?: AIClassificationResult | null;
}

export interface EmployeeGmailSyncResponse {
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
  messages: EmployeeSyncedGmailMessage[];
}

async function employeeGmailRequest<T>(
  url: string,
  firebaseIdToken: string,
  options: {
    method?: 'GET' | 'POST' | 'DELETE';
    body?: Record<string, unknown>;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${firebaseIdToken}`,
  };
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

  if (
    res.status === 401 ||
    (res.status === 403 && (code === 'EMAIL_NOT_VERIFIED' || code === 'FORBIDDEN_CROSS_USER'))
  ) {
    throw new ApiAuthError(String(data.error || 'Authentication expired. Please sign in again.'), code);
  }
  if (!res.ok) {
    const err = new Error(String(data.error || `Request failed (${res.status})`)) as Error & {
      status?: number;
      configured?: boolean;
    };
    err.status = res.status;
    if (typeof data.configured === 'boolean') {
      err.configured = data.configured;
    }
    throw err;
  }
  return data as T;
}

export async function fetchEmployeeGmailStatus(
  firebaseIdToken: string
): Promise<BackendEmployeeGmailStatus> {
  return employeeGmailRequest('/api/employee/gmail/status', firebaseIdToken);
}

export async function requestEmployeeGmailOAuthUrl(
  firebaseIdToken: string,
  returnOrigin?: string
): Promise<{ configured: boolean; authUrl: string; redirectUri: string }> {
  return employeeGmailRequest('/api/employee/gmail/oauth-url', firebaseIdToken, {
    method: 'POST',
    body: returnOrigin ? { returnOrigin } : {},
  });
}

export async function connectEmployeeGmailToken(
  firebaseIdToken: string,
  payload: { accessToken: string; refreshToken?: string; expiresInSeconds?: number }
): Promise<{
  connected: boolean;
  userId: string;
  gmailAddress: string;
  historyId: string;
  connectedAt: string;
  expiresAt: string;
  hasRefreshToken: boolean;
  persistentVault: boolean;
}> {
  return employeeGmailRequest('/api/employee/gmail/connect', firebaseIdToken, {
    method: 'POST',
    body: payload,
  });
}

export async function syncEmployeeGmailInbox(
  firebaseIdToken: string,
  payload: {
    historyId?: string;
    maxResults?: number;
    knownMessageIds?: string[];
    forceFullSync?: boolean;
    classifyEmails?: boolean;
    summaryLength?: 'short' | 'medium' | 'detailed';
    spamDetectionEnabled?: boolean;
    correctionHints?: string[];
  }
): Promise<EmployeeGmailSyncResponse> {
  return employeeGmailRequest('/api/employee/gmail/sync', firebaseIdToken, {
    method: 'POST',
    body: payload,
  });
}

export async function disconnectEmployeeGmail(
  firebaseIdToken: string
): Promise<{ ok: boolean; disconnected: boolean }> {
  return employeeGmailRequest('/api/employee/gmail/disconnect', firebaseIdToken, {
    method: 'DELETE',
  });
}

export async function fetchAdminEmployeesGmailStatus(
  firebaseIdToken: string,
  userIds: string[]
): Promise<{ statuses: AdminEmployeeGmailStatusSummary[] }> {
  return employeeGmailRequest('/api/admin/employees/gmail-status', firebaseIdToken, {
    method: 'POST',
    body: { userIds: userIds.slice(0, 100) },
  });
}
