import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAlertId,
  buildSubscriptionId,
  evaluateAlertPriority,
  formatPushNotificationPayload,
  isValidPushEndpointUrl,
  urlBase64ToUint8Array,
} from './pushNotifications';

test('buildAlertId produces deterministic Firestore-safe IDs scoped to user and message', () => {
  const id1 = buildAlertId('user-123', 'msg:abc/def');
  const id2 = buildAlertId('user-123', 'msg:abc/def');
  const idOther = buildAlertId('user-456', 'msg:abc/def');
  assert.equal(id1, id2);
  assert.notEqual(id1, idOther);
  assert.match(id1, /^[a-zA-Z0-9_-]+$/);
});

test('buildSubscriptionId produces unique deterministic IDs per endpoint', () => {
  const a = buildSubscriptionId('uid1', 'https://fcm.googleapis.com/fcm/send/aaa');
  const b = buildSubscriptionId('uid1', 'https://fcm.googleapis.com/fcm/send/bbb');
  assert.equal(a, buildSubscriptionId('uid1', 'https://fcm.googleapis.com/fcm/send/aaa'));
  assert.notEqual(a, b);
  assert.match(a, /^[a-zA-Z0-9_-]+$/);
});

test('evaluateAlertPriority blocks spam and promotions and respects per-priority toggles', () => {
  const basePrefs = { criticalAlerts: true, importantAlerts: true, normalAlerts: false };
  assert.equal(
    evaluateAlertPriority({ classification: 'SPAM', isSpam: true, importanceScore: 99 }, basePrefs).notify,
    false
  );
  assert.equal(
    evaluateAlertPriority({ classification: 'PROMOTIONS', isSpam: false, importanceScore: 80 }, basePrefs).notify,
    false
  );
  assert.deepEqual(
    evaluateAlertPriority({ classification: 'CRITICAL', isSpam: false, importanceScore: 90 }, basePrefs),
    { notify: true, priority: 'CRITICAL', reason: 'critical_match' }
  );
  assert.equal(
    evaluateAlertPriority({ classification: 'NORMAL', isSpam: false, importanceScore: 30 }, basePrefs).notify,
    false
  );
  assert.deepEqual(
    evaluateAlertPriority(
      { classification: 'NORMAL', isSpam: false, importanceScore: 30 },
      { ...basePrefs, normalAlerts: true }
    ),
    { notify: true, priority: 'NORMAL', reason: 'normal_match' }
  );
});

test('formatPushNotificationPayload includes sender, subject, priority, preview, and deep-link URL', () => {
  const payload = formatPushNotificationPayload(
    {
      emailId: 'uid1_msg42',
      gmailMessageId: 'msg42',
      sender: 'Security Team',
      senderEmail: 'security@example.com',
      subject: 'Action required: Login attempt',
      bodyPreview: 'New login from Chrome on Mac.',
      aiSummary: 'Verify a new login attempt on your account.',
      receivedAt: '2026-12-25T10:30:00.000Z',
    },
    'CRITICAL'
  );
  assert.match(payload.title, /^CRITICAL:/);
  assert.match(payload.body, /From: Security Team/);
  assert.match(payload.body, /Verify a new login attempt/);
  assert.equal(payload.url, '/?openEmail=uid1_msg42');
  assert.equal(payload.priority, 'CRITICAL');
});

test('isValidPushEndpointUrl accepts HTTPS push services and rejects insecure/internal URLs', () => {
  assert.equal(isValidPushEndpointUrl('https://fcm.googleapis.com/fcm/send/abc123'), true);
  assert.equal(isValidPushEndpointUrl('https://web.push.apple.com/QAbc123'), true);
  assert.equal(isValidPushEndpointUrl('http://fcm.googleapis.com/fcm/send/abc123'), false);
  assert.equal(isValidPushEndpointUrl('https://localhost/push'), false);
  assert.equal(isValidPushEndpointUrl('https://127.0.0.1/push'), false);
  assert.equal(isValidPushEndpointUrl('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isValidPushEndpointUrl('https://10.0.0.5/push'), false);
});

test('urlBase64ToUint8Array decodes URL-safe base64 keys cleanly', () => {
  const bytes = urlBase64ToUint8Array('AQID-_8');
  assert.deepEqual(Array.from(bytes), [1, 2, 3, 251, 255]);
});
