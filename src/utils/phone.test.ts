import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPairingCode,
  maskPairingPhone,
  normalizeRecipientPhone,
  validatePairingPhone,
  validateRecipientPhone,
} from './phone';

test('normalizeRecipientPhone strips non-digits cleanly', () => {
  assert.equal(normalizeRecipientPhone('+1 (415) 555-2671'), '14155552671');
  assert.equal(normalizeRecipientPhone('  +44 7911 123456 '), '447911123456');
  assert.equal(normalizeRecipientPhone(''), '');
  assert.equal(normalizeRecipientPhone(undefined), '');
});

test('validateRecipientPhone treats blank input as valid self-chat', () => {
  const res = validateRecipientPhone('   ');
  assert.equal(res.valid, true);
  assert.equal(res.normalized, '');
  assert.equal(res.error, null);
  assert.match(res.formatted, /Self-chat/);
});

test('validateRecipientPhone accepts formatted international numbers within 7-15 digits', () => {
  const res = validateRecipientPhone('+1 (415) 555-2671');
  assert.equal(res.valid, true);
  assert.equal(res.normalized, '14155552671');
  assert.equal(res.formatted, '+14155552671');
  assert.equal(res.error, null);

  const fifteen = validateRecipientPhone('+123456789012345');
  assert.equal(fifteen.valid, true);
  assert.equal(fifteen.normalized, '123456789012345');
});

test('validateRecipientPhone rejects invalid characters and out-of-range digit counts', () => {
  const alpha = validateRecipientPhone('+1-415-ABC-1234');
  assert.equal(alpha.valid, false);
  assert.match(alpha.error || '', /only include digits/);

  const tooShort = validateRecipientPhone('12345');
  assert.equal(tooShort.valid, false);
  assert.match(tooShort.error || '', /7 to 15 digits/);

  const tooLong = validateRecipientPhone('+1234567890123456');
  assert.equal(tooLong.valid, false);
  assert.match(tooLong.error || '', /7 to 15 digits/);
});

test('validatePairingPhone requires a country-coded number and strips formatting', () => {
  const blank = validatePairingPhone('   ');
  assert.equal(blank.valid, false);
  assert.match(blank.error || '', /country code/i);

  const alpha = validatePairingPhone('+1-415-ABC-1234');
  assert.equal(alpha.valid, false);

  const short = validatePairingPhone('12345');
  assert.equal(short.valid, false);
  assert.match(short.error || '', /7 to 15 digits/);

  const valid = validatePairingPhone('+91 98765-43210');
  assert.equal(valid.valid, true);
  assert.equal(valid.normalized, '919876543210');
  assert.equal(valid.formatted, '+919876543210');
  assert.equal(valid.error, null);
});

test('maskPairingPhone hides leading digits while preserving last 4', () => {
  assert.equal(maskPairingPhone('919876543210'), '+********3210');
  assert.equal(maskPairingPhone('+1 (415) 555-2671'), '+*******2671');
  assert.equal(maskPairingPhone('1234'), '****');
});

test('formatPairingCode formats 8-character codes as XXXX-XXXX', () => {
  assert.equal(formatPairingCode('ab12cd34'), 'AB12-CD34');
  assert.equal(formatPairingCode('  a1b2-c3d4 '), 'A1B2-C3D4');
  assert.equal(formatPairingCode(''), '');
});

