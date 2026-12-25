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
    let message = '';
    let reason = '';
    try {
      const parsed = JSON.parse(errText) as {
        error?: { message?: string; errors?: Array<{ reason?: string }> };
      };
      message = parsed?.error?.message || '';
      reason = parsed?.error?.errors?.[0]?.reason || '';
    } catch {
      message = errText.trim();
    }

    if (
      reason === 'accessNotConfigured' ||
      /Gmail API has not been used in project/i.test(message) ||
      /SERVICE_DISABLED/i.test(errText)
    ) {
      const urlMatch = message.match(/https:\/\/console\.(?:developers|cloud)\.google\.com\/\S+/);
      const enableUrl = urlMatch ? urlMatch[0].replace(/[).,]+$/, '') : 'https://console.cloud.google.com/apis/library/gmail.googleapis.com';
      throw new GmailAuthError(
        `Gmail API is disabled in your Google Cloud project. Enable it here: ${enableUrl} — then wait 1–2 minutes and click Sync again.`,
        403
      );
    }

    throw new GmailAuthError(
      `Gmail API permission denied. Ensure Gmail access was granted. ${message.slice(0, 320)}`,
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
    forceFullSync?: boolean;
  }
): Promise<{
  profile: GmailProfile;
  messages: ParsedGmailMessage[];
  historyId: string;
  syncMode: 'incremental' | 'full_fallback' | 'initial';
  candidateCount: number;
  skippedCount: number;
  failedCount: number;
  apiErrors: string[];
}> {
  const profile = await fetchGmailProfile(accessToken);
  const maxResults = Math.max(1, Math.min(50, options.maxResults || 20));
  const knownSet = new Set(options.knownMessageIds || []);

  let candidateIds: string[] = [];
  let rawIdCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const apiErrors: string[] = [];
  let syncMode: 'incremental' | 'full_fallback' | 'initial' = 'initial';
  let nextHistoryId = profile.historyId || '';

  // Never trust an incremental historyId checkpoint when the app has zero saved emails
  // or when a full sync is explicitly requested (prevents poisoned checkpoints after failed writes).
  const canUseHistory = Boolean(options.historyId) && !options.forceFullSync && knownSet.size > 0;

  if (canUseHistory && options.historyId) {
    try {
      const historyUrl = `${GMAIL_API_BASE}/history?startHistoryId=${encodeURIComponent(
        options.historyId
      )}&historyTypes=messageAdded&maxResults=100`;
      const historyResp = await gmailFetch<GmailHistoryResponse>(historyUrl, accessToken);
      const addedIds: string[] = [];
      for (const entry of historyResp.history || []) {
        for (const item of entry.messagesAdded || []) {
          if (item.message?.id) {
            addedIds.push(item.message.id);
          }
        }
      }
      const uniqueIds = Array.from(new Set(addedIds));
      rawIdCount = uniqueIds.length;
      const filtered = uniqueIds.filter((id) => !knownSet.has(id));
      skippedCount += uniqueIds.length - filtered.length;
      candidateIds = filtered.slice(0, maxResults);
      nextHistoryId = historyResp.historyId || profile.historyId || options.historyId;
      syncMode = 'incremental';
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 || status === 403) {
        throw err;
      }
      // Expired or invalid historyId -> safe full inbox fallback
      apiErrors.push(`History sync expired/failed; fell back to full inbox scan.`);
      syncMode = 'full_fallback';
    }
  } else if (options.historyId && (options.forceFullSync || knownSet.size === 0)) {
    syncMode = 'full_fallback';
  }

  if (syncMode === 'initial' || syncMode === 'full_fallback') {
    // Request a slightly larger list so already-known messages don't hide newer/unsaved ones
    const listLimit = Math.min(100, Math.max(maxResults, knownSet.size > 0 ? maxResults * 2 : maxResults));
    let listResp = await gmailFetch<GmailListResponse>(
      `${GMAIL_API_BASE}/messages?maxResults=${listLimit}&labelIds=INBOX`,
      accessToken
    );

    // If INBOX is empty but the Gmail account actually contains messages (e.g. archived/categories),
    // fall back to non-spam, non-trash messages so the user isn't misled by an empty inbox query.
    if ((!listResp.messages || listResp.messages.length === 0) && (profile.messagesTotal || 0) > 0 && knownSet.size === 0) {
      listResp = await gmailFetch<GmailListResponse>(
        `${GMAIL_API_BASE}/messages?maxResults=${listLimit}&q=${encodeURIComponent('-in:spam -in:trash')}`,
        accessToken
      );
    }

    const ids = (listResp.messages || []).map((m) => m.id).filter(Boolean);
    rawIdCount = ids.length;
    const filtered = ids.filter((id) => !knownSet.has(id));
    skippedCount += ids.length - filtered.length;
    candidateIds = filtered.slice(0, maxResults);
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
          const parsed = parseGmailMessage(raw);
          if (!parsed || !parsed.gmailMessageId) {
            failedCount += 1;
            if (apiErrors.length < 5) apiErrors.push(`Message ${id} could not be parsed.`);
            return null;
          }
          return parsed;
        } catch (err) {
          if (err instanceof GmailAuthError) throw err;
          failedCount += 1;
          if (apiErrors.length < 5) {
            apiErrors.push(err instanceof Error ? err.message.slice(0, 180) : `Failed to fetch message ${id}.`);
          }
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

  if (failedCount > 0) {
    console.warn(
      `[gmail sync] mode=${syncMode} profileTotal=${profile.messagesTotal} candidates=${rawIdCount} fetched=${messages.length} skipped=${skippedCount} issues=${failedCount}`
    );
  } else {
    console.log(
      `[gmail sync] mode=${syncMode} profileTotal=${profile.messagesTotal} candidates=${rawIdCount} fetched=${messages.length} skipped=${skippedCount}`
    );
  }

  return {
    profile,
    messages,
    historyId: nextHistoryId,
    syncMode,
    candidateCount: rawIdCount,
    skippedCount,
    failedCount,
    apiErrors,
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
