import test from 'node:test';
import assert from 'node:assert/strict';
import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest } from './auth';
import { checkCompanyMembershipViaRest, requireCompanyAccess } from './companyAuth';

const FAKE_ID_TOKEN = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.public-user-test-token-payload.signature';

function createMockRes() {
  let statusCode = 200;
  let body: Record<string, unknown> = {};
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

function makeReq(overrides: Partial<AuthenticatedRequest> = {}): AuthenticatedRequest {
  return {
    params: { companyId: 'co_1234567890abcdef' },
    authUser: {
      uid: 'public_user_uid_1',
      email: 'visitor@example.com',
      emailVerified: true,
      isAdminClaim: false,
      legacyGoogleSubIds: [],
    },
    firebaseIdToken: FAKE_ID_TOKEN,
    ...overrides,
  } as unknown as AuthenticatedRequest;
}

test('requireCompanyAccess rejects unauthenticated or unverified callers with 401', async () => {
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const mw = requireCompanyAccess('member', {
    projectId: 'proj-test',
    databaseId: 'db-test',
    rawAdminEmails: 'admin@example.com',
  });

  const m1 = createMockRes();
  await mw(makeReq({ authUser: undefined }), m1.res, next);
  assert.equal(nextCalled, false);
  assert.equal(m1.getStatus(), 401);
  assert.equal(m1.getBody().code, 'FIREBASE_AUTH_MISSING');

  const m2 = createMockRes();
  await mw(
    makeReq({
      authUser: {
        uid: 'unverified_admin',
        email: 'admin@example.com',
        emailVerified: false,
        isAdminClaim: false,
        legacyGoogleSubIds: [],
      },
    }),
    m2.res,
    next
  );
  assert.equal(nextCalled, false);
  assert.equal(m2.getStatus(), 401);
});

test('requireCompanyAccess rejects malformed companyId with 400', async () => {
  const mw = requireCompanyAccess('admin', {
    projectId: 'proj-test',
    databaseId: 'db-test',
    rawAdminEmails: 'admin@example.com',
  });
  const m = createMockRes();
  let nextCalled = false;
  await mw(makeReq({ params: { companyId: '../escape' } }), m.res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(m.getStatus(), 400);
});

test('requireCompanyAccess blocks public non-member from reading or hijacking a company workspace (403)', async () => {
  let seenAuthHeader = '';
  const mockFetch: typeof fetch = async (_url, init) => {
    const headers = init?.headers as Record<string, string>;
    seenAuthHeader = headers?.Authorization || '';
    return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
  };

  for (const level of ['member', 'admin'] as const) {
    const mw = requireCompanyAccess(level, {
      projectId: 'proj-test',
      databaseId: 'db-test',
      rawAdminEmails: 'admin@example.com',
      fetchImpl: mockFetch,
    });
    const m = createMockRes();
    let nextCalled = false;
    await mw(makeReq(), m.res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(m.getStatus(), 403);
    assert.equal(m.getBody().code, 'FORBIDDEN_COMPANY_ACCESS');
    assert.equal(seenAuthHeader, `Bearer ${FAKE_ID_TOKEN}`);
    assert.equal(JSON.stringify(m.getBody()).includes(FAKE_ID_TOKEN), false);
  }
});

test('requireCompanyAccess allows active team_member on member routes but denies admin routes', async () => {
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        fields: {
          status: { stringValue: 'active' },
          role: { stringValue: 'team_member' },
        },
      }),
      { status: 200 }
    );

  const memberMw = requireCompanyAccess('member', {
    projectId: 'proj-test',
    databaseId: 'db-test',
    rawAdminEmails: 'admin@example.com',
    fetchImpl: mockFetch,
  });
  const m1 = createMockRes();
  let memberAllowed = false;
  await memberMw(makeReq(), m1.res, () => {
    memberAllowed = true;
  });
  assert.equal(memberAllowed, true);

  const adminMw = requireCompanyAccess('admin', {
    projectId: 'proj-test',
    databaseId: 'db-test',
    rawAdminEmails: 'admin@example.com',
    fetchImpl: mockFetch,
  });
  const m2 = createMockRes();
  let adminAllowed = false;
  await adminMw(makeReq(), m2.res, () => {
    adminAllowed = true;
  });
  assert.equal(adminAllowed, false);
  assert.equal(m2.getStatus(), 403);
});

test('requireCompanyAccess denies inactive company_admin and allows active company_admin', async () => {
  const inactiveFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        fields: {
          status: { stringValue: 'inactive' },
          role: { stringValue: 'company_admin' },
        },
      }),
      { status: 200 }
    );

  const inactiveRes = await checkCompanyMembershipViaRest({
    companyId: 'co_1234567890abcdef',
    uid: 'uid_inactive',
    firebaseIdToken: FAKE_ID_TOKEN,
    requiredLevel: 'member',
    projectId: 'proj-test',
    databaseId: 'db-test',
    fetchImpl: inactiveFetch,
  });
  assert.equal(inactiveRes.allowed, false);
  assert.equal(inactiveRes.isCompanyAdmin, false);

  const activeAdminFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        fields: {
          status: { stringValue: 'active' },
          role: { stringValue: 'company_admin' },
        },
      }),
      { status: 200 }
    );

  const mw = requireCompanyAccess('admin', {
    projectId: 'proj-test',
    databaseId: 'db-test',
    rawAdminEmails: 'admin@example.com',
    fetchImpl: activeAdminFetch,
  });
  const m = createMockRes();
  let allowed = false;
  await mw(makeReq(), m.res, () => {
    allowed = true;
  });
  assert.equal(allowed, true);
});

test('requireCompanyAccess permits verified platform admin and fails closed on Firestore errors', async () => {
  const failingFetch: typeof fetch = async () => {
    throw new Error('Network error');
  };

  // Verified platform admin passes without needing Firestore REST lookup
  const adminMw = requireCompanyAccess('admin', {
    projectId: 'proj-test',
    databaseId: 'db-test',
    rawAdminEmails: 'platform-admin@example.com',
    fetchImpl: failingFetch,
  });
  const m1 = createMockRes();
  let platformAllowed = false;
  await adminMw(
    makeReq({
      authUser: {
        uid: 'platform_admin_uid',
        email: 'platform-admin@example.com',
        emailVerified: true,
        isAdminClaim: false,
        legacyGoogleSubIds: [],
      },
    }),
    m1.res,
    () => {
      platformAllowed = true;
    }
  );
  assert.equal(platformAllowed, true);

  // Regular public user fails closed (503) when Firestore REST is unreachable
  const m2 = createMockRes();
  let publicAllowed = false;
  await adminMw(makeReq(), m2.res, () => {
    publicAllowed = true;
  });
  assert.equal(publicAllowed, false);
  assert.equal(m2.getStatus(), 503);
  assert.equal(m2.getBody().code, 'COMPANY_AUTH_UNAVAILABLE');
});

test('checkCompanyMembershipViaRest targets the configured project and database URL safely', async () => {
  let requestedUrl = '';
  const mockFetch: typeof fetch = async (url) => {
    requestedUrl = String(url);
    return new Response(
      JSON.stringify({
        fields: {
          status: { stringValue: 'active' },
          role: { stringValue: 'company_admin' },
        },
      }),
      { status: 200 }
    );
  };

  const result = await checkCompanyMembershipViaRest({
    companyId: 'co_alpha123',
    uid: 'user_xyz',
    firebaseIdToken: FAKE_ID_TOKEN,
    requiredLevel: 'admin',
    projectId: 'gen-lang-client-0996116698',
    databaseId: 'ai-studio-c4d87ab3-6599-44bd-a619-b2981711c9fd',
    fetchImpl: mockFetch,
  });
  assert.equal(result.allowed, true);
  assert.equal(
    requestedUrl,
    'https://firestore.googleapis.com/v1/projects/gen-lang-client-0996116698/databases/ai-studio-c4d87ab3-6599-44bd-a619-b2981711c9fd/documents/companies/co_alpha123/members/user_xyz'
  );
});
