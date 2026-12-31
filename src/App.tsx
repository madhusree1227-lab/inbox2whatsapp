import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Inbox,
  Star,
  ShieldAlert,
  Bell,
  BarChart3,
  Settings,
  LogOut,
  Menu,
  X,
  CheckCircle2,
  AlertCircle,
  Users,
  RefreshCw,
  MailCheck,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  DEFAULT_USER_SETTINGS,
  type AdminAccessStatus,
  type AppView,
  type CriticalSoundPreset,
  type EmailClassification,
  type EmailRecord,
  type GmailConnectionMeta,
  type GmailSyncStats,
  type HealthStatus,
  type InAppAlertRecord,
  type NotificationRecord,
  type SoundPreset,
  type StoredPushSubscription,
  type UserSettings,
  type WhatsAppAdminDiagnosticsReport,
  type WhatsAppLiveState,
} from './types/app';
import {
  clearGmailAccessToken,
  connectGmailAccount,
  formatFirebaseAuthError,
  getFirebaseIdToken,
  getGmailAccessToken,
  googleSignIn,
  initAuth,
  loginWithEmailPassword,
  logoutUser,
  registerWithEmailPassword,
  reloadCurrentUser,
  resendVerificationEmail,
  resetPassword,
} from './lib/firebase';
import {
  clearAllInAppAlerts,
  deleteAllUserData,
  deletePushSubscription,
  loadEmails,
  loadGmailConnection,
  loadInAppAlerts,
  loadNotifications,
  loadPushSubscriptions,
  loadUserSettings,
  markAllInAppAlertsRead,
  markInAppAlertRead,
  overrideEmailClassification,
  saveEmailRecord,
  saveGmailConnection,
  saveInAppAlert,
  saveNotificationRecord,
  saveUserSettings,
  saveWhatsAppSessionMeta,
  upsertUserProfile,
} from './lib/firestoreStore';
import {
  ApiAuthError,
  classifyEmailApi,
  connectWhatsAppApi,
  disconnectWhatsAppApi,
  dispatchPushAlertApi,
  fetchAdminAccess,
  fetchAdminWhatsAppDiagnostics,
  fetchHealth,
  fetchWhatsAppStatus,
  isGmailTokenError,
  requestWhatsAppPairingCodeApi,
  sendTestPushApi,
  sendTestWhatsAppApi,
  sendWhatsAppMessageApi,
  syncGmailInbox,
  syncPushSubscriptionsApi,
} from './lib/apiClient';
import {
  connectEmployeeGmailToken,
  disconnectEmployeeGmail,
  fetchAdminEmployeesGmailStatus,
  fetchEmployeeGmailStatus,
  requestEmployeeGmailOAuthUrl,
  syncEmployeeGmailInbox,
} from './lib/employeeGmailApi';
import { updateOwnEmployeeGmailStatusMeta } from './lib/companyStore';
import {
  computeEmployeeGmailAdminStats,
  resolveEmployeeWhatsAppTarget,
} from './utils/employeeGmailMonitoring';
import type {
  AdminEmployeeGmailStatusSummary,
  BackendEmployeeGmailStatus,
} from './types/company';
import { normalizeRecipientPhone, validateRecipientPhone } from './utils/phone';
import {
  disableBrowserPushNotifications,
  enableBrowserPushNotifications,
  getActiveBrowserPushSubscription,
  registerNotificationServiceWorker,
  showForegroundBrowserNotification,
} from './lib/pushClient';
import {
  buildEmailDocId,
  buildNotificationId,
  evaluateNotificationEligibility,
  formatWhatsAppAlertMessage,
  isPermanentWhatsAppError,
} from './utils/notificationFormatter';
import {
  buildAlertId,
  buildSubscriptionId,
  detectBrowserPushCapabilities,
  evaluateAlertPriority,
  formatAlertTime,
  type BrowserPushCapabilities,
} from './utils/pushNotifications';
import {
  playEmailAlertSound,
  playPresetSound,
  shouldPlayWhatsAppAlertSound,
  unlockNotificationAudio,
} from './utils/notificationSound';
import { redactSensitiveSnippets } from './utils/emailParser';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SignedOutView } from './components/SignedOutView';
import { DashboardView } from './components/DashboardView';
import { EmailsView } from './components/EmailsView';
import { NotificationsView } from './components/NotificationsView';
import { AnalyticsView } from './components/AnalyticsView';
import { SettingsView, type WhatsAppTestResult } from './components/SettingsView';
import { PrivacyPolicyView } from './components/PrivacyPolicyView';
import { CompanyAlertsTab } from './components/company/CompanyAlertsTab';
import { TeamManagementView } from './components/TeamManagementView';
import { useCompanyWorkspace } from './hooks/useCompanyWorkspace';
import type { CompanyEmailFilterState } from './types/company';
import { isPrivacyRoute } from './utils/routes';

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'inbox', label: 'Mail Alerts', icon: Inbox },
  { id: 'important', label: 'Important Emails', icon: Star },
  { id: 'spam', label: 'Spam Detection', icon: ShieldAlert },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'team', label: 'Team Management', icon: Users },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/'
  );
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [userEmailVerified, setUserEmailVerified] = useState(false);
  const [gmailToken, setGmailToken] = useState<string | null>(null);
  const [connectingGmail, setConnectingGmail] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [authInfoNotice, setAuthInfoNotice] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<AppView>('dashboard');
  const [mailAlertsFilter, setMailAlertsFilter] = useState<Partial<CompanyEmailFilterState>>({});
  const [selectedMailAlertId, setSelectedMailAlertId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ kind: 'success' | 'info' | 'error'; text: string } | null>(null);

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [gmailMeta, setGmailMeta] = useState<GmailConnectionMeta | null>(null);
  const [whatsappState, setWhatsAppState] = useState<WhatsAppLiveState | null>(null);
  const [emails, setEmails] = useState<EmailRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [alerts, setAlerts] = useState<InAppAlertRecord[]>([]);
  const [alertBanners, setAlertBanners] = useState<InAppAlertRecord[]>([]);
  const [pushSubs, setPushSubs] = useState<StoredPushSubscription[]>([]);
  const [pushCaps, setPushCaps] = useState<BrowserPushCapabilities>(() =>
    detectBrowserPushCapabilities()
  );
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [testingPush, setTestingPush] = useState(false);
  const [selectedEmail, setSelectedEmail] = useState<EmailRecord | null>(null);
  const [pendingOpenEmailId, setPendingOpenEmailId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    return params.get('openEmail');
  });

  const [syncing, setSyncing] = useState(false);
  const [lastSyncStats, setLastSyncStats] = useState<GmailSyncStats | null>(null);
  const [whatsappBusy, setWhatsappBusy] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [testingWhatsApp, setTestingWhatsApp] = useState(false);
  const [lastTestResult, setLastTestResult] = useState<WhatsAppTestResult | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [adminAccess, setAdminAccess] = useState<AdminAccessStatus | null>(null);
  const [adminDiagnostics, setAdminDiagnostics] = useState<WhatsAppAdminDiagnosticsReport | null>(null);
  const [adminDiagBusy, setAdminDiagBusy] = useState(false);
  const [adminDiagError, setAdminDiagError] = useState<string | null>(null);
  const [employeeGmailStatus, setEmployeeGmailStatus] = useState<BackendEmployeeGmailStatus | null>(null);
  const [disconnectingEmployeeGmail, setDisconnectingEmployeeGmail] = useState(false);
  const [adminEmployeeGmailStatuses, setAdminEmployeeGmailStatuses] = useState<AdminEmployeeGmailStatusSummary[]>([]);
  const [loadingAdminEmployeeStatuses, setLoadingAdminEmployeeStatuses] = useState(false);
  const [reanalyzingId, setReanalyzingId] = useState<string | null>(null);
  const [sendingAlertId, setSendingAlertId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const bannerTimersRef = useRef<Map<string, number>>(new Map());
  const alertsRef = useRef<InAppAlertRecord[]>([]);
  const pushSubsRef = useRef<StoredPushSubscription[]>([]);
  const hydrateInFlightRef = useRef<{ uid: string; promise: Promise<void> } | null>(null);
  const hydratedUidRef = useRef<string | null>(null);

  useEffect(() => {
    alertsRef.current = alerts;
  }, [alerts]);

  useEffect(() => {
    pushSubsRef.current = pushSubs;
  }, [pushSubs]);

  const dismissBanner = useCallback((alertId: string) => {
    setAlertBanners((prev) => prev.filter((b) => b.alertId !== alertId));
    const timer = bannerTimersRef.current.get(alertId);
    if (timer) {
      window.clearTimeout(timer);
      bannerTimersRef.current.delete(alertId);
    }
  }, []);

  const pushBanner = useCallback(
    (alert: InAppAlertRecord) => {
      setAlertBanners((prev) => {
        const deduped = prev.filter((b) => b.gmailMessageId !== alert.gmailMessageId);
        return [alert, ...deduped].slice(0, 3);
      });
      if (alert.priority !== 'CRITICAL') {
        const existing = bannerTimersRef.current.get(alert.alertId);
        if (existing) window.clearTimeout(existing);
        const timer = window.setTimeout(() => {
          dismissBanner(alert.alertId);
        }, 10000);
        bannerTimersRef.current.set(alert.alertId, timer);
      }
    },
    [dismissBanner]
  );

  useEffect(() => {
    const timers = bannerTimersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = isPrivacyRoute(pathname)
      ? 'Privacy Policy — inBox2Whatsapp'
      : 'inBox2Whatsapp — Your Important Emails, Delivered to WhatsApp';
  }, [pathname]);

  const navigateToPath = useCallback((nextPath: string) => {
    if (typeof window !== 'undefined') {
      if (window.location.pathname !== nextPath) {
        window.history.pushState({}, '', nextPath);
      }
      setPathname(nextPath);
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const showToast = useCallback((kind: 'success' | 'info' | 'error', text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  const handleAuthExpiry = useCallback((message: string) => {
    clearGmailAccessToken();
    setGmailToken(null);
    setAuthNotice(message);
    void logoutUser();
  }, []);

  const requireIdToken = useCallback(async (forceRefresh = false): Promise<string> => {
    const idToken = await getFirebaseIdToken(forceRefresh);
    if (!idToken) {
      throw new ApiAuthError('Your session expired. Please sign in again.', 'FIREBASE_AUTH_EXPIRED');
    }
    return idToken;
  }, []);

  const companyWorkspace = useCompanyWorkspace({
    user,
    userEmailVerified,
    requireIdToken,
    whatsappState,
    showToast,
  });

  const handleApiFailure = useCallback(
    (err: unknown, fallbackMessage: string) => {
      if (isGmailTokenError(err)) {
        clearGmailAccessToken();
        setGmailToken(null);
        showToast('info', 'Gmail authorization expired. Click Connect Gmail to grant read-only sync access again.');
        return;
      }
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', err instanceof Error ? err.message : fallbackMessage);
    },
    [handleAuthExpiry, showToast]
  );

  // Unlock Web Audio after a user interaction to respect browser autoplay rules
  useEffect(() => {
    let active = true;
    const detach = () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
    const unlock = () => {
      void unlockNotificationAudio().then((ok) => {
        if (ok && active) detach();
      });
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    return () => {
      active = false;
      detach();
    };
  }, []);

  // Register Service Worker, inspect push state, and listen for notification clicks / foreground pushes
  useEffect(() => {
    let active = true;
    const refreshCaps = async () => {
      const caps = detectBrowserPushCapabilities();
      if (active) setPushCaps(caps);
      await registerNotificationServiceWorker();
      const sub = await getActiveBrowserPushSubscription();
      if (active) setPushSubscribed(Boolean(sub));
    };
    void refreshCaps();

    const handleFocus = () => {
      if (active) {
        setPushCaps(detectBrowserPushCapabilities());
        void getActiveBrowserPushSubscription().then((sub) => {
          if (active) setPushSubscribed(Boolean(sub));
        });
      }
    };
    window.addEventListener('focus', handleFocus);

    let permissionStatus: PermissionStatus | null = null;
    if ('permissions' in navigator && typeof navigator.permissions?.query === 'function') {
      void navigator.permissions
        .query({ name: 'notifications' as PermissionName })
        .then((status) => {
          if (!active) return;
          permissionStatus = status;
          status.onchange = () => {
            if (active) {
              setPushCaps(detectBrowserPushCapabilities());
              void getActiveBrowserPushSubscription().then((sub) => {
                if (active) setPushSubscribed(Boolean(sub));
              });
            }
          };
        })
        .catch(() => {});
    }

    const handleSwMessage = (event: MessageEvent) => {
      const msg = event.data as
        | {
            type?: string;
            emailId?: string;
            gmailMessageId?: string;
            payload?: {
              emailId?: string;
              gmailMessageId?: string;
              sender?: string;
              subject?: string;
              preview?: string;
              priority?: 'CRITICAL' | 'IMPORTANT' | 'NORMAL';
              receivedAt?: string;
            };
          }
        | undefined;
      if (!msg?.type) return;

      if (msg.type === 'INBOX2WA_OPEN_EMAIL' && (msg.emailId || msg.gmailMessageId)) {
        setPendingOpenEmailId(msg.emailId || msg.gmailMessageId || null);
      } else if (msg.type === 'INBOX2WA_PUSH_RECEIVED') {
        const data = msg.payload;
        if (!data?.gmailMessageId) return;
        const exists = alertsRef.current.some((a) => a.gmailMessageId === data.gmailMessageId);
        if (!exists) {
          const incoming: InAppAlertRecord = {
            alertId: `push_${data.gmailMessageId}`.slice(0, 128),
            userId: '',
            emailId: data.emailId || '',
            gmailMessageId: data.gmailMessageId,
            sender: data.sender || 'New Email',
            senderEmail: '',
            subject: data.subject || '(No subject)',
            priority: data.priority || 'IMPORTANT',
            preview: data.preview || '',
            receivedAt: data.receivedAt || new Date().toISOString(),
            read: false,
            pushStatus: 'sent',
          };
          setAlerts((prev) =>
            prev.some((a) => a.gmailMessageId === incoming.gmailMessageId) ? prev : [incoming, ...prev]
          );
          pushBanner(incoming);
        }
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }
    return () => {
      active = false;
      window.removeEventListener('focus', handleFocus);
      if (permissionStatus) permissionStatus.onchange = null;
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [pushBanner]);

  useEffect(() => {
    fetchHealth()
      .then(setHealth)
      .catch(() =>
        setHealth({
          ok: false,
          aiConfigured: false,
          pushConfigured: false,
          whatsappMode: 'unconfigured',
          whatsappConfigured: false,
          timestamp: new Date().toISOString(),
        })
      );
  }, []);

  const hydrateUserData = useCallback((signedInUser: User): Promise<void> => {
    const existing = hydrateInFlightRef.current;
    if (existing && existing.uid === signedInUser.uid) {
      return existing.promise;
    }

    const promise = (async () => {
      const idToken = await signedInUser.getIdToken();
      await upsertUserProfile(signedInUser);
      const [loadedSettings, loadedGmail, loadedEmails, loadedNotifs, loadedAlerts, loadedSubs, liveWa, adminStatus, empGmailStatus] =
        await Promise.all([
          loadUserSettings(signedInUser.uid),
          loadGmailConnection(signedInUser.uid),
          loadEmails(signedInUser.uid, 150),
          loadNotifications(signedInUser.uid, 150),
          loadInAppAlerts(signedInUser.uid, 150).catch(() => []),
          loadPushSubscriptions(signedInUser.uid).catch(() => []),
          fetchWhatsAppStatus(idToken).catch(() => null),
          fetchAdminAccess(idToken).catch(async (err) => {
            if (err instanceof ApiAuthError && err.code === 'FIREBASE_AUTH_EXPIRED') {
              const refreshedToken = await signedInUser.getIdToken(true).catch(() => null);
              if (refreshedToken) {
                return fetchAdminAccess(refreshedToken).catch(() => ({ isAdmin: false, configured: false }));
              }
            }
            return { isAdmin: false, configured: false };
          }),
          fetchEmployeeGmailStatus(idToken).catch(() => null),
        ]);
      setSettings(loadedSettings);
      setGmailMeta(loadedGmail);
      setEmails(loadedEmails);
      setNotifications(loadedNotifs);
      setAlerts(loadedAlerts);
      setPushSubs(loadedSubs);
      if (liveWa) setWhatsAppState(liveWa);
      setAdminAccess(adminStatus);
      setEmployeeGmailStatus(empGmailStatus);

      setPushCaps(detectBrowserPushCapabilities());
      const activeBrowserSub = await getActiveBrowserPushSubscription();
      setPushSubscribed(Boolean(activeBrowserSub));

      if (loadedSubs.length > 0) {
        void syncPushSubscriptionsApi(idToken, loadedSubs).catch(() => {});
      }
      hydratedUidRef.current = signedInUser.uid;
    })().finally(() => {
      if (hydrateInFlightRef.current?.promise === promise) {
        hydrateInFlightRef.current = null;
      }
    });

    hydrateInFlightRef.current = { uid: signedInUser.uid, promise };
    return promise;
  }, []);

  const clearWorkspaceState = useCallback(() => {
    hydrateInFlightRef.current = null;
    hydratedUidRef.current = null;
    setEmails([]);
    setNotifications([]);
    setAlerts([]);
    setAlertBanners([]);
    setPushSubs([]);
    setPushSubscribed(false);
    setGmailMeta(null);
    setGmailToken(null);
    setWhatsAppState(null);
    setLastSyncStats(null);
    setLastTestResult(null);
    setSelectedEmail(null);
    setSettings(null);
    setAdminAccess(null);
    setAdminDiagnostics(null);
    setAdminDiagError(null);
    setEmployeeGmailStatus(null);
    setAdminEmployeeGmailStatuses([]);
    setActiveView('dashboard');
  }, []);

  useEffect(() => {
    const unsubscribe = initAuth((authUser) => {
      setUser(authUser);
      setUserEmailVerified(Boolean(authUser?.emailVerified));
      setIsCheckingAuth(false);
      if (!authUser) {
        clearWorkspaceState();
        return;
      }
      if (!authUser.emailVerified) {
        setGmailToken(null);
        return;
      }
      setAuthNotice(null);
      setAuthInfoNotice(null);
      setGmailToken(getGmailAccessToken());
      if (hydratedUidRef.current !== authUser.uid) {
        void hydrateUserData(authUser).catch(() => {});
      }
    });
    return unsubscribe;
  }, [clearWorkspaceState, hydrateUserData]);

  const handleGoogleSignIn = useCallback(async () => {
    setIsSigningIn(true);
    setAuthNotice(null);
    setAuthInfoNotice(null);
    try {
      const { user: signedInUser, gmailAccessToken, gmailEmail } = await googleSignIn();
      setUser(signedInUser);
      setUserEmailVerified(Boolean(signedInUser.emailVerified));
      setGmailToken(gmailAccessToken);
      if (signedInUser.emailVerified) {
        await hydrateUserData(signedInUser);
        if (gmailEmail && gmailAccessToken) {
          await saveGmailConnection({
            userId: signedInUser.uid,
            gmailAddress: gmailEmail,
            connectionStatus: 'connected',
            lastSyncTime: '',
            historyId: '',
            lastError: '',
          }).catch(() => {});
        }
        showToast(
          'success',
          gmailAccessToken ? 'Signed in and connected Gmail.' : 'Signed in. Click Connect Gmail to sync your inbox.'
        );
      }
    } catch (err) {
      setAuthNotice(formatFirebaseAuthError(err));
    } finally {
      setIsSigningIn(false);
    }
  }, [hydrateUserData, showToast]);

  const handleEmailSignIn = useCallback(
    async (email: string, password: string) => {
      setIsSigningIn(true);
      setAuthNotice(null);
      setAuthInfoNotice(null);
      try {
        const signedInUser = await loginWithEmailPassword(email, password);
        setUser(signedInUser);
        setUserEmailVerified(Boolean(signedInUser.emailVerified));
        if (signedInUser.emailVerified) {
          await hydrateUserData(signedInUser);
          showToast('success', 'Signed in to your workspace.');
        }
      } catch (err) {
        setAuthNotice(formatFirebaseAuthError(err));
      } finally {
        setIsSigningIn(false);
      }
    },
    [hydrateUserData, showToast]
  );

  const handleEmailRegister = useCallback(async (name: string, email: string, password: string) => {
    setIsSigningIn(true);
    setAuthNotice(null);
    setAuthInfoNotice(null);
    try {
      const createdUser = await registerWithEmailPassword(name, email, password);
      setUser(createdUser);
      setUserEmailVerified(Boolean(createdUser.emailVerified));
      setAuthInfoNotice('Verification email sent! Check your inbox and spam folder.');
    } catch (err) {
      setAuthNotice(formatFirebaseAuthError(err));
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const handlePasswordReset = useCallback(async (email: string) => {
    setIsSigningIn(true);
    setAuthNotice(null);
    setAuthInfoNotice(null);
    try {
      await resetPassword(email);
    } catch (err) {
      setAuthNotice(formatFirebaseAuthError(err));
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const handleResendVerification = useCallback(async () => {
    setAuthNotice(null);
    setAuthInfoNotice(null);
    try {
      await resendVerificationEmail();
      setAuthInfoNotice('A new verification link was sent to your email.');
    } catch (err) {
      setAuthNotice(formatFirebaseAuthError(err));
    }
  }, []);

  const handleCheckVerification = useCallback(async () => {
    setAuthNotice(null);
    setAuthInfoNotice(null);
    try {
      const { user: refreshed, emailVerified } = await reloadCurrentUser();
      if (refreshed && emailVerified) {
        setUser(refreshed);
        setUserEmailVerified(true);
        await hydrateUserData(refreshed);
        showToast('success', 'Email verified! Welcome to inBox2Whatsapp.');
      } else {
        setAuthNotice('Email is not verified yet. Open the link in your inbox, then click Continue again.');
      }
    } catch (err) {
      setAuthNotice(formatFirebaseAuthError(err));
    }
  }, [hydrateUserData, showToast]);

  const mirrorEmployeeGmailStatusToCompany = useCallback(
    (
      targetUser: User,
      meta: {
        gmailConnected: boolean;
        gmailAddress: string;
        gmailSyncStatus: BackendEmployeeGmailStatus['syncState'];
        gmailLastSyncTime?: string;
        gmailLastError?: string;
      }
    ) => {
      const companyId = companyWorkspace.activeCompanyId;
      const member = companyWorkspace.currentMember;
      if (!companyId || !member) return;
      if (member.userId !== targetUser.uid || member.status !== 'active') return;
      const nextAddress = String(meta.gmailAddress || '').trim().toLowerCase();
      const nextSyncTime = String(meta.gmailLastSyncTime || '');
      const nextError = String(meta.gmailLastError || '');
      if (
        Boolean(member.gmailConnected) === Boolean(meta.gmailConnected) &&
        String(member.gmailAddress || '').trim().toLowerCase() === nextAddress &&
        member.gmailSyncStatus === meta.gmailSyncStatus &&
        String(member.gmailLastSyncTime || '') === nextSyncTime &&
        String(member.gmailLastError || '') === nextError
      ) {
        return;
      }
      void updateOwnEmployeeGmailStatusMeta(companyId, targetUser.uid, meta).catch(() => {});
    },
    [companyWorkspace.activeCompanyId, companyWorkspace.currentMember]
  );

  // Handle Google OAuth redirect callback query params (?employeeGmail=connected|error)
  useEffect(() => {
    if (!user || !user.emailVerified || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('employeeGmail');
    if (!outcome) return;

    const reason = params.get('reason') || '';
    params.delete('employeeGmail');
    params.delete('reason');
    const cleanQuery = params.toString();
    const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanUrl);

    if (outcome === 'connected') {
      void (async () => {
        try {
          const idToken = await requireIdToken();
          const st = await fetchEmployeeGmailStatus(idToken);
          setEmployeeGmailStatus(st);
          if (st.gmailAddress) {
            const updatedMeta: GmailConnectionMeta = {
              userId: user.uid,
              gmailAddress: st.gmailAddress,
              connectionStatus: 'connected',
              lastSyncTime: st.lastSyncTime || gmailMeta?.lastSyncTime || '',
              historyId: st.historyId || '',
              lastError: '',
            };
            await saveGmailConnection(updatedMeta).catch(() => {});
            setGmailMeta(updatedMeta);
          }
          mirrorEmployeeGmailStatusToCompany(user, {
            gmailConnected: st.connected,
            gmailAddress: st.gmailAddress,
            gmailSyncStatus: st.syncState,
            gmailLastSyncTime: st.lastSyncTime,
            gmailLastError: st.lastError,
          });
          showToast(
            'success',
            `Connected your personal Gmail account${st.gmailAddress ? ` (${st.gmailAddress})` : ''}.`
          );
        } catch {
          showToast('success', 'Connected your personal Gmail account.');
        }
      })();
    } else {
      showToast(
        'error',
        `Gmail connection did not complete${reason ? ` (${reason.replace(/_/g, ' ')})` : ''}. Please try again.`
      );
    }
  }, [gmailMeta?.lastSyncTime, mirrorEmployeeGmailStatusToCompany, requireIdToken, showToast, user]);

  const refreshAdminEmployeeStatuses = useCallback(async () => {
    if (!user?.emailVerified || !adminAccess?.isAdmin || !companyWorkspace.members.length) return;
    setLoadingAdminEmployeeStatuses(true);
    try {
      const idToken = await requireIdToken();
      const userIds = companyWorkspace.members.filter((m) => m.status === 'active').map((m) => m.userId);
      const resp = await fetchAdminEmployeesGmailStatus(idToken, userIds);
      setAdminEmployeeGmailStatuses(resp.statuses);
    } catch {
      // Non-fatal: table continues to show Firestore member status metadata.
    } finally {
      setLoadingAdminEmployeeStatuses(false);
    }
  }, [adminAccess?.isAdmin, companyWorkspace.members, requireIdToken, user?.emailVerified]);

  useEffect(() => {
    if (
      activeView === 'dashboard' &&
      user?.emailVerified &&
      adminAccess?.isAdmin &&
      companyWorkspace.members.length > 0
    ) {
      void refreshAdminEmployeeStatuses();
    }
  }, [activeView, adminAccess?.isAdmin, companyWorkspace.members.length, refreshAdminEmployeeStatuses, user?.emailVerified]);

  const personalWhatsAppTarget = useMemo(
    () =>
      resolveEmployeeWhatsAppTarget({
        userId: user?.uid || '',
        member: companyWorkspace.currentMember,
        recipients: companyWorkspace.whatsappRecipients,
        settingsRecipientPhone: settings?.notificationPreferences.recipientPhone || '',
      }),
    [
      companyWorkspace.currentMember,
      companyWorkspace.whatsappRecipients,
      settings?.notificationPreferences.recipientPhone,
      user?.uid,
    ]
  );

  const adminEmployeeGmailStats = useMemo(() => {
    const canViewAdminOverview =
      companyWorkspace.members.length > 0 &&
      (companyWorkspace.isCompanyAdmin || Boolean(adminAccess?.isAdmin));
    if (!canViewAdminOverview) return null;
    return computeEmployeeGmailAdminStats({
      members: companyWorkspace.members,
      departments: companyWorkspace.departments,
      recipients: companyWorkspace.whatsappRecipients,
      backendStatuses: adminEmployeeGmailStatuses,
    });
  }, [
    adminAccess?.isAdmin,
    adminEmployeeGmailStatuses,
    companyWorkspace.departments,
    companyWorkspace.isCompanyAdmin,
    companyWorkspace.members,
    companyWorkspace.whatsappRecipients,
  ]);

  const handleConnectGmail = useCallback(async (): Promise<string | null> => {
    if (!user || !user.emailVerified || connectingGmail) return null;
    setConnectingGmail(true);
    try {
      // Prefer server-side Google OAuth 2.0 redirect flow (issues encrypted offline refresh token)
      // when running top-level and configured on the backend.
      const isTopLevel = typeof window !== 'undefined' && window.self === window.top;
      if (isTopLevel) {
        try {
          const idToken = await requireIdToken();
          const oauthResp = await requestEmployeeGmailOAuthUrl(idToken, window.location.origin);
          if (oauthResp.configured && oauthResp.authUrl) {
            window.location.assign(oauthResp.authUrl);
            return null;
          }
        } catch {
          // Fall back cleanly to Firebase popup OAuth + backend vault persistence.
        }
      }

      const { gmailAccessToken, gmailEmail } = await connectGmailAccount();
      setGmailToken(gmailAccessToken);

      const idToken = await requireIdToken().catch(() => null);
      if (idToken) {
        const persisted = await connectEmployeeGmailToken(idToken, {
          accessToken: gmailAccessToken,
        }).catch(() => null);
        if (persisted) {
          const nextStatus = await fetchEmployeeGmailStatus(idToken).catch(() => null);
          if (nextStatus) setEmployeeGmailStatus(nextStatus);
        }
      }

      const existingMeta = gmailMeta;
      const updatedMeta: GmailConnectionMeta = {
        userId: user.uid,
        gmailAddress: gmailEmail || existingMeta?.gmailAddress || '',
        connectionStatus: 'connected',
        lastSyncTime: existingMeta?.lastSyncTime || '',
        historyId:
          existingMeta?.gmailAddress && gmailEmail && existingMeta.gmailAddress !== gmailEmail
            ? ''
            : existingMeta?.historyId || '',
        lastError: '',
      };
      await saveGmailConnection(updatedMeta).catch(() => {});
      setGmailMeta(updatedMeta);
      mirrorEmployeeGmailStatusToCompany(user, {
        gmailConnected: true,
        gmailAddress: updatedMeta.gmailAddress,
        gmailSyncStatus: 'connected',
        gmailLastSyncTime: updatedMeta.lastSyncTime,
        gmailLastError: '',
      });
      showToast('success', `Connected Gmail account${gmailEmail ? ` (${gmailEmail})` : ''}.`);
      return gmailAccessToken;
    } catch (err) {
      showToast('error', formatFirebaseAuthError(err));
      return null;
    } finally {
      setConnectingGmail(false);
    }
  }, [connectingGmail, gmailMeta, mirrorEmployeeGmailStatusToCompany, requireIdToken, showToast, user]);

  const handleDisconnectEmployeeGmail = useCallback(async () => {
    if (!user || !user.emailVerified || disconnectingEmployeeGmail) return;
    setDisconnectingEmployeeGmail(true);
    try {
      const idToken = await requireIdToken();
      await disconnectEmployeeGmail(idToken).catch(() => {});
      clearGmailAccessToken();
      setGmailToken(null);
      setEmployeeGmailStatus((prev) =>
        prev
          ? {
              ...prev,
              connected: false,
              tokenActive: false,
              hasRefreshToken: false,
              syncState: 'disconnected',
              lastError: '',
            }
          : null
      );
      const updatedMeta: GmailConnectionMeta = {
        userId: user.uid,
        gmailAddress: gmailMeta?.gmailAddress || '',
        connectionStatus: 'disconnected',
        lastSyncTime: gmailMeta?.lastSyncTime || '',
        historyId: gmailMeta?.historyId || '',
        lastError: '',
      };
      await saveGmailConnection(updatedMeta).catch(() => {});
      setGmailMeta(updatedMeta);
      mirrorEmployeeGmailStatusToCompany(user, {
        gmailConnected: false,
        gmailAddress: '',
        gmailSyncStatus: 'disconnected',
        gmailLastSyncTime: updatedMeta.lastSyncTime,
        gmailLastError: '',
      });
      showToast('info', 'Your personal Gmail account has been disconnected.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to disconnect Gmail.');
    } finally {
      setDisconnectingEmployeeGmail(false);
    }
  }, [disconnectingEmployeeGmail, gmailMeta, mirrorEmployeeGmailStatusToCompany, requireIdToken, showToast, user]);

  const handleLogout = useCallback(async () => {
    await logoutUser();
    setUser(null);
    setUserEmailVerified(false);
    setAuthNotice(null);
    setAuthInfoNotice(null);
    clearWorkspaceState();
  }, [clearWorkspaceState]);

  // Fetch fresh WhatsApp status (never requests QR images in the frontend)
  const loadLiveWhatsAppStatus = useCallback(async (token: string) => {
    const next = await fetchWhatsAppStatus(token);
    return {
      ...next,
      qrCodeDataUrl: null,
      qrExpiresAt: null,
    };
  }, []);

  const dispatchEmailNotification = useCallback(
    async (
      email: EmailRecord,
      currentUser: User,
      token: string,
      activeSettings: UserSettings,
      forceSend = false
    ) => {
      if (email.isSpam || email.classification === 'SPAM' || email.classification === 'PROMOTIONS') {
        if (forceSend) showToast('error', 'Spam and promotional emails are never sent to WhatsApp.');
        return;
      }

      const priority: 'CRITICAL' | 'IMPORTANT' =
        email.classification === 'CRITICAL' ? 'CRITICAL' : 'IMPORTANT';

      if (!forceSend) {
        const check = evaluateNotificationEligibility(
          email,
          activeSettings.notificationPreferences,
          activeSettings.aiPreferences.importanceThreshold,
          new Date(),
          activeSettings.alertRules
        );
        if (!check.eligible || !check.priority) return;
        const canSendOrResume =
          whatsappState?.status === 'connected' ||
          Boolean(whatsappState?.hibernated || whatsappState?.hasPersistedSession);
        if (!canSendOrResume) return;
      } else {
        const live = await loadLiveWhatsAppStatus(token).catch(() => null);
        if (live) setWhatsAppState(live);
        const canSendOrResume =
          live?.status === 'connected' || Boolean(live?.hibernated || live?.hasPersistedSession);
        if (!canSendOrResume) {
          showToast(
            'info',
            live?.message || 'WhatsApp is not connected yet. Connect your personal WhatsApp in Settings first.'
          );
          return;
        }
        if (live?.status !== 'connected') {
          showToast('info', 'Resuming your saved WhatsApp session to send alert...');
        }
      }

      const notificationId = buildNotificationId(currentUser.uid, email.gmailMessageId);
      const alreadySent = notifications.some(
        (n) => n.notificationId === notificationId && n.status === 'sent'
      );
      if (alreadySent && !forceSend) return;

      const resolvedTarget = resolveEmployeeWhatsAppTarget({
        userId: currentUser.uid,
        member: companyWorkspace.currentMember,
        recipients: companyWorkspace.whatsappRecipients,
        settingsRecipientPhone: activeSettings.notificationPreferences.recipientPhone,
      });

      const messageContent = formatWhatsAppAlertMessage(email);
      const baseRecord: NotificationRecord = {
        notificationId,
        userId: currentUser.uid,
        emailId: email.emailId,
        gmailMessageId: email.gmailMessageId,
        sender: email.sender,
        senderEmail: email.senderEmail,
        subject: email.subject,
        priority,
        aiSummary: email.aiSummary || email.bodyPreview,
        whatsappRecipient: resolvedTarget.phone,
        messageContent,
        status: 'sending',
        permanentFailure: false,
        attempts: 1,
        errorDetails: '',
        sentAt: '',
      };

      await saveNotificationRecord(baseRecord);

      const normalizedTarget = normalizeRecipientPhone(resolvedTarget.phone);
      const ownAccountDigits = normalizeRecipientPhone(whatsappState?.accountPhone);
      const effectiveRecipient =
        normalizedTarget && ownAccountDigits && normalizedTarget === ownAccountDigits ? '' : normalizedTarget;

      const sendResult = await sendWhatsAppMessageApi(token, {
        recipientPhone: effectiveRecipient,
        message: messageContent,
      });

      const finalRecord: NotificationRecord = {
        ...baseRecord,
        status: sendResult.confirmed ? 'sent' : sendResult.status,
        permanentFailure: !sendResult.confirmed && isPermanentWhatsAppError(sendResult.error || ''),
        whatsappRecipient: sendResult.recipient || baseRecord.whatsappRecipient,
        sentAt: sendResult.confirmed ? sendResult.sentAt || new Date().toISOString() : '',
        errorDetails: sendResult.error || '',
      };

      await saveNotificationRecord(finalRecord);
      setNotifications((prev) => {
        const filtered = prev.filter((p) => p.notificationId !== notificationId);
        return [finalRecord, ...filtered];
      });

      if (sendResult.resumed || (sendResult.confirmed && whatsappState?.status !== 'connected')) {
        loadLiveWhatsAppStatus(token)
          .then(setWhatsAppState)
          .catch(() => {});
      }

      if (
        shouldPlayWhatsAppAlertSound({
          confirmed: sendResult.confirmed,
          soundEnabled: activeSettings.notificationPreferences.soundEnabled,
          isSpam: email.isSpam,
        })
      ) {
        void playEmailAlertSound({
          gmailMessageId: email.gmailMessageId,
          priority,
          soundEnabled: true,
          soundPreset: activeSettings.notificationPreferences.soundPreset,
          criticalSoundPreset: activeSettings.notificationPreferences.criticalSoundPreset,
          forceReplay: forceSend,
        });
      }

      if (forceSend) {
        if (sendResult.confirmed) {
          showToast(
            'success',
            sendResult.resumed ? 'Saved WhatsApp session resumed and alert confirmed sent.' : 'WhatsApp alert confirmed sent.'
          );
        } else {
          showToast('error', sendResult.error || 'WhatsApp alert could not be sent.');
        }
      }
    },
    [
      companyWorkspace.currentMember,
      companyWorkspace.whatsappRecipients,
      loadLiveWhatsAppStatus,
      notifications,
      showToast,
      whatsappState?.accountPhone,
      whatsappState?.hasPersistedSession,
      whatsappState?.hibernated,
      whatsappState?.status,
    ]
  );

  const cleanupExpiredPushEndpoints = useCallback(
    async (userId: string, expiredEndpoints: string[]) => {
      if (!expiredEndpoints.length) return;
      const expiredSet = new Set(expiredEndpoints);
      setPushSubs((prev) => prev.filter((s) => !expiredSet.has(s.endpoint)));
      await Promise.allSettled(
        expiredEndpoints.map((ep) => deletePushSubscription(buildSubscriptionId(userId, ep)))
      );
      const activeBrowserSub = await getActiveBrowserPushSubscription();
      if (activeBrowserSub && expiredSet.has(activeBrowserSub.endpoint)) {
        await activeBrowserSub.unsubscribe().catch(() => {});
        setPushSubscribed(false);
      }
    },
    []
  );

  const dispatchInboxAndPushAlert = useCallback(
    async (
      email: EmailRecord,
      currentUser: User,
      token: string,
      activeSettings: UserSettings
    ) => {
      const evaluation = evaluateAlertPriority(
        email,
        activeSettings.notificationPreferences,
        activeSettings.aiPreferences.importanceThreshold,
        activeSettings.alertRules
      );
      if (!evaluation.notify || !evaluation.priority) return;

      const alertId = buildAlertId(currentUser.uid, email.gmailMessageId);
      const alreadyExists = alertsRef.current.some(
        (a) => a.alertId === alertId || a.gmailMessageId === email.gmailMessageId
      );
      if (alreadyExists) return;

      const preview = (email.aiSummary || email.bodyPreview || '').slice(0, 260);
      const baseAlert: InAppAlertRecord = {
        alertId,
        userId: currentUser.uid,
        emailId: email.emailId,
        gmailMessageId: email.gmailMessageId,
        sender: email.sender || email.senderEmail || 'Unknown sender',
        senderEmail: email.senderEmail,
        subject: email.subject || '(No subject)',
        priority: evaluation.priority,
        preview,
        receivedAt: email.receivedAt || new Date().toISOString(),
        read: false,
        pushStatus: 'skipped',
      };

      // Deduplicated sound playback & immediate clickable banner
      void playEmailAlertSound({
        gmailMessageId: email.gmailMessageId,
        priority: evaluation.priority,
        soundEnabled: activeSettings.notificationPreferences.soundEnabled,
        soundPreset: activeSettings.notificationPreferences.soundPreset,
        criticalSoundPreset: activeSettings.notificationPreferences.criticalSoundPreset,
      });
      pushBanner(baseAlert);

      // Web Push delivery (server-side VAPID; never exposes private keys) + foreground OS fallback
      let pushStatus: InAppAlertRecord['pushStatus'] = 'skipped';
      const currentCaps = detectBrowserPushCapabilities();
      if (activeSettings.notificationPreferences.pushEnabled) {
        const canServerPush =
          Boolean(health?.pushConfigured) &&
          (pushSubsRef.current.length > 0 || (pushSubscribed && currentCaps.permission === 'granted'));

        if (canServerPush) {
          try {
            const pushResult = await dispatchPushAlertApi(token, {
              emailId: email.emailId,
              gmailMessageId: email.gmailMessageId,
              sender: baseAlert.sender,
              subject: baseAlert.subject,
              preview,
              priority: evaluation.priority,
              receivedAt: baseAlert.receivedAt,
              subscriptions: pushSubsRef.current,
            });
            pushStatus = pushResult.status;
            if (pushResult.expiredEndpoints?.length) {
              void cleanupExpiredPushEndpoints(currentUser.uid, pushResult.expiredEndpoints);
            }
          } catch (err) {
            if (err instanceof ApiAuthError) throw err;
            pushStatus = 'failed';
          }
        } else {
          pushStatus = !health?.pushConfigured ? 'unconfigured' : 'no_subscription';
        }

        if (currentCaps.permission === 'granted' && pushStatus !== 'sent') {
          const shown = await showForegroundBrowserNotification({
            title: `${evaluation.priority === 'CRITICAL' ? 'CRITICAL' : evaluation.priority === 'IMPORTANT' ? 'Important' : 'New Email'}: ${baseAlert.subject}`,
            body: [`From: ${baseAlert.sender}`, preview].filter(Boolean).join('\n'),
            tag: `inbox2wa-${email.gmailMessageId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)}`,
            url: `/?openEmail=${encodeURIComponent(email.emailId)}`,
          });
          if (shown) pushStatus = 'sent';
        }
      }

      const finalAlert: InAppAlertRecord = { ...baseAlert, pushStatus };
      setAlerts((prev) => {
        const filtered = prev.filter(
          (a) => a.alertId !== alertId && a.gmailMessageId !== email.gmailMessageId
        );
        return [finalAlert, ...filtered];
      });
      setAlertBanners((prev) =>
        prev.map((b) => (b.alertId === alertId ? finalAlert : b))
      );
      await saveInAppAlert(finalAlert).catch(() => {});
    },
    [cleanupExpiredPushEndpoints, health?.pushConfigured, pushBanner, pushSubscribed]
  );

  const handleSyncNow = useCallback(async (force = false) => {
    if (!user || !user.emailVerified || syncing) return;
    void unlockNotificationAudio();

    const useBackendVault = Boolean(employeeGmailStatus?.connected);
    let activeGmailToken = gmailToken || getGmailAccessToken();
    if (!useBackendVault && !activeGmailToken) {
      activeGmailToken = await handleConnectGmail();
      if (!activeGmailToken) return;
    }

    setSyncing(true);
    mirrorEmployeeGmailStatusToCompany(user, {
      gmailConnected: true,
      gmailAddress: employeeGmailStatus?.gmailAddress || gmailMeta?.gmailAddress || '',
      gmailSyncStatus: 'syncing',
      gmailLastSyncTime: employeeGmailStatus?.lastSyncTime || gmailMeta?.lastSyncTime || '',
      gmailLastError: '',
    });
    try {
      const idToken = await requireIdToken();
      const activeSettings = settings || DEFAULT_USER_SETTINGS(user.uid);
      const knownIds = emails.map((e) => e.gmailMessageId);
      const forceFullSync = force === true || knownIds.length === 0;
      const syncResp = useBackendVault
        ? await syncEmployeeGmailInbox(idToken, {
            historyId: forceFullSync ? undefined : gmailMeta?.historyId || undefined,
            maxResults: activeSettings.syncPreferences.maxEmailsPerSync,
            knownMessageIds: forceFullSync ? [] : knownIds,
            forceFullSync,
            classifyEmails: activeSettings.aiPreferences.enabled,
            summaryLength: activeSettings.aiPreferences.summaryLength,
            spamDetectionEnabled: activeSettings.aiPreferences.spamDetectionEnabled,
            correctionHints: activeSettings.correctionHints,
          })
        : await syncGmailInbox(idToken, activeGmailToken!, {
            historyId: forceFullSync ? undefined : gmailMeta?.historyId || undefined,
            maxResults: activeSettings.syncPreferences.maxEmailsPerSync,
            knownMessageIds: forceFullSync ? [] : knownIds,
            forceFullSync,
          });

      const newlySaved: EmailRecord[] = [];
      let messagesProcessed = 0;
      let failedWrites = 0;
      let aiFailures = 0;
      const apiErrors: string[] = [...(syncResp.apiErrors || [])];

      for (const parsed of syncResp.messages) {
        messagesProcessed += 1;
        const emailId = buildEmailDocId(user.uid, parsed.gmailMessageId);
        const safePreview = activeSettings.privacyPreferences.redactSensitivePreview
          ? redactSensitiveSnippets(parsed.bodyPreview)
          : parsed.bodyPreview;
        const safeBody = activeSettings.privacyPreferences.storeFullBody
          ? activeSettings.privacyPreferences.redactSensitivePreview
            ? redactSensitiveSnippets(parsed.bodyText)
            : parsed.bodyText
          : '';

        let record: EmailRecord = {
          emailId,
          userId: user.uid,
          gmailMessageId: parsed.gmailMessageId,
          threadId: parsed.threadId,
          sender: parsed.sender,
          senderEmail: parsed.senderEmail,
          recipient: parsed.recipient,
          subject: parsed.subject,
          bodyPreview: safePreview,
          bodyText: safeBody,
          receivedAt: parsed.receivedAt,
          classification: parsed.spamHeuristicScore >= 70 ? 'SPAM' : 'NORMAL',
          userCorrected: false,
          importanceScore: parsed.spamHeuristicScore >= 70 ? 5 : 30,
          urgency: parsed.spamHeuristicScore >= 70 ? 'none' : 'low',
          aiSummary: '',
          reason: '',
          actionRequired: '',
          deadline: '',
          isSpam: parsed.spamHeuristicScore >= 70,
          spamScore: parsed.spamHeuristicScore,
          spamSignals: parsed.spamSignals,
          attachments: parsed.attachments,
          aiStatus: 'pending',
          processedAt: '',
        };

        if (activeSettings.aiPreferences.enabled) {
          const precomputed = (parsed as { aiClassification?: {
            classification: EmailClassification;
            importance_score: number;
            urgency: EmailRecord['urgency'];
            short_summary: string;
            reason: string;
            action_required: string;
            deadline: string;
            is_spam: boolean;
            spam_score: number;
            spam_indicators: string[];
          } | null }).aiClassification;
          if (precomputed) {
            record = {
              ...record,
              classification: precomputed.classification,
              importanceScore: precomputed.importance_score,
              urgency: precomputed.urgency,
              aiSummary: precomputed.short_summary,
              reason: precomputed.reason,
              actionRequired: precomputed.action_required,
              deadline: precomputed.deadline,
              isSpam: precomputed.is_spam,
              spamScore: precomputed.spam_score,
              spamSignals: precomputed.spam_indicators,
              aiStatus: 'analyzed',
              processedAt: new Date().toISOString(),
            };
          } else {
            try {
              const { result } = await classifyEmailApi(idToken, {
                sender: parsed.sender,
                senderEmail: parsed.senderEmail,
                subject: parsed.subject,
                bodyText: parsed.bodyText,
                receivedAt: parsed.receivedAt,
                attachmentsMeta: parsed.attachments,
                metadataSpamSignals: parsed.spamSignals,
                metadataSpamScore: parsed.spamHeuristicScore,
                summaryLength: activeSettings.aiPreferences.summaryLength,
                spamDetectionEnabled: activeSettings.aiPreferences.spamDetectionEnabled,
                correctionHints: activeSettings.correctionHints,
              });
              record = {
                ...record,
                classification: result.classification,
                importanceScore: result.importance_score,
                urgency: result.urgency,
                aiSummary: result.short_summary,
                reason: result.reason,
                actionRequired: result.action_required,
                deadline: result.deadline,
                isSpam: result.is_spam,
                spamScore: result.spam_score,
                spamSignals: result.spam_indicators,
                aiStatus: 'analyzed',
                processedAt: new Date().toISOString(),
              };
            } catch (err) {
              if (err instanceof ApiAuthError) throw err;
              aiFailures += 1;
              record.aiStatus = 'error';
              record.reason = err instanceof Error ? err.message : 'AI analysis failed';
              if (apiErrors.length < 5) apiErrors.push(`AI: ${record.reason}`);
            }
          }
        }

        try {
          const knownExists = emails.some((existing) => existing.emailId === emailId);
          await saveEmailRecord(record, { knownExists });
          newlySaved.push(record);
        } catch (writeErr) {
          failedWrites += 1;
          const msg = writeErr instanceof Error ? writeErr.message : String(writeErr);
          if (apiErrors.length < 5) apiErrors.push(`Firestore write failed (${emailId}): ${msg}`);
          continue;
        }

        if (record.aiStatus === 'analyzed') {
          try {
            await dispatchInboxAndPushAlert(record, user, idToken, activeSettings);
          } catch (alertErr) {
            if (alertErr instanceof ApiAuthError) throw alertErr;
            if (apiErrors.length < 5) {
              apiErrors.push(`Alert error: ${alertErr instanceof Error ? alertErr.message : String(alertErr)}`);
            }
          }
          try {
            await dispatchEmailNotification(record, user, idToken, activeSettings, false);
          } catch (notifErr) {
            if (notifErr instanceof ApiAuthError) throw notifErr;
            if (apiErrors.length < 5) {
              apiErrors.push(`Notification error: ${notifErr instanceof Error ? notifErr.message : String(notifErr)}`);
            }
          }
        }
      }

      const stats: GmailSyncStats = {
        syncMode: syncResp.syncMode,
        syncedAt: syncResp.syncedAt,
        gmailTotalMessages: syncResp.messagesTotal,
        messagesFetched: syncResp.messages.length,
        messagesProcessed,
        messagesSaved: newlySaved.length,
        messagesSkipped: syncResp.skippedCount,
        failedWrites,
        apiErrors,
      };
      setLastSyncStats(stats);
      console.info('[inBox2Whatsapp Sync]', stats);

      if (newlySaved.length > 0) {
        setEmails((prev) => {
          const merged = new Map<string, EmailRecord>();
          for (const e of [...newlySaved, ...prev]) merged.set(e.emailId, e);
          return Array.from(merged.values()).sort(
            (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
          );
        });
      }

      // Only advance historyId when every fetched message was fetched and persisted cleanly.
      // This prevents permanently skipping emails if a Firestore write or Gmail call fails.
      const shouldAdvanceHistory =
        failedWrites === 0 &&
        syncResp.failedCount === 0 &&
        (newlySaved.length > 0 || knownIds.length > 0);
      const nextHistoryId = shouldAdvanceHistory ? syncResp.historyId : knownIds.length === 0 ? '' : gmailMeta?.historyId || '';

      const updatedMeta: GmailConnectionMeta = {
        userId: user.uid,
        gmailAddress: syncResp.emailAddress,
        connectionStatus: failedWrites > 0 ? 'error' : 'connected',
        lastSyncTime: syncResp.syncedAt,
        historyId: nextHistoryId,
        lastError: failedWrites > 0 || syncResp.failedCount > 0 ? apiErrors[0] || 'One or more messages failed to sync.' : '',
      };
      await saveGmailConnection(updatedMeta);
      setGmailMeta(updatedMeta);
      mirrorEmployeeGmailStatusToCompany(user, {
        gmailConnected: true,
        gmailAddress: updatedMeta.gmailAddress,
        gmailSyncStatus: updatedMeta.connectionStatus === 'error' ? 'failed' : 'connected',
        gmailLastSyncTime: updatedMeta.lastSyncTime,
        gmailLastError: updatedMeta.lastError,
      });
      if (useBackendVault) {
        void fetchEmployeeGmailStatus(idToken).then((st) => setEmployeeGmailStatus(st)).catch(() => {});
      }

      if (failedWrites > 0 || syncResp.failedCount > 0) {
        showToast(
          'error',
          `Sync incomplete: saved ${newlySaved.length}/${syncResp.messages.length} email(s). ${failedWrites} write failure(s), ${syncResp.failedCount} API failure(s).`
        );
      } else if (syncResp.messages.length === 0 && knownIds.length === 0) {
        showToast(
          'error',
          syncResp.messagesTotal > 0
            ? `Gmail reports ${syncResp.messagesTotal} message(s), but 0 were fetched. Check Gmail permissions or reconnect your Google account.`
            : 'Gmail returned 0 messages for this account.'
        );
      } else if (newlySaved.length === 0) {
        showToast(
          'info',
          syncResp.skippedCount > 0
            ? `No new emails saved (${syncResp.skippedCount} already synced).`
            : 'No new emails found — inbox is already up to date.'
        );
      } else if (aiFailures > 0) {
        showToast(
          'error',
          `Saved ${newlySaved.length} email(s), but AI classification failed on ${aiFailures}.`
        );
      } else {
        showToast(
          'success',
          `Fetched ${syncResp.messages.length} and saved ${newlySaved.length} email${newlySaved.length === 1 ? '' : 's'}.`
        );
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message.slice(0, 220) : 'Gmail synchronization failed.';
      mirrorEmployeeGmailStatusToCompany(user, {
        gmailConnected: Boolean(employeeGmailStatus?.connected || gmailToken),
        gmailAddress: employeeGmailStatus?.gmailAddress || gmailMeta?.gmailAddress || '',
        gmailSyncStatus: isGmailTokenError(err) ? 'expired' : 'failed',
        gmailLastSyncTime: employeeGmailStatus?.lastSyncTime || gmailMeta?.lastSyncTime || '',
        gmailLastError: errMsg,
      });
      if (isGmailTokenError(err)) {
        setEmployeeGmailStatus((prev) =>
          prev ? { ...prev, connected: false, tokenActive: false, syncState: 'expired', lastError: errMsg } : null
        );
      }
      handleApiFailure(err, 'Gmail synchronization failed.');
    } finally {
      setSyncing(false);
    }
  }, [
    user,
    gmailToken,
    employeeGmailStatus,
    syncing,
    settings,
    emails,
    gmailMeta,
    handleConnectGmail,
    mirrorEmployeeGmailStatusToCompany,
    requireIdToken,
    dispatchEmailNotification,
    dispatchInboxAndPushAlert,
    handleApiFailure,
    showToast,
  ]);

  // Optional auto-sync timer when enabled in user settings (works with either backend encrypted token or session token)
  useEffect(() => {
    const canAutoSync = Boolean(employeeGmailStatus?.connected || gmailToken);
    if (!settings?.syncPreferences.autoSyncEnabled || !canAutoSync || !user?.emailVerified) return;
    const ms = Math.max(1, settings.syncPreferences.intervalMinutes) * 60 * 1000;
    const timer = window.setInterval(() => {
      void handleSyncNow();
    }, ms);
    return () => window.clearInterval(timer);
  }, [
    settings?.syncPreferences.autoSyncEnabled,
    settings?.syncPreferences.intervalMinutes,
    employeeGmailStatus?.connected,
    gmailToken,
    user?.emailVerified,
    handleSyncNow,
  ]);

  // Fetch fresh WhatsApp status whenever Settings opens
  useEffect(() => {
    if (!user?.emailVerified || activeView !== 'settings') return;
    let cancelled = false;
    void requireIdToken()
      .then((idToken) => loadLiveWhatsAppStatus(idToken))
      .then((next) => {
        if (!cancelled) setWhatsAppState(next);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiAuthError && !isGmailTokenError(err)) {
          handleAuthExpiry(err.message);
          return;
        }
        const msg = err instanceof Error ? err.message : 'Unable to reach WhatsApp service.';
        setWhatsAppState((prev) => ({
          available: prev?.available ?? true,
          mode: prev?.mode ?? 'external_service',
          status: 'error',
          qrCodeDataUrl: null,
          qrExpiresAt: null,
          accountName: null,
          accountPhone: null,
          connectedAt: null,
          lastActiveAt: prev?.lastActiveAt ?? null,
          message: 'Failed to reach WhatsApp Web service.',
          error: msg,
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [user?.emailVerified, activeView, handleAuthExpiry, loadLiveWhatsAppStatus, requireIdToken]);

  // Poll WhatsApp status gently while waiting for pairing code entry or connecting
  useEffect(() => {
    if (!user?.emailVerified) return;
    if (
      whatsappState?.status !== 'pairing_code_ready' &&
      whatsappState?.status !== 'connecting'
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void requireIdToken()
        .then((idToken) => loadLiveWhatsAppStatus(idToken))
        .then((next) => {
          setWhatsAppState(next);
          if (next.status === 'connected') {
            void saveWhatsAppSessionMeta({
              userId: user.uid,
              connectionStatus: 'connected',
              accountName: next.accountName || '',
              accountPhone: next.accountPhone || '',
              connectedAt: next.connectedAt || new Date().toISOString(),
              lastActiveAt: next.lastActiveAt || new Date().toISOString(),
              lastError: '',
            }).catch((err) => {
              console.warn('Unable to sync WhatsApp session metadata while offline:', err);
            });
            showToast('success', 'Personal WhatsApp connected!');
          }
        })
        .catch(() => {});
    }, 4000);
    return () => window.clearInterval(timer);
  }, [whatsappState?.status, user, loadLiveWhatsAppStatus, requireIdToken, showToast]);

  const handleOverrideClassification = async (email: EmailRecord, next: EmailClassification) => {
    if (!user || !settings) return;
    const nextScore =
      next === 'CRITICAL'
        ? Math.max(email.importanceScore, 90)
        : next === 'IMPORTANT'
        ? Math.max(email.importanceScore, 75)
        : next === 'SPAM'
        ? 5
        : next === 'PROMOTIONS'
        ? 25
        : 45;
    await overrideEmailClassification(email.emailId, next, nextScore);
    const updated: EmailRecord = {
      ...email,
      classification: next,
      isSpam: next === 'SPAM',
      userCorrected: true,
      importanceScore: nextScore,
    };
    setEmails((prev) => prev.map((e) => (e.emailId === email.emailId ? updated : e)));
    setSelectedEmail((prev) => (prev?.emailId === email.emailId ? updated : prev));

    // Save compact feedback hint for future Gemini classifications
    const hint = `Sender ${email.senderEmail} (subject style "${email.subject.slice(0, 40)}") should be classified as ${next}.`;
    const nextHints = Array.from(new Set([hint, ...settings.correctionHints])).slice(0, 25);
    const nextSettings: UserSettings = { ...settings, correctionHints: nextHints };
    setSettings(nextSettings);
    await saveUserSettings(nextSettings);
    showToast('success', `Updated classification to ${next}.`);
  };

  const handleReanalyze = async (email: EmailRecord) => {
    if (!user?.emailVerified || !settings) return;
    setReanalyzingId(email.emailId);
    try {
      const idToken = await requireIdToken();
      const { result } = await classifyEmailApi(idToken, {
        sender: email.sender,
        senderEmail: email.senderEmail,
        subject: email.subject,
        bodyText: email.bodyText || email.bodyPreview,
        receivedAt: email.receivedAt,
        attachmentsMeta: email.attachments,
        metadataSpamSignals: email.spamSignals,
        metadataSpamScore: email.spamScore,
        summaryLength: settings.aiPreferences.summaryLength,
        spamDetectionEnabled: settings.aiPreferences.spamDetectionEnabled,
        correctionHints: settings.correctionHints,
      });
      const updated: EmailRecord = {
        ...email,
        classification: result.classification,
        importanceScore: result.importance_score,
        urgency: result.urgency,
        aiSummary: result.short_summary,
        reason: result.reason,
        actionRequired: result.action_required,
        deadline: result.deadline,
        isSpam: result.is_spam,
        spamScore: result.spam_score,
        spamSignals: result.spam_indicators,
        aiStatus: 'analyzed',
        processedAt: new Date().toISOString(),
      };
      await saveEmailRecord(updated, { knownExists: true });
      setEmails((prev) => prev.map((e) => (e.emailId === email.emailId ? updated : e)));
      setSelectedEmail(updated);
      showToast('success', `Re-analyzed as ${result.classification}.`);
    } catch (err) {
      handleApiFailure(err, 'AI re-analysis failed.');
    } finally {
      setReanalyzingId(null);
    }
  };

  const handleManualWhatsAppAlert = async (email: EmailRecord) => {
    if (!user?.emailVerified || !settings) return;
    void unlockNotificationAudio();
    setSendingAlertId(email.emailId);
    try {
      const idToken = await requireIdToken();
      await dispatchEmailNotification(email, user, idToken, settings, true);
    } catch (err) {
      handleApiFailure(err, 'Failed to send alert.');
    } finally {
      setSendingAlertId(null);
    }
  };

  const handleRetryNotification = async (notif: NotificationRecord) => {
    if (!user?.emailVerified) return;
    void unlockNotificationAudio();
    setRetryingId(notif.notificationId);
    try {
      const idToken = await requireIdToken();
      const live = await loadLiveWhatsAppStatus(idToken).catch(() => null);
      if (live) setWhatsAppState(live);
      const canAttemptAutoResume = Boolean(live?.hibernated || live?.hasPersistedSession);
      if (live?.status !== 'connected' && !canAttemptAutoResume) {
        showToast(
          'info',
          live?.message || 'WhatsApp is not connected yet. Wait for it to reconnect before retrying.'
        );
        return;
      }
      if (canAttemptAutoResume && live?.status !== 'connected') {
        showToast('info', 'Resuming your saved WhatsApp session before retrying...');
      }
      const normalizedRetryTarget = normalizeRecipientPhone(notif.whatsappRecipient);
      const ownRetryDigits = normalizeRecipientPhone(live?.accountPhone || whatsappState?.accountPhone);
      const effectiveRetryRecipient =
        normalizedRetryTarget && ownRetryDigits && normalizedRetryTarget === ownRetryDigits
          ? ''
          : normalizedRetryTarget;

      const result = await sendWhatsAppMessageApi(idToken, {
        recipientPhone: effectiveRetryRecipient,
        message: notif.messageContent,
      });
      const updated: NotificationRecord = {
        ...notif,
        status: result.confirmed ? 'sent' : result.status,
        permanentFailure: !result.confirmed && isPermanentWhatsAppError(result.error || ''),
        attempts: notif.attempts + 1,
        sentAt: result.confirmed ? result.sentAt || new Date().toISOString() : notif.sentAt,
        errorDetails: result.error || '',
      };
      await saveNotificationRecord(updated);
      setNotifications((prev) =>
        prev.map((n) => (n.notificationId === notif.notificationId ? updated : n))
      );
      const activePrefs = (settings || DEFAULT_USER_SETTINGS(notif.userId)).notificationPreferences;
      if (
        shouldPlayWhatsAppAlertSound({
          confirmed: result.confirmed,
          soundEnabled: activePrefs.soundEnabled,
        })
      ) {
        void playEmailAlertSound({
          gmailMessageId: notif.gmailMessageId,
          priority: notif.priority,
          soundEnabled: true,
          soundPreset: activePrefs.soundPreset,
          criticalSoundPreset: activePrefs.criticalSoundPreset,
          forceReplay: true,
        });
      }
      showToast(
        result.confirmed ? 'success' : result.resuming ? 'info' : 'error',
        result.confirmed
          ? result.resumed
            ? 'Saved WhatsApp session auto-resumed and retry confirmed sent.'
            : 'Retry confirmed sent.'
          : result.error || 'Retry failed.'
      );
      if (
        result.resumed ||
        (result.confirmed && live?.status !== 'connected') ||
        (!result.confirmed && /restarting|not connected|disconnected|resuming/i.test(result.error || ''))
      ) {
        loadLiveWhatsAppStatus(idToken)
          .then(setWhatsAppState)
          .catch(() => {});
      }
    } catch (err) {
      handleApiFailure(err, 'Retry failed.');
    } finally {
      setRetryingId(null);
    }
  };

  const handleConnectWhatsApp = async () => {
    if (!user?.emailVerified) return;
    setWhatsappBusy(true);
    try {
      const idToken = await requireIdToken();
      const next = await connectWhatsAppApi(idToken);
      setWhatsAppState(next);
      await saveWhatsAppSessionMeta({
        userId: user.uid,
        connectionStatus: next.status,
        accountName: next.accountName || '',
        accountPhone: next.accountPhone || '',
        connectedAt: next.connectedAt || '',
        lastActiveAt: next.lastActiveAt || '',
        lastError: next.error || '',
      }).catch((err) => {
        console.warn('Unable to persist WhatsApp session metadata right now:', err);
      });
      if (next.status === 'service_unconfigured') {
        showToast('error', 'Deploy whatsapp-service/ and set WHATSAPP_SERVICE_URL to link WhatsApp with a pairing code.');
      } else if (next.error) {
        showToast('error', next.error);
      } else {
        showToast('success', next.message || 'WhatsApp Web session requested.');
      }
    } catch (err) {
      handleApiFailure(err, 'Failed to reach WhatsApp service.');
    } finally {
      setWhatsappBusy(false);
    }
  };

  const handleRequestPairingCode = async (phoneNumber: string) => {
    if (!user?.emailVerified) return;
    if (!adminAccess?.isAdmin) {
      showToast(
        'error',
        adminAccess?.configured
          ? 'Administrator access is required to generate a WhatsApp pairing code.'
          : 'Administrator access is not configured yet. Set ADMIN_EMAILS in server environment variables and restart.'
      );
      return;
    }
    setPairingBusy(true);
    setWhatsAppState((prev) => ({
      available: prev?.available ?? true,
      mode: prev?.mode ?? 'external_service',
      status: 'connecting',
      authMode: 'pairing_code',
      hasPersistedSession: prev?.hasPersistedSession,
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      pairingPhoneMasked: prev?.pairingPhoneMasked || null,
      accountName: null,
      accountPhone: null,
      connectedAt: null,
      lastActiveAt: prev?.lastActiveAt ?? null,
      message: 'Initializing WhatsApp Web browser page for phone pairing code...',
      error: null,
    }));
    try {
      const idToken = await requireIdToken();
      let next: WhatsAppLiveState;
      try {
        next = await requestWhatsAppPairingCodeApi(idToken, phoneNumber);
      } catch (firstErr) {
        if (firstErr instanceof ApiAuthError && firstErr.code === 'FIREBASE_AUTH_EXPIRED') {
          const refreshedToken = await requireIdToken(true);
          next = await requestWhatsAppPairingCodeApi(refreshedToken, phoneNumber);
        } else {
          throw firstErr;
        }
      }
      setWhatsAppState(next);
      if (next.status === 'pairing_code_ready' && next.pairingCode) {
        showToast('success', 'Pairing code generated. Enter it in WhatsApp Mobile to link this device.');
      } else if (next.error) {
        showToast('error', next.error);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to request WhatsApp pairing code.';
      setWhatsAppState((prev) => ({
        available: prev?.available ?? true,
        mode: prev?.mode ?? 'external_service',
        status: 'error',
        authMode: 'pairing_code',
        hasPersistedSession: prev?.hasPersistedSession,
        qrCodeDataUrl: null,
        qrExpiresAt: null,
        pairingCode: null,
        pairingCodeExpiresAt: null,
        pairingPhoneMasked: null,
        accountName: null,
        accountPhone: null,
        connectedAt: null,
        lastActiveAt: prev?.lastActiveAt ?? null,
        message: 'Failed to generate WhatsApp pairing code.',
        error: msg,
      }));
      handleApiFailure(err, msg);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleRefreshWhatsApp = async () => {
    if (!user?.emailVerified) return;
    setWhatsappBusy(true);
    try {
      const idToken = await requireIdToken();
      const next = await loadLiveWhatsAppStatus(idToken);
      setWhatsAppState(next);
    } catch (err) {
      handleApiFailure(err, 'Unable to refresh WhatsApp status.');
    } finally {
      setWhatsappBusy(false);
    }
  };

  const handleDisconnectWhatsApp = async (logout: boolean) => {
    if (!user?.emailVerified) return;
    setWhatsappBusy(true);
    try {
      const idToken = await requireIdToken();
      const next = await disconnectWhatsAppApi(idToken, logout);
      setWhatsAppState(next);
      setLastTestResult(null);
      await saveWhatsAppSessionMeta({
        userId: user.uid,
        connectionStatus: 'disconnected',
        accountName: '',
        accountPhone: '',
        connectedAt: '',
        lastActiveAt: '',
        lastError: '',
      }).catch((err) => {
        console.warn('Unable to persist WhatsApp disconnect metadata right now:', err);
      });
      showToast('success', logout ? 'Logged out WhatsApp device.' : 'Disconnected WhatsApp session.');
    } catch (err) {
      handleApiFailure(err, 'Failed to disconnect WhatsApp.');
    } finally {
      setWhatsappBusy(false);
    }
  };

  const handleTestWhatsApp = async () => {
    if (!user?.emailVerified) return;
    void unlockNotificationAudio();
    let idToken: string;
    try {
      idToken = await requireIdToken();
    } catch (err) {
      handleApiFailure(err, 'Authentication required.');
      return;
    }

    const phoneCheck = validateRecipientPhone(settings?.notificationPreferences.recipientPhone);
    if (!phoneCheck.valid) {
      showToast('error', phoneCheck.error || 'Enter a valid WhatsApp recipient phone number in Settings.');
      return;
    }

    const live = await loadLiveWhatsAppStatus(idToken).catch(() => null);
    if (live) setWhatsAppState(live);
    const canSendOrResume =
      live?.status === 'connected' || Boolean(live?.hibernated || live?.hasPersistedSession);
    if (!canSendOrResume) {
      showToast(
        'info',
        live?.message || 'WhatsApp is not connected yet. Open Settings to connect before testing.'
      );
      return;
    }
    if (live?.status !== 'connected') {
      showToast('info', 'Resuming your saved WhatsApp session for test delivery...');
    }
    const ownAccountDigits = normalizeRecipientPhone(live?.accountPhone);
    const effectiveTestRecipient =
      phoneCheck.normalized && ownAccountDigits && phoneCheck.normalized === ownAccountDigits
        ? ''
        : phoneCheck.normalized;

    setTestingWhatsApp(true);
    setLastTestResult(null);
    try {
      const result = await sendTestWhatsAppApi(idToken, effectiveTestRecipient);
      setLastTestResult(result);
      if (result.resumed || (result.confirmed && live?.status !== 'connected')) {
        loadLiveWhatsAppStatus(idToken)
          .then(setWhatsAppState)
          .catch(() => {});
      }
      if (result.confirmed) {
        const activePrefs = (settings || DEFAULT_USER_SETTINGS(user.uid)).notificationPreferences;
        if (
          shouldPlayWhatsAppAlertSound({
            confirmed: true,
            soundEnabled: activePrefs.soundEnabled,
          })
        ) {
          void playPresetSound(activePrefs.soundPreset, false);
        }
        showToast(
          'success',
          result.messageId
            ? `${result.resumed ? 'Session resumed — test' : 'Test'} alert confirmed sent (ID: ${result.messageId.slice(-12)}).`
            : 'Test alert confirmed sent to your personal WhatsApp!'
        );
      } else {
        const errText =
          result.error ||
          (result.status === 'unknown'
            ? 'Delivery status is unknown. Check your WhatsApp chat before retrying.'
            : 'Test message could not be sent.');
        showToast('error', errText);
        if (/restarting|not connected|disconnected|resuming/i.test(errText)) {
          loadLiveWhatsAppStatus(idToken)
            .then(setWhatsAppState)
            .catch(() => {});
        }
      }
    } catch (err) {
      handleApiFailure(err, 'Test WhatsApp send failed.');
    } finally {
      setTestingWhatsApp(false);
    }
  };

  const handleRunAdminDiagnostics = useCallback(
    async (runBrowserProbe: boolean) => {
      if (!user?.emailVerified || !adminAccess?.isAdmin) return;
      setAdminDiagBusy(true);
      setAdminDiagError(null);
      try {
        const idToken = await requireIdToken();
        const report = await fetchAdminWhatsAppDiagnostics(idToken, {
          runNetworkProbe: true,
          runBrowserProbe,
        });
        setAdminDiagnostics(report);
        showToast(
          'success',
          runBrowserProbe
            ? 'Worker network and Chromium diagnostics completed.'
            : 'Worker network and capacity diagnostics updated.'
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to run admin diagnostics.';
        setAdminDiagError(msg);
        handleApiFailure(err, msg);
      } finally {
        setAdminDiagBusy(false);
      }
    },
    [adminAccess?.isAdmin, handleApiFailure, requireIdToken, showToast, user?.emailVerified]
  );

  const handleSaveSettings = async (next: UserSettings) => {
    const phoneCheck = validateRecipientPhone(next.notificationPreferences.recipientPhone);
    if (!phoneCheck.valid) {
      showToast('error', phoneCheck.error || 'Invalid recipient WhatsApp number.');
      return;
    }
    const sanitized: UserSettings = {
      ...next,
      notificationPreferences: {
        ...next.notificationPreferences,
        recipientPhone: phoneCheck.normalized,
      },
    };
    setSavingSettings(true);
    try {
      await saveUserSettings(sanitized);
      setSettings(sanitized);
      showToast('success', 'Preferences saved.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save preferences.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleEnablePush = async () => {
    if (!user?.emailVerified) return;
    setPushBusy(true);
    setPushError(null);
    try {
      const idToken = await requireIdToken();
      await unlockNotificationAudio();
      const result = await enableBrowserPushNotifications(user.uid, idToken);
      setPushCaps(detectBrowserPushCapabilities());
      if (result.ok && result.subscription) {
        setPushSubscribed(true);
        setPushError(null);
        setPushSubs((prev) => {
          const rest = prev.filter((s) => s.subscriptionId !== result.subscription!.subscriptionId);
          return [result.subscription!, ...rest];
        });
        const baseSettings = settings || DEFAULT_USER_SETTINGS(user.uid);
        const nextSettings: UserSettings = {
          ...baseSettings,
          notificationPreferences: {
            ...baseSettings.notificationPreferences,
            pushEnabled: true,
          },
        };
        setSettings(nextSettings);
        await saveUserSettings(nextSettings).catch(() => {});
        showToast('success', 'Desktop & mobile push notifications enabled.');
      } else {
        setPushSubscribed(Boolean(await getActiveBrowserPushSubscription()));
        const errMsg = result.error || 'Could not enable push notifications.';
        setPushError(errMsg);
        showToast(result.permission === 'granted' ? 'info' : 'error', errMsg);
      }
    } catch (err) {
      if (err instanceof ApiAuthError && !isGmailTokenError(err)) {
        handleAuthExpiry(err.message);
        return;
      }
      const errMsg = err instanceof Error ? err.message : 'Failed to enable push notifications.';
      setPushError(errMsg);
      showToast('error', errMsg);
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePush = async () => {
    if (!user?.emailVerified) return;
    setPushBusy(true);
    try {
      const idToken = await requireIdToken();
      const result = await disableBrowserPushNotifications(user.uid, idToken);
      const remainingBrowserSub = await getActiveBrowserPushSubscription();
      setPushSubscribed(Boolean(remainingBrowserSub));
      setPushSubs([]);
      const baseSettings = settings || DEFAULT_USER_SETTINGS(user.uid);
      const nextSettings: UserSettings = {
        ...baseSettings,
        notificationPreferences: {
          ...baseSettings.notificationPreferences,
          pushEnabled: false,
        },
      };
      setSettings(nextSettings);
      await saveUserSettings(nextSettings).catch(() => {});
      if (result.ok) {
        showToast('success', 'Push notifications disabled for this browser.');
      } else {
        showToast('error', result.error || 'Failed to disable push notifications.');
      }
    } catch (err) {
      handleApiFailure(err, 'Failed to disable push notifications.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleRefreshPushStatus = async () => {
    const caps = detectBrowserPushCapabilities();
    setPushCaps(caps);
    const activeBrowserSub = await getActiveBrowserPushSubscription();
    setPushSubscribed(Boolean(activeBrowserSub));

    if (caps.permission === 'granted') {
      if (health?.pushConfigured && !activeBrowserSub && user?.emailVerified) {
        await handleEnablePush();
        return;
      }
      showToast('success', 'Browser notification permission is allowed.');
    } else if (caps.permission === 'denied') {
      showToast(
        'info',
        caps.isInIframe
          ? 'Notifications are blocked inside the preview frame. Use "Open in New Tab to Enable" below.'
          : 'Notifications are still blocked in your browser site settings. Change Notifications to Allow, then click Re-check Permission.'
      );
    } else {
      showToast('info', 'Click Enable Notifications to allow alerts.');
    }
  };

  const handleTestPush = async () => {
    if (!user?.emailVerified) return;
    const caps = detectBrowserPushCapabilities();
    setPushCaps(caps);
    if (caps.permission !== 'granted') {
      showToast(
        'info',
        caps.isInIframe
          ? 'Notifications are blocked inside this preview frame. Click "Open in New Tab to Enable" to test OS push notifications.'
          : caps.permission === 'denied'
            ? 'Notifications are blocked in your browser settings. Allow Notifications in your address bar, then click Re-check Permission.'
            : 'Grant notification permission first using Enable Notifications.'
      );
      return;
    }

    setTestingPush(true);
    try {
      const idToken = await requireIdToken();
      await unlockNotificationAudio();
      if (health?.pushConfigured && pushSubsRef.current.length > 0) {
        const result = await sendTestPushApi(idToken, pushSubsRef.current);
        if (result.expiredEndpoints?.length) {
          await cleanupExpiredPushEndpoints(user.uid, result.expiredEndpoints);
        }
        if (result.sentCount > 0) {
          const activeSettingsSnapshot = settings || DEFAULT_USER_SETTINGS(user.uid);
          void playPresetSound(activeSettingsSnapshot.notificationPreferences.soundPreset, false);
          showToast('success', `Test push notification sent to ${result.sentCount} device(s).`);
          return;
        }
      }

      const shown = await showForegroundBrowserNotification({
        title: 'inBox2Whatsapp Test Alert',
        body: 'Browser OS notifications and sound alerts are active on this device.',
        tag: 'inbox2wa-test-alert',
        url: '/',
      });
      const activeSettingsSnapshot = settings || DEFAULT_USER_SETTINGS(user.uid);
      void playPresetSound(activeSettingsSnapshot.notificationPreferences.soundPreset, false);
      if (shown) {
        showToast(
          'success',
          health?.pushConfigured
            ? 'Test browser notification shown! Click Enable Notifications to also link background push.'
            : 'Test browser notification shown! (Add VAPID keys on the server for background push when the tab is closed.)'
        );
      } else {
        showToast('error', 'Could not display browser notification. Check OS Focus/Do Not Disturb settings.');
      }
    } catch (err) {
      handleApiFailure(err, 'Test push notification failed.');
    } finally {
      setTestingPush(false);
    }
  };

  const handleTestSound = async (
    preset: SoundPreset | CriticalSoundPreset,
    isCritical: boolean
  ) => {
    const played = await playPresetSound(preset, isCritical);
    if (!played) {
      showToast('info', 'Audio could not play. Check your browser or device mute settings.');
    }
  };

  const handleMarkAlertRead = async (alertId: string) => {
    setAlerts((prev) => prev.map((a) => (a.alertId === alertId ? { ...a, read: true } : a)));
    dismissBanner(alertId);
    await markInAppAlertRead(alertId, true).catch(() => {});
  };

  const handleMarkAllAlertsRead = async () => {
    if (!user) return;
    const unreadIds = alerts.filter((a) => !a.read && a.userId).map((a) => a.alertId);
    setAlerts((prev) => prev.map((a) => ({ ...a, read: true })));
    setAlertBanners([]);
    if (unreadIds.length > 0) {
      await markAllInAppAlertsRead(user.uid, unreadIds).catch(() => {});
    }
    showToast('success', 'All notifications marked as read.');
  };

  const handleClearAllAlerts = async () => {
    if (!user) return;
    await clearAllInAppAlerts(user.uid);
    setAlerts([]);
    setAlertBanners([]);
    showToast('success', 'Notification history cleared.');
  };

  const handleDeleteAllData = async () => {
    if (!user) return;
    await deleteAllUserData(user.uid);
    setEmails([]);
    setNotifications([]);
    setAlerts([]);
    setAlertBanners([]);
    setPushSubs([]);
    setPushSubscribed(false);
    setGmailMeta(null);
    setSelectedEmail(null);
    const defaults = DEFAULT_USER_SETTINGS(user.uid);
    setSettings(defaults);
    showToast('success', 'All application data deleted from Firestore.');
  };

  const navigate = (view: AppView) => {
    setActiveView(view);
    setMobileMenuOpen(false);
    if (view !== 'inbox' && view !== 'important' && view !== 'spam') {
      setSelectedEmail(null);
    }
  };

  const selectEmailFromDashboard = useCallback((email: EmailRecord) => {
    setSelectedEmail(email);
    setActiveView(
      email.classification === 'SPAM' || email.isSpam
        ? 'spam'
        : email.classification === 'CRITICAL' || email.classification === 'IMPORTANT'
        ? 'important'
        : 'inbox'
    );
  }, []);

  const handleOpenAlertEmail = useCallback(
    (alert: InAppAlertRecord) => {
      if (!alert.read) {
        void handleMarkAlertRead(alert.alertId);
      } else {
        dismissBanner(alert.alertId);
      }
      const match = emails.find(
        (e) => e.emailId === alert.emailId || e.gmailMessageId === alert.gmailMessageId
      );
      if (match) {
        selectEmailFromDashboard(match);
      } else {
        setActiveView('inbox');
        showToast('info', 'Email not found in the currently loaded inbox list. Sync Gmail to refresh.');
      }
    },
    [dismissBanner, emails, selectEmailFromDashboard, showToast]
  );

  // Open email when launched from a push notification click (/?openEmail=... or SW message)
  useEffect(() => {
    if (!pendingOpenEmailId || isCheckingAuth || !user?.emailVerified || emails.length === 0) return;
    const match = emails.find(
      (e) => e.emailId === pendingOpenEmailId || e.gmailMessageId === pendingOpenEmailId
    );
    if (match) {
      selectEmailFromDashboard(match);
      const alertMatch = alerts.find(
        (a) => a.emailId === match.emailId || a.gmailMessageId === match.gmailMessageId
      );
      if (alertMatch && !alertMatch.read) {
        setAlerts((prev) =>
          prev.map((a) => (a.alertId === alertMatch.alertId ? { ...a, read: true } : a))
        );
        void markInAppAlertRead(alertMatch.alertId, true).catch(() => {});
      }
    }
    setPendingOpenEmailId(null);
    if (window.location.search.includes('openEmail=')) {
      const cleanUrl = `${window.location.pathname}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
    }
  }, [pendingOpenEmailId, isCheckingAuth, user?.emailVerified, emails, alerts, selectEmailFromDashboard]);

  if (isPrivacyRoute(pathname)) {
    return (
      <ErrorBoundary>
        <PrivacyPolicyView
          isSignedIn={Boolean(user && (user.emailVerified || userEmailVerified))}
          onBackToApp={() => navigateToPath('/')}
        />
      </ErrorBoundary>
    );
  }

  if (isCheckingAuth) {
    return (
      <div className="min-h-screen bg-[#F8F7FC] flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 border-2 border-[#DDD6FE] border-t-[#6D28D9] rounded-full animate-spin mx-auto" />
          <p className="text-sm text-[#64748B]">Loading inBox2Whatsapp...</p>
        </div>
      </div>
    );
  }

  if (!user || (!user.emailVerified && !userEmailVerified)) {
    return (
      <ErrorBoundary>
        <SignedOutView
          onGoogleSignIn={handleGoogleSignIn}
          onEmailSignIn={handleEmailSignIn}
          onEmailRegister={handleEmailRegister}
          onPasswordReset={handlePasswordReset}
          isSigningIn={isSigningIn}
          notice={authNotice}
          infoNotice={authInfoNotice}
          unverifiedEmail={user && !user.emailVerified && !userEmailVerified ? user.email || 'your account' : null}
          onResendVerification={handleResendVerification}
          onCheckVerification={handleCheckVerification}
          onLogoutUnverified={handleLogout}
          onOpenPrivacy={() => navigateToPath('/privacy')}
        />
      </ErrorBoundary>
    );
  }

  const activeSettings = settings || DEFAULT_USER_SETTINGS(user.uid);
  const unreadAlertCount = alerts.filter((a) => !a.read).length;

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#F8F7FC] text-[#0F172A] flex">
        {/* Mobile sidebar backdrop */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-30 bg-[#0F172A]/40 lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}

        {/* Sidebar */}
        <aside
          className={`fixed lg:sticky top-0 left-0 z-40 h-screen w-64 bg-white border-r border-[#E4E1EE] flex flex-col justify-between transition-transform duration-200 ${
            mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
          }`}
        >
          <div className="p-5 flex flex-col min-h-0 flex-1">
            <div className="flex items-center justify-between mb-7">
              <button
                type="button"
                onClick={() => navigate('dashboard')}
                className="text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                inBox2<span className="text-[#6D28D9]">Whatsapp</span>
              </button>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="lg:hidden p-1.5 rounded-lg text-[#64748B] hover:bg-[#F3F0FA]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="space-y-1 flex-1" aria-label="Primary navigation">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                const showNotifBadge = item.id === 'notifications' && unreadAlertCount > 0;
                const showAckBadge =
                  item.id === 'inbox' &&
                  Boolean(companyWorkspace.company) &&
                  companyWorkspace.myPendingAckCount > 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(item.id)}
                    className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#EDE9FE] text-[#5B21B6]'
                        : 'text-[#475569] hover:bg-[#F8F7FC] hover:text-[#0F172A]'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#6D28D9]' : 'text-[#64748B]'}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {showNotifBadge && (
                      <span
                        aria-label={`${unreadAlertCount} unread notifications`}
                        className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-[#DC2626] text-white text-[11px] font-bold leading-none shrink-0"
                      >
                        {unreadAlertCount > 99 ? '99+' : unreadAlertCount}
                      </span>
                    )}
                    {showAckBadge && (
                      <span
                        aria-label={`${companyWorkspace.myPendingAckCount} alerts pending acknowledgement`}
                        className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-[#D97706] text-white text-[11px] font-bold leading-none shrink-0"
                      >
                        {companyWorkspace.myPendingAckCount > 99 ? '99+' : companyWorkspace.myPendingAckCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="p-4 border-t border-[#E4E1EE] space-y-3">
            <PWAInstallButton compact />
            <div className="px-2 min-w-0">
              <p className="text-xs font-semibold text-[#0F172A] truncate">
                {user.displayName || 'Account'}
              </p>
              <p className="text-xs text-[#64748B] truncate">{user.email}</p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-[#475569] hover:bg-[#FEF2F2] hover:text-[#B91C1C] transition-colors"
            >
              <LogOut className="w-4 h-4" />
              Logout
            </button>
          </div>
        </aside>

        {/* Main Content */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Compact Mobile Header */}
          <header className="lg:hidden sticky top-0 z-20 h-14 bg-white border-b border-[#E4E1EE] px-4 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="p-2 -ml-2 rounded-lg text-[#334155] hover:bg-[#F3F0FA]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span
              className="text-base font-bold tracking-tight text-[#0F172A]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              inBox2<span className="text-[#6D28D9]">Whatsapp</span>
            </span>
            <div className="flex items-center gap-1 -mr-2">
              <button
                type="button"
                onClick={() => navigate('notifications')}
                aria-label="Open notifications"
                className="relative p-2 rounded-lg text-[#334155] hover:bg-[#F3F0FA]"
              >
                <Bell className="w-4 h-4" />
                {unreadAlertCount > 0 && (
                  <span className="absolute top-1 right-1 inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-[#DC2626] text-white text-[10px] font-bold leading-none">
                    {unreadAlertCount > 9 ? '9+' : unreadAlertCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => navigate('settings')}
                aria-label="Open settings"
                className="p-2 rounded-lg text-[#334155] hover:bg-[#F3F0FA]"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* Real-time clickable in-app notification banners */}
          {alertBanners.length > 0 && (
            <div
              className="fixed top-4 right-4 z-50 w-[min(22rem,calc(100vw-2rem))] space-y-2.5"
              aria-live="polite"
            >
              {alertBanners.map((banner) => {
                const isCritical = banner.priority === 'CRITICAL';
                const isImportant = banner.priority === 'IMPORTANT';
                return (
                  <div
                    key={banner.alertId}
                    className={`rounded-xl border bg-white shadow-xl p-3.5 transition-all ${
                      isCritical
                        ? 'border-[#FCA5A5] ring-1 ring-[#DC2626]/20'
                        : isImportant
                          ? 'border-[#DDD6FE]'
                          : 'border-[#CBD5E1]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenAlertEmail(banner)}
                        className="flex-1 min-w-0 text-left space-y-1"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                              isCritical
                                ? 'bg-[#FEF2F2] text-[#B91C1C]'
                                : isImportant
                                  ? 'bg-[#EDE9FE] text-[#5B21B6]'
                                  : 'bg-[#F1F5F9] text-[#475569]'
                            }`}
                          >
                            {banner.priority}
                          </span>
                          <span className="text-[11px] text-[#64748B] truncate">
                            {formatAlertTime(banner.receivedAt)}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-[#0F172A] truncate">
                          {banner.sender}
                        </p>
                        <p className="text-xs font-medium text-[#334155] truncate">
                          {banner.subject}
                        </p>
                        {banner.preview && (
                          <p className="text-[11px] text-[#64748B] line-clamp-2 leading-relaxed">
                            {banner.preview}
                          </p>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => dismissBanner(banner.alertId)}
                        aria-label="Dismiss alert banner"
                        className="p-1 text-[#94A3B8] hover:text-[#0F172A] rounded shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Toast feedback banner */}
          {toast && (
            <div className="fixed bottom-5 right-5 z-50 max-w-sm">
              <div
                role="status"
                className={`flex items-start gap-2.5 px-4 py-3 rounded-xl border shadow-lg text-sm ${
                  toast.kind === 'success'
                    ? 'bg-white border-[#BBF7D0] text-[#166534]'
                    : toast.kind === 'info'
                      ? 'bg-white border-[#CBD5E1] text-[#334155]'
                      : 'bg-white border-[#FECACA] text-[#991B1B]'
                }`}
              >
                {toast.kind === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : toast.kind === 'info' ? (
                  <Inbox className="w-4 h-4 shrink-0 mt-0.5 text-[#475569]" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span className="text-xs leading-relaxed">{toast.text}</span>
                <button
                  type="button"
                  onClick={() => setToast(null)}
                  aria-label="Dismiss notification"
                  className="ml-1 text-[#64748B] hover:text-[#0F172A]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          <main className="flex-1 p-5 sm:p-7 lg:p-8 max-w-7xl w-full mx-auto space-y-5">
            {companyWorkspace.pendingInvites.length > 0 && !companyWorkspace.activeCompanyId && (
              <div className="bg-[#F5F3FF] border border-[#DDD6FE] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2 text-[#4C1D95] min-w-0">
                  <MailCheck className="w-4 h-4 text-[#6D28D9] shrink-0" />
                  <span className="font-medium truncate">
                    Invitation to join <strong>{companyWorkspace.pendingInvites[0].companyName}</strong> ({user.email}).
                  </span>
                </div>
                <button
                  type="button"
                  disabled={companyWorkspace.acceptingInviteId === companyWorkspace.pendingInvites[0].inviteId}
                  onClick={() => void companyWorkspace.acceptInvite(companyWorkspace.pendingInvites[0])}
                  className="px-3 py-1.5 rounded-lg bg-[#6D28D9] text-white font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
                >
                  {companyWorkspace.acceptingInviteId === companyWorkspace.pendingInvites[0].inviteId
                    ? 'Joining...'
                    : 'Accept Invitation'}
                </button>
              </div>
            )}

            {activeView === 'dashboard' && (
              <DashboardView
                emails={emails}
                notifications={notifications}
                gmailMeta={gmailMeta}
                gmailTokenActive={Boolean(gmailToken || employeeGmailStatus?.connected)}
                recipientPhone={activeSettings.notificationPreferences.recipientPhone}
                whatsappState={whatsappState}
                health={health}
                lastSyncStats={lastSyncStats}
                syncing={syncing}
                testingWhatsApp={testingWhatsApp}
                onSyncNow={() => void handleSyncNow()}
                onConnectGmail={() => void handleConnectGmail()}
                onTestWhatsApp={handleTestWhatsApp}
                onNavigate={navigate}
                onSelectEmail={selectEmailFromDashboard}
                pendingInviteCount={companyWorkspace.pendingInvites.length}
                employeeGmailContext={{
                  backendStatus: employeeGmailStatus,
                  connecting: connectingGmail,
                  disconnecting: disconnectingEmployeeGmail,
                  personalWhatsAppPhone: personalWhatsAppTarget.phone,
                  personalWhatsAppSource: personalWhatsAppTarget.source,
                  onDisconnectGmail: () => void handleDisconnectEmployeeGmail(),
                  adminStats: adminEmployeeGmailStats,
                  loadingAdminStatuses: loadingAdminEmployeeStatuses,
                  onRefreshAdminStatuses: () => void refreshAdminEmployeeStatuses(),
                }}
                companyContext={
                  companyWorkspace.company
                    ? {
                        company: companyWorkspace.company,
                        kpis: companyWorkspace.kpis,
                        alerts: companyWorkspace.alerts,
                        isCompanyAdmin: companyWorkspace.isCompanyAdmin,
                        gmailBackendStatus: companyWorkspace.gmailBackendStatus,
                        connectingGmail: companyWorkspace.connectingGmail,
                        syncingGmail: companyWorkspace.syncingGmail,
                        currentUserId: user.uid,
                        memberCount: companyWorkspace.members.length,
                        recipientStats: companyWorkspace.recipientStats,
                        onConnectSharedGmail: () => void companyWorkspace.connectSharedGmail(),
                        onSyncSharedGmail: () => void companyWorkspace.syncSharedGmail(false),
                        onOpenAlert: (alert) => {
                          setSelectedMailAlertId(alert.alertId);
                          setMailAlertsFilter({ ackStatus: 'ALL', departmentId: 'ALL' });
                          navigate('inbox');
                        },
                        onOpenMailAlerts: (filter) => {
                          setSelectedMailAlertId(null);
                          setMailAlertsFilter(filter || { ackStatus: 'ALL', departmentId: 'ALL' });
                          navigate('inbox');
                        },
                      }
                    : null
                }
              />
            )}

            {activeView === 'inbox' && companyWorkspace.company && companyWorkspace.currentMember ? (
              <div className="space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Mail Alerts</h1>
                      {companyWorkspace.myPendingAckCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setMailAlertsFilter({ ackStatus: 'MY_PENDING', departmentId: 'ALL' })}
                          className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] text-xs font-semibold tabular-nums whitespace-nowrap"
                        >
                          {companyWorkspace.myPendingAckCount} pending your ack
                        </button>
                      )}
                    </div>
                    <p className="text-sm text-[#64748B] mt-0.5">
                      Shared company emails routed by department. Opening an email never marks it acknowledged.
                    </p>
                  </div>
                  {companyWorkspace.isCompanyAdmin && (
                    <button
                      type="button"
                      onClick={() =>
                        companyWorkspace.gmailBackendStatus?.tokenActive
                          ? void companyWorkspace.syncSharedGmail(false)
                          : void companyWorkspace.connectSharedGmail()
                      }
                      disabled={companyWorkspace.syncingGmail || companyWorkspace.connectingGmail}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60 self-start sm:self-auto"
                    >
                      <RefreshCw
                        className={`w-4 h-4 ${
                          companyWorkspace.syncingGmail || companyWorkspace.connectingGmail ? 'animate-spin' : ''
                        }`}
                      />
                      {companyWorkspace.syncingGmail
                        ? 'Syncing Mail...'
                        : companyWorkspace.connectingGmail
                          ? 'Connecting...'
                          : companyWorkspace.gmailBackendStatus?.tokenActive
                            ? 'Sync Shared Gmail'
                            : 'Connect Shared Gmail'}
                    </button>
                  )}
                </div>

                {companyWorkspace.realtimeError && (
                  <div className="bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-4 py-3 flex items-center gap-2 text-xs text-[#991B1B]">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{companyWorkspace.realtimeError}</span>
                  </div>
                )}

                <CompanyAlertsTab
                  companyId={companyWorkspace.company.companyId}
                  alerts={companyWorkspace.alerts}
                  departments={companyWorkspace.departments}
                  members={companyWorkspace.members}
                  notificationLogs={companyWorkspace.notificationLogs}
                  currentMember={companyWorkspace.currentMember}
                  ackReports={companyWorkspace.ackReports}
                  initialFilter={mailAlertsFilter}
                  initialSelectedAlertId={selectedMailAlertId}
                  onMarkRead={companyWorkspace.markAlertRead}
                  onAcknowledge={companyWorkspace.acknowledgeAlert}
                  onRerouteAlert={companyWorkspace.rerouteAlert}
                  onRetryNotifications={companyWorkspace.retryAlertNotifications}
                />
              </div>
            ) : (
              (activeView === 'inbox' || activeView === 'important' || activeView === 'spam') && (
                <EmailsView
                  mode={activeView}
                  emails={emails}
                  selectedEmail={selectedEmail}
                  gmailTokenActive={Boolean(gmailToken || employeeGmailStatus?.connected)}
                  gmailAddress={gmailMeta?.gmailAddress}
                  syncing={syncing}
                  reanalyzingId={reanalyzingId}
                  sendingAlertId={sendingAlertId}
                  onSelectEmail={setSelectedEmail}
                  onSyncNow={() => void handleSyncNow()}
                  onConnectGmail={() => void handleConnectGmail()}
                  onOverrideClassification={handleOverrideClassification}
                  onReanalyze={handleReanalyze}
                  onManualWhatsAppAlert={handleManualWhatsAppAlert}
                />
              )
            )}

            {activeView === 'notifications' && (
              <NotificationsView
                alerts={alerts}
                notifications={notifications}
                retryingId={retryingId}
                onRetry={handleRetryNotification}
                onTestWhatsApp={handleTestWhatsApp}
                testingWhatsApp={testingWhatsApp}
                whatsappConnected={whatsappState?.status === 'connected' || Boolean(whatsappState?.hasPersistedSession)}
                onOpenAlertEmail={handleOpenAlertEmail}
                onMarkAlertRead={handleMarkAlertRead}
                onMarkAllAlertsRead={handleMarkAllAlertsRead}
                onClearAllAlerts={handleClearAllAlerts}
              />
            )}

            {activeView === 'team' && <TeamManagementView workspace={companyWorkspace} />}

            {activeView === 'analytics' && (
              <AnalyticsView emails={emails} notifications={notifications} />
            )}

            {activeView === 'settings' && (
              <SettingsView
                settings={activeSettings}
                gmailMeta={gmailMeta}
                gmailTokenActive={Boolean(gmailToken || employeeGmailStatus?.connected)}
                connectingGmail={connectingGmail}
                whatsappState={whatsappState}
                lastTestResult={lastTestResult}
                syncing={syncing}
                whatsappBusy={whatsappBusy}
                pairingBusy={pairingBusy}
                testingWhatsApp={testingWhatsApp}
                savingSettings={savingSettings}
                onSaveSettings={handleSaveSettings}
                onSyncNow={handleSyncNow}
                onReconnectGmail={() => void handleConnectGmail()}
                onConnectWhatsApp={handleConnectWhatsApp}
                onRequestPairingCode={(phone) => void handleRequestPairingCode(phone)}
                onRefreshWhatsApp={handleRefreshWhatsApp}
                onDisconnectWhatsApp={handleDisconnectWhatsApp}
                onTestWhatsApp={handleTestWhatsApp}
                pushCapabilities={pushCaps}
                pushConfigured={Boolean(health?.pushConfigured)}
                pushBusy={pushBusy}
                pushSubscribed={pushSubscribed}
                pushError={pushError}
                testingPush={testingPush}
                onEnablePush={handleEnablePush}
                onDisablePush={handleDisablePush}
                onRefreshPushStatus={handleRefreshPushStatus}
                onTestPush={handleTestPush}
                onTestSound={handleTestSound}
                isAdmin={Boolean(adminAccess?.isAdmin)}
                adminConfigured={Boolean(adminAccess?.configured)}
                adminDiagnostics={adminDiagnostics}
                adminDiagBusy={adminDiagBusy}
                adminDiagError={adminDiagError}
                onRunAdminDiagnostics={(options) => handleRunAdminDiagnostics(options.probeBrowser)}
                onDeleteAllData={handleDeleteAllData}
                onLogout={handleLogout}
                companyContext={
                  companyWorkspace.company
                    ? {
                        company: companyWorkspace.company,
                        departments: companyWorkspace.departments,
                        rules: companyWorkspace.rules,
                        isCompanyAdmin: companyWorkspace.isCompanyAdmin,
                        gmailBackendStatus: companyWorkspace.gmailBackendStatus,
                        connectingGmail: companyWorkspace.connectingGmail,
                        syncingGmail: companyWorkspace.syncingGmail,
                        onConnectSharedGmail: () => void companyWorkspace.connectSharedGmail(),
                        onDisconnectSharedGmail: () => void companyWorkspace.disconnectSharedGmail(),
                        onSyncSharedGmail: (force) => void companyWorkspace.syncSharedGmail(Boolean(force)),
                        onUpdateChannelSettings: companyWorkspace.updateChannelSettings,
                        onCreateDepartment: companyWorkspace.createDepartment,
                        onUpdateDepartment: companyWorkspace.updateDepartment,
                        onDeleteDepartment: companyWorkspace.deleteDepartment,
                        onSaveRule: companyWorkspace.saveRule,
                        onDeleteRule: companyWorkspace.deleteRule,
                        onSaveCompanyAlertRules: companyWorkspace.saveCompanyAlertRules,
                      }
                    : null
                }
              />
            )}
          </main>

          <footer className="border-t border-[#E4E1EE] bg-white/80 mt-auto">
            <div className="max-w-7xl w-full mx-auto px-5 sm:px-7 lg:px-8 py-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[#64748B]">
              <span>inBox2Whatsapp — Multi-User Email to WhatsApp Alerts</span>
              <div className="flex flex-wrap items-center gap-4">
                <span>
                  Support:{' '}
                  <a
                    href="mailto:inbox2whatsapp.support@gmail.com"
                    className="font-medium text-[#6D28D9] hover:underline"
                  >
                    inbox2whatsapp.support@gmail.com
                  </a>
                </span>
                <span aria-hidden="true">·</span>
                <a
                  href="/privacy"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateToPath('/privacy');
                  }}
                  className="font-medium text-[#6D28D9] hover:underline"
                >
                  Privacy Policy
                </a>
              </div>
            </div>
          </footer>
        </div>
      </div>
    </ErrorBoundary>
  );
}
