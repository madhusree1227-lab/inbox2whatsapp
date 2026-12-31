import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPreviewBackendRelay,
  DEFAULT_RAILWAY_BACKEND_ORIGIN,
  matchRelayRoute,
  resolvePreviewRelayTarget,
} from './previewRelay';

function createMockRes() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown = null;
  return {
    headers,
    get statusCode() { return statusCode; },
    get body() { return body; },
    setHeader(name: string, value: string) { headers.set(name.toLowerCase(), value); },
    status(code: number) { statusCode = code; return this; },
    json(payload: unknown) { body = payload; return this; },
  };
}

test('resolvePreviewRelayTarget activates only outside production and blocks loops/private hosts', () => {
  assert.equal(
    resolvePreviewRelayTarget({
      nodeEnv: 'production',
      appUrl: 'https://ais-dev-xfmon2bsgd3iuhcoeabsas-511362436863.asia-southeast1.run.app',
    }),
    null
  );

  assert.equal(
    resolvePreviewRelayTarget({
      nodeEnv: 'development',
      appUrl: 'https://ais-dev-xfmon2bsgd3iuhcoeabsas-511362436863.asia-southeast1.run.app',
      explicitTarget: '',
    }),
    DEFAULT_RAILWAY_BACKEND_ORIGIN
  );

  // Self-loop guard
  assert.equal(
    resolvePreviewRelayTarget({
      nodeEnv: 'development',
      appUrl: DEFAULT_RAILWAY_BACKEND_ORIGIN,
      explicitTarget: DEFAULT_RAILWAY_BACKEND_ORIGIN,
    }),
    null
  );

  // Rejects localhost / private / HTTP targets
  assert.equal(
    resolvePreviewRelayTarget({
      nodeEnv: 'development',
      explicitTarget: 'http://127.0.0.1:8080',
    }),
    null
  );
  assert.equal(
    resolvePreviewRelayTarget({
      nodeEnv: 'development',
      explicitTarget: 'https://169.254.169.254',
    }),
    null
  );
});

test('matchRelayRoute allowlists only exact admin and WhatsApp routes', () => {
  assert.ok(matchRelayRoute('GET', '/api/admin/access'));
  assert.ok(matchRelayRoute('POST', '/api/whatsapp/pairing-code'));
  assert.ok(matchRelayRoute('GET', '/api/admin/whatsapp/diagnostics?probeNetwork=true'));
  assert.equal(matchRelayRoute('POST', '/api/admin/access'), null);
  assert.equal(matchRelayRoute('GET', '/api/health'), null);
  assert.equal(matchRelayRoute('POST', '/api/gmail/sync'), null);
  assert.equal(matchRelayRoute('POST', '/api/whatsapp/../internal/secret'), null);
});

test('createPreviewBackendRelay preserves Authorization header and rejects unauthenticated requests', async () => {
  let calledUrl = '';
  let calledAuth = '';
  let calledBody = '';

  const relay = createPreviewBackendRelay({
    targetOrigin: DEFAULT_RAILWAY_BACKEND_ORIGIN,
    fetchImpl: (async (url, init) => {
      calledUrl = String(url);
      calledAuth = String((init?.headers as Record<string, string>)?.Authorization || '');
      calledBody = String(init?.body || '');
      return new Response(JSON.stringify({ status: 'pairing_code_ready', pairingCode: 'ABCD1234' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch,
  });

  // Missing Bearer token fails closed before calling Railway
  const unauthRes = createMockRes();
  await relay(
    { method: 'POST', originalUrl: '/api/whatsapp/pairing-code', headers: {}, body: { phoneNumber: '14155552671' }, query: {} } as never,
    unauthRes as never,
    () => { assert.fail('Should not call next'); }
  );
  assert.equal(unauthRes.statusCode, 401);
  assert.equal(calledUrl, '');

  // Authenticated request forwards exact Firebase ID token and JSON body
  const okRes = createMockRes();
  await relay(
    {
      method: 'POST',
      originalUrl: '/api/whatsapp/pairing-code',
      headers: { authorization: 'Bearer fake.firebase.token' },
      body: { phoneNumber: '14155552671' },
      query: {},
    } as never,
    okRes as never,
    () => { assert.fail('Should not call next'); }
  );
  assert.equal(calledUrl, `${DEFAULT_RAILWAY_BACKEND_ORIGIN}/api/whatsapp/pairing-code`);
  assert.equal(calledAuth, 'Bearer fake.firebase.token');
  assert.equal(calledBody, JSON.stringify({ phoneNumber: '14155552671' }));
  assert.equal(okRes.statusCode, 200);
  assert.deepEqual(okRes.body, { status: 'pairing_code_ready', pairingCode: 'ABCD1234' });
  assert.equal(okRes.headers.get('cache-control'), 'no-store');
});
