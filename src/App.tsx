import { useCallback, useEffect, useRef, useState } from 'react';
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
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  DEFAULT_USER_SETTINGS,
  type AppView,
  type EmailClassification,
  type EmailRecord,
  type GmailConnectionMeta,
  type HealthStatus,
  type NotificationRecord,
  type UserSettings,
  type WhatsAppLiveState,
} from './types/app';
import {
  clearAccessToken,
  googleSignIn,
  initAuth,
  logoutUser,
} from './lib/firebase';
import {
  deleteAllUserData,
  loadEmails,
  loadGmailConnection,
  loadNotifications,
  loadUserSettings,
  overrideEmailClassification,
  saveEmailRecord,
  saveGmailConnection,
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
  fetchHealth,
  fetchWhatsAppStatus,
  sendTestWhatsAppApi,
  sendWhatsAppMessageApi,
  syncGmailInbox,
} from './lib/apiClient';
import {
  buildEmailDocId,
  buildNotificationId,
  evaluateNotificationEligibility,
  formatWhatsAppAlertMessage,
  isPermanentWhatsAppError,
} from './utils/notificationFormatter';
import { redactSensitiveSnippets } from './utils/emailParser';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SignedOutView } from './components/SignedOutView';
import { DashboardView } from './components/DashboardView';
import { EmailsView } from './components/EmailsView';
import { NotificationsView } from './components/NotificationsView';
import { AnalyticsView } from './components/AnalyticsView';
import { SettingsView } from './components/SettingsView';

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'inbox', label: 'Inbox', icon: Inbox },
  { id: 'important', label: 'Important Emails', icon: Star },
  { id: 'spam', label: 'Spam Detection', icon: ShieldAlert },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [returningUserEmail, setReturningUserEmail] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<AppView>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [gmailMeta, setGmailMeta] = useState<GmailConnectionMeta | null>(null);
  const [whatsappState, setWhatsAppState] = useState<WhatsAppLiveState | null>(null);
  const [emails, setEmails] = useState<EmailRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [selectedEmail, setSelectedEmail] = useState<EmailRecord | null>(null);

  const [syncing, setSyncing] = useState(false);
  const [whatsappBusy, setWhatsappBusy] = useState(false);
  const [testingWhatsApp, setTestingWhatsApp] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [reanalyzingId, setReanalyzingId] = useState<string | null>(null);
  const [sendingAlertId, setSendingAlertId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((kind: 'success' | 'error', text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  const handleAuthExpiry = useCallback((message: string) => {
    clearAccessToken();
    setAccessToken(null);
    setNeedsAuth(true);
    setAuthNotice(message);
  }, []);

  useEffect(() => {
    fetchHealth()
      .then(setHealth)
      .catch(() => setHealth({ ok: false, aiConfigured: false, whatsappMode: 'unconfigured', whatsappConfigured: false, timestamp: new Date().toISOString() }));
  }, []);

  const hydrateUserData = useCallback(async (signedInUser: User, token: string) => {
    await upsertUserProfile(signedInUser);
    const [loadedSettings, loadedGmail, loadedEmails, loadedNotifs, liveWa] = await Promise.all([
      loadUserSettings(signedInUser.uid),
      loadGmailConnection(signedInUser.uid),
      loadEmails(signedInUser.uid, 150),
      loadNotifications(signedInUser.uid, 150),
      fetchWhatsAppStatus(token).catch(() => null),
    ]);
    setSettings(loadedSettings);
    setGmailMeta(loadedGmail);
    setEmails(loadedEmails);
    setNotifications(loadedNotifs);
    if (liveWa) setWhatsAppState(liveWa);
  }, []);

  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, token) => {
        setUser(signedInUser);
        setAccessToken(token);
        setReturningUserEmail(null);
        setNeedsAuth(false);
        setIsCheckingAuth(false);
      },
      (existingUser) => {
        setUser(existingUser);
        setAccessToken(null);
        setReturningUserEmail(existingUser?.email || null);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return unsubscribe;
  }, []);

  const handleSignIn = useCallback(async () => {
    setIsSigningIn(true);
    setAuthNotice(null);
    try {
      const { user: signedInUser, accessToken: token } = await googleSignIn();
      setUser(signedInUser);
      setAccessToken(token);
      setReturningUserEmail(null);
      setNeedsAuth(false);
      await hydrateUserData(signedInUser, token);
      showToast('success', 'Connected to Google and Gmail.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in was cancelled or blocked.';
      setAuthNotice(msg);
    } finally {
      setIsSigningIn(false);
    }
  }, [hydrateUserData, showToast]);

  const handleLogout = useCallback(async () => {
    await logoutUser();
    setUser(null);
    setAccessToken(null);
    setNeedsAuth(true);
    setReturningUserEmail(null);
    setEmails([]);
    setNotifications([]);
    setGmailMeta(null);
    setWhatsAppState(null);
    setSelectedEmail(null);
    setSettings(null);
    setActiveView('dashboard');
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
          activeSettings.aiPreferences.importanceThreshold
        );
        if (!check.eligible || !check.priority) return;
      }

      const notificationId = buildNotificationId(currentUser.uid, email.gmailMessageId);
      const alreadySent = notifications.some(
        (n) => n.notificationId === notificationId && n.status === 'sent'
      );
      if (alreadySent && !forceSend) return;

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
        whatsappRecipient: activeSettings.notificationPreferences.recipientPhone,
        messageContent,
        status: 'sending',
        permanentFailure: false,
        attempts: 1,
        errorDetails: '',
        sentAt: '',
      };

      await saveNotificationRecord(baseRecord);

      const sendResult = await sendWhatsAppMessageApi(token, {
        recipientPhone: activeSettings.notificationPreferences.recipientPhone,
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

      if (forceSend) {
        if (sendResult.confirmed) {
          showToast('success', 'WhatsApp alert confirmed sent.');
        } else {
          showToast('error', sendResult.error || 'WhatsApp alert could not be sent.');
        }
      }
    },
    [notifications, showToast]
  );

  const handleSyncNow = useCallback(async () => {
    if (!user || !accessToken || syncing) return;
    setSyncing(true);
    try {
      const activeSettings = settings || DEFAULT_USER_SETTINGS(user.uid);
      const knownIds = emails.map((e) => e.gmailMessageId);
      const syncResp = await syncGmailInbox(accessToken, {
        historyId: gmailMeta?.historyId || undefined,
        maxResults: activeSettings.syncPreferences.maxEmailsPerSync,
        knownMessageIds: knownIds,
      });

      const updatedMeta: GmailConnectionMeta = {
        userId: user.uid,
        gmailAddress: syncResp.emailAddress,
        connectionStatus: 'connected',
        lastSyncTime: syncResp.syncedAt,
        historyId: syncResp.historyId,
        lastError: '',
      };
      await saveGmailConnection(updatedMeta);
      setGmailMeta(updatedMeta);

      if (syncResp.messages.length === 0) {
        showToast('success', 'Inbox is already up to date — no new emails found.');
        return;
      }

      const newlySaved: EmailRecord[] = [];
      let aiFailures = 0;

      for (const parsed of syncResp.messages) {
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
          try {
            const { result } = await classifyEmailApi(accessToken, {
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
          }
        }

        await saveEmailRecord(record);
        newlySaved.push(record);

        if (record.aiStatus === 'analyzed') {
          await dispatchEmailNotification(record, user, accessToken, activeSettings, false);
        }
      }

      setEmails((prev) => {
        const merged = new Map<string, EmailRecord>();
        for (const e of [...newlySaved, ...prev]) merged.set(e.emailId, e);
        return Array.from(merged.values()).sort(
          (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
        );
      });

      if (aiFailures > 0) {
        showToast(
          'error',
          `Synced ${newlySaved.length} email(s), but AI classification failed on ${aiFailures}.`
        );
      } else {
        showToast(
          'success',
          `Synced & analyzed ${newlySaved.length} new email${newlySaved.length === 1 ? '' : 's'}.`
        );
      }
    } catch (err) {
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', err instanceof Error ? err.message : 'Gmail synchronization failed.');
    } finally {
      setSyncing(false);
    }
  }, [user, accessToken, syncing, settings, emails, gmailMeta, dispatchEmailNotification, handleAuthExpiry, showToast]);

  // Optional auto-sync timer when enabled in user settings
  useEffect(() => {
    if (!settings?.syncPreferences.autoSyncEnabled || !accessToken || !user) return;
    const ms = Math.max(1, settings.syncPreferences.intervalMinutes) * 60 * 1000;
    const timer = window.setInterval(() => {
      void handleSyncNow();
    }, ms);
    return () => window.clearInterval(timer);
  }, [settings?.syncPreferences.autoSyncEnabled, settings?.syncPreferences.intervalMinutes, accessToken, user, handleSyncNow]);

  // Poll WhatsApp status gently only while waiting for QR scan / connecting
  useEffect(() => {
    if (!accessToken || !user) return;
    if (whatsappState?.status !== 'qr_ready' && whatsappState?.status !== 'connecting') return;
    const timer = window.setInterval(() => {
      fetchWhatsAppStatus(accessToken)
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
            });
            showToast('success', 'Personal WhatsApp connected!');
          }
        })
        .catch(() => {});
    }, 4000);
    return () => window.clearInterval(timer);
  }, [whatsappState?.status, accessToken, user, showToast]);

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
    if (!accessToken || !settings) return;
    setReanalyzingId(email.emailId);
    try {
      const { result } = await classifyEmailApi(accessToken, {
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
      await saveEmailRecord(updated);
      setEmails((prev) => prev.map((e) => (e.emailId === email.emailId ? updated : e)));
      setSelectedEmail(updated);
      showToast('success', `Re-analyzed as ${result.classification}.`);
    } catch (err) {
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', err instanceof Error ? err.message : 'AI re-analysis failed.');
    } finally {
      setReanalyzingId(null);
    }
  };

  const handleManualWhatsAppAlert = async (email: EmailRecord) => {
    if (!user || !accessToken || !settings) return;
    setSendingAlertId(email.emailId);
    try {
      await dispatchEmailNotification(email, user, accessToken, settings, true);
    } catch (err) {
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', err instanceof Error ? err.message : 'Failed to send alert.');
    } finally {
      setSendingAlertId(null);
    }
  };

  const handleRetryNotification = async (notif: NotificationRecord) => {
    if (!accessToken) return;
    setRetryingId(notif.notificationId);
    try {
      const result = await sendWhatsAppMessageApi(accessToken, {
        recipientPhone: notif.whatsappRecipient,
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
      showToast(result.confirmed ? 'success' : 'error', result.confirmed ? 'Retry confirmed sent.' : result.error || 'Retry failed.');
    } catch (err) {
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', err instanceof Error ? err.message : 'Retry failed.');
    } finally {
      setRetryingId(null);
    }
  };

  const handleConnectWhatsApp = async () => {
    if (!accessToken || !user) return;
    setWhatsappBusy(true);
    try {
      const next = await connectWhatsAppApi(accessToken);
      setWhatsAppState(next);
      await saveWhatsAppSessionMeta({
        userId: user.uid,
        connectionStatus: next.status,
        accountName: next.accountName || '',
        accountPhone: next.accountPhone || '',
        connectedAt: next.connectedAt || '',
        lastActiveAt: next.lastActiveAt || '',
        lastError: next.error || '',
      });
      if (next.status === 'service_unconfigured') {
        showToast('error', 'Deploy whatsapp-service/ and set WHATSAPP_SERVICE_URL to generate a live QR code.');
      } else if (next.error) {
        showToast('error', next.error);
      } else {
        showToast('success', next.message || 'WhatsApp Web session requested.');
      }
    } catch (err) {
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', err instanceof Error ? err.message : 'Failed to reach WhatsApp service.');
    } finally {
      setWhatsappBusy(false);
    }
  };

  const handleRefreshWhatsApp = async () => {
    if (!accessToken) return;
    setWhatsappBusy(true);
    try {
      const next = await fetchWhatsAppStatus(accessToken);
      setWhatsAppState(next);
    } catch (err) {
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', 'Unable to refresh WhatsApp status.');
    } finally {
      setWhatsappBusy(false);
    }
  };

  const handleDisconnectWhatsApp = async (logout: boolean) => {
    if (!accessToken || !user) return;
    setWhatsappBusy(true);
    try {
      const next = await disconnectWhatsAppApi(accessToken, logout);
      setWhatsAppState(next);
      await saveWhatsAppSessionMeta({
        userId: user.uid,
        connectionStatus: 'disconnected',
        accountName: '',
        accountPhone: '',
        connectedAt: '',
        lastActiveAt: '',
        lastError: '',
      });
      showToast('success', logout ? 'Logged out WhatsApp device.' : 'Disconnected WhatsApp session.');
    } catch (err) {
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', 'Failed to disconnect WhatsApp.');
    } finally {
      setWhatsappBusy(false);
    }
  };

  const handleTestWhatsApp = async () => {
    if (!accessToken) return;
    setTestingWhatsApp(true);
    try {
      const result = await sendTestWhatsAppApi(
        accessToken,
        settings?.notificationPreferences.recipientPhone
      );
      if (result.confirmed) {
        showToast('success', 'Test alert confirmed sent to your personal WhatsApp!');
      } else {
        showToast('error', result.error || 'Test message could not be confirmed.');
      }
    } catch (err) {
      if (err instanceof ApiAuthError) {
        handleAuthExpiry(err.message);
        return;
      }
      showToast('error', err instanceof Error ? err.message : 'Test WhatsApp send failed.');
    } finally {
      setTestingWhatsApp(false);
    }
  };

  const handleSaveSettings = async (next: UserSettings) => {
    setSavingSettings(true);
    try {
      await saveUserSettings(next);
      setSettings(next);
      showToast('success', 'Preferences saved.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save preferences.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDeleteAllData = async () => {
    if (!user) return;
    await deleteAllUserData(user.uid);
    setEmails([]);
    setNotifications([]);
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

  const selectEmailFromDashboard = (email: EmailRecord) => {
    setSelectedEmail(email);
    setActiveView(
      email.classification === 'SPAM' || email.isSpam
        ? 'spam'
        : email.classification === 'CRITICAL' || email.classification === 'IMPORTANT'
        ? 'important'
        : 'inbox'
    );
  };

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

  if (needsAuth || !user || !accessToken) {
    return (
      <ErrorBoundary>
        <SignedOutView
          onSignIn={handleSignIn}
          isSigningIn={isSigningIn}
          notice={authNotice}
          returningUserEmail={returningUserEmail}
        />
      </ErrorBoundary>
    );
  }

  const activeSettings = settings || DEFAULT_USER_SETTINGS(user.uid);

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
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(item.id)}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#EDE9FE] text-[#5B21B6]'
                        : 'text-[#475569] hover:bg-[#F8F7FC] hover:text-[#0F172A]'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#6D28D9]' : 'text-[#64748B]'}`} />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="p-4 border-t border-[#E4E1EE] space-y-3">
            <div className="px-2 min-w-0">
              <p className="text-xs font-semibold text-[#0F172A] truncate">
                {user.displayName || 'Google Account'}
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
            <button
              type="button"
              onClick={() => navigate('settings')}
              aria-label="Open settings"
              className="p-2 -mr-2 rounded-lg text-[#334155] hover:bg-[#F3F0FA]"
            >
              <Settings className="w-4 h-4" />
            </button>
          </header>

          {/* Toast feedback banner */}
          {toast && (
            <div className="fixed bottom-5 right-5 z-50 max-w-sm">
              <div
                role="status"
                className={`flex items-start gap-2.5 px-4 py-3 rounded-xl border shadow-lg text-sm ${
                  toast.kind === 'success'
                    ? 'bg-white border-[#BBF7D0] text-[#166534]'
                    : 'bg-white border-[#FECACA] text-[#991B1B]'
                }`}
              >
                {toast.kind === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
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

          <main className="flex-1 p-5 sm:p-7 lg:p-8 max-w-7xl w-full mx-auto">
            {activeView === 'dashboard' && (
              <DashboardView
                emails={emails}
                notifications={notifications}
                gmailMeta={gmailMeta}
                whatsappState={whatsappState}
                health={health}
                syncing={syncing}
                testingWhatsApp={testingWhatsApp}
                onSyncNow={handleSyncNow}
                onTestWhatsApp={handleTestWhatsApp}
                onNavigate={navigate}
                onSelectEmail={selectEmailFromDashboard}
              />
            )}

            {(activeView === 'inbox' || activeView === 'important' || activeView === 'spam') && (
              <EmailsView
                mode={activeView}
                emails={emails}
                selectedEmail={selectedEmail}
                syncing={syncing}
                reanalyzingId={reanalyzingId}
                sendingAlertId={sendingAlertId}
                onSelectEmail={setSelectedEmail}
                onSyncNow={handleSyncNow}
                onOverrideClassification={handleOverrideClassification}
                onReanalyze={handleReanalyze}
                onManualWhatsAppAlert={handleManualWhatsAppAlert}
              />
            )}

            {activeView === 'notifications' && (
              <NotificationsView
                notifications={notifications}
                retryingId={retryingId}
                onRetry={handleRetryNotification}
                onTestWhatsApp={handleTestWhatsApp}
                testingWhatsApp={testingWhatsApp}
              />
            )}

            {activeView === 'analytics' && (
              <AnalyticsView emails={emails} notifications={notifications} />
            )}

            {activeView === 'settings' && (
              <SettingsView
                settings={activeSettings}
                gmailMeta={gmailMeta}
                whatsappState={whatsappState}
                syncing={syncing}
                whatsappBusy={whatsappBusy}
                testingWhatsApp={testingWhatsApp}
                savingSettings={savingSettings}
                onSaveSettings={handleSaveSettings}
                onSyncNow={handleSyncNow}
                onReconnectGmail={handleSignIn}
                onConnectWhatsApp={handleConnectWhatsApp}
                onRefreshWhatsApp={handleRefreshWhatsApp}
                onDisconnectWhatsApp={handleDisconnectWhatsApp}
                onTestWhatsApp={handleTestWhatsApp}
                onDeleteAllData={handleDeleteAllData}
                onLogout={handleLogout}
              />
            )}
          </main>
        </div>
      </div>
    </ErrorBoundary>
  );
}
