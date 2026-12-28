import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  checkWabaTemplateSupport,
  getMetaWhatsAppConfigSummary,
  loadMetaWhatsAppConfig,
  parseMetaWebhookStatuses,
  sanitizeMetaErrorText,
  sendAuthenticationOtpTemplate,
  sendDepartmentAlertTemplate,
  sendHelloWorldTestMessage,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
} from './metaWhatsAppClient';

const TEST_ENV: NodeJS.ProcessEnv = {
  META_WHATSAPP_MODE: 'test',
  META_WHATSAPP_ACCESS_TOKEN: 'EAAG_TEST_SECRET_TOKEN_123456',
  META_WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
  META_WHATSAPP_BUSINESS_ACCOUNT_ID: '987654321098765',
  META_WHATSAPP_APP_SECRET: 'super_secret_app_key_xyz',
  META_WHATSAPP_VERIFY_TOKEN: 'verify_me_123456',
  META_WHATSAPP_OTP_TEMPLATE_NAME: 'auth_otp_template',
  META_WHATSAPP_ALERT_TEMPLATE_NAME: 'dept_alert_template',
  META_WHATSAPP_TEMPLATE_LANG: 'en_US',
  META_WHATSAPP_TEST_ALLOWED_RECIPIENTS: '+919876543210',
};

test('getMetaWhatsAppConfigSummary never exposes secrets or full IDs', () => {
  const summary = getMetaWhatsAppConfigSummary(TEST_ENV);
  const serialized = JSON.stringify(summary);
  assert.equal(summary.configured, true);
  assert.equal(summary.webhookConfigured, true);
  assert.equal(summary.phoneNumberIdMasked, '••••2345');
  assert.equal(summary.testAllowlistCount, 1);
  assert.equal(serialized.includes('EAAG_TEST_SECRET_TOKEN_123456'), false);
  assert.equal(serialized.includes('super_secret_app_key_xyz'), false);
  assert.equal(serialized.includes('verify_me_123456'), false);
});

test('loadMetaWhatsAppConfig strictly disables test text and mock OTP in production', () => {
  const prod = loadMetaWhatsAppConfig({
    ...TEST_ENV,
    META_WHATSAPP_MODE: 'production',
    META_WHATSAPP_ALLOW_TEST_TEXT: 'true',
    META_WHATSAPP_OTP_MOCK_FALLBACK: 'true',
  });
  assert.equal(prod.allowTestText, false);
  assert.equal(prod.otpMockFallbackEnabled, false);
});

test('sendHelloWorldTestMessage enforces test recipient allowlist', async () => {
  let called = false;
  const res = await sendHelloWorldTestMessage('+919999988888', {
    env: TEST_ENV,
    fetchFn: async () => {
      called = true;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'blocked_allowlist');
  assert.equal(called, false);
});

test('sendDepartmentAlertTemplate retries transient 503 then succeeds with wamid', async () => {
  let calls = 0;
  const res = await sendDepartmentAlertTemplate(
    {
      toPhone: '+919876543210',
      departmentName: 'Finance',
      priority: 'CRITICAL',
      sender: 'billing@vendor.com',
      subject: 'Invoice overdue',
      summary: 'Please review invoice #42.',
      alertId: 'msg_1',
    },
    {
      env: TEST_ENV,
      maxRetries: 2,
      baseDelayMs: 10,
      sleepFn: async () => {},
      fetchFn: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ error: { code: 2, message: 'Temporary error' } }), { status: 503 });
        }
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.HBgMOTE5ODc2NTQzMjEw' }] }), { status: 200 });
      },
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.status, 'sent');
  assert.equal(res.attempts, 2);
  assert.equal(res.providerMessageId, 'wamid.HBgMOTE5ODc2NTQzMjEw');
  assert.equal(res.maskedRecipient, '+91••••3210');
});

test('sendDepartmentAlertTemplate does not retry permanent 400 template errors', async () => {
  let calls = 0;
  const res = await sendDepartmentAlertTemplate(
    {
      toPhone: '+919876543210',
      departmentName: 'Ops',
      priority: 'IMPORTANT',
      sender: 'ops@co.com',
      subject: 'Check',
      summary: 'Summary',
      alertId: 'msg_2',
    },
    {
      env: TEST_ENV,
      maxRetries: 2,
      sleepFn: async () => {},
      fetchFn: async () => {
        calls += 1;
        return new Response(
          JSON.stringify({ error: { code: 132001, message: 'Template does not exist' } }),
          { status: 400 }
        );
      },
    }
  );
  assert.equal(res.ok, false);
  assert.equal(res.attempts, 1);
  assert.equal(res.errorCode, '132001');
});

test('sendAuthenticationOtpTemplate falls back to explicitly labeled mock mode when unconfigured in test mode', async () => {
  const res = await sendAuthenticationOtpTemplate(
    { toPhone: '+919876543210', otpCode: '654321', ttlMinutes: 10 },
    { env: { META_WHATSAPP_MODE: 'test' } }
  );
  assert.equal(res.ok, true);
  assert.equal(res.status, 'mock_sent');
  assert.equal(res.deliveryMode, 'test_mock');
  assert.equal(res.isMock, true);
  assert.match(res.error || '', /MOCK TEST MODE/);
});

test('sendAuthenticationOtpTemplate fails closed in production when auth template missing', async () => {
  const res = await sendAuthenticationOtpTemplate(
    { toPhone: '+919876543210', otpCode: '654321', ttlMinutes: 10 },
    {
      env: {
        ...TEST_ENV,
        META_WHATSAPP_MODE: 'production',
        META_WHATSAPP_OTP_TEMPLATE_NAME: '',
      },
    }
  );
  assert.equal(res.ok, false);
  assert.equal(res.status, 'template_unavailable');
  assert.equal(res.isMock, false);
});

test('checkWabaTemplateSupport validates APPROVED status and expected category', async () => {
  const approved = await checkWabaTemplateSupport('auth_otp_template', 'AUTHENTICATION', {
    env: TEST_ENV,
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          data: [{ name: 'auth_otp_template', status: 'APPROVED', category: 'AUTHENTICATION', language: 'en_US' }],
        }),
        { status: 200 }
      ),
  });
  assert.equal(approved.supported, true);
  assert.equal(approved.checkedLive, true);

  const wrongCat = await checkWabaTemplateSupport('auth_otp_template', 'AUTHENTICATION', {
    env: TEST_ENV,
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          data: [{ name: 'auth_otp_template', status: 'APPROVED', category: 'MARKETING', language: 'en_US' }],
        }),
        { status: 200 }
      ),
  });
  assert.equal(wrongCat.supported, false);

  const unconfigured = await checkWabaTemplateSupport('auth_otp_template', 'AUTHENTICATION', { env: {} });
  assert.equal(unconfigured.supported, false);
  assert.equal(unconfigured.checkedLive, false);
});

test('verifyMetaWebhookChallenge validates mode and token safely', () => {
  const ok = verifyMetaWebhookChallenge(
    { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify_me_123456', 'hub.challenge': 'abc123' },
    'verify_me_123456'
  );
  assert.deepEqual(ok, { ok: true, challenge: 'abc123' });

  const bad = verifyMetaWebhookChallenge(
    { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong_token', 'hub.challenge': 'abc123' },
    'verify_me_123456'
  );
  assert.equal(bad.ok, false);
});

test('verifyMetaWebhookSignature validates exact HMAC-SHA256 raw body', () => {
  const rawBody = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [] }), 'utf8');
  const sig = 'sha256=' + crypto.createHmac('sha256', 'secret123').update(rawBody).digest('hex');

  assert.equal(verifyMetaWebhookSignature(rawBody, sig, 'secret123'), true);
  assert.equal(verifyMetaWebhookSignature(rawBody, sig, 'wrong_secret'), false);
  assert.equal(verifyMetaWebhookSignature(Buffer.from('{}'), sig, 'secret123'), false);
  assert.equal(verifyMetaWebhookSignature(rawBody, 'sha256=invalid', 'secret123'), false);
});

test('parseMetaWebhookStatuses extracts status updates with masked recipients', () => {
  const events = parseMetaWebhookStatuses({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              statuses: [
                {
                  id: 'wamid.123',
                  status: 'delivered',
                  timestamp: '1700000000',
                  recipient_id: '919876543210',
                },
                {
                  id: 'wamid.456',
                  status: 'failed',
                  timestamp: '1700000100',
                  recipient_id: '919876543211',
                  errors: [{ code: 131047, title: 'Re-engagement message' }],
                },
              ],
            },
          },
        ],
      },
    ],
  });

  assert.equal(events.length, 2);
  assert.equal(events[0].providerMessageId, 'wamid.123');
  assert.equal(events[0].status, 'delivered');
  assert.equal(events[0].recipientMasked, '+91••••3210');
  assert.equal(events[1].errorCode, '131047');
  assert.equal(events[1].errorTitle, 'Re-engagement message');
});

test('sanitizeMetaErrorText redacts bearer tokens, secrets, and 6-digit OTPs', () => {
  const out = sanitizeMetaErrorText(
    'Failed with Bearer EAAG1234567890 secret_val otp=482910',
    ['secret_val']
  );
  assert.equal(out.includes('EAAG1234567890'), false);
  assert.equal(out.includes('secret_val'), false);
  assert.equal(out.includes('482910'), false);
});
