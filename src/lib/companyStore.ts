import {
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { DEFAULT_ALERT_RULES } from '../types/app';
import type {
  CompanyAlertAcknowledgement,
  CompanyDeliveryStatus,
  CompanyDepartment,
  CompanyGmailMeta,
  CompanyInvitation,
  CompanyMailAlert,
  CompanyMember,
  CompanyMemberStatus,
  EmployeeGmailSyncState,
  CompanyNotificationLog,
  CompanyRole,
  CompanyRoutingRule,
  CompanyWorkspace,
  EmployeeWhatsAppRecipient,
  UserCompanyMembershipIndex,
} from '../types/company';
import { sanitizeAlertRules } from '../utils/alertRules';
import {
  buildCompanyAlertId,
  buildCompanyMembershipIndexId,
  buildCompanyNotificationLogId,
} from '../utils/companyRouting';
import {
  validateEmployeeRecipientInput,
  type EmployeeRecipientInput,
} from '../utils/employeeRecipients';
import { sanitizeFirestoreId, truncateText } from '../utils/emailParser';
import { db, handleFirestoreError, OperationType, retryOnOffline } from './firebase';

function tsToIso(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    try {
      return (val as Timestamp).toDate().toISOString();
    } catch {
      return '';
    }
  }
  return '';
}

function makeRandomId(prefix: string): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

export async function loadUserCompanyMemberships(userId: string): Promise<UserCompanyMembershipIndex[]> {
  const uid = sanitizeFirestoreId(userId);
  const path = 'user_company_memberships';
  try {
    const q = query(collection(db, path), where('userId', '==', uid), limit(20));
    const snap = await retryOnOffline(() => getDocs(q));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        indexId: d.id,
        userId: String(data.userId || uid),
        companyId: String(data.companyId || ''),
        companyName: String(data.companyName || 'Company Workspace'),
        role: (data.role as CompanyRole) || 'team_member',
        status: (data.status as CompanyMemberStatus) || 'active',
        updatedAt: tsToIso(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createCompanyWorkspace(
  user: User,
  input: { name: string; initialDepartments?: string[] }
): Promise<CompanyWorkspace> {
  const uid = sanitizeFirestoreId(user.uid);
  const companyId = makeRandomId('co');
  const cleanName = truncateText(input.name.trim(), 120);
  if (!cleanName) throw new Error('Company name is required.');

  const batch = writeBatch(db);
  const companyRef = doc(db, 'companies', companyId);
  const memberRef = doc(db, 'companies', companyId, 'members', uid);
  const indexId = buildCompanyMembershipIndexId(uid, companyId);
  const indexRef = doc(db, 'user_company_memberships', indexId);

  const deptNames = (input.initialDepartments?.length
    ? input.initialDepartments
    : ['HR', 'Sales', 'Support', 'Accounts']
  ).slice(0, 6);

  const defaultDeptId = makeRandomId('dept');
  const gmailMeta: CompanyGmailMeta = {
    gmailAddress: '',
    connectionStatus: 'disconnected',
    lastSyncTime: '',
    historyId: '',
    lastError: '',
    connectedByUid: '',
    connectedByEmail: '',
  };

  batch.set(companyRef, {
    companyId,
    name: cleanName,
    defaultDepartmentId: defaultDeptId,
    gmailMeta,
    alertRules: DEFAULT_ALERT_RULES(),
    emailNotificationsEnabled: false,
    whatsappNotificationsEnabled: true,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const deptIds: string[] = [];
  deptNames.forEach((deptName, idx) => {
    const cleanDept = truncateText(deptName.trim(), 80);
    if (!cleanDept) return;
    const isDefault = cleanDept.toLowerCase() === 'support' || (idx === 0 && !deptNames.some((n) => n.toLowerCase() === 'support'));
    const dId = isDefault && !deptIds.includes(defaultDeptId) ? defaultDeptId : makeRandomId('dept');
    deptIds.push(dId);
    batch.set(doc(db, 'companies', companyId, 'departments', dId), {
      deptId: dId,
      companyId,
      name: cleanDept,
      description: `${cleanDept} incoming email alerts`,
      leaderUserIds: [uid],
      isDefault: dId === defaultDeptId,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  batch.set(memberRef, {
    userId: uid,
    companyId,
    email: truncateText((user.email || '').toLowerCase(), 254),
    displayName: truncateText(user.displayName || user.email?.split('@')[0] || 'Company Admin', 120),
    role: 'company_admin',
    departmentIds: deptIds.slice(0, 10),
    status: 'active',
    whatsappPhone: '',
    notifyInApp: true,
    notifyWhatsApp: true,
    notifyEmail: false,
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(indexRef, {
    indexId,
    userId: uid,
    companyId,
    companyName: cleanName,
    role: 'company_admin',
    status: 'active',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return {
      companyId,
      name: cleanName,
      defaultDepartmentId: defaultDeptId,
      gmailMeta,
      alertRules: DEFAULT_ALERT_RULES(),
      emailNotificationsEnabled: false,
      whatsappNotificationsEnabled: true,
      createdBy: uid,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `companies/${companyId}`);
  }
}

export async function updateCompanySettings(
  companyId: string,
  updates: Partial<
    Pick<
      CompanyWorkspace,
      | 'name'
      | 'defaultDepartmentId'
      | 'gmailMeta'
      | 'alertRules'
      | 'emailNotificationsEnabled'
      | 'whatsappNotificationsEnabled'
    >
  >
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const path = `companies/${safeCo}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (typeof updates.name === 'string') payload.name = truncateText(updates.name.trim(), 120);
  if (typeof updates.defaultDepartmentId === 'string') {
    payload.defaultDepartmentId = truncateText(updates.defaultDepartmentId.trim(), 128);
  }
  if (updates.gmailMeta) {
    payload.gmailMeta = {
      gmailAddress: truncateText(updates.gmailMeta.gmailAddress || '', 254),
      connectionStatus: updates.gmailMeta.connectionStatus,
      lastSyncTime: truncateText(updates.gmailMeta.lastSyncTime || '', 64),
      historyId: truncateText(updates.gmailMeta.historyId || '', 128),
      lastError: truncateText(updates.gmailMeta.lastError || '', 500),
      connectedByUid: truncateText(updates.gmailMeta.connectedByUid || '', 128),
      connectedByEmail: truncateText(updates.gmailMeta.connectedByEmail || '', 254),
    };
  }
  if (updates.alertRules) {
    payload.alertRules = sanitizeAlertRules(updates.alertRules);
  }
  if (typeof updates.emailNotificationsEnabled === 'boolean') {
    payload.emailNotificationsEnabled = updates.emailNotificationsEnabled;
  }
  if (typeof updates.whatsappNotificationsEnabled === 'boolean') {
    payload.whatsappNotificationsEnabled = updates.whatsappNotificationsEnabled;
  }
  try {
    await updateDoc(doc(db, 'companies', safeCo), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createCompanyDepartment(
  companyId: string,
  input: { name: string; description: string; isDefault?: boolean }
): Promise<CompanyDepartment> {
  const safeCo = sanitizeFirestoreId(companyId);
  const deptId = makeRandomId('dept');
  const cleanName = truncateText(input.name.trim(), 80);
  const cleanDesc = truncateText(input.description.trim(), 240);
  const path = `companies/${safeCo}/departments/${deptId}`;
  try {
    await setDoc(doc(db, 'companies', safeCo, 'departments', deptId), {
      deptId,
      companyId: safeCo,
      name: cleanName,
      description: cleanDesc,
      leaderUserIds: [],
      isDefault: Boolean(input.isDefault),
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    if (input.isDefault) {
      await updateDoc(doc(db, 'companies', safeCo), {
        defaultDepartmentId: deptId,
        updatedAt: serverTimestamp(),
      });
    }
    return {
      deptId,
      companyId: safeCo,
      name: cleanName,
      description: cleanDesc,
      leaderUserIds: [],
      isDefault: Boolean(input.isDefault),
      active: true,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateCompanyDepartment(
  companyId: string,
  deptId: string,
  updates: Partial<Pick<CompanyDepartment, 'name' | 'description' | 'leaderUserIds' | 'isDefault' | 'active'>>
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeDept = sanitizeFirestoreId(deptId);
  const path = `companies/${safeCo}/departments/${safeDept}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (typeof updates.name === 'string') payload.name = truncateText(updates.name.trim(), 80);
  if (typeof updates.description === 'string') payload.description = truncateText(updates.description.trim(), 240);
  if (Array.isArray(updates.leaderUserIds)) payload.leaderUserIds = updates.leaderUserIds.slice(0, 10);
  if (typeof updates.isDefault === 'boolean') payload.isDefault = updates.isDefault;
  if (typeof updates.active === 'boolean') payload.active = updates.active;
  try {
    await updateDoc(doc(db, 'companies', safeCo, 'departments', safeDept), payload);
    if (updates.isDefault) {
      await updateDoc(doc(db, 'companies', safeCo), {
        defaultDepartmentId: safeDept,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteCompanyDepartment(companyId: string, deptId: string): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeDept = sanitizeFirestoreId(deptId);
  try {
    await deleteDoc(doc(db, 'companies', safeCo, 'departments', safeDept));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `companies/${safeCo}/departments/${safeDept}`);
  }
}

export async function saveCompanyRoutingRule(
  companyId: string,
  rule: Omit<CompanyRoutingRule, 'ruleId' | 'companyId'> & { ruleId?: string }
): Promise<string> {
  const safeCo = sanitizeFirestoreId(companyId);
  const isNew = !rule.ruleId;
  const ruleId = isNew ? makeRandomId('rule') : sanitizeFirestoreId(rule.ruleId!);
  const path = `companies/${safeCo}/routing_rules/${ruleId}`;
  const payload = {
    ruleId,
    companyId: safeCo,
    name: truncateText(rule.name.trim(), 100),
    departmentId: sanitizeFirestoreId(rule.departmentId),
    priorityOrder: Math.max(1, Math.min(1000, Math.round(Number(rule.priorityOrder) || 100))),
    matchSenderEmails: rule.matchSenderEmails.slice(0, 25).map((v) => truncateText(v.trim().toLowerCase(), 254)),
    matchDomains: rule.matchDomains.slice(0, 25).map((v) => truncateText(v.trim().toLowerCase(), 120)),
    matchKeywords: rule.matchKeywords.slice(0, 25).map((v) => truncateText(v.trim(), 80)),
    matchPriorities: rule.matchPriorities.slice(0, 5),
    active: Boolean(rule.active),
    updatedAt: serverTimestamp(),
  };
  try {
    if (isNew) {
      await setDoc(doc(db, 'companies', safeCo, 'routing_rules', ruleId), {
        ...payload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'companies', safeCo, 'routing_rules', ruleId), payload);
    }
    return ruleId;
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteCompanyRoutingRule(companyId: string, ruleId: string): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeRule = sanitizeFirestoreId(ruleId);
  try {
    await deleteDoc(doc(db, 'companies', safeCo, 'routing_rules', safeRule));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `companies/${safeCo}/routing_rules/${safeRule}`);
  }
}

export async function createCompanyInvitation(
  company: Pick<CompanyWorkspace, 'companyId' | 'name'>,
  inviter: User,
  input: { email: string; role: CompanyRole; departmentIds: string[] }
): Promise<CompanyInvitation> {
  const inviteId = makeRandomId('inv');
  const cleanEmail = truncateText(input.email.trim().toLowerCase(), 254);
  if (!/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Enter a valid email address to invite.');
  }
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const payload = {
    inviteId,
    companyId: sanitizeFirestoreId(company.companyId),
    companyName: truncateText(company.name, 120),
    email: cleanEmail,
    role: input.role,
    departmentIds: input.departmentIds.slice(0, 10).map(sanitizeFirestoreId),
    status: 'pending' as const,
    invitedByUid: sanitizeFirestoreId(inviter.uid),
    invitedByName: truncateText(inviter.displayName || inviter.email || 'Admin', 120),
    expiresAt,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'company_invitations', inviteId), payload);
    return {
      ...payload,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `company_invitations/${inviteId}`);
  }
}

export async function loadPendingInvitationsForEmail(email: string): Promise<CompanyInvitation[]> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return [];
  const path = 'company_invitations';
  try {
    const q = query(collection(db, path), where('email', '==', cleanEmail), limit(25));
    const snap = await retryOnOffline(() => getDocs(q));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          inviteId: String(data.inviteId || d.id),
          companyId: String(data.companyId || ''),
          companyName: String(data.companyName || ''),
          email: String(data.email || ''),
          role: (data.role as CompanyRole) || 'team_member',
          departmentIds: Array.isArray(data.departmentIds) ? data.departmentIds.map(String) : [],
          status: (data.status as CompanyInvitation['status']) || 'pending',
          invitedByUid: String(data.invitedByUid || ''),
          invitedByName: String(data.invitedByName || ''),
          expiresAt: String(data.expiresAt || ''),
          createdAt: tsToIso(data.createdAt),
          updatedAt: tsToIso(data.updatedAt),
        };
      })
      .filter((inv) => inv.status === 'pending');
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function revokeCompanyInvitation(inviteId: string): Promise<void> {
  const safeId = sanitizeFirestoreId(inviteId);
  try {
    await updateDoc(doc(db, 'company_invitations', safeId), {
      status: 'revoked',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `company_invitations/${safeId}`);
  }
}

export async function acceptCompanyInvitation(user: User, invite: CompanyInvitation): Promise<void> {
  const uid = sanitizeFirestoreId(user.uid);
  const companyId = sanitizeFirestoreId(invite.companyId);
  const inviteId = sanitizeFirestoreId(invite.inviteId);
  const indexId = buildCompanyMembershipIndexId(uid, companyId);

  const batch = writeBatch(db);
  batch.set(doc(db, 'companies', companyId, 'members', uid), {
    userId: uid,
    companyId,
    email: truncateText((user.email || '').toLowerCase(), 254),
    displayName: truncateText(user.displayName || user.email?.split('@')[0] || 'Team Member', 120),
    role: invite.role,
    departmentIds: invite.departmentIds.slice(0, 10).map(sanitizeFirestoreId),
    status: 'active',
    whatsappPhone: '',
    notifyInApp: true,
    notifyWhatsApp: true,
    notifyEmail: false,
    acceptedInviteId: inviteId,
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'company_invitations', inviteId), {
    status: 'accepted',
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'user_company_memberships', indexId), {
    indexId,
    userId: uid,
    companyId,
    companyName: truncateText(invite.companyName, 120),
    role: invite.role,
    status: 'active',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `company_invitations/${inviteId}`);
  }
}

export async function updateCompanyMemberAdmin(
  companyId: string,
  companyName: string,
  targetUserId: string,
  updates: Partial<
    Pick<
      CompanyMember,
      | 'role'
      | 'departmentIds'
      | 'status'
      | 'displayName'
      | 'whatsappPhone'
      | 'notifyInApp'
      | 'notifyWhatsApp'
      | 'notifyEmail'
    >
  >
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeUid = sanitizeFirestoreId(targetUserId);
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.role) payload.role = updates.role;
  if (Array.isArray(updates.departmentIds)) {
    payload.departmentIds = updates.departmentIds.slice(0, 10).map(sanitizeFirestoreId);
  }
  if (updates.status) payload.status = updates.status;
  if (typeof updates.displayName === 'string') payload.displayName = truncateText(updates.displayName.trim(), 120);
  if (typeof updates.whatsappPhone === 'string') payload.whatsappPhone = truncateText(updates.whatsappPhone.trim(), 32);
  if (typeof updates.notifyInApp === 'boolean') payload.notifyInApp = updates.notifyInApp;
  if (typeof updates.notifyWhatsApp === 'boolean') payload.notifyWhatsApp = updates.notifyWhatsApp;
  if (typeof updates.notifyEmail === 'boolean') payload.notifyEmail = updates.notifyEmail;

  try {
    await updateDoc(doc(db, 'companies', safeCo, 'members', safeUid), payload);
    if (updates.role || updates.status) {
      const indexId = buildCompanyMembershipIndexId(safeUid, safeCo);
      const indexRef = doc(db, 'user_company_memberships', indexId);
      const idxSnap = await retryOnOffline(() => getDoc(indexRef)).catch(() => null);
      if (idxSnap?.exists()) {
        await updateDoc(indexRef, {
          companyName: truncateText(companyName, 120),
          ...(updates.role ? { role: updates.role } : {}),
          ...(updates.status ? { status: updates.status } : {}),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `companies/${safeCo}/members/${safeUid}`);
  }
}

export async function updateOwnCompanyMemberPreferences(
  companyId: string,
  userId: string,
  prefs: Pick<
    CompanyMember,
    'displayName' | 'whatsappPhone' | 'notifyInApp' | 'notifyWhatsApp' | 'notifyEmail'
  >
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeUid = sanitizeFirestoreId(userId);
  try {
    await updateDoc(doc(db, 'companies', safeCo, 'members', safeUid), {
      displayName: truncateText(prefs.displayName.trim(), 120),
      whatsappPhone: truncateText(prefs.whatsappPhone.trim(), 32),
      notifyInApp: Boolean(prefs.notifyInApp),
      notifyWhatsApp: Boolean(prefs.notifyWhatsApp),
      notifyEmail: Boolean(prefs.notifyEmail),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `companies/${safeCo}/members/${safeUid}`);
  }
}

const VALID_GMAIL_SYNC_STATES = new Set<EmployeeGmailSyncState>([
  'connected',
  'syncing',
  'failed',
  'disconnected',
  'expired',
]);

export async function updateOwnEmployeeGmailStatusMeta(
  companyId: string,
  userId: string,
  meta: {
    gmailConnected: boolean;
    gmailAddress: string;
    gmailSyncStatus: EmployeeGmailSyncState;
    gmailLastSyncTime?: string;
    gmailLastError?: string;
  }
): Promise<void> {
  if (!String(companyId || '').trim() || !String(userId || '').trim()) return;
  const safeCo = sanitizeFirestoreId(companyId);
  const safeUid = sanitizeFirestoreId(userId);
  const gmailConnected = Boolean(meta.gmailConnected);
  const normalizedSyncStatus: EmployeeGmailSyncState = VALID_GMAIL_SYNC_STATES.has(meta.gmailSyncStatus)
    ? meta.gmailSyncStatus
    : gmailConnected
      ? 'connected'
      : 'disconnected';
  try {
    await updateDoc(doc(db, 'companies', safeCo, 'members', safeUid), {
      gmailConnected,
      gmailAddress: truncateText(String(meta.gmailAddress || '').trim().toLowerCase(), 254),
      gmailSyncStatus: normalizedSyncStatus,
      gmailLastSyncTime: truncateText(String(meta.gmailLastSyncTime || ''), 64),
      gmailLastError: truncateText(String(meta.gmailLastError || ''), 300),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `companies/${safeCo}/members/${safeUid}`);
  }
}

export async function saveCompanyMailAlertIfNew(
  companyId: string,
  alert: Omit<CompanyMailAlert, 'alertId' | 'companyId' | 'acknowledgedCount' | 'pendingCount' | 'readByUserIds' | 'acknowledgedUserIds'>
): Promise<{ created: boolean; alertId: string }> {
  const safeCo = sanitizeFirestoreId(companyId);
  const alertId = buildCompanyAlertId(alert.gmailMessageId);
  const ref = doc(db, 'companies', safeCo, 'alerts', alertId);
  try {
    const existing = await retryOnOffline(() => getDoc(ref));
    if (existing.exists()) {
      return { created: false, alertId };
    }
    const assigned = Array.from(new Set(alert.assignedUserIds.slice(0, 50)));
    await setDoc(ref, {
      alertId,
      companyId: safeCo,
      gmailMessageId: truncateText(alert.gmailMessageId, 128),
      threadId: truncateText(alert.threadId, 128),
      sender: truncateText(alert.sender, 200),
      senderEmail: truncateText(alert.senderEmail, 254),
      subject: truncateText(alert.subject, 500),
      bodyPreview: truncateText(alert.bodyPreview, 600),
      bodyText: truncateText(alert.bodyText, 20000),
      receivedAt: truncateText(alert.receivedAt, 64),
      priority: alert.priority,
      importanceScore: Math.max(0, Math.min(100, Math.round(alert.importanceScore))),
      urgency: alert.urgency,
      aiSummary: truncateText(alert.aiSummary, 1000),
      actionRequired: truncateText(alert.actionRequired, 500),
      deadline: truncateText(alert.deadline, 160),
      isSpam: Boolean(alert.isSpam),
      spamScore: Math.max(0, Math.min(100, Math.round(alert.spamScore))),
      attachments: (alert.attachments || []).slice(0, 20),
      departmentId: truncateText(alert.departmentId, 128),
      departmentName: truncateText(alert.departmentName || 'Unassigned', 80),
      matchedRuleId: truncateText(alert.matchedRuleId || '', 128),
      matchedRuleName: truncateText(alert.matchedRuleName || '', 100),
      alertRuleOutcome: alert.alertRuleOutcome,
      assignedUserIds: assigned,
      readByUserIds: [],
      acknowledgedUserIds: [],
      acknowledgedCount: 0,
      pendingCount: assigned.length,
      whatsappDispatchStatus: alert.whatsappDispatchStatus,
      emailDispatchStatus: alert.emailDispatchStatus,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { created: true, alertId };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `companies/${safeCo}/alerts/${alertId}`);
  }
}

/**
 * Marks an alert as READ by the current user.
 * IMPORTANT: Opening or reading an email NEVER acknowledges it.
 */
export async function markCompanyAlertRead(
  companyId: string,
  alertId: string,
  userId: string
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeAlert = sanitizeFirestoreId(alertId);
  const safeUid = sanitizeFirestoreId(userId);
  try {
    await updateDoc(doc(db, 'companies', safeCo, 'alerts', safeAlert), {
      readByUserIds: arrayUnion(safeUid),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `companies/${safeCo}/alerts/${safeAlert}`);
  }
}

/**
 * Explicitly acknowledges a company mail alert for the signed-in team member.
 * Atomically writes the immutable acknowledgement record AND updates counts on the alert.
 */
export async function acknowledgeCompanyAlert(
  companyId: string,
  alertId: string,
  member: CompanyMember,
  note = ''
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeAlert = sanitizeFirestoreId(alertId);
  const safeUid = sanitizeFirestoreId(member.userId);
  const alertRef = doc(db, 'companies', safeCo, 'alerts', safeAlert);
  const ackRef = doc(db, 'companies', safeCo, 'alerts', safeAlert, 'acknowledgements', safeUid);

  try {
    await runTransaction(db, async (tx) => {
      const [alertSnap, ackSnap] = await Promise.all([tx.get(alertRef), tx.get(ackRef)]);
      if (!alertSnap.exists()) {
        throw new Error('Company alert not found.');
      }
      if (ackSnap.exists()) {
        return; // Already acknowledged by this user
      }
      const alertData = alertSnap.data();
      const existingAcked = Array.isArray(alertData.acknowledgedUserIds)
        ? (alertData.acknowledgedUserIds as string[])
        : [];
      const assigned = Array.isArray(alertData.assignedUserIds)
        ? (alertData.assignedUserIds as string[])
        : [];
      const nextAcked = existingAcked.includes(safeUid) ? existingAcked : [...existingAcked, safeUid];
      const nextPending = Math.max(
        0,
        assigned.filter((id) => !nextAcked.includes(id)).length
      );

      tx.set(ackRef, {
        userId: safeUid,
        companyId: safeCo,
        alertId: safeAlert,
        userName: truncateText(member.displayName || member.email || 'Team Member', 120),
        userEmail: truncateText(member.email || '', 254),
        departmentId: truncateText(String(alertData.departmentId || ''), 128),
        gmailMessageId: truncateText(String(alertData.gmailMessageId || ''), 128),
        status: 'acknowledged',
        note: truncateText(note.trim(), 240),
        acknowledgedAt: serverTimestamp(),
      });

      tx.update(alertRef, {
        acknowledgedUserIds: nextAcked.slice(0, 50),
        acknowledgedCount: nextAcked.length,
        pendingCount: nextPending,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `companies/${safeCo}/alerts/${safeAlert}/acknowledgements/${safeUid}`);
  }
}

export async function rerouteCompanyAlert(
  companyId: string,
  alertId: string,
  targetDept: { deptId: string; name: string },
  assignedUserIds: string[]
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeAlert = sanitizeFirestoreId(alertId);
  const alertRef = doc(db, 'companies', safeCo, 'alerts', safeAlert);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(alertRef);
      if (!snap.exists()) throw new Error('Company alert not found.');
      const data = snap.data();
      const acked = Array.isArray(data.acknowledgedUserIds)
        ? (data.acknowledgedUserIds as string[])
        : [];
      const nextAssigned = Array.from(new Set(assignedUserIds.slice(0, 50).map(sanitizeFirestoreId)));
      const nextPending = Math.max(0, nextAssigned.filter((id) => !acked.includes(id)).length);
      tx.update(alertRef, {
        departmentId: targetDept.deptId ? sanitizeFirestoreId(targetDept.deptId) : '',
        departmentName: truncateText(targetDept.name || 'Unassigned', 80),
        matchedRuleId: '',
        matchedRuleName: 'Manual admin routing',
        assignedUserIds: nextAssigned,
        pendingCount: nextPending,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `companies/${safeCo}/alerts/${safeAlert}`);
  }
}

export async function updateCompanyAlertDispatchStatus(
  companyId: string,
  alertId: string,
  updates: {
    whatsappDispatchStatus?: CompanyDeliveryStatus;
    emailDispatchStatus?: CompanyDeliveryStatus;
  }
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeAlert = sanitizeFirestoreId(alertId);
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.whatsappDispatchStatus) payload.whatsappDispatchStatus = updates.whatsappDispatchStatus;
  if (updates.emailDispatchStatus) payload.emailDispatchStatus = updates.emailDispatchStatus;
  try {
    await updateDoc(doc(db, 'companies', safeCo, 'alerts', safeAlert), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `companies/${safeCo}/alerts/${safeAlert}`);
  }
}

export async function saveCompanyNotificationLog(
  companyId: string,
  log: Omit<CompanyNotificationLog, 'logId' | 'companyId'>
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const logId = buildCompanyNotificationLogId(log.alertId, log.userId, log.channel);
  const ref = doc(db, 'companies', safeCo, 'notification_logs', logId);
  try {
    const snap = await retryOnOffline(() => getDoc(ref));
    const base = {
      status: log.status,
      attempts: Math.max(0, Math.min(20, Math.round(log.attempts))),
      errorDetails: truncateText(log.errorDetails || '', 500),
      sentAt: truncateText(log.sentAt || '', 64),
      updatedAt: serverTimestamp(),
    };
    if (!snap.exists()) {
      await setDoc(ref, {
        logId,
        companyId: safeCo,
        alertId: sanitizeFirestoreId(log.alertId),
        gmailMessageId: truncateText(log.gmailMessageId, 128),
        userId: sanitizeFirestoreId(log.userId),
        userName: truncateText(log.userName, 120),
        channel: log.channel,
        recipient: truncateText(log.recipient, 254),
        ...base,
      });
    } else {
      const existingData = snap.data();
      // Never downgrade an already delivered 'sent' record to skipped/failed/unconfigured
      if (existingData.status === 'sent' && log.status !== 'sent') {
        return;
      }
      await updateDoc(ref, base);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `companies/${safeCo}/notification_logs/${logId}`);
  }
}

// --- Real-time listeners (strictly bounded, always unsubscribe cleanly) ---

export function subscribeCompanyWorkspace(
  companyId: string,
  onData: (company: CompanyWorkspace | null) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  return onSnapshot(
    doc(db, 'companies', safeCo),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const d = snap.data();
      onData({
        companyId: String(d.companyId || snap.id),
        name: String(d.name || ''),
        defaultDepartmentId: String(d.defaultDepartmentId || ''),
        gmailMeta: {
          gmailAddress: String(d.gmailMeta?.gmailAddress || ''),
          connectionStatus: d.gmailMeta?.connectionStatus || 'disconnected',
          lastSyncTime: String(d.gmailMeta?.lastSyncTime || ''),
          historyId: String(d.gmailMeta?.historyId || ''),
          lastError: String(d.gmailMeta?.lastError || ''),
          connectedByUid: String(d.gmailMeta?.connectedByUid || ''),
          connectedByEmail: String(d.gmailMeta?.connectedByEmail || ''),
        },
        alertRules: sanitizeAlertRules(d.alertRules || DEFAULT_ALERT_RULES()),
        emailNotificationsEnabled: Boolean(d.emailNotificationsEnabled),
        whatsappNotificationsEnabled: d.whatsappNotificationsEnabled !== false,
        createdBy: String(d.createdBy || ''),
        createdAt: tsToIso(d.createdAt),
        updatedAt: tsToIso(d.updatedAt),
      });
    },
    (err) => onError(err)
  );
}

export function subscribeCompanyMembers(
  companyId: string,
  onData: (members: CompanyMember[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  const q = query(collection(db, 'companies', safeCo, 'members'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            userId: String(d.userId || docSnap.id),
            companyId: safeCo,
            email: String(d.email || ''),
            displayName: String(d.displayName || ''),
            role: (d.role as CompanyRole) || 'team_member',
            departmentIds: Array.isArray(d.departmentIds) ? d.departmentIds.map(String) : [],
            status: (d.status as CompanyMemberStatus) || 'active',
            whatsappPhone: String(d.whatsappPhone || ''),
            notifyInApp: d.notifyInApp !== false,
            notifyWhatsApp: d.notifyWhatsApp !== false,
            notifyEmail: Boolean(d.notifyEmail),
            gmailConnected: typeof d.gmailConnected === 'boolean' ? d.gmailConnected : undefined,
            gmailAddress: typeof d.gmailAddress === 'string' ? d.gmailAddress : undefined,
            gmailSyncStatus: typeof d.gmailSyncStatus === 'string'
              ? (d.gmailSyncStatus as EmployeeGmailSyncState)
              : undefined,
            gmailLastSyncTime: typeof d.gmailLastSyncTime === 'string' ? d.gmailLastSyncTime : undefined,
            gmailLastError: typeof d.gmailLastError === 'string' ? d.gmailLastError : undefined,
            joinedAt: tsToIso(d.joinedAt),
            updatedAt: tsToIso(d.updatedAt),
          };
        })
      );
    },
    (err) => onError(err)
  );
}

export function subscribeCompanyDepartments(
  companyId: string,
  onData: (departments: CompanyDepartment[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  const q = query(collection(db, 'companies', safeCo, 'departments'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              deptId: String(d.deptId || docSnap.id),
              companyId: safeCo,
              name: String(d.name || ''),
              description: String(d.description || ''),
              leaderUserIds: Array.isArray(d.leaderUserIds) ? d.leaderUserIds.map(String) : [],
              isDefault: Boolean(d.isDefault),
              active: d.active !== false,
              createdAt: tsToIso(d.createdAt),
              updatedAt: tsToIso(d.updatedAt),
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name))
      );
    },
    (err) => onError(err)
  );
}

export function subscribeCompanyRoutingRules(
  companyId: string,
  onData: (rules: CompanyRoutingRule[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  const q = query(collection(db, 'companies', safeCo, 'routing_rules'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              ruleId: String(d.ruleId || docSnap.id),
              companyId: safeCo,
              name: String(d.name || ''),
              departmentId: String(d.departmentId || ''),
              priorityOrder: Number(d.priorityOrder) || 100,
              matchSenderEmails: Array.isArray(d.matchSenderEmails) ? d.matchSenderEmails.map(String) : [],
              matchDomains: Array.isArray(d.matchDomains) ? d.matchDomains.map(String) : [],
              matchKeywords: Array.isArray(d.matchKeywords) ? d.matchKeywords.map(String) : [],
              matchPriorities: Array.isArray(d.matchPriorities)
                ? (d.matchPriorities as CompanyRoutingRule['matchPriorities'])
                : [],
              active: d.active !== false,
              createdAt: tsToIso(d.createdAt),
              updatedAt: tsToIso(d.updatedAt),
            };
          })
          .sort((a, b) => a.priorityOrder - b.priorityOrder)
      );
    },
    (err) => onError(err)
  );
}

export function subscribeCompanyAlerts(
  companyId: string,
  userId: string,
  isCompanyAdmin: boolean,
  onData: (alerts: CompanyMailAlert[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  const baseCol = collection(db, 'companies', safeCo, 'alerts');
  const q = isCompanyAdmin
    ? query(baseCol, limit(150))
    : query(baseCol, where('assignedUserIds', 'array-contains', sanitizeFirestoreId(userId)), limit(150));

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          alertId: String(d.alertId || docSnap.id),
          companyId: safeCo,
          gmailMessageId: String(d.gmailMessageId || ''),
          threadId: String(d.threadId || ''),
          sender: String(d.sender || ''),
          senderEmail: String(d.senderEmail || ''),
          subject: String(d.subject || ''),
          bodyPreview: String(d.bodyPreview || ''),
          bodyText: String(d.bodyText || ''),
          receivedAt: String(d.receivedAt || ''),
          priority: d.priority || 'IMPORTANT',
          importanceScore: Number(d.importanceScore) || 0,
          urgency: d.urgency || 'medium',
          aiSummary: String(d.aiSummary || ''),
          actionRequired: String(d.actionRequired || ''),
          deadline: String(d.deadline || ''),
          isSpam: Boolean(d.isSpam),
          spamScore: Number(d.spamScore) || 0,
          attachments: Array.isArray(d.attachments) ? d.attachments : [],
          departmentId: String(d.departmentId || ''),
          departmentName: String(d.departmentName || 'Unassigned'),
          matchedRuleId: String(d.matchedRuleId || ''),
          matchedRuleName: String(d.matchedRuleName || ''),
          alertRuleOutcome: d.alertRuleOutcome || 'neutral',
          assignedUserIds: Array.isArray(d.assignedUserIds) ? d.assignedUserIds.map(String) : [],
          readByUserIds: Array.isArray(d.readByUserIds) ? d.readByUserIds.map(String) : [],
          acknowledgedUserIds: Array.isArray(d.acknowledgedUserIds) ? d.acknowledgedUserIds.map(String) : [],
          acknowledgedCount: Number(d.acknowledgedCount) || 0,
          pendingCount: Number(d.pendingCount) || 0,
          whatsappDispatchStatus: d.whatsappDispatchStatus || 'skipped',
          emailDispatchStatus: d.emailDispatchStatus || 'skipped',
          createdAt: tsToIso(d.createdAt),
          updatedAt: tsToIso(d.updatedAt),
        } as CompanyMailAlert;
      });
      list.sort((a, b) => new Date(b.receivedAt || 0).getTime() - new Date(a.receivedAt || 0).getTime());
      onData(list);
    },
    (err) => onError(err)
  );
}

export function subscribeCompanyInvitations(
  companyId: string,
  onData: (invites: CompanyInvitation[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  const q = query(collection(db, 'company_invitations'), where('companyId', '==', safeCo), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            inviteId: String(d.inviteId || docSnap.id),
            companyId: String(d.companyId || safeCo),
            companyName: String(d.companyName || ''),
            email: String(d.email || ''),
            role: (d.role as CompanyRole) || 'team_member',
            departmentIds: Array.isArray(d.departmentIds) ? d.departmentIds.map(String) : [],
            status: (d.status as CompanyInvitation['status']) || 'pending',
            invitedByUid: String(d.invitedByUid || ''),
            invitedByName: String(d.invitedByName || ''),
            expiresAt: String(d.expiresAt || ''),
            createdAt: tsToIso(d.createdAt),
            updatedAt: tsToIso(d.updatedAt),
          };
        })
      );
    },
    (err) => onError(err)
  );
}

export function subscribeAlertAcknowledgements(
  companyId: string,
  alertId: string,
  onData: (acks: CompanyAlertAcknowledgement[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeAlert = sanitizeFirestoreId(alertId);
  const q = query(collection(db, 'companies', safeCo, 'alerts', safeAlert, 'acknowledgements'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              userId: String(d.userId || docSnap.id),
              companyId: safeCo,
              alertId: safeAlert,
              userName: String(d.userName || ''),
              userEmail: String(d.userEmail || ''),
              departmentId: String(d.departmentId || ''),
              gmailMessageId: String(d.gmailMessageId || ''),
              status: 'acknowledged' as const,
              note: String(d.note || ''),
              acknowledgedAt: tsToIso(d.acknowledgedAt),
            };
          })
          .sort((a, b) => new Date(b.acknowledgedAt || 0).getTime() - new Date(a.acknowledgedAt || 0).getTime())
      );
    },
    (err) => onError(err)
  );
}

export function subscribeCompanyNotificationLogs(
  companyId: string,
  userId: string,
  isCompanyAdmin: boolean,
  onData: (logs: CompanyNotificationLog[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  const col = collection(db, 'companies', safeCo, 'notification_logs');
  const q = isCompanyAdmin
    ? query(col, limit(150))
    : query(col, where('userId', '==', sanitizeFirestoreId(userId)), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            logId: String(d.logId || docSnap.id),
            companyId: safeCo,
            alertId: String(d.alertId || ''),
            gmailMessageId: String(d.gmailMessageId || ''),
            userId: String(d.userId || ''),
            userName: String(d.userName || ''),
            channel: d.channel || 'whatsapp',
            recipient: String(d.recipient || ''),
            status: d.status || 'skipped',
            attempts: Number(d.attempts) || 0,
            errorDetails: String(d.errorDetails || ''),
            sentAt: String(d.sentAt || ''),
            updatedAt: tsToIso(d.updatedAt),
          };
        })
      );
    },
    (err) => onError(err)
  );
}

// --- Admin-only Employee WhatsApp Recipients (used by existing QR-connected WhatsApp worker) ---

export async function saveEmployeeWhatsAppRecipient(
  companyId: string,
  actorUid: string,
  input: EmployeeRecipientInput,
  recipientId?: string
): Promise<string> {
  const validation = validateEmployeeRecipientInput(input);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid employee recipient details.');
  }

  const safeCo = sanitizeFirestoreId(companyId);
  const safeActor = sanitizeFirestoreId(actorUid);
  const isNew = !recipientId;
  const safeId = isNew ? makeRandomId('rec') : sanitizeFirestoreId(recipientId!);
  const path = `companies/${safeCo}/whatsapp_recipients/${safeId}`;

  const fields = {
    employeeId: validation.normalizedEmployeeId,
    fullName: truncateText(input.fullName.trim(), 120),
    whatsappPhone: validation.normalizedPhone,
    position: truncateText(input.position.trim(), 100),
    departmentId: sanitizeFirestoreId(input.departmentId),
    departmentName: truncateText(input.departmentName.trim(), 80),
    role: input.role,
    status: input.status,
    notifyWhatsApp: input.notifyWhatsApp !== false,
    linkedUserId: truncateText(String(input.linkedUserId || '').trim(), 128),
    updatedAt: serverTimestamp(),
  };

  try {
    if (isNew) {
      await setDoc(doc(db, 'companies', safeCo, 'whatsapp_recipients', safeId), {
        recipientId: safeId,
        companyId: safeCo,
        ...fields,
        createdByUid: safeActor,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'companies', safeCo, 'whatsapp_recipients', safeId), fields);
    }
    return safeId;
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteEmployeeWhatsAppRecipient(
  companyId: string,
  recipientId: string
): Promise<void> {
  const safeCo = sanitizeFirestoreId(companyId);
  const safeId = sanitizeFirestoreId(recipientId);
  try {
    await deleteDoc(doc(db, 'companies', safeCo, 'whatsapp_recipients', safeId));
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.DELETE,
      `companies/${safeCo}/whatsapp_recipients/${safeId}`
    );
  }
}

export function subscribeEmployeeWhatsAppRecipients(
  companyId: string,
  onData: (recipients: EmployeeWhatsAppRecipient[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const safeCo = sanitizeFirestoreId(companyId);
  const q = query(collection(db, 'companies', safeCo, 'whatsapp_recipients'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const list: EmployeeWhatsAppRecipient[] = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          recipientId: String(d.recipientId || docSnap.id),
          companyId: safeCo,
          employeeId: String(d.employeeId || ''),
          fullName: String(d.fullName || ''),
          whatsappPhone: String(d.whatsappPhone || ''),
          position: String(d.position || ''),
          departmentId: String(d.departmentId || ''),
          departmentName: String(d.departmentName || ''),
          role: (d.role as CompanyRole) || 'team_member',
          status: (d.status as CompanyMemberStatus) || 'active',
          notifyWhatsApp: d.notifyWhatsApp !== false,
          linkedUserId: String(d.linkedUserId || ''),
          createdByUid: String(d.createdByUid || ''),
          createdAt: tsToIso(d.createdAt),
          updatedAt: tsToIso(d.updatedAt),
        };
      });
      list.sort((a, b) => a.fullName.localeCompare(b.fullName));
      onData(list);
    },
    (err) => onError(err)
  );
}

