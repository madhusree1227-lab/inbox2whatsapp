import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApiUrl, normalizeApiBaseUrl, resolveApiBaseUrl } from './apiBase';

test('normalizeApiBaseUrl normalizes valid URLs and rejects invalid ones', () => {
  assert.equal(
    normalizeApiBaseUrl('https://inbox2whatsapp-production.up.railway.app/'),
    'https://inbox2whatsapp-production.up.railway.app'
  );
  assert.equal(normalizeApiBaseUrl('"https://api.example.com/v1/"'), 'https://api.example.com/v1');
  assert.equal(normalizeApiBaseUrl(''), '');
  assert.equal(normalizeApiBaseUrl('javascript:alert(1)'), '');
  assert.equal(normalizeApiBaseUrl('https://user:pass@evil.example.com'), '');
});

test('buildApiUrl builds same-origin relative URLs by default or prefixes valid base URL', () => {
  assert.equal(resolveApiBaseUrl(''), '');
  assert.equal(buildApiUrl('/api/whatsapp/pairing-code', ''), '/api/whatsapp/pairing-code');
  assert.equal(
    buildApiUrl('/api/whatsapp/pairing-code', 'https://inbox2whatsapp-production.up.railway.app/'),
    'https://inbox2whatsapp-production.up.railway.app/api/whatsapp/pairing-code'
  );
  assert.equal(
    buildApiUrl('api/admin/access', 'https://inbox2whatsapp-production.up.railway.app'),
    'https://inbox2whatsapp-production.up.railway.app/api/admin/access'
  );
});
