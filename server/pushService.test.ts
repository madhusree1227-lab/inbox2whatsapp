import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeVapidConfig } from './pushService';

test('normalizeVapidConfig strips wrapping quotes, defaults empty subject, and adds mailto: to bare emails', () => {
  assert.deepEqual(
    normalizeVapidConfig({
      VAPID_PUBLIC_KEY: ' "pubKey123" ',
      VAPID_PRIVATE_KEY: "'privKey456'",
      VAPID_SUBJECT: ' "alerts@example.com" ',
    }),
    {
      publicKey: 'pubKey123',
      privateKey: 'privKey456',
      subject: 'mailto:alerts@example.com',
    }
  );

  assert.deepEqual(
    normalizeVapidConfig({
      VAPID_PUBLIC_KEY: 'pubKey123',
      VAPID_PRIVATE_KEY: 'privKey456',
      VAPID_SUBJECT: '',
    }),
    {
      publicKey: 'pubKey123',
      privateKey: 'privKey456',
      subject: 'mailto:alerts@inbox2whatsapp.app',
    }
  );

  assert.deepEqual(
    normalizeVapidConfig({
      VAPID_PUBLIC_KEY: 'pub',
      VAPID_PRIVATE_KEY: 'priv',
      VAPID_SUBJECT: 'https://inbox2whatsapp.example.com',
    }),
    {
      publicKey: 'pub',
      privateKey: 'priv',
      subject: 'https://inbox2whatsapp.example.com',
    }
  );
});
