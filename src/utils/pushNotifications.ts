import type {
  AlertPriority,
  AlertRulesPreferences,
  EmailRecord,
  NotificationPreferences,
} from '../types/app';
import { evaluateAlertRules } from './alertRules';
import { sanitizeFirestoreId, truncateText } from './emailParser';

export interface PushPayloadData {
  title: string;
  body: string;
  priority: AlertPriority;
  sender: string;
  subject: string;
  preview: string;
  receivedAt: string;
  emailId: string;
  gmailMessageId: string;
  tag: string;
  url: string;
}

export interface AlertEvaluationResult {
  notify: boolean;
  priority: AlertPriority | null;
  reason: string;
}

/** Deterministic Firestore-safe ID scoped to user + Gmail message ID to prevent duplicates. */
export function buildAlertId(userId: string, gmailMessageId: string): string {
  return `${sanitizeFirestoreId(userId)}_${sanitizeFirestoreId(gmailMessageId)}`.slice(0, 128);
}

/** Deterministic FNV-1a hex hash for creating Firestore-safe subscription doc IDs in browser and Node. */
export function hashStringShort(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildSubscriptionId(userId: string, endpoint: string): string {
  return `${sanitizeFirestoreId(userId)}_${hashStringShort(endpoint)}`.slice(0, 128);
}

/**
 * Evaluates whether an email should trigger an in-app / Web Push alert and sound.
 * Spam NEVER generates alerts or sounds; muted domains/keywords suppress alerts; VIP/priority rules boost.
 */
export function evaluateAlertPriority(
  email: Pick<EmailRecord, 'classification' | 'isSpam' | 'importanceScore'> &
    Partial<Pick<EmailRecord, 'sender' | 'senderEmail' | 'subject' | 'bodyPreview' | 'aiSummary'>>,
  prefs: Pick<NotificationPreferences, 'criticalAlerts' | 'importantAlerts' | 'normalAlerts'>,
  importanceThreshold = 60,
  alertRules?: Partial<AlertRulesPreferences> | null
): AlertEvaluationResult {
  const ruleEval = evaluateAlertRules(email, alertRules);
  if (ruleEval.outcome === 'spam_blocked' || email.isSpam || email.classification === 'SPAM') {
    return { notify: false, priority: null, reason: 'spam_blocked' };
  }
  if (ruleEval.outcome === 'muted') {
    return { notify: false, priority: null, reason: ruleEval.matchedRuleType || 'rule_muted' };
  }
  if (email.classification === 'CRITICAL') {
    return prefs.criticalAlerts
      ? { notify: true, priority: 'CRITICAL', reason: 'critical_match' }
      : { notify: false, priority: null, reason: 'critical_disabled' };
  }
  if (ruleEval.outcome === 'boosted') {
    return prefs.importantAlerts || prefs.criticalAlerts
      ? { notify: true, priority: 'IMPORTANT', reason: ruleEval.matchedRuleType || 'rule_boosted' }
      : { notify: false, priority: null, reason: 'important_disabled' };
  }
  if (email.classification === 'PROMOTIONS') {
    return { notify: false, priority: null, reason: 'promotions_blocked' };
  }
  if (email.classification === 'IMPORTANT') {
    if (!prefs.importantAlerts) {
      return { notify: false, priority: null, reason: 'important_disabled' };
    }
    if (email.importanceScore < Math.max(0, importanceThreshold - 15)) {
      return { notify: false, priority: null, reason: 'below_threshold' };
    }
    return { notify: true, priority: 'IMPORTANT', reason: 'important_match' };
  }
  if (email.classification === 'NORMAL') {
    return prefs.normalAlerts
      ? { notify: true, priority: 'NORMAL', reason: 'normal_match' }
      : { notify: false, priority: null, reason: 'normal_disabled' };
  }
  return { notify: false, priority: null, reason: 'unmatched' };
}

export function formatAlertTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Just now';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatPushNotificationPayload(
  email: Pick<
    EmailRecord,
    'emailId' | 'gmailMessageId' | 'sender' | 'senderEmail' | 'subject' | 'bodyPreview' | 'aiSummary' | 'receivedAt'
  >,
  priority: AlertPriority
): PushPayloadData {
  const sender = truncateText(email.sender || email.senderEmail || 'Unknown sender', 80);
  const subject = truncateText(email.subject || '(No subject)', 120);
  const preview = truncateText(email.aiSummary || email.bodyPreview || '', 160);
  const timeLabel = formatAlertTime(email.receivedAt);
  const prefix = priority === 'CRITICAL' ? 'CRITICAL' : priority === 'IMPORTANT' ? 'Important' : 'New Email';
  const title = `${prefix}: ${subject}`;
  const body = [`From: ${sender}`, preview, timeLabel].filter(Boolean).join('\n');

  return {
    title: truncateText(title, 140),
    body: truncateText(body, 280),
    priority,
    sender,
    subject,
    preview,
    receivedAt: email.receivedAt || new Date().toISOString(),
    emailId: email.emailId,
    gmailMessageId: email.gmailMessageId,
    tag: `inbox2wa-${sanitizeFirestoreId(email.gmailMessageId).slice(0, 64)}`,
    url: `/?openEmail=${encodeURIComponent(email.emailId)}`,
  };
}

/** Strict URL validation for Web Push endpoints (HTTPS only, blocks loopback/private/IP hosts). */
export function isValidPushEndpointUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.length < 12 || rawUrl.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.')) return false;
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '169.254.169.254' ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
  ) {
    return false;
  }
  return true;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export interface BrowserPushCapabilities {
  supported: boolean;
  isIOS: boolean;
  isStandalone: boolean;
  isInIframe: boolean;
  requiresIOSInstall: boolean;
  permission: NotificationPermission | 'unsupported';
}

export function detectBrowserPushCapabilities(): BrowserPushCapabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      supported: false,
      isIOS: false,
      isStandalone: false,
      isInIframe: false,
      requiresIOSInstall: false,
      permission: 'unsupported',
    };
  }
  const ua = navigator.userAgent.toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  let isInIframe = false;
  try {
    isInIframe = window.self !== window.top;
  } catch {
    isInIframe = true;
  }
  const hasApis =
    'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  const requiresIOSInstall = isIOS && !isStandalone;
  const permission: NotificationPermission | 'unsupported' =
    'Notification' in window ? window.Notification.permission : 'unsupported';

  return {
    supported: hasApis && !requiresIOSInstall,
    isIOS,
    isStandalone,
    isInIframe,
    requiresIOSInstall,
    permission,
  };
}

export function formatPushSubscriptionError(err: unknown, context: 'sw' | 'subscribe' | 'api'): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const name = err instanceof Error ? err.name : '';
  const lower = raw.toLowerCase();

  if (lower.includes('timed out') || name === 'TimeoutError') {
    return context === 'sw'
      ? 'Service worker activation took longer than expected. Reload the page and click Enable Notifications again.'
      : 'Browser push service registration timed out. Check your internet connection or Edge/Chrome push settings and try again.';
  }
  if (name === 'NotAllowedError' || lower.includes('permission denied')) {
    return 'Notification permission is blocked by your browser. Allow notifications in site settings and try again.';
  }
  if (name === 'InvalidStateError' || lower.includes('applicationserverkey') || lower.includes('different application server key')) {
    return 'An outdated browser push subscription conflicted with the server key. Click Enable Notifications again to refresh it.';
  }
  if (name === 'AbortError' || lower.includes('push service error') || lower.includes('registration failed')) {
    return 'The browser push service (Edge WNS / Chrome FCM) could not register this device. Check that push messaging is enabled in browser privacy settings and you are not in InPrivate/Incognito mode.';
  }
  if (context === 'sw') {
    return raw ? `Service worker initialization failed: ${raw}` : 'Service worker could not be registered for push notifications.';
  }
  return raw || 'Could not initialize browser push notifications.';
}
