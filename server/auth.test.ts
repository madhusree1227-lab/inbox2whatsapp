import test from 'node:test';
import assert from 'node:assert/strict';
import type { NextFunction, Response } from 'express';
import {
  extractLegacyGoogleSubIds,
  findSpoofedUserId,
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
