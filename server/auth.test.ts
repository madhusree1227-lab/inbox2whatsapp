import test from 'node:test';
import assert from 'node:assert/strict';
import type { NextFunction, Response } from 'express';
import {
  describeAdminAccessMismatch,
  extractLegacyGoogleSubIds,
  findSpoofedUserId,
  isAdminUser,
  parseAdminEmails,
  requireAdmin,
  requireGmailAccessToken,
  VALID_USER_ID_RE,
  verifyFirebaseAuth,
  type AuthenticatedRequest,
} from './auth';

function createMockResponse() {
  let statusCode = 200;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body as Record<string, unknown>,
  };
}

test('VALID_USER_ID_RE enforces safe user ID bounds', () => {
  assert.equal(VALID_USER_ID_RE.test('uid_abc-123'), true);
  assert.equal(VALID_USER_ID_RE.test('../escape'), false);
  assert.equal(VALID_USER_ID_RE.test('user/sub'), false);
  assert.equal(VALID_USER_ID_RE.test(''), false);
  assert.equal(VALID_USER_ID_RE.test('a'.repeat(129)), false);
});

test('extractLegacyGoogleSubIds pulls unique valid Google sub IDs different from Firebase UID', () => {
  const subs = extractLegacyGoogleSubIds({
    uid: 'firebaseUid123',
    firebase: {
      identities: {
        'google.com': ['106241798394609276741', 'firebaseUid123', '106241798394609276741', '../bad'],
      },
      sign_in_provider: 'google.com',
    },
  });
  assert.deepEqual(subs, ['106241798394609276741']);

  assert.deepEqual(extractLegacyGoogleSubIds({ uid: 'abc' }), []);
});

test('findSpoofedUserId blocks mismatched body, query, params, or x-user-id headers', () => {
  assert.equal(
    findSpoofedUserId(
      { body: { userId: 'uid_owner' }, query: {}, params: {}, headers: {} },
      'uid_owner'
    ),
    null
  );
  assert.equal(
    findSpoofedUserId(
      { body: { userId: 'uid_victim' }, query: {}, params: {}, headers: {} },
      'uid_owner'
    ),
    'uid_victim'
  );
  assert.equal(
    findSpoofedUserId(
      { body: {}, query: { uid: 'uid_victim' }, params: {}, headers: {} },
      'uid_owner'
    ),
    'uid_victim'
  );
  assert.equal(
    findSpoofedUserId(
      { body: {}, query: {}, params: {}, headers: { 'x-user-id': 'uid_victim' } },
      'uid_owner'
    ),
    'uid_victim'
  );
});

test('verifyFirebaseAuth rejects missing or malformed Bearer tokens with 401', async () => {
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };

  const mock1 = createMockResponse();
  await verifyFirebaseAuth({ headers: {} } as AuthenticatedRequest, mock1.res, next);
  assert.equal(nextCalled, false);
  assert.equal(mock1.getStatus(), 401);
  assert.equal(mock1.getBody().code, 'FIREBASE_AUTH_MISSING');

  const mock2 = createMockResponse();
  await verifyFirebaseAuth(
    { headers: { authorization: 'Bearer short' } } as AuthenticatedRequest,
    mock2.res,
    next
  );
  assert.equal(nextCalled, false);
  assert.equal(mock2.getStatus(), 401);
  assert.equal(mock2.getBody().code, 'FIREBASE_AUTH_INVALID');
});

test('requireGmailAccessToken enforces X-Gmail-Access-Token header without touching authUser', () => {
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };

  const missing = createMockResponse();
  requireGmailAccessToken({ headers: {} } as AuthenticatedRequest, missing.res, next);
  assert.equal(nextCalled, false);
  assert.equal(missing.getStatus(), 401);
  assert.equal(missing.getBody().code, 'GMAIL_TOKEN_MISSING');

  const req = {
    headers: { 'x-gmail-access-token': 'ya29.a0AfH6SMValidLookingTokenString12345' },
  } as unknown as AuthenticatedRequest;
  const ok = createMockResponse();
  requireGmailAccessToken(req, ok.res, next);
  assert.equal(nextCalled, true);
  assert.equal(req.gmailAccessToken, 'ya29.a0AfH6SMValidLookingTokenString12345');
});

test('parseAdminEmails and isAdminUser enforce verified admin allowlist or custom claim', () => {
  assert.deepEqual(parseAdminEmails(' Admin@Example.com , invalid, ops@example.com '), [
    'admin@example.com',
    'ops@example.com',
  ]);

  assert.equal(
    isAdminUser(
      { uid: 'u1', email: 'ADMIN@example.com', emailVerified: true, legacyGoogleSubIds: [] },
      'admin@example.com'
    ),
    true
  );
  assert.equal(
    isAdminUser(
      { uid: 'u1', email: 'admin@example.com', emailVerified: false, legacyGoogleSubIds: [] },
      'admin@example.com'
    ),
    false
  );
  assert.equal(
    isAdminUser(
      { uid: 'u2', email: 'user@example.com', emailVerified: true, isAdminClaim: true, legacyGoogleSubIds: [] },
      ''
    ),
    true
  );
});

test('requireAdmin fails closed when unconfigured and rejects non-admin users with 403', () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  try {
    delete process.env.ADMIN_EMAILS;
    let nextCalled = false;
    const next: NextFunction = () => {
      nextCalled = true;
    };

    const unauth = createMockResponse();
    requireAdmin({} as AuthenticatedRequest, unauth.res, next);
    assert.equal(nextCalled, false);
    assert.equal(unauth.getStatus(), 401);

    const unconfigured = createMockResponse();
    requireAdmin(
      {
        authUser: { uid: 'u1', email: 'admin@example.com', emailVerified: true, legacyGoogleSubIds: [] },
      } as unknown as AuthenticatedRequest,
      unconfigured.res,
      next
    );
    assert.equal(nextCalled, false);
    assert.equal(unconfigured.getStatus(), 403);
    assert.equal(unconfigured.getBody().code, 'ADMIN_NOT_CONFIGURED');

    process.env.ADMIN_EMAILS = 'admin@example.com';
    const nonAdmin = createMockResponse();
    requireAdmin(
      {
        authUser: { uid: 'u2', email: 'other@example.com', emailVerified: true, legacyGoogleSubIds: [] },
      } as unknown as AuthenticatedRequest,
      nonAdmin.res,
      next
    );
    assert.equal(nextCalled, false);
    assert.equal(nonAdmin.getStatus(), 403);
    assert.equal(nonAdmin.getBody().code, 'FORBIDDEN_ADMIN_ONLY');

    const okAdmin = createMockResponse();
    requireAdmin(
      {
        authUser: { uid: 'u1', email: 'Admin@Example.com', emailVerified: true, legacyGoogleSubIds: [] },
      } as unknown as AuthenticatedRequest,
      okAdmin.res,
      next
    );
    assert.equal(nextCalled, true);

    nextCalled = false;
    const okClaim = createMockResponse();
    requireAdmin(
      {
        authUser: { uid: 'u3', email: 'other@example.com', emailVerified: true, isAdminClaim: true, legacyGoogleSubIds: [] },
      } as unknown as AuthenticatedRequest,
      okClaim.res,
      next
    );
    assert.equal(nextCalled, true);
  } finally {
    if (prevAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prevAdminEmails;
  }
});

test('parseAdminEmails strips quotes, handles semicolons/newlines, and removes invisible Unicode characters', () => {
  assert.deepEqual(parseAdminEmails('"Admin@Example.com"'), ['admin@example.com']);
  assert.deepEqual(parseAdminEmails("'admin@example.com'"), ['admin@example.com']);
  assert.deepEqual(parseAdminEmails('`admin@example.com`'), ['admin@example.com']);
  assert.deepEqual(parseAdminEmails('\u201Cadmin@example.com\u201D, \u2018ops@example.com\u2019'), [
    'admin@example.com',
    'ops@example.com',
  ]);
  assert.deepEqual(parseAdminEmails('admin@example.com;ops@example.com\nlead@example.com'), [
    'admin@example.com',
    'ops@example.com',
    'lead@example.com',
  ]);
  assert.deepEqual(parseAdminEmails('\uFEFF\u200Badmin@example.com\u00A0\u2060'), ['admin@example.com']);
  // Malformed entries must NOT be treated as valid configured emails
  assert.deepEqual(parseAdminEmails('not-an-email, @missinglocal, missingtld@localhost'), []);

  // Quoted env string matches verified token email cleanly, while unverified or different emails stay denied
  assert.equal(
    isAdminUser(
      { uid: 'u1', email: 'Admin@Example.com', emailVerified: true, legacyGoogleSubIds: [] },
      '"admin@example.com"'
    ),
    true
  );
  assert.equal(
    isAdminUser(
      { uid: 'u1', email: 'admin@example.com', emailVerified: false, legacyGoogleSubIds: [] },
      '"admin@example.com"'
    ),
    false
  );
  assert.equal(
    isAdminUser(
      { uid: 'u2', email: 'other@example.com', emailVerified: true, legacyGoogleSubIds: [] },
      '"admin@example.com"'
    ),
    false
  );
});

test('describeAdminAccessMismatch reports accurate non-PII flags deterministically across repeated calls', () => {
  const user = { uid: 'u1', email: 'other@googlemail.com', emailVerified: true, legacyGoogleSubIds: [] };
  const raw = '"\u200Bsecret-admin@example.com;ops@example.com"';

  const first = describeAdminAccessMismatch(user, raw);
  const second = describeAdminAccessMismatch(user, raw);
  assert.deepEqual(first, second);

  assert.equal(first.rawPresent, true);
  assert.equal(first.rawHadQuotes, true);
  assert.equal(first.rawHadSemicolon, true);
  assert.equal(first.rawHadInvisibleUnicode, true);
  assert.equal(first.parsedEntryCount, 2);
  assert.equal(first.tokenEmailPresent, true);
  assert.equal(first.tokenEmailVerified, true);
  assert.equal(first.tokenEmailDomainMatches, false);
  assert.equal(first.tokenEmailHasGooglemail, true);
  assert.equal(first.isAdminClaim, false);
  assert.equal(first.exactMatch, false);

  const serialized = JSON.stringify(first);
  assert.equal(serialized.includes('secret-admin@example.com'), false);
  assert.equal(serialized.includes('other@googlemail.com'), false);
});

test('parseAdminEmails handles escaped quotes, key prefix, mailto, JSON array, literal escapes, and bidi chars safely', () => {
  assert.deepEqual(parseAdminEmails('\\"Admin@Example.com\\"'), ['admin@example.com']);
  assert.deepEqual(parseAdminEmails('ADMIN_EMAILS="admin@example.com, ops@example.com"'), [
    'admin@example.com',
    'ops@example.com',
  ]);
  assert.deepEqual(parseAdminEmails('mailto:Admin@Example.com'), ['admin@example.com']);
  assert.deepEqual(parseAdminEmails('["admin@example.com", "ops@example.com", "admin@example.com"]'), [
    'admin@example.com',
    'ops@example.com',
  ]);
  assert.deepEqual(parseAdminEmails('admin@example.com\\nops@example.com'), [
    'admin@example.com',
    'ops@example.com',
  ]);
  assert.deepEqual(parseAdminEmails('\u200E\u00ADadmin@example.com\u200F\u2060'), ['admin@example.com']);

  // Malformed values with =, :, \, [, ], or angle brackets must fail closed (never flip configured=true)
  assert.deepEqual(parseAdminEmails('bad=value@example.com, foo:bar@example.com, a\\b@example.com'), []);
  assert.deepEqual(parseAdminEmails('Admin <admin@example.com>'), []);
});

test('isAdminUser matches verified googlemail.com alias safely while keeping strict rejection for others', () => {
  assert.equal(
    isAdminUser(
      { uid: 'u1', email: 'owner@googlemail.com', emailVerified: true, legacyGoogleSubIds: [] },
      'owner@gmail.com'
    ),
    true
  );
  assert.equal(
    isAdminUser(
      { uid: 'u1', email: 'owner@gmail.com', emailVerified: true, legacyGoogleSubIds: [] },
      'owner@googlemail.com'
    ),
    true
  );
  assert.equal(
    isAdminUser(
      { uid: 'u1', email: 'owner@googlemail.com', emailVerified: false, legacyGoogleSubIds: [] },
      'owner@gmail.com'
    ),
    false
  );
  assert.equal(
    isAdminUser(
      { uid: 'u2', email: 'other@googlemail.com', emailVerified: true, legacyGoogleSubIds: [] },
      'owner@gmail.com'
    ),
    false
  );
  // Dot variants stay fail-closed for matching but are flagged in diagnostics
  assert.equal(
    isAdminUser(
      { uid: 'u1', email: 'first.last@gmail.com', emailVerified: true, legacyGoogleSubIds: [] },
      'firstlast@gmail.com'
    ),
    false
  );

  const diag = describeAdminAccessMismatch(
    { uid: 'u1', email: 'first.last@gmail.com', emailVerified: true, legacyGoogleSubIds: [] },
    'ADMIN_EMAILS=\\"firstlast@gmail.com\\"'
  );
  assert.equal(diag.tokenVerified, true);
  assert.equal(diag.rawHadKeyPrefix, true);
  assert.equal(diag.rawHadEscapedQuotes, true);
  assert.equal(diag.gmailDotVariantMatch, true);
  assert.equal(diag.tokenEmailDomainMatches, true);
  assert.equal(diag.exactMatch, false);
  assert.equal(diag.adminEnvConfigured, true);
  assert.equal(JSON.stringify(diag).includes('first.last'), false);
  assert.equal(JSON.stringify(diag).includes('firstlast'), false);
});


