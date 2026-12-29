import { getApps, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  inMemoryPersistence,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'] as const;

const app = getApps().find((a) => a.name === '[DEFAULT]') || initializeApp(firebaseConfig);

function createResilientFirestore(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        experimentalForceLongPolling: true,
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createResilientFirestore();
export const auth = getAuth(app);

export function isFirestoreOfflineError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code || '').toLowerCase();
  if (code === 'unavailable') return true;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    msg.includes('client is offline') ||
    msg.includes('failed to get document because the client is offline') ||
    msg.includes('could not reach cloud firestore backend')
  );
}

export async function ensureFirestoreOnline(): Promise<void> {
  try {
    await enableNetwork(db);
  } catch {
    // Ignore transient enableNetwork errors; subsequent operation will retry/report clearly
  }
}

export async function retryOnOffline<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isFirestoreOfflineError(err)) {
        throw err;
      }
      attempt += 1;
      await ensureFirestoreOnline();
      await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 450 : 1000));
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    void ensureFirestoreOnline();
  });
}

// Secondary isolated Firebase Auth instance used ONLY to obtain Gmail read-only OAuth tokens
// without mutating the primary SaaS user session (auth.currentUser).
const gmailOAuthApp =
  getApps().find((a) => a.name === 'gmailOAuth') || initializeApp(firebaseConfig, 'gmailOAuth');
const gmailAuth = getAuth(gmailOAuthApp);
void setPersistence(gmailAuth, inMemoryPersistence).catch(() => {});

function createGmailGoogleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of GMAIL_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

// Keep Google Gmail OAuth access token strictly in JS memory — never localStorage/sessionStorage/Firestore
let cachedGmailAccessToken: string | null = null;
let cachedGmailEmail: string | null = null;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      await ensureFirestoreOnline();
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
        return true;
      } catch {
        console.warn('Firestore appears temporarily offline — retrying automatically when online.');
        return false;
      }
    }
    return true;
  }
}

void testConnection();

export function formatFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Sign in or reset your password instead.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email address or password.';
    case 'auth/weak-password':
      return 'Choose a stronger password with at least 6 characters.';
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes and try again.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in popup was closed before finishing.';
    case 'auth/popup-blocked':
      return 'Browser blocked the sign-in popup. Allow popups for this site and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password authentication is not enabled yet in Firebase Console (Authentication → Sign-in method).';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  }
}

export function initAuth(onUserChanged: (user: User | null) => void) {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      cachedGmailAccessToken = null;
      cachedGmailEmail = null;
    }
    onUserChanged(user);
  });
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  if (!auth.currentUser) return null;
  return auth.currentUser.getIdToken(forceRefresh);
}

export async function registerWithEmailPassword(
  name: string,
  email: string,
  password: string
): Promise<User> {
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
  if (cleanName) {
    await updateProfile(cred.user, { displayName: cleanName.slice(0, 120) });
  }
  await sendEmailVerification(cred.user);
  return cred.user;
}

export async function loginWithEmailPassword(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  return cred.user;
}

export async function resetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim().toLowerCase());
}

export async function resendVerificationEmail(): Promise<void> {
  if (!auth.currentUser) {
    throw new Error('Sign in first to resend the verification email.');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function reloadCurrentUser(): Promise<{ user: User | null; emailVerified: boolean }> {
  if (!auth.currentUser) {
    return { user: null, emailVerified: false };
  }
  await auth.currentUser.reload();
  if (auth.currentUser.emailVerified) {
    await auth.currentUser.getIdToken(true);
  }
  return {
    user: auth.currentUser,
    emailVerified: Boolean(auth.currentUser.emailVerified),
  };
}

export async function googleSignIn(): Promise<{
  user: User;
  gmailAccessToken: string | null;
  gmailEmail: string | null;
}> {
  const result = await signInWithPopup(auth, createGmailGoogleProvider());
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const gmailAccessToken = credential?.accessToken || null;
  const gmailEmail = result.user.email || null;
  if (gmailAccessToken) {
    cachedGmailAccessToken = gmailAccessToken;
    cachedGmailEmail = gmailEmail;
  }
  return { user: result.user, gmailAccessToken, gmailEmail };
}

/**
 * Connects or reconnects a Gmail inbox via Google OAuth using the isolated gmailOAuth app
 * so the active Firebase SaaS account (including Email/Password users) is never overwritten.
 */
export async function connectGmailAccount(): Promise<{
  gmailAccessToken: string;
  gmailEmail: string;
}> {
  const result = await signInWithPopup(gmailAuth, createGmailGoogleProvider());
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken;
  const email = result.user.email || '';
  await signOut(gmailAuth).catch(() => {});
  if (!accessToken) {
    throw new Error('Google sign-in completed, but Gmail read-only permission was not granted.');
  }
  cachedGmailAccessToken = accessToken;
  cachedGmailEmail = email;
  return { gmailAccessToken: accessToken, gmailEmail: email };
}

export function getGmailAccessToken(): string | null {
  return cachedGmailAccessToken;
}

export function getGmailConnectedEmail(): string | null {
  return cachedGmailEmail;
}

export function clearGmailAccessToken(): void {
  cachedGmailAccessToken = null;
  cachedGmailEmail = null;
}

export async function logoutUser(): Promise<void> {
  cachedGmailAccessToken = null;
  cachedGmailEmail = null;
  await signOut(gmailAuth).catch(() => {});
  await signOut(auth);
}
