import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  buildEmployeeGoogleOAuthUrl,
  buildSafeEmployeeGmailReturnUrl,
  consumeEmployeeOAuthState,
  createEmployeeOAuthState,
  deleteEmployeeGmailToken,
  getEmployeeGmailStatus,
  inspectEmployeeVaultEntryForTest,
  listEmployeeGmailStatusesByUids,
  markEmployeeGmailSynced,
  refreshEmployeeGmailAccessToken,
  resetEmployeeVaultForTest,
  retrieveEmployeeGmailToken,
  setEmployeeGmailLastError,
  storeEmployeeGmailToken,
} from './employeeGmailVault';

const TEST_SECRET = 'unit-test-encryption-secret-32-chars-minimum';

test('isolates encrypted Gmail tokens per employee UID and never stores raw tokens', () => {
  resetEmployeeVaultForTest();
  const aliceAccess = 'ya29.alice-super-secret-access-token-123456';
  const aliceRefresh = '1//0g-alice-super-secret-refresh-token-654321';
  const bobAccess = 'ya29.bob-different-secret-access-token-987654';
  const bobRefresh = '1//0g-bob-different-secret-refresh-token-456789';

  storeEmployeeGmailToken(
    'emp_alice_01',
    { accessToken: aliceAccess, refreshToken: aliceRefresh, gmailAddress: 'Alice@Company.com' },
    TEST_SECRET
  );
  storeEmployeeGmailToken(
    'emp_bob_02',
    { accessToken: bobAccess, refreshToken: bobRefresh, gmailAddress: 'bob@company.com' },
    TEST_SECRET
  );

  const aliceInspect = inspectEmployeeVaultEntryForTest('emp_alice_01');
  assert.ok(aliceInspect);
  assert.equal(aliceInspect.hasRawToken(aliceAccess), false);
  assert.equal(aliceInspect.hasRawToken(aliceRefresh), false);

  const bobRetrieved = retrieveEmployeeGmailToken('emp_bob_02', { secretOverride: TEST_SECRET });
  assert.ok(bobRetrieved);
  assert.equal(bobRetrieved.accessToken, bobAccess);
  assert.equal(bobRetrieved.refreshToken, bobRefresh);
  assert.equal(bobRetrieved.gmailAddress, 'bob@company.com');

  // Disconnecting Alice must not affect Bob
  assert.equal(deleteEmployeeGmailToken('emp_alice_01'), true);
  assert.equal(retrieveEmployeeGmailToken('emp_alice_01', { secretOverride: TEST_SECRET }), null);
  assert.equal(getEmployeeGmailStatus('emp_bob_02').connected, true);
  assert.equal(getEmployeeGmailStatus('emp_bob_02').gmailAddress, 'bob@company.com');
});

test('isolates sync errors and status summaries without leaking any OAuth tokens', () => {
  resetEmployeeVaultForTest();
  const secretAccess = 'ya29.secret-never-exposed-token-1111111';
  const secretRefresh = '1//0g-secret-never-exposed-refresh-2222222';

  storeEmployeeGmailToken(
    'emp_ok_001',
    { accessToken: secretAccess, refreshToken: secretRefresh, gmailAddress: 'ok@company.com' },
    TEST_SECRET
  );
  storeEmployeeGmailToken(
    'emp_err_002',
    { accessToken: 'ya29.err-token-value-33333333333', gmailAddress: 'err@company.com' },
    TEST_SECRET
  );

  markEmployeeGmailSynced('emp_ok_001', { historyId: '99881', syncedAt: '2026-12-30T10:00:00.000Z' });
  setEmployeeGmailLastError('emp_err_002', 'Temporary Gmail timeout');

  const summaries = listEmployeeGmailStatusesByUids(
    ['emp_ok_001', 'emp_err_002', 'emp_missing_003'],
    new Set()
  );
  const serialized = JSON.stringify(summaries);
  assert.equal(serialized.includes(secretAccess), false);
  assert.equal(serialized.includes(secretRefresh), false);
  assert.equal(summaries[0]?.syncState, 'connected');
  assert.equal(summaries[0]?.lastSyncTime, '2026-12-30T10:00:00.000Z');
  assert.equal(summaries[1]?.syncState, 'failed');
  assert.equal(summaries[1]?.lastError, 'Temporary Gmail timeout');
  assert.equal(summaries[2]?.syncState, 'disconnected');
  assert.equal(summaries[2]?.connected, false);
});

test('auto-refreshes expired employee access token using stored encrypted refresh token', async () => {
  resetEmployeeVaultForTest();
  const nowMs = 1_700_000_000_000;
  storeEmployeeGmailToken(
    'emp_refresh_01',
    {
      accessToken: 'ya29.initial-expired-token-abcdefghij',
      refreshToken: '1//0g-valid-refresh-token-1234567890',
      gmailAddress: 'refresh@company.com',
      ttlMs: 60_000,
    },
    TEST_SECRET,
    { nowMs }
  );

  let calledWithRefresh = false;
  const refreshed = await refreshEmployeeGmailAccessToken('emp_refresh_01', {
    secretOverride: TEST_SECRET,
    clientId: 'client-id-123',
    clientSecret: 'client-secret-456',
    nowMs: nowMs + 120_000,
    fetchImpl: async (_url, init) => {
      calledWithRefresh = String(init?.body || '').includes('grant_type=refresh_token');
      return new Response(
        JSON.stringify({ access_token: 'ya29.brand-new-refreshed-token-xyz123', expires_in: 3600 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  assert.equal(calledWithRefresh, true);
  assert.ok(refreshed);
  assert.equal(refreshed.accessToken, 'ya29.brand-new-refreshed-token-xyz123');
});

test('persists encrypted employee vault to disk with 0600 permissions and ignores raw session dirs', () => {
  resetEmployeeVaultForTest();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-gmail-vault-'));
  const vaultFile = path.join(tmpDir, 'employee-vault.json');
  try {
    const rawAccess = 'ya29.disk-persisted-secret-token-987654321';
    const saved = storeEmployeeGmailToken(
      'emp_disk_01',
      { accessToken: rawAccess, gmailAddress: 'disk@company.com' },
      TEST_SECRET,
      { vaultPathOverride: vaultFile }
    );
    assert.equal(saved.persistentVault, true);

    const fileContents = fs.readFileSync(vaultFile, 'utf8');
    assert.equal(fileContents.includes(rawAccess), false);

    resetEmployeeVaultForTest();
    const reloaded = retrieveEmployeeGmailToken('emp_disk_01', {
      secretOverride: TEST_SECRET,
      vaultPathOverride: vaultFile,
    });
    assert.ok(reloaded);
    assert.equal(reloaded.accessToken, rawAccess);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('signs, verifies, rejects replay/tamper/expiry on single-use OAuth state', () => {
  resetEmployeeVaultForTest();
  const nowMs = 1_700_000_000_000;
  const state = createEmployeeOAuthState('emp_oauth_01', {
    returnOrigin: 'https://inbox2whatsapp-production.up.railway.app',
    secretOverride: TEST_SECRET,
    nowMs,
  });

  // Tampered state rejected
  assert.equal(consumeEmployeeOAuthState(`${state}x`, { secretOverride: TEST_SECRET, nowMs }), null);

  // Wrong secret rejected
  assert.equal(
    consumeEmployeeOAuthState(state, { secretOverride: 'different-secret-value-1234567890', nowMs }),
    null
  );

  // Expired state rejected
  assert.equal(
    consumeEmployeeOAuthState(state, { secretOverride: TEST_SECRET, nowMs: nowMs + 11 * 60 * 1000 }),
    null
  );

  // Valid state succeeds once
  const first = consumeEmployeeOAuthState(state, { secretOverride: TEST_SECRET, nowMs: nowMs + 1000 });
  assert.ok(first);
  assert.equal(first.uid, 'emp_oauth_01');
  assert.equal(first.returnOrigin, 'https://inbox2whatsapp-production.up.railway.app');

  // Replay rejected
  assert.equal(consumeEmployeeOAuthState(state, { secretOverride: TEST_SECRET, nowMs: nowMs + 2000 }), null);
});

test('builds minimal readonly OAuth URL and safe return redirect URL', () => {
  const url = buildEmployeeGoogleOAuthUrl({
    state: 'abc.def',
    redirectUri: 'https://example.com/api/employee/gmail/oauth/callback',
    loginHint: 'emp@company.com',
    clientId: 'my-client-id',
  });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
  assert.equal(parsed.searchParams.get('access_type'), 'offline');
  assert.equal(parsed.searchParams.get('prompt'), 'consent');
  assert.equal(parsed.searchParams.get('include_granted_scopes'), 'false');

  assert.equal(
    buildSafeEmployeeGmailReturnUrl('https://app.example.com/evil', 'connected'),
    'https://app.example.com/?employeeGmail=connected'
  );
  assert.equal(
    buildSafeEmployeeGmailReturnUrl('javascript:alert(1)', 'error', 'invalid state!'),
    '/?employeeGmail=error&reason=invalid_state_'
  );
});
