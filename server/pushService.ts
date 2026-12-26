import * as webpush from 'web-push';
import type { PushSubscription as WebPushSubscription } from 'web-push';
import { isValidPushEndpointUrl, type PushPayloadData } from '../src/utils/pushNotifications';

interface StoredServerSub {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  platform: string;
  updatedAt: number;
}

let vapidInitialized = false;
let vapidConfigured = false;
let cachedPublicKey = '';

const subscriptionsByUser = new Map<string, Map<string, StoredServerSub>>();
const sentDedupByUser = new Map<string, Set<string>>();

const MAX_USERS_IN_CACHE = 500;
const MAX_SUBS_PER_USER = 10;
const MAX_DEDUP_PER_USER = 500;

function stripWrappingQuotes(raw: string | undefined): string {
  return (raw || '').trim().replace(/^['"]+|['"]+$/g, '').trim();
}

export function normalizeVapidConfig(env: {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}): { publicKey: string; privateKey: string; subject: string } {
  const publicKey = stripWrappingQuotes(env.VAPID_PUBLIC_KEY);
  const privateKey = stripWrappingQuotes(env.VAPID_PRIVATE_KEY);
  let subject = stripWrappingQuotes(env.VAPID_SUBJECT) || 'mailto:alerts@inbox2whatsapp.app';
  if (subject && !subject.startsWith('mailto:') && !subject.startsWith('https://') && subject.includes('@')) {
    subject = `mailto:${subject}`;
  }
  return { publicKey, privateKey, subject };
}

function ensureVapid() {
  if (vapidInitialized) return;
  vapidInitialized = true;
  const { publicKey, privateKey, subject } = normalizeVapidConfig(process.env);

  if (!publicKey || !privateKey) {
    vapidConfigured = false;
    cachedPublicKey = '';
    return;
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    vapidConfigured = true;
    cachedPublicKey = publicKey;
  } catch (err) {
    vapidConfigured = false;
    cachedPublicKey = '';
    console.error('[push] Invalid VAPID key configuration:', err instanceof Error ? err.message : 'invalid keys');
  }
}

export function isPushConfigured(): boolean {
  ensureVapid();
  return vapidConfigured;
}

export function getPublicVapidConfig(): {
  configured: boolean;
  publicKey: string | null;
  message: string;
} {
  ensureVapid();
  if (!vapidConfigured) {
    return {
      configured: false,
      publicKey: null,
      message:
        'Web Push VAPID keys are not configured on the server yet. Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT in environment secrets.',
    };
  }
  return {
    configured: true,
    publicKey: cachedPublicKey,
    message: 'Web Push is ready.',
  };
}

export function validatePushSubscriptionInput(raw: unknown): StoredServerSub | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
    platform?: unknown;
  };
  if (typeof obj.endpoint !== 'string' || !isValidPushEndpointUrl(obj.endpoint)) return null;
  const p256dh = obj.keys?.p256dh;
  const auth = obj.keys?.auth;
  if (typeof p256dh !== 'string' || p256dh.length < 20 || p256dh.length > 256) return null;
  if (typeof auth !== 'string' || auth.length < 10 || auth.length > 128) return null;
  const platform = typeof obj.platform === 'string' ? obj.platform.slice(0, 64) : 'web';
  return {
    endpoint: obj.endpoint,
    keys: { p256dh, auth },
    platform,
    updatedAt: Date.now(),
  };
}

export function registerUserSubscription(userId: string, sub: StoredServerSub): void {
  if (subscriptionsByUser.size > MAX_USERS_IN_CACHE) {
    subscriptionsByUser.clear();
  }
  let userSubs = subscriptionsByUser.get(userId);
  if (!userSubs) {
    userSubs = new Map();
    subscriptionsByUser.set(userId, userSubs);
  }
  userSubs.set(sub.endpoint, sub);
  if (userSubs.size > MAX_SUBS_PER_USER) {
    const oldestKey = userSubs.keys().next().value;
    if (oldestKey) userSubs.delete(oldestKey);
  }
}

export function unregisterUserSubscription(userId: string, endpoint: string): boolean {
  const userSubs = subscriptionsByUser.get(userId);
  if (!userSubs) return false;
  return userSubs.delete(endpoint);
}

export function hasUserSubscription(userId: string): boolean {
  return (subscriptionsByUser.get(userId)?.size || 0) > 0;
}

export function syncUserSubscriptions(userId: string, subs: StoredServerSub[]): void {
  for (const sub of subs.slice(0, MAX_SUBS_PER_USER)) {
    registerUserSubscription(userId, sub);
  }
}

function checkAndMarkDelivered(userId: string, dedupKey: string): boolean {
  let set = sentDedupByUser.get(userId);
  if (!set) {
    if (sentDedupByUser.size > MAX_USERS_IN_CACHE) sentDedupByUser.clear();
    set = new Set();
    sentDedupByUser.set(userId, set);
  }
  if (set.has(dedupKey)) return false;
  set.add(dedupKey);
  if (set.size > MAX_DEDUP_PER_USER) {
    const first = set.values().next().value;
    if (first) set.delete(first);
  }
  return true;
}

export interface PushDispatchResult {
  ok: boolean;
  configured: boolean;
  duplicate: boolean;
  sentCount: number;
  failedCount: number;
  expiredEndpoints: string[];
  status: 'sent' | 'skipped' | 'failed' | 'unconfigured' | 'no_subscription';
  error?: string;
}

export async function sendWebPushToUser(
  userId: string,
  payload: PushPayloadData,
  options: {
    dedupKey?: string;
    subscriptions?: StoredServerSub[];
    isTest?: boolean;
  } = {}
): Promise<PushDispatchResult> {
  ensureVapid();
  if (!vapidConfigured) {
    return {
      ok: false,
      configured: false,
      duplicate: false,
      sentCount: 0,
      failedCount: 0,
      expiredEndpoints: [],
      status: 'unconfigured',
      error: 'Web Push VAPID keys are not configured on the server.',
    };
  }

  if (options.subscriptions?.length) {
    syncUserSubscriptions(userId, options.subscriptions);
  }

  const userSubs = subscriptionsByUser.get(userId);
  if (!userSubs || userSubs.size === 0) {
    return {
      ok: false,
      configured: true,
      duplicate: false,
      sentCount: 0,
      failedCount: 0,
      expiredEndpoints: [],
      status: 'no_subscription',
      error: 'No active push notification subscription found for this account.',
    };
  }

  // Deduplicate by Gmail message ID unless sending an explicit user-triggered test notification.
  if (!options.isTest && options.dedupKey && !checkAndMarkDelivered(userId, options.dedupKey)) {
    return {
      ok: true,
      configured: true,
      duplicate: true,
      sentCount: 0,
      failedCount: 0,
      expiredEndpoints: [],
      status: 'skipped',
    };
  }

  const jsonPayload = JSON.stringify(payload);
  const urgency = payload.priority === 'CRITICAL' ? 'high' : payload.priority === 'IMPORTANT' ? 'normal' : 'low';
  const ttl = payload.priority === 'CRITICAL' ? 60 * 60 * 12 : 60 * 60 * 4;

  let sentCount = 0;
  let failedCount = 0;
  const expiredEndpoints: string[] = [];

  await Promise.all(
    Array.from(userSubs.values()).map(async (sub) => {
      const target: WebPushSubscription = {
        endpoint: sub.endpoint,
        keys: sub.keys,
      };
      try {
        await webpush.sendNotification(target, jsonPayload, {
          TTL: ttl,
          urgency,
          topic: payload.tag.slice(0, 32),
        });
        sentCount += 1;
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          userSubs.delete(sub.endpoint);
          expiredEndpoints.push(sub.endpoint);
        } else {
          failedCount += 1;
          console.warn(
            `[push] delivery_failed status=${statusCode ?? 'network'} priority=${payload.priority}`
          );
        }
      }
    })
  );

  if (sentCount > 0) {
    return {
      ok: true,
      configured: true,
      duplicate: false,
      sentCount,
      failedCount,
      expiredEndpoints,
      status: 'sent',
    };
  }

  // If every attempt failed and it wasn't a test, allow a later retry by clearing the dedup key.
  if (!options.isTest && options.dedupKey) {
    sentDedupByUser.get(userId)?.delete(options.dedupKey);
  }

  return {
    ok: false,
    configured: true,
    duplicate: false,
    sentCount,
    failedCount,
    expiredEndpoints,
    status: expiredEndpoints.length > 0 && failedCount === 0 ? 'no_subscription' : 'failed',
    error:
      expiredEndpoints.length > 0 && failedCount === 0
        ? 'Your saved push subscription expired. Click Enable Notifications to subscribe again.'
        : 'Push delivery failed for the registered device(s).',
  };
}
