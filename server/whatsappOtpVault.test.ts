import test from 'node:test';
import assert from 'node:assert/strict';
import { WhatsAppOtpVault } from './whatsappOtpVault';

test('WhatsAppOtpVault issues, verifies once, and consumes challenge', () => {
  let now = 1_000_000;
  const vault = new WhatsAppOtpVault({
    secret: 'test_hmac_secret',
    ttlMs: 10 * 60 * 1000,
    maxAttempts: 3,
    rateLimitMaxRequests: 3,
    clockFn: () => now,
    randomCodeFn: () => '482910',
  });

  const issued = vault.issueChallenge({
    companyId: 'co_1',
    userId: 'uid_1',
    rawPhone: '+91 98765 43210',
  });
  assert.equal(issued.ok, true);
  assert.equal(issued.maskedPhone, '+91••••3210');

  vault.recordDispatchOutcome('co_1', 'uid_1', issued.challengeId!, {
    deliveryMode: 'meta_auth_template',
    providerMessageId: 'wamid.otp1',
    sent: true,
  });

  const verifyOk = vault.verifyChallenge({
    companyId: 'co_1',
    userId: 'uid_1',
    code: '482910',
    rawPhone: '+919876543210',
    challengeId: issued.challengeId,
  });
  assert.equal(verifyOk.ok, true);
  assert.equal(verifyOk.status, 'verified');
  assert.equal(verifyOk.deliveryMode, 'meta_auth_template');

  // Replaying same OTP fails because challenge was consumed
  const replay = vault.verifyChallenge({
    companyId: 'co_1',
    userId: 'uid_1',
    code: '482910',
    rawPhone: '+919876543210',
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.status, 'not_found');
});

test('WhatsAppOtpVault enforces expiry and phone mismatch', () => {
  let now = 1_000_000;
  const vault = new WhatsAppOtpVault({
    secret: 'test_hmac_secret',
    ttlMs: 60_000,
    clockFn: () => now,
    randomCodeFn: () => '123456',
  });

  const issued = vault.issueChallenge({ companyId: 'co_1', userId: 'uid_1', rawPhone: '+919876543210' });
  vault.recordDispatchOutcome('co_1', 'uid_1', issued.challengeId!, {
    deliveryMode: 'test_mock',
    providerMessageId: 'mock_1',
    sent: true,
  });

  const mismatch = vault.verifyChallenge({
    companyId: 'co_1',
    userId: 'uid_1',
    code: '123456',
    rawPhone: '+919999999999',
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 'phone_mismatch');

  now += 61_000;
  const expired = vault.verifyChallenge({
    companyId: 'co_1',
    userId: 'uid_1',
    code: '123456',
    rawPhone: '+919876543210',
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.status, 'expired');
});

test('WhatsAppOtpVault locks out after max wrong attempts and enforces rate limit', () => {
  let now = 1_000_000;
  const vault = new WhatsAppOtpVault({
    secret: 'test_hmac_secret',
    maxAttempts: 2,
    rateLimitWindowMs: 15 * 60 * 1000,
    rateLimitMaxRequests: 2,
    clockFn: () => now,
    randomCodeFn: () => '112233',
  });

  const c1 = vault.issueChallenge({ companyId: 'co_1', userId: 'uid_1', rawPhone: '+919876543210' });
  vault.recordDispatchOutcome('co_1', 'uid_1', c1.challengeId!, {
    deliveryMode: 'meta_auth_template',
    providerMessageId: 'wamid.1',
    sent: true,
  });

  const bad1 = vault.verifyChallenge({ companyId: 'co_1', userId: 'uid_1', code: '000000' });
  assert.equal(bad1.status, 'invalid_code');
  assert.equal(bad1.remainingAttempts, 1);

  const bad2 = vault.verifyChallenge({ companyId: 'co_1', userId: 'uid_1', code: '000000' });
  assert.equal(bad2.status, 'max_attempts');
  assert.equal(vault.hasActiveChallenge('co_1', 'uid_1'), false);

  const c2 = vault.issueChallenge({ companyId: 'co_1', userId: 'uid_1', rawPhone: '+919876543210' });
  assert.equal(c2.ok, true);

  const c3 = vault.issueChallenge({ companyId: 'co_1', userId: 'uid_1', rawPhone: '+919876543210' });
  assert.equal(c3.ok, false);
  assert.equal(c3.code, 'RATE_LIMITED');
});
