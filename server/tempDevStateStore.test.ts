import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSISTENCE_MODE, TempDevStateStore } from './tempDevStateStore';

test('TempDevStateStore tracks temporary verification and resets on phone change', () => {
  const store = new TempDevStateStore({ serverStartedAt: '2026-12-28T00:00:00.000Z' });
  store.setTemporaryVerification({
    companyId: 'co_1',
    userId: 'u1',
    normalizedPhone: '919876543210',
    deliveryMode: 'meta_auth_template',
  });

  assert.equal(store.isPhoneTemporarilyVerified('co_1', 'u1', '+91 98765 43210'), true);
  assert.equal(store.isPhoneTemporarilyVerified('co_1', 'u1', '+91 99999 88888'), false);

  const cleared = store.clearVerificationIfPhoneChanged('co_1', 'u1', '+919999988888');
  assert.equal(cleared, true);
  assert.equal(store.isPhoneTemporarilyVerified('co_1', 'u1', '+919876543210'), false);
});

test('TempDevStateStore distinguishes mock verification from real Meta verification', () => {
  const store = new TempDevStateStore();
  store.setTemporaryVerification({
    companyId: 'co_1',
    userId: 'u_mock',
    normalizedPhone: '919876543210',
    deliveryMode: 'test_mock',
  });

  assert.equal(store.isPhoneTemporarilyVerified('co_1', 'u_mock', '+919876543210'), false);
  assert.equal(
    store.isPhoneTemporarilyVerified('co_1', 'u_mock', '+919876543210', { allowMockVerification: true }),
    true
  );
  assert.deepEqual(store.getTemporarilyVerifiedUserIds('co_1'), []);
  assert.deepEqual(store.getTemporarilyVerifiedUserIds('co_1', { allowMockVerification: true }), ['u_mock']);
});

test('TempDevStateStore correlates webhook status updates without downgrading read', () => {
  const store = new TempDevStateStore();
  store.recordDispatch({
    companyId: 'co_1',
    alertId: 'msg_1',
    departmentId: 'ops',
    userId: 'u1',
    phone: '+919876543210',
    providerMessageId: 'wamid.abc',
    status: 'sent',
    deliveryMode: 'meta_utility_template',
    attempts: 1,
  });

  assert.equal(store.hasSuccessfulDispatch('co_1', 'msg_1', 'u1'), true);

  const readRes = store.applyWebhookStatus({
    providerMessageId: 'wamid.abc',
    status: 'read',
    recipientMasked: '+91••••3210',
  });
  assert.equal(readRes.matched, true);
  assert.equal(readRes.record?.status, 'read');

  // Out-of-order delivered event must not downgrade 'read'
  store.applyWebhookStatus({
    providerMessageId: 'wamid.abc',
    status: 'delivered',
  });

  const snap = store.getSnapshotForCompany('co_1', 'admin_1', { includeAdminDetails: true });
  assert.equal(snap.persistenceMode, PERSISTENCE_MODE);
  assert.equal(snap.persistent, false);
  assert.equal(snap.singleInstanceOnly, true);
  assert.equal(snap.resetsOnRestart, true);
  assert.equal(snap.webhookStatuses?.[0].status, 'read');
  assert.equal(snap.events?.[0].maskedPhone, '+91••••3210');

  const nonAdminSnap = store.getSnapshotForCompany('co_1', 'u1', { includeAdminDetails: false });
  assert.equal(nonAdminSnap.events, undefined);
  assert.equal(nonAdminSnap.webhookStatuses, undefined);
});
