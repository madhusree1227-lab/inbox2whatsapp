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
  type NotificationRecord,
  type UserSettings,
  type WhatsAppSessionMeta,
} from '../types/app';
import { sanitizeFirestoreId, truncateText } from '../utils/emailParser';
import { db, handleFirestoreError, OperationType } from './firebase';

function safeUserId(uid: string): string {
  return sanitizeFirestoreId(uid);
}

export async function upsertUserProfile(user: User): Promise<void> {
  const uid = safeUserId(user.uid);
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  let op: OperationType = OperationType.GET;
  try {
    const existing = await getDoc(ref);
    const name = truncateText(user.displayName || user.email?.split('@')[0] || 'User', 120);
    const email = truncateText(user.email || 'unknown@invalid', 254);
    const photoUrl = truncateText(user.photoURL || '', 1000);

    if (!existing.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, {
        userId: uid,
        name,
        email,
        photoUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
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
}

export async function loadUserSettings(userId: string): Promise<UserSettings> {
  const uid = safeUserId(userId);
  const path = `user_settings/${uid}`;
  const ref = doc(db, 'user_settings', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const defaults = DEFAULT_USER_SETTINGS(uid);
      await setDoc(ref, {
        ...defaults,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return defaults;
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
      correctionHints: Array.isArray(data.correctionHints) ? data.correctionHints.slice(0, 30) : [],
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveUserSettings(settings: UserSettings): Promise<void> {
  const uid = safeUserId(settings.userId);
  const path = `user_settings/${uid}`;
  const ref = doc(db, 'user_settings', uid);
  let op: OperationType = OperationType.GET;
  try {
    const snap = await getDoc(ref);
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
      correctionHints: (settings.correctionHints || [])
        .map((h) => truncateText(h, 240))
        .filter(Boolean)
        .slice(0, 30),
      updatedAt: serverTimestamp(),
    };

    if (!snap.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, {
        userId: uid,
        ...payload,
        createdAt: serverTimestamp(),
      });
    } else {
      op = OperationType.UPDATE;
      await updateDoc(ref, payload);
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function loadGmailConnection(userId: string): Promise<GmailConnectionMeta | null> {
  const uid = safeUserId(userId);
  const path = `gmail_connections/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'gmail_connections', uid));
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
  const ref = doc(db, 'gmail_connections', uid);
  let op: OperationType = OperationType.GET;
  try {
    const snap = await getDoc(ref);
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
      await setDoc(ref, { userId: uid, ...payload });
    } else {
      op = OperationType.UPDATE;
      await updateDoc(ref, payload);
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function loadWhatsAppSessionMeta(userId: string): Promise<WhatsAppSessionMeta | null> {
  const uid = safeUserId(userId);
  const path = `whatsapp_sessions/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'whatsapp_sessions', uid));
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
  const ref = doc(db, 'whatsapp_sessions', uid);
  let op: OperationType = OperationType.GET;
  try {
    const snap = await getDoc(ref);
    const payload = {
      connectionStatus: meta.connectionStatus,
      accountName: truncateText(meta.accountName, 160),
      accountPhone: truncateText(meta.accountPhone, 64),
      connectedAt: truncateText(meta.connectedAt, 64),
      lastActiveAt: truncateText(meta.lastActiveAt, 64),
      lastError: truncateText(meta.lastError, 500),
      updatedAt: serverTimestamp(),
    };
    if (!snap.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, { userId: uid, ...payload });
    } else {
      op = OperationType.UPDATE;
      await updateDoc(ref, payload);
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function loadEmails(userId: string, maxRows = 150): Promise<EmailRecord[]> {
  const uid = safeUserId(userId);
  const path = 'emails';
  try {
    const q = query(collection(db, path), where('userId', '==', uid), limit(maxRows));
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => d.data() as EmailRecord);
    return list.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveEmailRecord(record: EmailRecord): Promise<void> {
  const emailId = safeUserId(record.emailId);
  const path = `emails/${emailId}`;
  const ref = doc(db, 'emails', emailId);
  const safeScore = (value: number): number =>
    Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
  const safeUrgency = ['critical', 'high', 'medium', 'low', 'none'].includes(record.urgency)
    ? record.urgency
    : 'low';
  let op: OperationType = OperationType.GET;
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, {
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
      });
    } else {
      op = OperationType.UPDATE;
      await updateDoc(ref, {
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
      });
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
    const snap = await getDocs(q);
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
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, {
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
      });
    } else {
      const existing = snap.data() as NotificationRecord;
      if (existing.status === 'sent') return;
      op = OperationType.UPDATE;
      await updateDoc(ref, {
        status: record.status,
        permanentFailure: Boolean(record.permanentFailure),
        attempts: safeAttempts,
        errorDetails: truncateText(record.errorDetails, 500),
        sentAt: truncateText(record.sentAt, 64),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function deleteAllUserData(userId: string): Promise<void> {
  const uid = safeUserId(userId);
  try {
    const emailSnap = await getDocs(query(collection(db, 'emails'), where('userId', '==', uid), limit(200)));
    const notifSnap = await getDocs(query(collection(db, 'notifications'), where('userId', '==', uid), limit(200)));

    const batch = writeBatch(db);
    for (const d of emailSnap.docs) batch.delete(d.ref);
    for (const d of notifSnap.docs) batch.delete(d.ref);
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
