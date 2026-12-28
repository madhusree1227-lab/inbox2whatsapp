import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAlertId,
  buildSubscriptionId,
  detectBrowserPushCapabilities,
  evaluateAlertPriority,
  formatPushNotificationPayload,
  formatPushSubscriptionError,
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

test('detectBrowserPushCapabilities reports safe defaults in Node and detects iframe context', () => {
  const nodeCaps = detectBrowserPushCapabilities();
  assert.equal(nodeCaps.supported, false);
  assert.equal(nodeCaps.isInIframe, false);
  assert.equal(nodeCaps.permission, 'unsupported');

  const prevWindow = globalThis.window;
  const prevNavigator = globalThis.navigator;
  try {
    const fakeWin: Record<string, unknown> = {
      self: {},
      top: {},
      Notification: { permission: 'denied' },
      PushManager: function PushManager() {},
      matchMedia: () => ({ matches: false }),
    };
    Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true });
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Mozilla/5.0 Chrome/130.0', serviceWorker: {} },
      configurable: true,
    });
    const iframeCaps = detectBrowserPushCapabilities();
    assert.equal(iframeCaps.isInIframe, true);
    assert.equal(iframeCaps.permission, 'denied');
    assert.equal(iframeCaps.supported, true);

    fakeWin.top = fakeWin.self;
    fakeWin.Notification = { permission: 'granted' };
    const topCaps = detectBrowserPushCapabilities();
    assert.equal(topCaps.isInIframe, false);
    assert.equal(topCaps.permission, 'granted');
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
    if (prevNavigator === undefined) delete (globalThis as Record<string, unknown>).navigator;
    else Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
  }
});

test('formatPushSubscriptionError produces clear messages for timeouts, key conflicts, and Edge/Chrome push service errors', () => {
  const timeoutErr = new Error('Service worker activation timed out after 15s.');
  timeoutErr.name = 'TimeoutError';
  assert.match(formatPushSubscriptionError(timeoutErr, 'sw'), /Service worker activation took longer/);

  const keyErr = new Error('A subscription with a different applicationServerKey already exists.');
  keyErr.name = 'InvalidStateError';
  assert.match(formatPushSubscriptionError(keyErr, 'subscribe'), /outdated browser push subscription/);

  const abortErr = new Error('Registration failed - push service error');
  abortErr.name = 'AbortError';
  assert.match(formatPushSubscriptionError(abortErr, 'subscribe'), /Edge WNS \/ Chrome FCM/);
});

test('evaluateAlertPriority boosts VIP/priority keyword emails and suppresses muted rules', () => {
  const prefs = { criticalAlerts: true, importantAlerts: true, normalAlerts: false };
  const rules = {
    vipSenders: ['boss@company.com'],
    mutedDomains: ['promo.example.com'],
    priorityKeywords: ['urgent invoice'],
    muteKeywords: ['digest'],
  };

  assert.deepEqual(
    evaluateAlertPriority(
      {
        classification: 'NORMAL',
        isSpam: false,
        importanceScore: 25,
        senderEmail: 'boss@company.com',
        subject: 'Quick check-in',
      },
      prefs,
      60,
      rules
    ),
    { notify: true, priority: 'IMPORTANT', reason: 'vip_sender' }
  );

  assert.deepEqual(
    evaluateAlertPriority(
      {
        classification: 'CRITICAL',
        isSpam: false,
        importanceScore: 95,
        senderEmail: 'alerts@mail.promo.example.com',
        subject: 'Sale ending soon',
      },
      prefs,
      60,
      rules
    ),
    { notify: false, priority: null, reason: 'muted_domain' }
  );
});
