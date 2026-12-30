import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteCompanyGmailToken,
  getCompanyGmailTokenStatus,
  inspectVaultEntryForTest,
  retrieveCompanyGmailToken,
  storeCompanyGmailToken,
} from './companyTokenVault';

const TEST_SECRET = 'company-vault-test-key-at-least-32-chars';

test('companyTokenVault encrypts tokens at rest and isolates companies strictly', () => {
  const rawTokenA = 'ya29.companyA_super_secret_oauth_token_123456789';
  const rawTokenB = 'ya29.companyB_different_oauth_token_987654321';

  const statusA = storeCompanyGmailToken(
    'co_alpha_01',
    {
      accessToken: rawTokenA,
      gmailAddress: 'Alerts@Alpha.com',
      connectedByUid: 'uid_admin_a',
      connectedByEmail: 'alice@alpha.com',
    },
    TEST_SECRET
  );
  storeCompanyGmailToken(
    'co_beta_02',
    {
      accessToken: rawTokenB,
      gmailAddress: 'ops@beta.com',
      connectedByUid: 'uid_admin_b',
      connectedByEmail: 'bob@beta.com',
    },
    TEST_SECRET
  );

  // Raw token never stored in plaintext
  const inspected = inspectVaultEntryForTest('co_alpha_01');
  assert.ok(inspected);
  assert.equal(inspected.hasRawToken(rawTokenA), false);

  // Status endpoint metadata never exposes token
  const pubStatus = getCompanyGmailTokenStatus('co_alpha_01');
  assert.equal(pubStatus.tokenActive, true);
  assert.equal(pubStatus.gmailAddress, 'alerts@alpha.com');
  assert.equal(JSON.stringify(pubStatus).includes(rawTokenA), false);
  assert.equal(statusA.companyId, 'co_alpha_01');

  // Strict company isolation
  assert.equal(
    retrieveCompanyGmailToken('co_alpha_01', { secretOverride: TEST_SECRET })?.accessToken,
    rawTokenA
  );
  assert.equal(
    retrieveCompanyGmailToken('co_beta_02', { secretOverride: TEST_SECRET })?.accessToken,
    rawTokenB
  );

  // Wrong encryption key cannot decrypt and safely fails closed
  assert.equal(
    retrieveCompanyGmailToken('co_alpha_01', { secretOverride: 'wrong-key-value-1234567890123456' }),
    null
  );

  // Expired token returns inactive and is purged
  assert.equal(
    getCompanyGmailTokenStatus('co_beta_02', Date.now() + 2 * 60 * 60 * 1000).tokenActive,
    false
  );
  assert.equal(retrieveCompanyGmailToken('co_beta_02', { secretOverride: TEST_SECRET }), null);

  deleteCompanyGmailToken('co_alpha_01');
});

test('companyTokenVault encrypts refresh tokens, persists safely to disk, and refreshes access tokens', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const {
    refreshCompanyGmailAccessToken,
    reloadVaultFromDiskForTest,
    setCompanyGmailLastError,
  } = await import('./companyTokenVault');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'i2wa-vault-test-'));
  const vaultFile = path.join(tmpDir, 'company_gmail_vault.enc.json');
  const rawAccess = 'ya29.initial_access_token_abcdef123456';
  const rawRefresh = '1//0g_super_secret_refresh_token_999999';
  const rotatedAccess = 'ya29.rotated_fresh_access_token_xyz987';

  try {
    const saved = storeCompanyGmailToken(
      'co_persist_01',
      {
        accessToken: rawAccess,
        refreshToken: rawRefresh,
        gmailAddress: 'Shared@Company.com',
        connectedByUid: 'uid_owner',
        connectedByEmail: 'owner@company.com',
        ttlMs: 60_000,
      },
      TEST_SECRET,
      { vaultPathOverride: vaultFile }
    );
    assert.equal(saved.hasRefreshToken, true);
    assert.equal(saved.persistentVault, true);

    // Persisted file must NOT contain plaintext access or refresh token
    const rawDisk = fs.readFileSync(vaultFile, 'utf8');
    assert.equal(rawDisk.includes(rawAccess), false);
    assert.equal(rawDisk.includes(rawRefresh), false);

    // Simulate server restart and reload encrypted vault
    reloadVaultFromDiskForTest(vaultFile);
    const pubStatus = getCompanyGmailTokenStatus('co_persist_01', Date.now(), {
      vaultPathOverride: vaultFile,
    });
    assert.equal(pubStatus.tokenActive, true);
    assert.equal(pubStatus.hasRefreshToken, true);
    assert.equal(pubStatus.syncState, 'connected');
    assert.equal(JSON.stringify(pubStatus).includes(rawRefresh), false);

    // Last sync error surfaces 'failed' state accurately
    setCompanyGmailLastError('co_persist_01', 'Temporary Gmail timeout');
    assert.equal(getCompanyGmailTokenStatus('co_persist_01').syncState, 'failed');

    // Auto-refresh uses encrypted refresh token and updates stored access token
    const refreshed = await refreshCompanyGmailAccessToken('co_persist_01', {
      secretOverride: TEST_SECRET,
      vaultPathOverride: vaultFile,
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      forceRefresh: true,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ access_token: rotatedAccess, expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    });
    assert.equal(refreshed?.accessToken, rotatedAccess);
    assert.equal(getCompanyGmailTokenStatus('co_persist_01').syncState, 'connected');

    // Guard: never persist into WhatsApp /data/sessions path
    const blocked = storeCompanyGmailToken(
      'co_persist_02',
      {
        accessToken: rawAccess,
        gmailAddress: 'ops@company.com',
        connectedByUid: 'uid_owner',
        connectedByEmail: 'owner@company.com',
      },
      TEST_SECRET,
      { vaultPathOverride: '/data/sessions/should-not-write.json' }
    );
    assert.equal(blocked.persistentVault, false);

    deleteCompanyGmailToken('co_persist_01', { vaultPathOverride: vaultFile });
    deleteCompanyGmailToken('co_persist_02');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

