import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import {
  createMetaWhatsAppRouter,
  isLegacyWhatsAppFallbackEnabled,
  isMetaWhatsAppEnabled,
  type RawBodyRequest,
} from './metaWhatsAppRoutes';
import { TempDevStateStore } from './tempDevStateStore';
import { WhatsAppOtpVault } from './whatsappOtpVault';
import type { AuthenticatedRequest } from './auth';

function createTestServer(opts: {
  env: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  otpVault?: WhatsAppOtpVault;
  tempStore?: TempDevStateStore;
}) {
  const app = express();
  app.use(
    express.json({
      verify: (req: Request, _res: Response, buf: Buffer) => {
        if ((req.originalUrl || req.url).startsWith('/api/webhooks/meta-whatsapp')) {
          (req as RawBodyRequest).rawBody = Buffer.from(buf);
        }
      },
    })
  );

  const mockAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const auth = req.headers.authorization || '';
    if (auth === 'Bearer admin-token') {
      req.authUser = {
        uid: 'admin_uid',
        email: 'admin@company.test',
        emailVerified: true,
        isAdminClaim: true,
        legacyGoogleSubIds: [],
      };
      next();
      return;
    }
    if (auth === 'Bearer emp-token') {
      req.authUser = {
        uid: 'emp_1',
        email: 'emp1@company.test',
        emailVerified: true,
        isAdminClaim: false,
        legacyGoogleSubIds: [],
      };
      next();
      return;
    }
    if (auth === 'Bearer emp2-token') {
      req.authUser = {
        uid: 'emp_2',
        email: 'emp2@company.test',
        emailVerified: true,
        isAdminClaim: false,
        legacyGoogleSubIds: [],
      };
      next();
      return;
    }
    res.status(401).json({ error: 'Authentication required.' });
  };

  app.use(
    '/api',
    createMetaWhatsAppRouter({
      verifyAuth: mockAuth,
      rateLimiter: (_req, _res, next) => next(),
      otpVault: opts.otpVault || new WhatsAppOtpVault({ secret: 'unit_secret', randomCodeFn: () => '482910' }),
      tempStore: opts.tempStore || new TempDevStateStore(),
      env: () => opts.env,
      fetchFn: opts.fetchFn,
      sleepFn: async () => {},
      isOperatorAdmin: (req) => req.authUser?.isAdminClaim === true,
    })
  );

  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Invalid server address');
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

const BASE_ENV: NodeJS.ProcessEnv = {
  META_WHATSAPP_MODE: 'test',
  META_WHATSAPP_ACCESS_TOKEN: 'EAAG_SECRET_TOKEN_XYZ',
  META_WHATSAPP_PHONE_NUMBER_ID: '111222333444',
  META_WHATSAPP_BUSINESS_ACCOUNT_ID: '555666777888',
  META_WHATSAPP_APP_SECRET: 'meta_app_secret_abc',
  META_WHATSAPP_VERIFY_TOKEN: 'meta_verify_tok_def',
  META_WHATSAPP_OTP_TEMPLATE_NAME: 'otp_auth_tpl',
  META_WHATSAPP_ALERT_TEMPLATE_NAME: 'dept_alert_tpl',
  META_WHATSAPP_TEMPLATE_LANG: 'en_US',
};

test('Protected endpoints reject unauthenticated requests with 401', async (t) => {
  const srv = await createTestServer({ env: BASE_ENV });
  t.after(() => srv.close());

  const endpoints = [
    ['GET', '/api/company/co_1/whatsapp/config'],
    ['GET', '/api/company/co_1/whatsapp/dev-state'],
    ['POST', '/api/company/co_1/whatsapp/test-send'],
    ['POST', '/api/company/co_1/whatsapp/otp/request'],
    ['POST', '/api/company/co_1/whatsapp/otp/verify'],
    ['POST', '/api/company/co_1/whatsapp/send-alert'],
  ];

  for (const [method, url] of endpoints) {
    const res = await fetch(`${srv.baseUrl}${url}`, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify({}) : undefined,
    });
    assert.equal(res.status, 401, `${method} ${url} should return 401`);
  }
});

test('Employee cannot call admin-only endpoints or read other users temp logs', async (t) => {
  const srv = await createTestServer({ env: BASE_ENV });
  t.after(() => srv.close());

  const testSendRes = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/test-send`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipientPhone: '+919876543210' }),
  });
  assert.equal(testSendRes.status, 403);

  const sendAlertRes = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/send-alert`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      alertId: 'msg_1',
      departmentId: 'ops',
      departmentName: 'Ops',
      priority: 'CRITICAL',
      sender: 'a@b.com',
      subject: 'Down',
      summary: 'Check',
      recipients: [{ userId: 'emp_1', phone: '+919876543210', departmentId: 'ops', active: true, notifyWhatsApp: true }],
    }),
  });
  assert.equal(sendAlertRes.status, 403);

  const empState = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/dev-state`, {
    headers: { Authorization: 'Bearer emp-token' },
  }).then((r) => r.json());
  assert.equal(empState.persistenceMode, 'temporary_memory');
  assert.equal(empState.events, undefined);
  assert.equal(empState.webhookStatuses, undefined);

  const adminState = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/dev-state`, {
    headers: { Authorization: 'Bearer admin-token' },
  }).then((r) => r.json());
  assert.equal(Array.isArray(adminState.events), true);
  assert.equal(Array.isArray(adminState.webhookStatuses), true);
});

test('Webhook challenge GET and HMAC-SHA256 POST verification work accurately', async (t) => {
  const tempStore = new TempDevStateStore();
  tempStore.recordDispatch({
    companyId: 'co_1',
    alertId: 'msg_w1',
    departmentId: 'ops',
    userId: 'emp_1',
    phone: '+919876543210',
    providerMessageId: 'wamid.webhook_test',
    status: 'sent',
    deliveryMode: 'meta_utility_template',
    attempts: 1,
  });

  const srv = await createTestServer({ env: BASE_ENV, tempStore });
  t.after(() => srv.close());

  const badChallenge = await fetch(
    `${srv.baseUrl}/api/webhooks/meta-whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123`
  );
  assert.equal(badChallenge.status, 403);

  const okChallenge = await fetch(
    `${srv.baseUrl}/api/webhooks/meta-whatsapp?hub.mode=subscribe&hub.verify_token=meta_verify_tok_def&hub.challenge=98765`
  );
  assert.equal(okChallenge.status, 200);
  assert.equal(await okChallenge.text(), '98765');

  const bodyStr = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              statuses: [
                {
                  id: 'wamid.webhook_test',
                  status: 'read',
                  timestamp: '1700000200',
                  recipient_id: '919876543210',
                },
              ],
            },
          },
        ],
      },
    ],
  });

  const badSig = await fetch(`${srv.baseUrl}/api/webhooks/meta-whatsapp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) },
    body: bodyStr,
  });
  assert.equal(badSig.status, 401);

  const validSig = 'sha256=' + crypto.createHmac('sha256', 'meta_app_secret_abc').update(bodyStr, 'utf8').digest('hex');
  const okPost = await fetch(`${srv.baseUrl}/api/webhooks/meta-whatsapp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': validSig },
    body: bodyStr,
  });
  assert.equal(okPost.status, 200);
  const okJson = await okPost.json();
  assert.equal(okJson.received, 1);
  assert.equal(okJson.matched, 1);
  assert.equal(okJson.persistent, false);
});

test('Mock OTP never counts as verified for real alerts', async (t) => {
  const srv = await createTestServer({
    env: { META_WHATSAPP_MODE: 'test' }, // unconfigured -> test_mock
    otpVault: new WhatsAppOtpVault({ secret: 'unit_secret', randomCodeFn: () => '246810' }),
  });
  t.after(() => srv.close());

  const reqRes = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/request`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+919876543210' }),
  });
  assert.equal(reqRes.status, 200);
  const reqBody = await reqRes.json();
  assert.equal(reqBody.isMock, true);
  assert.equal(JSON.stringify(reqBody).includes('246810'), false); // NEVER leak OTP

  const verRes = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/verify`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: '246810', phone: '+919876543210', challengeId: reqBody.challengeId }),
  });
  assert.equal(verRes.status, 200);
  const verBody = await verRes.json();
  assert.equal(verBody.isMock, true);
  assert.equal(verBody.countsAsVerifiedForAlerts, false);

  const alertRes = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/send-alert`, {
    method: 'POST',
    headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      alertId: 'msg_mock_block',
      departmentId: 'ops',
      departmentName: 'Ops',
      priority: 'CRITICAL',
      sender: 'ops@co.com',
      subject: 'Outage',
      summary: 'Check server',
      recipients: [
        { userId: 'emp_1', phone: '+919876543210', departmentId: 'ops', active: true, notifyWhatsApp: true },
      ],
    }),
  });
  const alertBody = await alertRes.json();
  assert.equal(alertBody.sentCount, 0);
  assert.equal(alertBody.results[0].reason, 'MOCK_OTP_NOT_AUTHORIZED_FOR_ALERTS');
});

test('Real OTP verification enables single alert send and blocks duplicates/conflicts/mismatch', async (t) => {
  let metaCalls = 0;
  let now = 1_000_000;
  const otpVault = new WhatsAppOtpVault({
    secret: 'unit_secret',
    ttlMs: 60_000,
    maxAttempts: 2,
    clockFn: () => now,
    randomCodeFn: () => '135790',
  });
  const tempStore = new TempDevStateStore();

  const srv = await createTestServer({
    env: BASE_ENV,
    otpVault,
    tempStore,
    fetchFn: async () => {
      metaCalls += 1;
      return new Response(JSON.stringify({ messages: [{ id: `wamid.m${metaCalls}` }] }), { status: 200 });
    },
  });
  t.after(() => srv.close());

  // 1. emp_1 requests & verifies real OTP
  const req1 = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/request`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+919876543210' }),
  }).then((r) => r.json());
  assert.equal(req1.isMock, false);
  assert.equal(JSON.stringify(req1).includes('135790'), false);

  // Phone mismatch check
  const mismatch = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/verify`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: '135790', phone: '+919999999999' }),
  });
  assert.equal(mismatch.status, 400);

  // Valid verify
  const ver1 = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/verify`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: '135790', phone: '+919876543210' }),
  }).then((r) => r.json());
  assert.equal(ver1.ok, true);
  assert.equal(ver1.countsAsVerifiedForAlerts, true);

  // Manually verify emp_2 with same phone to test duplicate active-number blocking
  tempStore.setTemporaryVerification({
    companyId: 'co_1',
    userId: 'emp_2',
    normalizedPhone: '919876543210',
    deliveryMode: 'meta_auth_template',
  });

  // 2. First dispatch sends to emp_1, blocks duplicate emp_2, skips inactive emp_3 & dept mismatch emp_4
  const dispatch1 = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/send-alert`, {
    method: 'POST',
    headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      alertId: 'msg_live_1',
      departmentId: 'ops',
      departmentName: 'Operations',
      priority: 'CRITICAL',
      sender: 'monitor@company.test',
      subject: 'Database spike',
      summary: 'CPU at 95%',
      recipients: [
        { userId: 'emp_1', phone: '+919876543210', departmentId: 'ops', active: true, notifyWhatsApp: true },
        { userId: 'emp_2', phone: '+919876543210', departmentId: 'ops', active: true, notifyWhatsApp: true },
        { userId: 'emp_3', phone: '+919876543211', departmentId: 'ops', active: false, notifyWhatsApp: true },
        { userId: 'emp_4', phone: '+919876543212', departmentId: 'fin', active: true, notifyWhatsApp: true },
      ],
    }),
  }).then((r) => r.json());

  assert.equal(dispatch1.sentCount, 1);
  assert.equal(dispatch1.results.find((r: { userId: string }) => r.userId === 'emp_2').reason, 'DUPLICATE_PHONE_CONFLICT');
  assert.equal(dispatch1.results.find((r: { userId: string }) => r.userId === 'emp_3').reason, 'MEMBER_INACTIVE');
  assert.equal(dispatch1.results.find((r: { userId: string }) => r.userId === 'emp_4').reason, 'DEPARTMENT_MISMATCH');

  // 3. Re-dispatching same alert skips emp_1 (DUPLICATE_PREVENTED)
  const dispatch2 = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/send-alert`, {
    method: 'POST',
    headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      alertId: 'msg_live_1',
      departmentId: 'ops',
      departmentName: 'Operations',
      priority: 'CRITICAL',
      sender: 'monitor@company.test',
      subject: 'Database spike',
      summary: 'CPU at 95%',
      recipients: [
        { userId: 'emp_1', phone: '+919876543210', departmentId: 'ops', active: true, notifyWhatsApp: true },
      ],
    }),
  }).then((r) => r.json());
  assert.equal(dispatch2.sentCount, 0);
  assert.equal(dispatch2.results[0].reason, 'DUPLICATE_PREVENTED');
  assert.equal(metaCalls, 2); // 1 OTP + 1 alert only

  // 4. Test OTP expiry (410) & attempt limit (429) on emp_2
  await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/request`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp2-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+919876543299' }),
  });
  now += 61_000;
  const expiredRes = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/verify`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp2-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: '135790' }),
  });
  assert.equal(expiredRes.status, 410);

  await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/request`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp2-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+919876543299' }),
  });
  await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/verify`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp2-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: '000000' }),
  });
  const lockedRes = await fetch(`${srv.baseUrl}/api/company/co_1/whatsapp/otp/verify`, {
    method: 'POST',
    headers: { Authorization: 'Bearer emp2-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: '000000' }),
  });
  assert.equal(lockedRes.status, 429);
});

test('Meta Cloud API is disabled by default and defaults provider to whatsapp_web_js', () => {
  assert.equal(isMetaWhatsAppEnabled({}), false);
  assert.equal(isMetaWhatsAppEnabled({ META_WHATSAPP_ENABLED: 'false' }), false);
  assert.equal(isMetaWhatsAppEnabled({ META_WHATSAPP_ACCESS_TOKEN: 'EAAG_123' }), false);
  assert.equal(isMetaWhatsAppEnabled({ META_WHATSAPP_ENABLED: 'true' }), true);

  assert.equal(isLegacyWhatsAppFallbackEnabled({}), true);
  assert.equal(isLegacyWhatsAppFallbackEnabled({ WHATSAPP_PROVIDER: 'whatsapp_web_js' }), true);
  assert.equal(isLegacyWhatsAppFallbackEnabled({ WHATSAPP_PROVIDER: 'legacy_wwebjs' }), true);
  assert.equal(isLegacyWhatsAppFallbackEnabled({ WHATSAPP_PROVIDER: 'meta_cloud' }), false);
});
