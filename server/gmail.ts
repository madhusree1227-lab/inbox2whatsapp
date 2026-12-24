import { parseGmailMessage, type GmailRawMessage } from '../src/utils/emailParser';
import type { ParsedGmailMessage } from '../src/types/app';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class GmailAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

async function gmailFetch<T>(url: string, accessToken: string): Promise<T> {
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  if (response.status === 401) {
    throw new GmailAuthError('Gmail authorization expired. Please reconnect your Google account.', 401);
  }
  if (response.status === 403) {
    const errText = await response.text().catch(() => '');
    throw new GmailAuthError(
      `Gmail API permission denied. Ensure Gmail access was granted. ${errText.slice(0, 160)}`,
      403
    );
  }
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const err = new Error(`Gmail API error (${response.status}): ${errText.slice(0, 220)}`) as Error & {
      status?: number;
    };
    err.status = response.status;
    throw err;
  }
  return (await response.json()) as T;
}

export interface GmailProfile {
  emailAddress: string;
  messagesTotal: number;
  threadsTotal: number;
  historyId: string;
}

export async function fetchGmailProfile(accessToken: string): Promise<GmailProfile> {
  return gmailFetch<GmailProfile>(`${GMAIL_API_BASE}/profile`, accessToken);
}

interface GmailListResponse {
  messages?: Array<{ id: string; threadId: string }>;
  nextPageToken?: string;
}

interface GmailHistoryResponse {
  history?: Array<{
    messagesAdded?: Array<{ message: { id: string; threadId: string } }>;
  }>;
  historyId?: string;
}

export async function fetchGmailMessagesBatch(
  accessToken: string,
  options: {
    historyId?: string;
    maxResults?: number;
    knownMessageIds?: string[];
  }
): Promise<{
  profile: GmailProfile;
  messages: ParsedGmailMessage[];
  historyId: string;
  syncMode: 'incremental' | 'full_fallback' | 'initial';
}> {
  const profile = await fetchGmailProfile(accessToken);
  const maxResults = Math.max(1, Math.min(50, options.maxResults || 20));
  const knownSet = new Set(options.knownMessageIds || []);

  let candidateIds: string[] = [];
  let syncMode: 'incremental' | 'full_fallback' | 'initial' = 'initial';
  let nextHistoryId = profile.historyId || '';

  if (options.historyId) {
    try {
      const historyUrl = `${GMAIL_API_BASE}/history?startHistoryId=${encodeURIComponent(
        options.historyId
      )}&historyTypes=messageAdded&maxResults=100`;
      const historyResp = await gmailFetch<GmailHistoryResponse>(historyUrl, accessToken);
      const addedIds: string[] = [];
      for (const entry of historyResp.history || []) {
        for (const item of entry.messagesAdded || []) {
          if (item.message?.id && !knownSet.has(item.message.id)) {
            addedIds.push(item.message.id);
          }
        }
      }
      candidateIds = Array.from(new Set(addedIds)).slice(0, maxResults);
      nextHistoryId = historyResp.historyId || profile.historyId || options.historyId;
      syncMode = 'incremental';
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 || status === 403) {
        throw err;
      }
      // Expired or invalid historyId -> safe full inbox fallback
      syncMode = 'full_fallback';
    }
  }

  if (syncMode === 'initial' || syncMode === 'full_fallback') {
    const listUrl = `${GMAIL_API_BASE}/messages?maxResults=${maxResults}&labelIds=INBOX`;
    const listResp = await gmailFetch<GmailListResponse>(listUrl, accessToken);
    candidateIds = (listResp.messages || [])
      .map((m) => m.id)
      .filter((id) => id && !knownSet.has(id))
      .slice(0, maxResults);
  }

  const messages: ParsedGmailMessage[] = [];
  // Fetch in bounded parallel batches of 5 to avoid bursting Gmail quota
  for (let i = 0; i < candidateIds.length; i += 5) {
    const slice = candidateIds.slice(i, i + 5);
    const results = await Promise.all(
      slice.map(async (id) => {
        try {
          const raw = await gmailFetch<GmailRawMessage>(
            `${GMAIL_API_BASE}/messages/${encodeURIComponent(id)}?format=full`,
            accessToken
          );
          return parseGmailMessage(raw);
        } catch (err) {
          if (err instanceof GmailAuthError) throw err;
          return null;
        }
      })
    );
    for (const parsed of results) {
      if (parsed && parsed.gmailMessageId) {
        messages.push(parsed);
      }
    }
  }

  return {
    profile,
    messages,
    historyId: nextHistoryId,
    syncMode,
  };
}

export async function fetchSingleGmailMessage(
  accessToken: string,
  messageId: string
): Promise<ParsedGmailMessage> {
  const safeId = messageId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) {
    throw new Error('Invalid Gmail message ID.');
  }
  const raw = await gmailFetch<GmailRawMessage>(
    `${GMAIL_API_BASE}/messages/${encodeURIComponent(safeId)}?format=full`,
    accessToken
  );
  return parseGmailMessage(raw);
}
