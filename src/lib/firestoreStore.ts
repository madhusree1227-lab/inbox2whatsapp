import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  DEFAULT_USER_SETTINGS,
  type EmailClassification,
  type EmailRecord,
  type GmailConnectionMeta,
  type InAppAlertRecord,
  type NotificationRecord,
  type StoredPushSubscription,
  type UserSettings,
  type WhatsAppSessionMeta,
} from '../types/app';
import { sanitizeAlertRules } from '../utils/alertRules';
import { sanitizeFirestoreId, truncateText } from '../utils/emailParser';
import {
  db,
  handleFirestoreError,
  OperationType,
  retryOnOffline,
} from './firebase';

function safeUserId(uid: string): string {
  return sanitizeFirestoreId(uid);
}

const docWriteLocks = new Map<string, Promise<void>>();

function withDocWriteLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = docWriteLocks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  docWriteLocks.set(key, tail);
  void tail.then(() => {
    if (docWriteLocks.get(key) === tail) {
      docWriteLocks.delete(key);
    }
  });
  return next;
}

function isCreateRaceError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    code === 'permission-denied' ||
    code === 'already-exists' ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('already exists')
  );
}

export async function upsertUserProfile(user: User): Promise<void> {
  const uid = safeUserId(user.uid);
  const path = `users/${uid}`;
  return withDocWriteLock(path, async () => {
    const ref = doc(db, 'users', uid);
    let op: OperationType = OperationType.GET;
    const name = truncateText(user.displayName || user.email?.split('@')[0] || 'User', 120);
    const email = truncateText(user.email || 'unknown@invalid', 254);
    const photoUrl = truncateText(user.photoURL || '', 1000);
    try {
      const existing = await retryOnOffline(() => getDoc(ref));
      if (!existing.exists()) {
        op = OperationType.CREATE;
        try {
          await setDoc(ref, {
            userId: uid,
            name,
            email,
            photoUrl,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (createErr) {
          if (isCreateRaceError(createErr)) {
            const recheck = await getDoc(ref).catch(() => null);
            if (recheck?.exists()) {
              op = OperationType.UPDATE;
              await updateDoc(ref, {
                name,
                email,
                photoUrl,
                updatedAt: serverTimestamp(),
              });
              return;
            }
          }
          throw createErr;
        }
      } else {
        op = OperationType.UPDATE;
        await updateDoc(ref, {
          name,
          email,
          photoUrl,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, op, path);
    }
  });
}

export async function loadUserSettings(userId: string): Promise<UserSettings> {
  const uid = safeUserId(userId);
  const path = `user_settings/${uid}`;
  return withDocWriteLock(path, async () => {
    const ref = doc(db, 'user_settings', uid);
    let op: OperationType = OperationType.GET;
    try {
      let snap = await retryOnOffline(() => getDoc(ref));
      if (!snap.exists()) {
        const defaults = DEFAULT_USER_SETTINGS(uid);
        op = OperationType.CREATE;
        try {
          await setDoc(ref, {
            ...defaults,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return defaults;
        } catch (createErr) {
          if (isCreateRaceError(createErr)) {
            const recheck = await getDoc(ref).catch(() => null);
            if (recheck?.exists()) {
              snap = recheck;
            } else {
              throw createErr;
            }
          } else {
            throw createErr;
          }
        }
      }
      const data = snap.data() as Partial<UserSettings>;
      const defaults = DEFAULT_USER_SETTINGS(uid);
      return {
        userId: uid,
        notificationPreferences: {
          ...defaults.notificationPreferences,
          ...(data.notificationPreferences || {}),
        },
        syncPreferences: {
          ...defaults.syncPreferences,
          ...(data.syncPreferences || {}),
        },
        aiPreferences: {
          ...defaults.aiPreferences,
          ...(data.aiPreferences || {}),
        },
        privacyPreferences: {
          ...defaults.privacyPreferences,
          ...(data.privacyPreferences || {}),
        },
        alertRules: sanitizeAlertRules(data.alertRules || defaults.alertRules),
        correctionHints: Array.isArray(data.correctionHints) ? data.correctionHints.slice(0, 30) : [],
      };
    } catch (err) {
      handleFirestoreError(err, op, path);
    }
  });
}

export async function saveUserSettings(settings: UserSettings): Promise<void> {
  const uid = safeUserId(settings.userId);
  const path = `user_settings/${uid}`;
  return withDocWriteLock(path, async () => {
    const ref = doc(db, 'user_settings', uid);
    let op: OperationType = OperationType.GET;
    try {
      const snap = await retryOnOffline(() => getDoc(ref));
      const payload = {
        notificationPreferences: {
          criticalAlerts: Boolean(settings.notificationPreferences.criticalAlerts),
          importantAlerts: Boolean(settings.notificationPreferences.importantAlerts),
          normalAlerts: Boolean(settings.notificationPreferences.normalAlerts),
          promotionsAlerts: Boolean(settings.notificationPreferences.promotionsAlerts),
          autoSend: Boolean(settings.notificationPreferences.autoSend),
          quietHoursEnabled: Boolean(settings.notificationPreferences.quietHoursEnabled),
          quietHoursStart: truncateText(settings.notificationPreferences.quietHoursStart || '22:00', 10),
          quietHoursEnd: truncateText(settings.notificationPreferences.quietHoursEnd || '07:00', 10),
          recipientPhone: truncateText(settings.notificationPreferences.recipientPhone || '', 32),
          pushEnabled: Boolean(settings.notificationPreferences.pushEnabled),
          soundEnabled: settings.notificationPreferences.soundEnabled !== false,
          soundPreset: ['chime', 'bell', 'pulse', 'soft'].includes(settings.notificationPreferences.soundPreset)
            ? settings.notificationPreferences.soundPreset
            : 'chime',
          criticalSoundPreset: ['urgent', 'double_chime', 'bell', 'alarm'].includes(
            settings.notificationPreferences.criticalSoundPreset
          )
            ? settings.notificationPreferences.criticalSoundPreset
            : 'urgent',
        },
        syncPreferences: {
          autoSyncEnabled: Boolean(settings.syncPreferences.autoSyncEnabled),
          intervalMinutes: Math.max(1, Math.min(60, Number(settings.syncPreferences.intervalMinutes) || 5)),
          maxEmailsPerSync: Math.max(5, Math.min(50, Number(settings.syncPreferences.maxEmailsPerSync) || 20)),
        },
        aiPreferences: {
          enabled: Boolean(settings.aiPreferences.enabled),
          importanceThreshold: Math.max(0, Math.min(100, Number(settings.aiPreferences.importanceThreshold) || 60)),
          spamDetectionEnabled: Boolean(settings.aiPreferences.spamDetectionEnabled),
          summaryLength: settings.aiPreferences.summaryLength || 'short',
        },
        privacyPreferences: {
          storeFullBody: Boolean(settings.privacyPreferences.storeFullBody),
          redactSensitivePreview: Boolean(settings.privacyPreferences.redactSensitivePreview),
        },
        alertRules: sanitizeAlertRules(settings.alertRules),
        correctionHints: (settings.correctionHints || [])
          .map((h) => truncateText(h, 240))
          .filter(Boolean)
          .slice(0, 30),
        updatedAt: serverTimestamp(),
      };

      if (!snap.exists()) {
        op = OperationType.CREATE;
        await retryOnOffline(() =>
          setDoc(ref, {
            userId: uid,
            ...payload,
            createdAt: serverTimestamp(),
          })
        );
      } else {
        op = OperationType.UPDATE;
        await retryOnOffline(() => updateDoc(ref, payload));
      }
    } catch (err) {
      handleFirestoreError(err, op, path);
    }
  });
}

export async function loadGmailConnection(userId: string): Promise<GmailConnectionMeta | null> {
  const uid = safeUserId(userId);
  const path = `gmail_connections/${uid}`;
  try {
    const snap = await retryOnOffline(() => getDoc(doc(db, 'gmail_connections', uid)));
    if (!snap.exists()) return null;
    const data = snap.data() as Partial<GmailConnectionMeta>;
    return {
      userId: uid,
      gmailAddress: data.gmailAddress || '',
      connectionStatus: data.connectionStatus || 'disconnected',
      lastSyncTime: data.lastSyncTime || '',
      historyId: data.historyId || '',
      lastError: data.lastError || '',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveGmailConnection(meta: GmailConnectionMeta): Promise<void> {
  const uid = safeUserId(meta.userId);
  const path = `gmail_connections/${uid}`;
  return withDocWriteLock(path, async () => {
    const ref = doc(db, 'gmail_connections', uid);
    let op: OperationType = OperationType.GET;
    try {
      const snap = await retryOnOffline(() => getDoc(ref));
      const payload = {
        gmailAddress: truncateText(meta.gmailAddress, 254),
        connectionStatus: meta.connectionStatus,
        lastSyncTime: truncateText(meta.lastSyncTime, 64),
        historyId: truncateText(meta.historyId, 128),
        lastError: truncateText(meta.lastError, 500),
        updatedAt: serverTimestamp(),
      };
      if (!snap.exists()) {
        op = OperationType.CREATE;
        await retryOnOffline(() => setDoc(ref, { userId: uid, ...payload }));
      } else {
        op = OperationType.UPDATE;
        await retryOnOffline(() => updateDoc(ref, payload));
      }
    } catch (err) {
      handleFirestoreError(err, op, path);
    }
  });
}

export async function loadWhatsAppSessionMeta(userId: string): Promise<WhatsAppSessionMeta | null> {
  const uid = safeUserId(userId);
  const path = `whatsapp_sessions/${uid}`;
  try {
    const snap = await retryOnOffline(() => getDoc(doc(db, 'whatsapp_sessions', uid)));
    if (!snap.exists()) return null;
    const data = snap.data() as Partial<WhatsAppSessionMeta>;
    return {
      userId: uid,
      connectionStatus: data.connectionStatus || 'disconnected',
      accountName: data.accountName || '',
      accountPhone: data.accountPhone || '',
      connectedAt: data.connectedAt || '',
      lastActiveAt: data.lastActiveAt || '',
      lastError: data.lastError || '',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveWhatsAppSessionMeta(meta: WhatsAppSessionMeta): Promise<void> {
  const uid = safeUserId(meta.userId);
  const path = `whatsapp_sessions/${uid}`;
  return withDocWriteLock(path, async () => {
    const ref = doc(db, 'whatsapp_sessions', uid);
    let op: OperationType = OperationType.GET;
    const payload = {
      connectionStatus: meta.connectionStatus,
      accountName: truncateText(meta.accountName, 160),
      accountPhone: truncateText(meta.accountPhone, 64),
      connectedAt: truncateText(meta.connectedAt, 64),
      lastActiveAt: truncateText(meta.lastActiveAt, 64),
      lastError: truncateText(meta.lastError, 500),
      updatedAt: serverTimestamp(),
    };
    try {
      const snap = await retryOnOffline(() => getDoc(ref));
      if (!snap.exists()) {
        op = OperationType.CREATE;
        try {
          await retryOnOffline(() => setDoc(ref, { userId: uid, ...payload }));
        } catch (createErr) {
          if (isCreateRaceError(createErr)) {
            op = OperationType.UPDATE;
            await retryOnOffline(() => updateDoc(ref, payload));
            return;
          }
          throw createErr;
        }
      } else {
        op = OperationType.UPDATE;
        await retryOnOffline(() => updateDoc(ref, payload));
      }
    } catch (err) {
      handleFirestoreError(err, op, path);
    }
  });
}

export async function loadEmails(userId: string, maxRows = 150): Promise<EmailRecord[]> {
  const uid = safeUserId(userId);
  const path = 'emails';
  try {
    const q = query(collection(db, path), where('userId', '==', uid), limit(maxRows));
    const snap = await retryOnOffline(() => getDocs(q));
    const list = snap.docs.map((d) => d.data() as EmailRecord);
    return list.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveEmailRecord(
  record: EmailRecord,
  options?: { knownExists?: boolean }
): Promise<void> {
  const emailId = safeUserId(record.emailId);
  const path = `emails/${emailId}`;
  const ref = doc(db, 'emails', emailId);
  const safeScore = (value: number): number =>
    Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
  const safeUrgency = ['critical', 'high', 'medium', 'low', 'none'].includes(record.urgency)
    ? record.urgency
    : 'low';
  const createPayload = {
    emailId,
    userId: safeUserId(record.userId),
    gmailMessageId: truncateText(record.gmailMessageId, 128),
    threadId: truncateText(record.threadId, 128),
    sender: truncateText(record.sender, 200),
    senderEmail: truncateText(record.senderEmail, 254),
    recipient: truncateText(record.recipient, 500),
    subject: truncateText(record.subject, 500),
    bodyPreview: truncateText(record.bodyPreview, 600),
    bodyText: truncateText(record.bodyText, 20000),
    receivedAt: truncateText(record.receivedAt, 64),
    classification: record.classification,
    userCorrected: Boolean(record.userCorrected),
    importanceScore: safeScore(record.importanceScore),
    urgency: safeUrgency,
    aiSummary: truncateText(record.aiSummary, 1000),
    reason: truncateText(record.reason, 1000),
    actionRequired: truncateText(record.actionRequired, 500),
    deadline: truncateText(record.deadline, 160),
    isSpam: Boolean(record.isSpam),
    spamScore: safeScore(record.spamScore),
    spamSignals: (record.spamSignals || []).slice(0, 15).map((s) => truncateText(s, 220)),
    attachments: (record.attachments || []).slice(0, 20).map((a) => ({
      filename: truncateText(a.filename, 160),
      mimeType: truncateText(a.mimeType, 100),
      size: Number.isFinite(a.size) ? Math.max(0, Math.round(a.size)) : 0,
      risky: Boolean(a.risky),
      ...(a.riskReason ? { riskReason: truncateText(a.riskReason, 160) } : {}),
    })),
    aiStatus: record.aiStatus,
    processedAt: truncateText(record.processedAt, 64),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const updatePayload = {
    classification: record.classification,
    importanceScore: safeScore(record.importanceScore),
    urgency: safeUrgency,
    aiSummary: truncateText(record.aiSummary, 1000),
    reason: truncateText(record.reason, 1000),
    actionRequired: truncateText(record.actionRequired, 500),
    deadline: truncateText(record.deadline, 160),
    isSpam: Boolean(record.isSpam),
    spamScore: safeScore(record.spamScore),
    spamSignals: (record.spamSignals || []).slice(0, 15).map((s) => truncateText(s, 220)),
    aiStatus: record.aiStatus,
    processedAt: truncateText(record.processedAt, 64),
    updatedAt: serverTimestamp(),
  };

  let op: OperationType = OperationType.GET;
  try {
    if (options?.knownExists === true) {
      op = OperationType.UPDATE;
      await retryOnOffline(() => updateDoc(ref, updatePayload));
      return;
    }

    if (options?.knownExists === false) {
      op = OperationType.CREATE;
      try {
        await retryOnOffline(() => setDoc(ref, createPayload));
        return;
      } catch (createErr) {
        if (isCreateRaceError(createErr)) {
          op = OperationType.UPDATE;
          await retryOnOffline(() => updateDoc(ref, updatePayload));
          return;
        }
        throw createErr;
      }
    }

    const snap = await retryOnOffline(() => getDoc(ref));
    if (!snap.exists()) {
      op = OperationType.CREATE;
      try {
        await retryOnOffline(() => setDoc(ref, createPayload));
      } catch (createErr) {
        if (isCreateRaceError(createErr)) {
          op = OperationType.UPDATE;
          await retryOnOffline(() => updateDoc(ref, updatePayload));
          return;
        }
        throw createErr;
      }
    } else {
      op = OperationType.UPDATE;
      await retryOnOffline(() => updateDoc(ref, updatePayload));
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function overrideEmailClassification(
  emailId: string,
  classification: EmailClassification,
  importanceScore: number
): Promise<void> {
  const safeId = safeUserId(emailId);
  const path = `emails/${safeId}`;
  try {
    await updateDoc(doc(db, 'emails', safeId), {
      classification,
      isSpam: classification === 'SPAM',
      userCorrected: true,
      importanceScore: Math.max(0, Math.min(100, Math.round(importanceScore))),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function loadNotifications(userId: string, maxRows = 150): Promise<NotificationRecord[]> {
  const uid = safeUserId(userId);
  const path = 'notifications';
  try {
    const q = query(collection(db, path), where('userId', '==', uid), limit(maxRows));
    const snap = await retryOnOffline(() => getDocs(q));
    const list = snap.docs.map((d) => d.data() as NotificationRecord);
    return list.sort((a, b) => {
      const ta = new Date(a.sentAt || 0).getTime();
      const tb = new Date(b.sentAt || 0).getTime();
      return tb - ta;
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveNotificationRecord(record: NotificationRecord): Promise<void> {
  const notificationId = safeUserId(record.notificationId);
  const path = `notifications/${notificationId}`;
  const ref = doc(db, 'notifications', notificationId);
  const safeAttempts = Number.isFinite(record.attempts)
    ? Math.max(0, Math.min(20, Math.round(record.attempts)))
    : 0;
  let op: OperationType = OperationType.GET;
  try {
    const snap = await retryOnOffline(() => getDoc(ref));
    if (!snap.exists()) {
      op = OperationType.CREATE;
      await retryOnOffline(() =>
        setDoc(ref, {
          notificationId,
          userId: safeUserId(record.userId),
          emailId: safeUserId(record.emailId),
          gmailMessageId: truncateText(record.gmailMessageId, 128),
          sender: truncateText(record.sender, 200),
          senderEmail: truncateText(record.senderEmail, 254),
          subject: truncateText(record.subject, 500),
          priority: record.priority,
          aiSummary: truncateText(record.aiSummary, 1000),
          whatsappRecipient: truncateText(record.whatsappRecipient, 64),
          messageContent: truncateText(record.messageContent, 4000),
          status: record.status,
          permanentFailure: Boolean(record.permanentFailure),
          attempts: safeAttempts,
          errorDetails: truncateText(record.errorDetails, 500),
          sentAt: truncateText(record.sentAt, 64),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      const existing = snap.data() as NotificationRecord;
      if (existing.status === 'sent') return;
      op = OperationType.UPDATE;
      await retryOnOffline(() =>
        updateDoc(ref, {
          status: record.status,
          permanentFailure: Boolean(record.permanentFailure),
          attempts: safeAttempts,
          errorDetails: truncateText(record.errorDetails, 500),
          sentAt: truncateText(record.sentAt, 64),
          updatedAt: serverTimestamp(),
        })
      );
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function loadInAppAlerts(userId: string, maxRows = 150): Promise<InAppAlertRecord[]> {
  const uid = safeUserId(userId);
  const path = 'in_app_alerts';
  try {
    const q = query(collection(db, path), where('userId', '==', uid), limit(maxRows));
    const snap = await retryOnOffline(() => getDocs(q));
    const list = snap.docs.map((d) => d.data() as InAppAlertRecord);
    return list.sort((a, b) => new Date(b.receivedAt || 0).getTime() - new Date(a.receivedAt || 0).getTime());
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveInAppAlert(record: InAppAlertRecord): Promise<void> {
  const alertId = safeUserId(record.alertId);
  const path = `in_app_alerts/${alertId}`;
  const ref = doc(db, 'in_app_alerts', alertId);
  let op: OperationType = OperationType.GET;
  try {
    const snap = await retryOnOffline(() => getDoc(ref));
    if (!snap.exists()) {
      op = OperationType.CREATE;
      await retryOnOffline(() =>
        setDoc(ref, {
          alertId,
          userId: safeUserId(record.userId),
          emailId: safeUserId(record.emailId),
          gmailMessageId: truncateText(record.gmailMessageId, 128),
          sender: truncateText(record.sender, 200),
          senderEmail: truncateText(record.senderEmail, 254),
          subject: truncateText(record.subject, 500),
          priority: record.priority,
          preview: truncateText(record.preview, 400),
          receivedAt: truncateText(record.receivedAt, 64),
          read: Boolean(record.read),
          pushStatus: record.pushStatus,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      op = OperationType.UPDATE;
      await retryOnOffline(() =>
        updateDoc(ref, {
          pushStatus: record.pushStatus,
          updatedAt: serverTimestamp(),
        })
      );
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function markInAppAlertRead(alertId: string, read = true): Promise<void> {
  const safeId = safeUserId(alertId);
  const path = `in_app_alerts/${safeId}`;
  try {
    await updateDoc(doc(db, 'in_app_alerts', safeId), {
      read: Boolean(read),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function markAllInAppAlertsRead(userId: string, alertIds: string[]): Promise<void> {
  if (alertIds.length === 0) return;
  const uid = safeUserId(userId);
  try {
    const batch = writeBatch(db);
    for (const id of alertIds.slice(0, 200)) {
      batch.update(doc(db, 'in_app_alerts', safeUserId(id)), {
        read: true,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `in_app_alerts/${uid}`);
  }
}

export async function clearAllInAppAlerts(userId: string): Promise<void> {
  const uid = safeUserId(userId);
  try {
    const snap = await retryOnOffline(() =>
      getDocs(query(collection(db, 'in_app_alerts'), where('userId', '==', uid), limit(200)))
    );
    if (snap.empty) return;
    const batch = writeBatch(db);
    for (const d of snap.docs) batch.delete(d.ref);
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `in_app_alerts/${uid}`);
  }
}

export async function loadPushSubscriptions(userId: string): Promise<StoredPushSubscription[]> {
  const uid = safeUserId(userId);
  const path = 'push_subscriptions';
  try {
    const q = query(collection(db, path), where('userId', '==', uid), limit(20));
    const snap = await retryOnOffline(() => getDocs(q));
    return snap.docs.map((d) => d.data() as StoredPushSubscription).filter((s) => s.active !== false);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function savePushSubscription(sub: StoredPushSubscription): Promise<void> {
  const subscriptionId = safeUserId(sub.subscriptionId);
  const path = `push_subscriptions/${subscriptionId}`;
  const ref = doc(db, 'push_subscriptions', subscriptionId);
  let op: OperationType = OperationType.GET;
  try {
    const snap = await retryOnOffline(() => getDoc(ref));
    const payload = {
      endpoint: truncateText(sub.endpoint, 2048),
      keys: {
        p256dh: truncateText(sub.keys.p256dh, 256),
        auth: truncateText(sub.keys.auth, 128),
      },
      platform: truncateText(sub.platform || 'web', 64),
      active: Boolean(sub.active),
      updatedAt: serverTimestamp(),
    };
    if (!snap.exists()) {
      op = OperationType.CREATE;
      await retryOnOffline(() =>
        setDoc(ref, {
          subscriptionId,
          userId: safeUserId(sub.userId),
          ...payload,
          createdAt: serverTimestamp(),
        })
      );
    } else {
      op = OperationType.UPDATE;
      await retryOnOffline(() => updateDoc(ref, payload));
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function deletePushSubscription(subscriptionId: string): Promise<void> {
  const safeId = safeUserId(subscriptionId);
  const path = `push_subscriptions/${safeId}`;
  try {
    await deleteDoc(doc(db, 'push_subscriptions', safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function deleteAllUserData(userId: string): Promise<void> {
  const uid = safeUserId(userId);
  try {
    const [emailSnap, notifSnap, alertSnap, subSnap] = await Promise.all([
      retryOnOffline(() => getDocs(query(collection(db, 'emails'), where('userId', '==', uid), limit(200)))),
      retryOnOffline(() => getDocs(query(collection(db, 'notifications'), where('userId', '==', uid), limit(200)))),
      retryOnOffline(() => getDocs(query(collection(db, 'in_app_alerts'), where('userId', '==', uid), limit(200)))),
      retryOnOffline(() => getDocs(query(collection(db, 'push_subscriptions'), where('userId', '==', uid), limit(50)))),
    ]);

    const batch = writeBatch(db);
    for (const d of emailSnap.docs) batch.delete(d.ref);
    for (const d of notifSnap.docs) batch.delete(d.ref);
    for (const d of alertSnap.docs) batch.delete(d.ref);
    for (const d of subSnap.docs) batch.delete(d.ref);
    await batch.commit();

    await Promise.allSettled([
      deleteDoc(doc(db, 'gmail_connections', uid)),
      deleteDoc(doc(db, 'whatsapp_sessions', uid)),
      deleteDoc(doc(db, 'user_settings', uid)),
      deleteDoc(doc(db, 'users', uid)),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `user_data/${uid}`);
  }
}
