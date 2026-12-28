import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNotificationId,
  canRetryNotification,
  evaluateNotificationEligibility,
  formatWhatsAppAlertMessage,
  isPermanentWhatsAppError,
  isWithinQuietHours,
} from './notificationFormatter';
import { DEFAULT_USER_SETTINGS } from '../types/app';

test('buildNotificationId produces deterministic Firestore-safe IDs', () => {
  const id = buildNotificationId('user/123', 'msg:abc.456');
  assert.match(id, /^[a-zA-Z0-9_-]+$/);
  assert.equal(id, buildNotificationId('user/123', 'msg:abc.456'));
});

test('isWithinQuietHours handles overnight windows accurately', () => {
  const late = new Date('2026-06-01T23:30:00');
  const early = new Date('2026-06-02T06:15:00');
  const noon = new Date('2026-06-02T12:00:00');
  assert.equal(isWithinQuietHours(late, true, '22:00', '07:00'), true);
  assert.equal(isWithinQuietHours(early, true, '22:00', '07:00'), true);
  assert.equal(isWithinQuietHours(noon, true, '22:00', '07:00'), false);
  assert.equal(isWithinQuietHours(late, false, '22:00', '07:00'), false);
});

test('evaluateNotificationEligibility strictly blocks spam, promotions, and normal emails', () => {
  const prefs = DEFAULT_USER_SETTINGS('u1').notificationPreferences;
  assert.equal(
    evaluateNotificationEligibility({ classification: 'SPAM', isSpam: true, importanceScore: 99 }, prefs, 60).eligible,
    false
  );
  assert.equal(
    evaluateNotificationEligibility({ classification: 'PROMOTIONS', isSpam: false, importanceScore: 80 }, prefs, 60).eligible,
    false
  );
  assert.equal(
    evaluateNotificationEligibility({ classification: 'NORMAL', isSpam: false, importanceScore: 70 }, prefs, 60).eligible,
    false
  );
});

test('evaluateNotificationEligibility allows critical emails even during quiet hours and enforces threshold for important', () => {
  const prefs = {
    ...DEFAULT_USER_SETTINGS('u1').notificationPreferences,
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '07:00',
  };
  const night = new Date('2026-06-01T23:00:00');

  assert.equal(
    evaluateNotificationEligibility({ classification: 'CRITICAL', isSpam: false, importanceScore: 40 }, prefs, 70, night).eligible,
    true
  );
  assert.equal(
    evaluateNotificationEligibility({ classification: 'IMPORTANT', isSpam: false, importanceScore: 85 }, prefs, 70, night).eligible,
    false
  );

  const day = new Date('2026-06-02T11:00:00');
  assert.equal(
    evaluateNotificationEligibility({ classification: 'IMPORTANT', isSpam: false, importanceScore: 55 }, prefs, 70, day).eligible,
    false
  );
  assert.equal(
    evaluateNotificationEligibility({ classification: 'IMPORTANT', isSpam: false, importanceScore: 85 }, prefs, 70, day).eligible,
    true
  );
});

test('formatWhatsAppAlertMessage includes required sections without dumping full body', () => {
  const text = formatWhatsAppAlertMessage({
    sender: 'Acme Recruiting',
    senderEmail: 'hr@acme.com',
    subject: 'Final Interview Invitation',
    aiSummary: 'Final technical interview scheduled for Friday at 2 PM.',
    reason: 'Direct interview invitation requiring confirmation.',
    receivedAt: '2026-06-02T10:30:00.000Z',
    classification: 'CRITICAL',
    deadline: 'Thursday 5:00 PM',
  });
  assert.equal(text.includes('inBox2Whatsapp – IMPORTANT EMAIL ALERT'), true);
  assert.equal(text.includes('Priority: CRITICAL'), true);
  assert.equal(text.includes('From: Acme Recruiting'), true);
  assert.equal(text.includes('Email: hr@acme.com'), true);
  assert.equal(text.includes('Open Gmail to read the complete email.'), true);
});

test('retry guard blocks permanent failures and max attempts', () => {
  assert.equal(isPermanentWhatsAppError('Number is not registered on WhatsApp'), true);
  assert.equal(isPermanentWhatsAppError('Network timeout connecting to service'), false);
  assert.equal(canRetryNotification('failed', true, 1, 3), false);
  assert.equal(canRetryNotification('sent', false, 1, 3), false);
  assert.equal(canRetryNotification('unknown', false, 1, 3), false);
  assert.equal(canRetryNotification('failed', false, 3, 3), false);
  assert.equal(canRetryNotification('failed', false, 1, 3), true);
});

test('evaluateNotificationEligibility applies VIP sender boost and muted domain/keyword overrides', () => {
  const prefs = DEFAULT_USER_SETTINGS('u1').notificationPreferences;
  const rules = {
    vipSenders: ['ceo@acme.com'],
    mutedDomains: ['newsletter.example.com'],
    priorityKeywords: ['wire transfer'],
    muteKeywords: ['weekly digest'],
  };

  // Normal email from VIP sender gets boosted to IMPORTANT WhatsApp alert
  const vipRes = evaluateNotificationEligibility(
    {
      classification: 'NORMAL',
      isSpam: false,
      importanceScore: 30,
      senderEmail: 'ceo@acme.com',
      subject: 'Checking in',
    },
    prefs,
    70,
    new Date('2026-06-02T11:00:00'),
    rules
  );
  assert.equal(vipRes.eligible, true);
  assert.equal(vipRes.priority, 'IMPORTANT');

  // Important email from muted domain is suppressed
  const mutedRes = evaluateNotificationEligibility(
    {
      classification: 'IMPORTANT',
      isSpam: false,
      importanceScore: 90,
      senderEmail: 'digest@newsletter.example.com',
      subject: 'Weekly update',
    },
    prefs,
    70,
    new Date('2026-06-02T11:00:00'),
    rules
  );
  assert.equal(mutedRes.eligible, false);
  assert.match(mutedRes.reason, /newsletter\.example\.com/);
});
