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
