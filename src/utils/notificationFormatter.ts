import type {
  AlertRulesPreferences,
  EmailClassification,
  EmailRecord,
  NotificationPreferences,
} from '../types/app';
import { evaluateAlertRules } from './alertRules';
import { sanitizeFirestoreId, truncateText } from './emailParser';

export interface NotificationEligibility {
  eligible: boolean;
  priority: 'CRITICAL' | 'IMPORTANT' | null;
  reason: string;
}

export function buildNotificationId(userId: string, gmailMessageId: string): string {
  const u = sanitizeFirestoreId(userId).slice(0, 48);
  const m = sanitizeFirestoreId(gmailMessageId).slice(0, 72);
  return `${u}_${m}`;
}

export function buildEmailDocId(userId: string, gmailMessageId: string): string {
  const u = sanitizeFirestoreId(userId).slice(0, 48);
  const m = sanitizeFirestoreId(gmailMessageId).slice(0, 72);
  return `${u}_${m}`;
}

function parseTimeToMinutes(hhmm: string): number | null {
  const match = (hhmm || '').match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

export function isWithinQuietHours(
  date: Date,
  enabled: boolean,
  startHHMM: string,
  endHHMM: string
): boolean {
  if (!enabled) return false;
  const start = parseTimeToMinutes(startHHMM);
  const end = parseTimeToMinutes(endHHMM);
  if (start === null || end === null || start === end) return false;

  const current = date.getHours() * 60 + date.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight quiet hours (e.g., 22:00 to 07:00)
  return current >= start || current < end;
}

export function evaluateNotificationEligibility(
  email: Pick<EmailRecord, 'classification' | 'isSpam' | 'importanceScore'> &
    Partial<Pick<EmailRecord, 'sender' | 'senderEmail' | 'subject' | 'bodyPreview' | 'aiSummary'>>,
  prefs: NotificationPreferences,
  importanceThreshold: number,
  now: Date = new Date(),
  alertRules?: Partial<AlertRulesPreferences> | null
): NotificationEligibility {
  const ruleEval = evaluateAlertRules(email, alertRules);

  if (ruleEval.outcome === 'spam_blocked' || email.isSpam || email.classification === 'SPAM') {
    return {
      eligible: false,
      priority: null,
      reason: 'Spam emails never trigger WhatsApp notifications.',
    };
  }

  if (ruleEval.outcome === 'muted') {
    return {
      eligible: false,
      priority: null,
      reason: ruleEval.reason,
    };
  }

  if (!prefs.autoSend) {
    return {
      eligible: false,
      priority: null,
      reason: 'Automatic WhatsApp notifications are disabled in settings.',
    };
  }

  if (email.classification === 'CRITICAL') {
    if (!prefs.criticalAlerts) {
      return {
        eligible: false,
        priority: null,
        reason: 'Critical email alerts are disabled in settings.',
      };
    }
    return {
      eligible: true,
      priority: 'CRITICAL',
      reason: 'Critical alert bypasses quiet hours and score threshold.',
    };
  }

  if (ruleEval.outcome === 'boosted') {
    if (!prefs.importantAlerts && !prefs.criticalAlerts) {
      return {
        eligible: false,
        priority: null,
        reason: 'Important email alerts are disabled in settings.',
      };
    }
    if (isWithinQuietHours(now, prefs.quietHoursEnabled, prefs.quietHoursStart, prefs.quietHoursEnd)) {
      return {
        eligible: false,
        priority: null,
        reason: `Held due to quiet hours (${prefs.quietHoursStart}–${prefs.quietHoursEnd}).`,
      };
    }
    return {
      eligible: true,
      priority: 'IMPORTANT',
      reason: ruleEval.reason,
    };
  }

  if (email.classification === 'PROMOTIONS') {
    return {
      eligible: false,
      priority: null,
      reason: 'Promotional emails are muted from WhatsApp alerts.',
    };
  }

  if (email.classification === 'NORMAL') {
    return {
      eligible: false,
      priority: null,
      reason: 'Normal priority emails do not trigger WhatsApp alerts.',
    };
  }

  if (email.classification === 'IMPORTANT') {
    if (!prefs.importantAlerts) {
      return {
        eligible: false,
        priority: null,
        reason: 'Important email alerts are disabled in settings.',
      };
    }
    if (email.importanceScore < importanceThreshold) {
      return {
        eligible: false,
        priority: null,
        reason: `Importance score (${email.importanceScore}) is below your threshold (${importanceThreshold}).`,
      };
    }
    if (isWithinQuietHours(now, prefs.quietHoursEnabled, prefs.quietHoursStart, prefs.quietHoursEnd)) {
      return {
        eligible: false,
        priority: null,
        reason: `Held due to quiet hours (${prefs.quietHoursStart}–${prefs.quietHoursEnd}).`,
      };
    }
    return {
      eligible: true,
      priority: 'IMPORTANT',
      reason: 'Meets important alert threshold and preferences.',
    };
  }

  return {
    eligible: false,
    priority: null,
    reason: 'Classification is not eligible for WhatsApp alerts.',
  };
}

export function formatWhatsAppAlertMessage(
  email: Pick<
    EmailRecord,
    'sender' | 'senderEmail' | 'subject' | 'aiSummary' | 'reason' | 'receivedAt' | 'classification' | 'deadline'
  >
): string {
  const priorityLabel = email.classification === 'CRITICAL' ? 'CRITICAL' : 'HIGH';
  const receivedDate = new Date(email.receivedAt);
  const formattedTime = Number.isNaN(receivedDate.getTime())
    ? email.receivedAt
    : receivedDate.toLocaleString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });

  const lines = [
    `inBox2Whatsapp – IMPORTANT EMAIL ALERT`,
    ``,
    `Priority: ${priorityLabel}`,
    ``,
    `From: ${truncateText(email.sender || 'Unknown', 120)}`,
    `Email: ${truncateText(email.senderEmail || 'Unknown', 160)}`,
    ``,
    `Subject:`,
    truncateText(email.subject || '(No subject)', 200),
    ``,
    `AI Summary:`,
    truncateText(email.aiSummary || 'Open Gmail to view this message.', 420),
    ``,
    `Why Important:`,
    truncateText(email.reason || 'Identified as high-priority by AI.', 280),
  ];

  if (email.deadline && email.deadline.trim()) {
    lines.push(``, `Deadline:`, truncateText(email.deadline, 120));
  }

  lines.push(
    ``,
    `Received:`,
    formattedTime,
    ``,
    `Action:`,
    `Open Gmail to read the complete email.`
  );

  return truncateText(lines.join('\n'), 3900);
}

export function isPermanentWhatsAppError(errorMessage: string): boolean {
  const lower = (errorMessage || '').toLowerCase();
  const permanentPatterns = [
    'invalid phone',
    'not registered on whatsapp',
    'number does not exist',
    'no recipient',
    'blocked',
    'unauthorized',
    '400',
    '401',
    '403',
    'service_unconfigured',
  ];
  return permanentPatterns.some((pattern) => lower.includes(pattern));
}

export function canRetryNotification(
  status: string,
  permanentFailure: boolean,
  attempts: number,
  maxAttempts: number = 3
): boolean {
  if (status === 'sent' || status === 'sending' || status === 'unknown') return false;
  if (permanentFailure) return false;
  return attempts < maxAttempts;
}

export function normalizeClassification(raw: string): EmailClassification {
  const upper = (raw || '').toUpperCase().trim();
  if (
    upper === 'CRITICAL' ||
    upper === 'IMPORTANT' ||
    upper === 'NORMAL' ||
    upper === 'PROMOTIONS' ||
    upper === 'SPAM'
  ) {
    return upper;
  }
  return 'NORMAL';
}
