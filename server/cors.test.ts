import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAllowedCorsOrigins,
  createApiCorsMiddleware,
  DEFAULT_ALLOWED_CORS_ORIGINS,
  normalizeCorsOrigin,
} from './cors';

function createMockRes() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let ended = false;
  let body: unknown = null;
  return {
    headers,
    get statusCode() { return statusCode; },
    get ended() { return ended; },
    get body() { return body; },
    setHeader(name: string, value: string) { headers.set(name.toLowerCase(), value); },
    status(code: number) { statusCode = code; return this; },
    json(payload: unknown) { body = payload; ended = true; return this; },
    end() { ended = true; return this; },
  };
}

test('buildAllowedCorsOrigins rejects wildcard and invalid entries while keeping trusted origins', () => {
  const allowlist = buildAllowedCorsOrigins({
    extraEnv: '*, https://custom.example.com/path, javascript:alert(1), "https://second.example.com"',
    appUrl: 'https://preview.example.com/',
  });

  assert.equal(allowlist.has('*'), false);
  for (const origin of DEFAULT_ALLOWED_CORS_ORIGINS) {
    assert.equal(allowlist.has(origin), true);
  }
  assert.equal(allowlist.has('https://custom.example.com'), true);
  assert.equal(allowlist.has('https://second.example.com'), true);
  assert.equal(allowlist.has('https://preview.example.com'), true);
  assert.equal(normalizeCorsOrigin('https://user:pass@evil.example.com'), null);
});

test('createApiCorsMiddleware allows trusted preview preflight and blocks untrusted origins', () => {
  const middleware = createApiCorsMiddleware(
    buildAllowedCorsOrigins({ defaults: DEFAULT_ALLOWED_CORS_ORIGINS })
  );

  const previewOrigin = 'https://ais-dev-xfmon2bsgd3iuhcoeabsas-511362436863.asia-southeast1.run.app';
  const okRes = createMockRes();
  let okNext = false;
  middleware(
    { method: 'OPTIONS', headers: { origin: previewOrigin } } as never,
    okRes as never,
    () => { okNext = true; }
  );
  assert.equal(okNext, false);
  assert.equal(okRes.statusCode, 204);
  assert.equal(okRes.headers.get('access-control-allow-origin'), previewOrigin);
  assert.equal(okRes.headers.get('vary'), 'Origin');
  assert.notEqual(okRes.headers.get('access-control-allow-origin'), '*');

  const badRes = createMockRes();
  let badNext = false;
  middleware(
    { method: 'OPTIONS', headers: { origin: 'https://evil.example.com' } } as never,
    badRes as never,
    () => { badNext = true; }
  );
  assert.equal(badNext, false);
  assert.equal(badRes.statusCode, 403);
  assert.equal(badRes.headers.get('access-control-allow-origin'), undefined);

  const sameOriginRes = createMockRes();
  let sameNext = false;
  middleware(
    { method: 'POST', headers: {} } as never,
    sameOriginRes as never,
    () => { sameNext = true; }
  );
  assert.equal(sameNext, true);
  assert.equal(sameOriginRes.headers.get('access-control-allow-origin'), undefined);
});
