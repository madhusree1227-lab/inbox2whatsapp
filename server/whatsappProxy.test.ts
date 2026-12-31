import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  connectWhatsApp,
  describeNonJsonResponse,
  extractWorkerErrorDetail,
  formatWorkerNetworkError,
  getWhatsAppAdminDiagnostics,
  getWhatsAppConfig,
  getWhatsAppQr,
  getWhatsAppStatus,
  getWorkerRequestTimeoutMs,
  normalizeWorkerUrl,
  requestWhatsAppPairingCode,
  sendWhatsAppMessage,
} from './whatsappProxy';

test('normalizeWorkerUrl strips quotes, trailing slashes, and accidental internal paths', () => {
  assert.equal(normalizeWorkerUrl(' "https://worker.example.com/" '), 'https://worker.example.com');
  assert.equal(normalizeWorkerUrl('https://worker.example.com/internal/whatsapp/connect'), 'https://worker.example.com');
  assert.equal(normalizeWorkerUrl('https://worker.example.com/health'), 'https://worker.example.com');
  assert.equal(normalizeWorkerUrl('ftp://invalid.example.com'), null);
  assert.equal(normalizeWorkerUrl('not-a-url'), null);
});

test('getWhatsAppConfig flags short secret, self APP_URL, GitHub, and dashboard URLs', () => {
  const prevUrl = process.env.WHATSAPP_SERVICE_URL;
  const prevSecret = process.env.WHATSAPP_SERVICE_SECRET;
  const prevAppUrl = process.env.APP_URL;
  try {
    process.env.APP_URL = 'https://my-app.run.app';
    process.env.WHATSAPP_SERVICE_URL = 'https://worker.example.com';
    process.env.WHATSAPP_SERVICE_SECRET = 'too-short-secret';
    const shortCfg = getWhatsAppConfig();
    assert.equal(shortCfg.configured, true);
    assert.match(shortCfg.configError || '', /32 characters/);

    process.env.WHATSAPP_SERVICE_SECRET = 's'.repeat(40);
    process.env.WHATSAPP_SERVICE_URL = 'https://my-app.run.app/';
    assert.match(getWhatsAppConfig().configError || '', /points to this main web app/);

    process.env.WHATSAPP_SERVICE_URL = 'https://github.com/user/repo/tree/main/whatsapp-service';
    assert.match(getWhatsAppConfig().configError || '', /points to GitHub/);

    process.env.WHATSAPP_SERVICE_URL = 'https://railway.com/project/abc123';
    assert.match(getWhatsAppConfig().configError || '', /hosting dashboard/);

    process.env.WHATSAPP_SERVICE_URL = 'https://web.whatsapp.com';
    assert.match(getWhatsAppConfig().configError || '', /WhatsApp\/Meta/);

    process.env.WHATSAPP_SERVICE_URL = 'https://worker-prod.up.railway.app';
    assert.equal(getWhatsAppConfig().configError, null);
  } finally {
    if (prevUrl === undefined) delete process.env.WHATSAPP_SERVICE_URL;
    else process.env.WHATSAPP_SERVICE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.WHATSAPP_SERVICE_SECRET;
    else process.env.WHATSAPP_SERVICE_SECRET = prevSecret;
    if (prevAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevAppUrl;
  }
});

test('extractWorkerErrorDetail surfaces JSON error and strips HTML proxy 400 pages', () => {
  assert.equal(
    extractWorkerErrorDetail(400, JSON.stringify({ error: 'Missing or invalid userId.' }), '/internal/whatsapp/status?userId=12345'),
    'WhatsApp worker HTTP 400 on /internal/whatsapp/status: Missing or invalid userId.'
  );
  const htmlDetail = extractWorkerErrorDetail(
    400,
    '<html><head><title>400</title></head><body><h1>400 Bad Request</h1><p>Header rejected</p></body></html>',
    '/internal/whatsapp/status?userId=12345',
    'https://wrong-host.example.com/internal/whatsapp'
  );
  assert.equal(htmlDetail.includes('https://wrong-host.example.com'), true);
  assert.equal(htmlDetail.includes('400 Bad Request'), true);
  assert.equal(htmlDetail.includes('<html>'), false);
  assert.equal(htmlDetail.includes('12345'), false);
});

test('describeNonJsonResponse identifies main SPA, redirect host, HTML title, and redacts secrets', () => {
  const secret = 'x'.repeat(40);
  const spaMsg = describeNonJsonResponse({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    baseUrl: 'https://wrong-service.up.railway.app',
    rawBody: '<!doctype html><html><head><title>inBox2Whatsapp</title></head><body><div id="root"></div><script src="/assets/index-abc.js"></script></body></html>',
    path: '/internal/whatsapp/status?userId=106241798394609276741',
    secret,
  });
  assert.match(spaMsg, /main inBox2Whatsapp web app HTML page/);
  assert.match(spaMsg, /Root Directory to "whatsapp-service"/);
  assert.equal(spaMsg.includes('106241798394609276741'), false);

  const loginMsg = describeNonJsonResponse({
    status: 200,
    contentType: 'text/html',
    baseUrl: 'https://worker.example.com',
    finalUrl: 'https://auth.example.com/login',
    redirected: true,
    rawBody: `<html><head><title>Sign In ${secret}</title></head><body>Login</body></html>`,
    path: '/internal/whatsapp/status?userId=999',
    secret,
  });
  assert.match(loginMsg, /redirected to https:\/\/auth\.example\.com/);
  assert.match(loginMsg, /\[redacted\]/);
  assert.equal(loginMsg.includes(secret), false);
});

test('proxy omits Content-Type on GET, sends JSON on POST, and diagnoses non-JSON 400', async () => {
  const seen: Array<{ method?: string; url?: string; contentType?: string; auth?: string; body: string }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf-8');
      seen.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'],
        auth: req.headers.authorization,
        body,
      });

      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'GET' && req.url?.startsWith('/internal/whatsapp/status')) {
        if (req.headers['content-type']) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Unexpected Content-Type on GET');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'disconnected', message: 'Ready' }));
        return;
      }

      if (req.method === 'POST' && req.url === '/internal/whatsapp/connect') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'connecting', message: 'Booting Chromium' }));
        return;
      }

      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad request payload');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const secret = 'a'.repeat(40);
  const prevUrl = process.env.WHATSAPP_SERVICE_URL;
  const prevSecret = process.env.WHATSAPP_SERVICE_SECRET;

  try {
    process.env.WHATSAPP_SERVICE_URL = `http://127.0.0.1:${address.port}/internal/whatsapp`;
    process.env.WHATSAPP_SERVICE_SECRET = secret;

    const status = await getWhatsAppStatus('google_user_123');
    assert.equal(status.status, 'disconnected');
    assert.equal(status.error, null);
    assert.equal(seen[0].contentType, undefined);
    assert.equal(seen[0].auth, `Bearer ${secret}`);

    const connect = await connectWhatsApp('google_user_123');
    assert.equal(connect.status, 'connecting');
    assert.equal(seen[1].contentType, 'application/json');
    assert.deepEqual(JSON.parse(seen[1].body), { userId: 'google_user_123' });

    // Unconfigured / send error never reports confirmed true
    const badSend = await sendWhatsAppMessage('google_user_123', { message: 'Hello' });
    assert.equal(badSend.confirmed, false);
    assert.equal(badSend.error?.includes('Bad request payload'), true);
    assert.equal(badSend.error?.includes('/health is reachable'), true);
  } finally {
    if (prevUrl === undefined) delete process.env.WHATSAPP_SERVICE_URL;
    else process.env.WHATSAPP_SERVICE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.WHATSAPP_SERVICE_SECRET;
    else process.env.WHATSAPP_SERVICE_SECRET = prevSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('proxy rejects HTML 200 and empty 200 responses and checks /health returns JSON', async () => {
  let mode: 'html' | 'empty' | 'old_health' = 'html';
  const server = http.createServer((req, res) => {
    if (mode === 'old_health' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (mode === 'html' || mode === 'old_health') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Portal</title></head><body>Not a worker</body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const prevUrl = process.env.WHATSAPP_SERVICE_URL;
  const prevSecret = process.env.WHATSAPP_SERVICE_SECRET;

  try {
    process.env.WHATSAPP_SERVICE_URL = `http://127.0.0.1:${address.port}`;
    process.env.WHATSAPP_SERVICE_SECRET = 'b'.repeat(40);

    mode = 'html';
    const htmlStatus = await getWhatsAppStatus('google_user_456');
    assert.equal(htmlStatus.status, 'error');
    assert.match(htmlStatus.error || '', /HTTP 200, text\/html/);
    assert.match(htmlStatus.error || '', /page title: "Portal"/);
    assert.match(htmlStatus.error || '', /\/health also returned non-JSON/);
    assert.equal(htmlStatus.error?.includes('google_user_456'), false);

    mode = 'old_health';
    const oldHealthStatus = await getWhatsAppStatus('google_user_456');
    assert.equal(oldHealthStatus.status, 'error');
    assert.match(oldHealthStatus.error || '', /older or different build/);

    mode = 'empty';
    const emptyStatus = await getWhatsAppStatus('google_user_456');
    assert.equal(emptyStatus.status, 'error');
    assert.match(emptyStatus.error || '', /empty response body/);
  } finally {
    if (prevUrl === undefined) delete process.env.WHATSAPP_SERVICE_URL;
    else process.env.WHATSAPP_SERVICE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.WHATSAPP_SERVICE_SECRET;
    else process.env.WHATSAPP_SERVICE_SECRET = prevSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('sendWhatsAppMessage propagates messageId and distinguishes failed lookup vs busy vs restarting vs resuming vs unknown send timeout', async () => {
  let mode: 'sent' | 'resumed_sent' | 'unknown_timeout' | 'failed_lookup' | 'busy_409' | 'restarting_409' | 'resuming_409' = 'sent';
  const server = http.createServer((_req, res) => {
    if (mode === 'sent' || mode === 'resumed_sent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          confirmed: true,
          status: 'sent',
          resumed: mode === 'resumed_sent',
          messageId: 'true_1234567890@c.us_ABC123',
          recipient: '1234567890',
          sentAt: '2026-12-25T10:00:00.000Z',
        })
      );
      return;
    }
    if (mode === 'unknown_timeout') {
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          confirmed: false,
          status: 'unknown',
          timedOut: true,
          error: 'Timed out waiting for WhatsApp Web send confirmation after 45s.',
        })
      );
      return;
    }
    if (mode === 'busy_409') {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          confirmed: false,
          status: 'failed',
          error: 'Another WhatsApp send is still finishing in the browser. Wait a moment before retrying.',
        })
      );
      return;
    }
    if (mode === 'restarting_409') {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          confirmed: false,
          status: 'failed',
          error: 'WhatsApp Web session is restarting. Message was not sent — wait a moment and try again.',
        })
      );
      return;
    }
    if (mode === 'resuming_409') {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          confirmed: false,
          status: 'failed',
          resuming: true,
          error: 'Resuming saved WhatsApp session in the background. Message was not sent — please retry in 15–30 seconds.',
        })
      );
      return;
    }
    res.writeHead(504, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        confirmed: false,
        status: 'failed',
        timedOut: true,
        error: 'Timed out checking the recipient number on WhatsApp. Message was not sent.',
      })
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const prevUrl = process.env.WHATSAPP_SERVICE_URL;
  const prevSecret = process.env.WHATSAPP_SERVICE_SECRET;

  try {
    process.env.WHATSAPP_SERVICE_URL = `http://127.0.0.1:${address.port}`;
    process.env.WHATSAPP_SERVICE_SECRET = 'c'.repeat(40);

    mode = 'sent';
    const sent = await sendWhatsAppMessage('user_1', { message: 'Hi' });
    assert.equal(sent.confirmed, true);
    assert.equal(sent.status, 'sent');
    assert.equal(sent.resumed, false);
    assert.equal(sent.messageId, 'true_1234567890@c.us_ABC123');

    mode = 'resumed_sent';
    const resumedSent = await sendWhatsAppMessage('user_1', { message: 'Hi' });
    assert.equal(resumedSent.confirmed, true);
    assert.equal(resumedSent.resumed, true);

    mode = 'unknown_timeout';
    const unknown = await sendWhatsAppMessage('user_1', { message: 'Hi' });
    assert.equal(unknown.confirmed, false);
    assert.equal(unknown.status, 'unknown');
    assert.match(unknown.error || '', /Timed out waiting/);

    mode = 'failed_lookup';
    const failed = await sendWhatsAppMessage('user_1', { recipientPhone: '+15551234567', message: 'Hi' });
    assert.equal(failed.confirmed, false);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error || '', /not sent/i);

    mode = 'busy_409';
    const busy = await sendWhatsAppMessage('user_1', { message: 'Hi' });
    assert.equal(busy.confirmed, false);
    assert.equal(busy.status, 'failed');
    assert.match(busy.error || '', /still finishing/i);

    mode = 'restarting_409';
    const restarting = await sendWhatsAppMessage('user_1', { message: 'Hi' });
    assert.equal(restarting.confirmed, false);
    assert.equal(restarting.status, 'failed');
    assert.match(restarting.error || '', /restarting/i);

    mode = 'resuming_409';
    const resuming = await sendWhatsAppMessage('user_1', { message: 'Hi' });
    assert.equal(resuming.confirmed, false);
    assert.equal(resuming.status, 'failed');
    assert.equal(resuming.resuming, true);
    assert.match(resuming.error || '', /Resuming saved WhatsApp session/i);
  } finally {
    if (prevUrl === undefined) delete process.env.WHATSAPP_SERVICE_URL;
    else process.env.WHATSAPP_SERVICE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.WHATSAPP_SERVICE_SECRET;
    else process.env.WHATSAPP_SERVICE_SECRET = prevSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('getWorkerRequestTimeoutMs uses safe defaults and respects WHATSAPP_WORKER_TIMEOUT_MS', () => {
  const prev = process.env.WHATSAPP_WORKER_TIMEOUT_MS;
  try {
    delete process.env.WHATSAPP_WORKER_TIMEOUT_MS;
    assert.equal(getWorkerRequestTimeoutMs('status'), 20000);
    assert.equal(getWorkerRequestTimeoutMs('connect'), 35000);
    assert.equal(getWorkerRequestTimeoutMs('pairing_code'), 125000);
    assert.equal(getWorkerRequestTimeoutMs('disconnect'), 35000);
    assert.equal(getWorkerRequestTimeoutMs('send'), 100000);

    process.env.WHATSAPP_WORKER_TIMEOUT_MS = '45000';
    assert.equal(getWorkerRequestTimeoutMs('status'), 45000);
    assert.equal(getWorkerRequestTimeoutMs('connect'), 45000);
    assert.equal(getWorkerRequestTimeoutMs('pairing_code'), 125000);
    assert.equal(getWorkerRequestTimeoutMs('send'), 100000);

    process.env.WHATSAPP_WORKER_TIMEOUT_MS = '500';
    assert.equal(getWorkerRequestTimeoutMs('connect'), 35000);
  } finally {
    if (prev === undefined) delete process.env.WHATSAPP_WORKER_TIMEOUT_MS;
    else process.env.WHATSAPP_WORKER_TIMEOUT_MS = prev;
  }
});

test('formatWorkerNetworkError preserves AbortError timeout and underlying fetch cause while redacting secrets', () => {
  const abortErr = new Error('The operation was aborted due to timeout');
  abortErr.name = 'AbortError';
  const abortMsg = formatWorkerNetworkError(
    abortErr,
    'https://worker.example.com',
    '/internal/whatsapp/connect',
    35000
  );
  assert.match(abortMsg, /Timed out waiting for WhatsApp worker/);
  assert.match(abortMsg, /after 35s/);
  assert.match(abortMsg, /\/internal\/whatsapp\/connect/);

  const secret = 's'.repeat(40);
  const netErr = new Error('fetch failed') as Error & { cause?: { code?: string; message?: string } };
  netErr.cause = { code: 'ECONNREFUSED', message: `connect ECONNREFUSED 127.0.0.1:8080 ${secret}` };
  const netMsg = formatWorkerNetworkError(
    netErr,
    'https://worker.example.com',
    '/internal/whatsapp/status?userId=123',
    20000,
    secret
  );
  assert.match(netMsg, /ECONNREFUSED/);
  assert.match(netMsg, /\[redacted\]/);
  assert.equal(netMsg.includes(secret), false);
});

test('getWhatsAppAdminDiagnostics sends X-Admin-Request header, returns worker payload, and redacts secret on error', async () => {
  let rejectWithSecret = false;
  let capturedHeaders: Record<string, string | string[] | undefined> = {};
  let capturedBody = '';
  const secret = 'd'.repeat(40);

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      capturedHeaders = req.headers;
      capturedBody = Buffer.concat(chunks).toString('utf8');
      if (rejectWithSecret) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end(`Forbidden with ${secret}`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          capacity: { maxSessions: 1, recommendedMaxSessions: 1, overcommitted: false },
          networkDiagnostic: { dns: { ok: true }, https: { ok: true, statusCode: 200 } },
        })
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const prevUrl = process.env.WHATSAPP_SERVICE_URL;
  const prevSecret = process.env.WHATSAPP_SERVICE_SECRET;

  try {
    process.env.WHATSAPP_SERVICE_URL = `http://127.0.0.1:${address.port}`;
    process.env.WHATSAPP_SERVICE_SECRET = secret;

    const diag = await getWhatsAppAdminDiagnostics({ runNetworkProbe: true, runBrowserProbe: false });
    assert.equal(capturedHeaders['x-admin-request'], 'true');
    assert.equal(capturedHeaders.authorization, `Bearer ${secret}`);
    assert.deepEqual(JSON.parse(capturedBody), { runNetworkProbe: true, runBrowserProbe: false });
    assert.equal((diag.capacity as { recommendedMaxSessions: number }).recommendedMaxSessions, 1);

    rejectWithSecret = true;
    await assert.rejects(
      () => getWhatsAppAdminDiagnostics(),
      (err: Error) => {
        assert.equal(err.message.includes(secret), false);
        assert.match(err.message, /HTTP 403/);
        return true;
      }
    );
  } finally {
    if (prevUrl === undefined) delete process.env.WHATSAPP_SERVICE_URL;
    else process.env.WHATSAPP_SERVICE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.WHATSAPP_SERVICE_SECRET;
    else process.env.WHATSAPP_SERVICE_SECRET = prevSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('requestWhatsAppPairingCode forwards phoneNumber, strips QR output, and redacts secret on error', async () => {
  let mode: 'ok' | 'fail' = 'ok';
  let capturedBody = '';
  let capturedPath = '';
  let capturedUserIdHeader: string | string[] | undefined;
  const secret = 'p'.repeat(40);

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      capturedPath = req.url || '';
      capturedUserIdHeader = req.headers['x-user-id'];
      capturedBody = Buffer.concat(chunks).toString('utf8');
      if (mode === 'fail') {
        res.writeHead(504, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Browser timed out ${secret}` }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'pairing_code_ready',
          authMode: 'pairing_code',
          pairingCode: 'ABCD1234',
          pairingCodeExpiresAt: '2026-12-30T00:00:00.000Z',
          pairingPhoneMasked: '+1******2671',
          qrCodeDataUrl: 'data:image/png;base64,SHOULD_BE_STRIPPED',
          message: 'Enter pairing code on WhatsApp Mobile.',
        })
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const prevUrl = process.env.WHATSAPP_SERVICE_URL;
  const prevSecret = process.env.WHATSAPP_SERVICE_SECRET;

  try {
    process.env.WHATSAPP_SERVICE_URL = `http://127.0.0.1:${address.port}`;
    process.env.WHATSAPP_SERVICE_SECRET = secret;

    const ok = await requestWhatsAppPairingCode('admin_uid_1', '14155552671');
    assert.equal(capturedPath, '/internal/whatsapp/pairing-code');
    assert.equal(capturedUserIdHeader, 'admin_uid_1');
    assert.deepEqual(JSON.parse(capturedBody), { userId: 'admin_uid_1', phoneNumber: '14155552671' });
    assert.equal(ok.status, 'pairing_code_ready');
    assert.equal(ok.authMode, 'pairing_code');
    assert.equal(ok.pairingCode, 'ABCD1234');
    assert.equal(ok.pairingPhoneMasked, '+1******2671');
    assert.equal(ok.qrCodeDataUrl, null);

    mode = 'fail';
    const failed = await requestWhatsAppPairingCode('admin_uid_1', '14155552671');
    assert.equal(failed.status, 'error');
    assert.equal(failed.qrCodeDataUrl, null);
    assert.equal(failed.pairingCode, null);
    assert.equal((failed.error || '').includes(secret), false);
    assert.match(failed.error || '', /HTTP 504/);
  } finally {
    if (prevUrl === undefined) delete process.env.WHATSAPP_SERVICE_URL;
    else process.env.WHATSAPP_SERVICE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.WHATSAPP_SERVICE_SECRET;
    else process.env.WHATSAPP_SERVICE_SECRET = prevSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('QR-based WhatsApp Web flow works completely without any META_WHATSAPP_* environment variables', async () => {
  const savedMetaEntries = Object.entries(process.env).filter(
    ([key]) =>
      key.startsWith('META_WHATSAPP_') ||
      key === 'WHATSAPP_PROVIDER' ||
      key === 'WHATSAPP_LEGACY_FALLBACK_ENABLED'
  );
  const prevUrl = process.env.WHATSAPP_SERVICE_URL;
  const prevSecret = process.env.WHATSAPP_SERVICE_SECRET;

  for (const [key] of savedMetaEntries) {
    delete process.env[key];
  }

  let statusMode: 'qr_ready' | 'connected' = 'qr_ready';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/internal/whatsapp/connect') {
      statusMode = 'qr_ready';
      res.writeHead(200);
      res.end(JSON.stringify({ status: 'qr_ready', authMode: 'qr', message: 'Scan QR code.' }));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/internal/whatsapp/status')) {
      res.writeHead(200);
      if (statusMode === 'qr_ready') {
        res.end(
          JSON.stringify({
            status: 'qr_ready',
            authMode: 'qr',
            qrCodeDataUrl: 'data:image/png;base64,QR_IMAGE_DATA',
            qrExpiresAt: '2026-12-30T23:00:00.000Z',
            message: 'Scan QR code in WhatsApp.',
          })
        );
      } else {
        res.end(
          JSON.stringify({
            status: 'connected',
            authMode: 'qr',
            hasPersistedSession: true,
            accountPhone: '15551234567',
            message: 'WhatsApp Web connected.',
          })
        );
      }
      return;
    }
    if (req.method === 'POST' && req.url === '/internal/whatsapp/send') {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          confirmed: true,
          status: 'sent',
          messageId: 'true_15551234567@c.us_NO_META',
          recipient: '15551234567',
          sentAt: '2026-12-30T22:55:00.000Z',
        })
      );
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };

  try {
    process.env.WHATSAPP_SERVICE_URL = `http://127.0.0.1:${address.port}`;
    process.env.WHATSAPP_SERVICE_SECRET = 'q'.repeat(40);

    const cfg = getWhatsAppConfig();
    assert.equal(cfg.configured, true);
    assert.equal(cfg.mode, 'external_service');
    assert.equal(cfg.configError, null);

    const connect = await connectWhatsApp('emp_qr_user_1');
    assert.equal(connect.status, 'qr_ready');
    assert.equal(connect.error, null);

    const qr = await getWhatsAppQr('emp_qr_user_1');
    assert.equal(qr.available, true);
    assert.equal(qr.status, 'qr_ready');
    assert.equal(qr.qrCodeDataUrl, 'data:image/png;base64,QR_IMAGE_DATA');

    statusMode = 'connected';
    const status = await getWhatsAppStatus('emp_qr_user_1');
    assert.equal(status.status, 'connected');
    assert.equal(status.hasPersistedSession, true);

    const send = await sendWhatsAppMessage('emp_qr_user_1', {
      recipientPhone: '+15551234567',
      message: 'Test QR alert without Meta env vars',
    });
    assert.equal(send.confirmed, true);
    assert.equal(send.status, 'sent');
    assert.equal(send.messageId, 'true_15551234567@c.us_NO_META');
  } finally {
    for (const [key, value] of savedMetaEntries) {
      if (value !== undefined) process.env[key] = value;
    }
    if (prevUrl === undefined) delete process.env.WHATSAPP_SERVICE_URL;
    else process.env.WHATSAPP_SERVICE_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.WHATSAPP_SERVICE_SECRET;
    else process.env.WHATSAPP_SERVICE_SECRET = prevSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
