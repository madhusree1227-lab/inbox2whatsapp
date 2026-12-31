import type { NextFunction, Response } from 'express';
import {
  isAdminUser,
  resolveFirebaseProjectId,
  resolveFirestoreDatabaseId,
  type AuthenticatedRequest,
} from './auth';

export type CompanyAccessLevel = 'member' | 'admin';

export interface CompanyMembershipCheckResult {
  allowed: boolean;
  isActiveMember: boolean;
  isCompanyAdmin: boolean;
  role: string;
  unavailable?: boolean;
}

const VALID_COMPANY_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;

interface FirestoreStringField {
  stringValue?: string;
}

interface FirestoreDocumentResponse {
  fields?: {
    status?: FirestoreStringField;
    role?: FirestoreStringField;
  };
}

/**
 * Verifies a caller's membership in `companies/{companyId}/members/{uid}` by forwarding
 * the caller's own verified Firebase ID token to the Firestore REST API.
 * Firestore Security Rules themselves enforce read access (no service account required),
 * and any error or missing document fails closed.
 */
export async function checkCompanyMembershipViaRest(params: {
  companyId: string;
  uid: string;
  firebaseIdToken: string;
  requiredLevel: CompanyAccessLevel;
  projectId?: string;
  databaseId?: string;
  fetchImpl?: typeof fetch;
}): Promise<CompanyMembershipCheckResult> {
  const { companyId, uid, firebaseIdToken, requiredLevel } = params;
  const doFetch = params.fetchImpl ?? fetch;

  let projectId: string;
  let databaseId: string;
  try {
    projectId = params.projectId || resolveFirebaseProjectId();
    databaseId = params.databaseId || resolveFirestoreDatabaseId();
  } catch {
    return {
      allowed: false,
      isActiveMember: false,
      isCompanyAdmin: false,
      role: '',
      unavailable: true,
    };
  }

  const encodedDb = encodeURIComponent(databaseId);
  const encodedProject = encodeURIComponent(projectId);
  const encodedCompany = encodeURIComponent(companyId);
  const encodedUid = encodeURIComponent(uid);
  const url = `https://firestore.googleapis.com/v1/projects/${encodedProject}/databases/${encodedDb}/documents/companies/${encodedCompany}/members/${encodedUid}`;

  try {
    const resp = await doFetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${firebaseIdToken}`,
      },
      signal: AbortSignal.timeout(8000),
    });

    if (resp.status === 404 || resp.status === 403 || resp.status === 401) {
      return {
        allowed: false,
        isActiveMember: false,
        isCompanyAdmin: false,
        role: '',
      };
    }

    if (!resp.ok) {
      return {
        allowed: false,
        isActiveMember: false,
        isCompanyAdmin: false,
        role: '',
        unavailable: true,
      };
    }

    const doc = (await resp.json().catch(() => null)) as FirestoreDocumentResponse | null;
    const status = typeof doc?.fields?.status?.stringValue === 'string' ? doc.fields.status.stringValue.trim() : '';
    const role = typeof doc?.fields?.role?.stringValue === 'string' ? doc.fields.role.stringValue.trim() : '';

    const isActiveMember = status === 'active';
    const isCompanyAdmin = isActiveMember && role === 'company_admin';
    const allowed = requiredLevel === 'admin' ? isCompanyAdmin : isActiveMember;

    return {
      allowed,
      isActiveMember,
      isCompanyAdmin,
      role,
    };
  } catch {
    return {
      allowed: false,
      isActiveMember: false,
      isCompanyAdmin: false,
      role: '',
      unavailable: true,
    };
  }
}

export function requireCompanyAccess(
  requiredLevel: CompanyAccessLevel,
  options: {
    fetchImpl?: typeof fetch;
    projectId?: string;
    databaseId?: string;
    rawAdminEmails?: string;
  } = {}
) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const user = req.authUser;
    if (!user || !user.emailVerified) {
      res.status(401).json({
        error: 'Authentication required. Please sign in.',
        code: 'FIREBASE_AUTH_MISSING',
      });
      return;
    }

    const companyId = String(req.params?.companyId || '').trim();
    if (!VALID_COMPANY_ID_RE.test(companyId)) {
      res.status(400).json({ error: 'Invalid company identifier.' });
      return;
    }

    // Verified platform administrators retain oversight across company workspaces.
    if (isAdminUser(user, options.rawAdminEmails)) {
      next();
      return;
    }

    const idToken = req.firebaseIdToken || '';
    if (!idToken || idToken.length < 20) {
      res.status(401).json({
        error: 'Authentication token required. Please sign in again.',
        code: 'FIREBASE_AUTH_MISSING',
      });
      return;
    }

    const result = await checkCompanyMembershipViaRest({
      companyId,
      uid: user.uid,
      firebaseIdToken: idToken,
      requiredLevel,
      projectId: options.projectId,
      databaseId: options.databaseId,
      fetchImpl: options.fetchImpl,
    });

    if (result.unavailable) {
      res.status(503).json({
        error: 'Unable to verify organization permissions right now. Please try again shortly.',
        code: 'COMPANY_AUTH_UNAVAILABLE',
      });
      return;
    }

    if (!result.allowed) {
      res.status(403).json({
        error:
          requiredLevel === 'admin'
            ? 'Company administrator access is required for this organization.'
            : 'You do not have access to this organization workspace.',
        code: 'FORBIDDEN_COMPANY_ACCESS',
      });
      return;
    }

    next();
  };
}
