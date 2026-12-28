import test from 'node:test';
import assert from 'node:assert/strict';
import { HOME_ROUTE, PRIVACY_ROUTE, isPrivacyRoute, normalizePathname } from './routes';

test('normalizePathname strips trailing slashes, query strings, and hashes', () => {
  assert.equal(normalizePathname('/'), HOME_ROUTE);
  assert.equal(normalizePathname(''), HOME_ROUTE);
  assert.equal(normalizePathname('/privacy'), PRIVACY_ROUTE);
  assert.equal(normalizePathname('/privacy/'), PRIVACY_ROUTE);
  assert.equal(normalizePathname('/PRIVACY?ref=footer#tokens'), PRIVACY_ROUTE);
});

test('isPrivacyRoute matches /privacy regardless of trailing slash or case', () => {
  assert.equal(isPrivacyRoute('/privacy'), true);
  assert.equal(isPrivacyRoute('/privacy/'), true);
  assert.equal(isPrivacyRoute('/Privacy'), true);
  assert.equal(isPrivacyRoute('/privacy?utm_source=login'), true);
  assert.equal(isPrivacyRoute('/'), false);
  assert.equal(isPrivacyRoute('/settings'), false);
  assert.equal(isPrivacyRoute('/privacy-policy'), false);
});
