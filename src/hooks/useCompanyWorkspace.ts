import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import type { AlertRulesPreferences, WhatsAppLiveState } from '../types/app';
import type {
  BackendCompanyGmailStatus,
  CompanyAcknowledgementReports,
  CompanyDashboardKPIs,
  CompanyDeliveryStatus,
  CompanyDepartment,
  CompanyInvitation,
  CompanyMailAlert,
  CompanyMember,
  CompanyNotificationLog,
  CompanyRole,
  CompanyRoutingRule,
  CompanyWorkspace,
  EmployeeRecipientDashboardStats,
  EmployeeWhatsAppRecipient,
} from '../types/company';
import { connectGmailAccount } from '../lib/firebase';
import { sendWhatsAppMessageApi } from '../lib/apiClient';
import {
  connectCompanyGmailBackend,
  disconnectCompanyGmailBackend,
  fetchCompanyGmailBackendStatus,
  sendCompanyEmailNotificationApi,
  syncCompanyGmailBackend,
} from '../lib/companyApiClient';
import {
  acceptCompanyInvitation,
  acknowledgeCompanyAlert,
  createCompanyDepartment,
  createCompanyInvitation,
  createCompanyWorkspace,
  deleteCompanyDepartment,
  deleteCompanyRoutingRule,
  deleteEmployeeWhatsAppRecipient,
  loadPendingInvitationsForEmail,
  loadUserCompanyMemberships,
  markCompanyAlertRead,
  rerouteCompanyAlert,
  revokeCompanyInvitation,
  saveCompanyMailAlertIfNew,
  saveCompanyNotificationLog,
  saveCompanyRoutingRule,
  saveEmployeeWhatsAppRecipient,
  subscribeCompanyAlerts,
  subscribeCompanyDepartments,
  subscribeCompanyInvitations,
  subscribeCompanyMembers,
  subscribeCompanyNotificationLogs,
  subscribeCompanyRoutingRules,
  subscribeCompanyWorkspace,
  subscribeEmployeeWhatsAppRecipients,
  updateCompanyAlertDispatchStatus,
  updateCompanyDepartment,
  updateCompanyMemberAdmin,
  updateCompanySettings,
  updateOwnCompanyMemberPreferences,
} from '../lib/companyStore';
import {
  computeAcknowledgementReports,
  computeCompanyDashboardKPIs,
  routeCompanyEmail,
  selectDepartmentRecipients,
} from '../utils/companyRouting';
import {
  computeRecipientDashboardStats,
  findRecipientConflicts,
  selectRoutedWhatsAppTargets,
  type EmployeeRecipientInput,
} from '../utils/employeeRecipients';
import { validateRecipientPhone } from '../utils/phone';

interface UseCompanyWorkspaceParams {
  user: User | null;
  userEmailVerified: boolean;
  requireIdToken: (forceRefresh?: boolean) => Promise<string>;
  whatsappState: WhatsAppLiveState | null;
  showToast: (kind: 'success' | 'info' | 'error', text: string) => void;
}

export interface CompanyWorkspaceController {
  loading: boolean;
  activeCompanyId: string;
  company: CompanyWorkspace | null;
  currentMember: CompanyMember | null;
  isCompanyAdmin: boolean;
  members: CompanyMember[];
  departments: CompanyDepartment[];
  rules: CompanyRoutingRule[];
  alerts: CompanyMailAlert[];
  invitations: CompanyInvitation[];
  whatsappRecipients: EmployeeWhatsAppRecipient[];
  notificationLogs: CompanyNotificationLog[];
  pendingInvites: CompanyInvitation[];
  kpis: CompanyDashboardKPIs;
  ackReports: CompanyAcknowledgementReports;
  recipientStats: EmployeeRecipientDashboardStats;
  myPendingAckCount: number;
  gmailBackendStatus: BackendCompanyGmailStatus | null;
  connectingGmail: boolean;
  syncingGmail: boolean;
  initializing: boolean;
  acceptingInviteId: string | null;
  realtimeError: string | null;
  reload: () => Promise<void>;
  initializeWorkspace: (name: string) => Promise<void>;
  acceptInvite: (invite: CompanyInvitation) => Promise<void>;
  connectSharedGmail: () => Promise<void>;
  disconnectSharedGmail: () => Promise<void>;
  syncSharedGmail: (forceFullSync?: boolean) => Promise<void>;
  markAlertRead: (alert: CompanyMailAlert) => Promise<void>;
  acknowledgeAlert: (alert: CompanyMailAlert, note: string) => Promise<void>;
  rerouteAlert: (alert: CompanyMailAlert, targetDeptId: string) => Promise<void>;
  retryAlertNotifications: (alert: CompanyMailAlert) => Promise<void>;
  createDepartment: (input: { name: string; description: string; isDefault: boolean }) => Promise<void>;
  updateDepartment: (
    deptId: string,
    updates: Partial<Pick<CompanyDepartment, 'name' | 'description' | 'isDefault' | 'active'>>
  ) => Promise<void>;
  deleteDepartment: (deptId: string) => Promise<void>;
  saveRule: (rule: Omit<CompanyRoutingRule, 'ruleId' | 'companyId'> & { ruleId?: string }) => Promise<void>;
  deleteRule: (ruleId: string) => Promise<void>;
  saveCompanyAlertRules: (alertRules: AlertRulesPreferences) => Promise<void>;
  updateChannelSettings: (updates: {
    whatsappNotificationsEnabled?: boolean;
    emailNotificationsEnabled?: boolean;
  }) => Promise<void>;
  inviteMember: (input: { email: string; role: CompanyRole; departmentIds: string[] }) => Promise<void>;
  revokeInvitation: (inviteId: string) => Promise<void>;
  updateMemberAdmin: (
    targetUserId: string,
    updates: Partial<Pick<CompanyMember, 'role' | 'departmentIds' | 'status'>>
  ) => Promise<void>;
  saveOwnPreferences: (
    prefs: Pick<CompanyMember, 'displayName' | 'whatsappPhone' | 'notifyInApp' | 'notifyWhatsApp' | 'notifyEmail'>
  ) => Promise<void>;
  saveWhatsAppRecipient: (input: EmployeeRecipientInput, recipientId?: string) => Promise<void>;
  toggleWhatsAppRecipientStatus: (recipient: EmployeeWhatsAppRecipient) => Promise<void>;
  deleteWhatsAppRecipient: (recipientId: string) => Promise<void>;
}

const EMPTY_KPIS: CompanyDashboardKPIs = {
  totalEmails: 0,
  unreadEmails: 0,
  pendingAcknowledgements: 0,
  acknowledgedEmails: 0,
  overdueAcknowledgements: 0,
  urgentEmails: 0,
  departmentCounts: [],
};

const EMPTY_ACK_REPORTS: CompanyAcknowledgementReports = {
  byDepartment: [],
  byEmployee: [],
};

export function useCompanyWorkspace({
  user,
  userEmailVerified,
  requireIdToken,
  whatsappState,
  showToast,
}: UseCompanyWorkspaceParams): CompanyWorkspaceController {
  const [loading, setLoading] = useState(false);
  const [activeCompanyId, setActiveCompanyId] = useState('');
  const [membershipRole, setMembershipRole] = useState<CompanyRole | null>(null);
  const [pendingInvites, setPendingInvites] = useState<CompanyInvitation[]>([]);

  const [company, setCompany] = useState<CompanyWorkspace | null>(null);
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [departments, setDepartments] = useState<CompanyDepartment[]>([]);
  const [rules, setRules] = useState<CompanyRoutingRule[]>([]);
  const [alerts, setAlerts] = useState<CompanyMailAlert[]>([]);
  const [invitations, setInvitations] = useState<CompanyInvitation[]>([]);
  const [whatsappRecipients, setWhatsappRecipients] = useState<EmployeeWhatsAppRecipient[]>([]);
  const [notificationLogs, setNotificationLogs] = useState<CompanyNotificationLog[]>([]);
  const [realtimeError, setRealtimeError] = useState<string | null>(null);

  const [gmailBackendStatus, setGmailBackendStatus] = useState<BackendCompanyGmailStatus | null>(null);
  const [connectingGmail, setConnectingGmail] = useState(false);
  const [syncingGmail, setSyncingGmail] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [acceptingInviteId, setAcceptingInviteId] = useState<string | null>(null);

  const isSignedInVerified = Boolean(user && (user.emailVerified || userEmailVerified));
  const uid = user?.uid || '';
  const userEmail = user?.email || '';

  const reload = useCallback(async () => {
    if (!isSignedInVerified || !uid) {
      setActiveCompanyId('');
      setMembershipRole(null);
      setPendingInvites([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const [mList, invList] = await Promise.all([
        loadUserCompanyMemberships(uid),
        userEmail ? loadPendingInvitationsForEmail(userEmail) : Promise.resolve([]),
      ]);
      const activeList = mList.filter((m) => m.status === 'active');
      setPendingInvites(invList.filter((inv) => !activeList.some((m) => m.companyId === inv.companyId)));

      // Single-company workspace: always use the company's single active membership.
      if (activeList.length > 0) {
        setActiveCompanyId(activeList[0].companyId);
        setMembershipRole(activeList[0].role);
      } else {
        setActiveCompanyId('');
        setMembershipRole(null);
      }
    } catch {
      // Fail softly so core app UI remains usable
    } finally {
      setLoading(false);
    }
  }, [isSignedInVerified, uid, userEmail]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const currentMember = useMemo(
    () => (uid ? members.find((m) => m.userId === uid) || null : null),
    [members, uid]
  );

  const isCompanyAdmin = currentMember
    ? currentMember.status === 'active' && currentMember.role === 'company_admin'
    : membershipRole === 'company_admin';

  // Single set of bounded real-time Firestore listeners shared across Dashboard, Mail Alerts, Team, and Settings.
  useEffect(() => {
    if (!isSignedInVerified || !uid || !activeCompanyId) {
      setCompany(null);
      setMembers([]);
      setDepartments([]);
      setRules([]);
      setAlerts([]);
      setInvitations([]);
      setWhatsappRecipients([]);
      setNotificationLogs([]);
      setRealtimeError(null);
      return;
    }

    setRealtimeError(null);
    const onErr = (err: unknown) => {
      setRealtimeError(err instanceof Error ? err.message : 'Unable to sync team workspace updates.');
    };

    const unsubs = [
      subscribeCompanyWorkspace(activeCompanyId, setCompany, onErr),
      subscribeCompanyMembers(activeCompanyId, setMembers, onErr),
      subscribeCompanyDepartments(activeCompanyId, setDepartments, onErr),
      subscribeCompanyRoutingRules(activeCompanyId, setRules, onErr),
      subscribeCompanyAlerts(activeCompanyId, uid, isCompanyAdmin, setAlerts, onErr),
      subscribeCompanyNotificationLogs(activeCompanyId, uid, isCompanyAdmin, setNotificationLogs, onErr),
    ];

    if (isCompanyAdmin) {
      unsubs.push(subscribeCompanyInvitations(activeCompanyId, setInvitations, onErr));
      unsubs.push(subscribeEmployeeWhatsAppRecipients(activeCompanyId, setWhatsappRecipients, onErr));
    } else {
      setInvitations([]);
      setWhatsappRecipients([]);
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [activeCompanyId, isCompanyAdmin, isSignedInVerified, uid]);

  const refreshBackendGmailStatus = useCallback(async () => {
    if (!isSignedInVerified || !activeCompanyId) {
      setGmailBackendStatus(null);
      return;
    }
    try {
      const idToken = await requireIdToken();
      const status = await fetchCompanyGmailBackendStatus(idToken, activeCompanyId);
      setGmailBackendStatus(status);
    } catch {
      // Soft fallback to Firestore gmailMeta
    }
  }, [activeCompanyId, isSignedInVerified, requireIdToken]);

  useEffect(() => {
    void refreshBackendGmailStatus();
  }, [refreshBackendGmailStatus]);

  const kpis = useMemo(
    () => (uid && activeCompanyId ? computeCompanyDashboardKPIs(alerts, departments, uid) : EMPTY_KPIS),
    [activeCompanyId, alerts, departments, uid]
  );

  const ackReports = useMemo(
    () =>
      activeCompanyId
        ? computeAcknowledgementReports(alerts, departments, members, whatsappRecipients)
        : EMPTY_ACK_REPORTS,
    [activeCompanyId, alerts, departments, members, whatsappRecipients]
  );

  const recipientStats = useMemo(
    () => computeRecipientDashboardStats(whatsappRecipients, departments, notificationLogs, members.length),
    [departments, members.length, notificationLogs, whatsappRecipients]
  );

  const myPendingAckCount = useMemo(
    () =>
      uid
        ? alerts.filter((a) => a.assignedUserIds.includes(uid) && !a.acknowledgedUserIds.includes(uid)).length
        : 0,
    [alerts, uid]
  );

  const initializeWorkspace = useCallback(
    async (name: string) => {
      if (!user || initializing) return;
      const cleanName = name.trim();
      if (!cleanName) return;
      setInitializing(true);
      try {
        const created = await createCompanyWorkspace(user, { name: cleanName });
        await reload();
        setActiveCompanyId(created.companyId);
        setMembershipRole('company_admin');
        showToast('success', `Workspace "${created.name}" initialized with default departments.`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to initialize workspace.');
        throw err;
      } finally {
        setInitializing(false);
      }
    },
    [initializing, reload, showToast, user]
  );

  const acceptInvite = useCallback(
    async (invite: CompanyInvitation) => {
      if (!user) return;
      setAcceptingInviteId(invite.inviteId);
      try {
        await acceptCompanyInvitation(user, invite);
        await reload();
        setActiveCompanyId(invite.companyId);
        showToast('success', `Joined ${invite.companyName}!`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to accept invitation.');
      } finally {
        setAcceptingInviteId(null);
      }
    },
    [reload, showToast, user]
  );

  const dispatchAlertChannels = useCallback(
    async (alert: CompanyMailAlert, targetCompany: CompanyWorkspace, forceRetry = false) => {
      const idToken = await requireIdToken();
      const canUseWhatsApp =
        targetCompany.whatsappNotificationsEnabled &&
        (whatsappState?.status === 'connected' || Boolean(whatsappState?.hasPersistedSession));

      let waStatus: CompanyDeliveryStatus = 'skipped';
      let emailStatus: CompanyDeliveryStatus = 'skipped';

      const waTargets = selectRoutedWhatsAppTargets(alert, whatsappRecipients, members);
      if (!targetCompany.whatsappNotificationsEnabled || waTargets.length === 0) {
        waStatus = 'skipped';
        if (!forceRetry && isCompanyAdmin && uid && !alert.isSpam && alert.priority !== 'SPAM') {
          await saveCompanyNotificationLog(targetCompany.companyId, {
            alertId: alert.alertId,
            gmailMessageId: alert.gmailMessageId,
            userId: uid,
            userName: 'WhatsApp Channel',
            channel: 'whatsapp',
            recipient: '',
            status: 'skipped',
            attempts: 0,
            errorDetails: !targetCompany.whatsappNotificationsEnabled
              ? 'WhatsApp channel disabled by admin.'
              : 'No active WhatsApp recipients in department.',
            sentAt: '',
          }).catch(() => {});
        }
      } else if (!canUseWhatsApp) {
        waStatus = 'failed';
      } else {
        let sentCount = 0;
        let failCount = 0;
        for (const target of waTargets) {
          const alreadySent =
            !forceRetry &&
            notificationLogs.some(
              (l) =>
                l.alertId === alert.alertId &&
                l.userId === target.recipientKey &&
                l.channel === 'whatsapp' &&
                l.status === 'sent'
            );
          if (alreadySent) {
            sentCount += 1;
            continue;
          }
          const text = [
            `[${targetCompany.name} · ${alert.departmentName}] ${alert.priority}`,
            `From: ${alert.sender || alert.senderEmail}`,
            `Subject: ${alert.subject || '(No subject)'}`,
            alert.aiSummary || alert.bodyPreview || '',
            'Please open Inbox2WhatsApp Mail Alerts to explicitly acknowledge.',
          ]
            .filter(Boolean)
            .join('\n');

          try {
            const res = await sendWhatsAppMessageApi(idToken, {
              recipientPhone: target.whatsappPhone,
              message: text,
            });
            const status: CompanyDeliveryStatus = res.confirmed ? 'sent' : 'failed';
            if (res.confirmed) sentCount += 1;
            else failCount += 1;
            await saveCompanyNotificationLog(targetCompany.companyId, {
              alertId: alert.alertId,
              gmailMessageId: alert.gmailMessageId,
              userId: target.recipientKey,
              userName: target.displayName,
              channel: 'whatsapp',
              recipient: target.whatsappPhone,
              status,
              attempts: forceRetry ? 2 : 1,
              errorDetails: res.error || '',
              sentAt: res.confirmed ? res.sentAt || new Date().toISOString() : '',
            });
          } catch (err) {
            failCount += 1;
            await saveCompanyNotificationLog(targetCompany.companyId, {
              alertId: alert.alertId,
              gmailMessageId: alert.gmailMessageId,
              userId: target.recipientKey,
              userName: target.displayName,
              channel: 'whatsapp',
              recipient: target.whatsappPhone,
              status: 'failed',
              attempts: forceRetry ? 2 : 1,
              errorDetails: err instanceof Error ? err.message : 'WhatsApp delivery error',
              sentAt: '',
            });
          }
        }
        waStatus = sentCount > 0 ? 'sent' : failCount > 0 ? 'failed' : 'skipped';
      }

      const emailRecipients = selectDepartmentRecipients(alert, members, 'email');
      if (!targetCompany.emailNotificationsEnabled || emailRecipients.length === 0) {
        emailStatus = 'skipped';
        if (!forceRetry && isCompanyAdmin && uid && !alert.isSpam && alert.priority !== 'SPAM') {
          await saveCompanyNotificationLog(targetCompany.companyId, {
            alertId: alert.alertId,
            gmailMessageId: alert.gmailMessageId,
            userId: uid,
            userName: 'Email Channel',
            channel: 'email',
            recipient: '',
            status: 'skipped',
            attempts: 0,
            errorDetails: !targetCompany.emailNotificationsEnabled
              ? 'Email channel disabled by admin.'
              : 'No department members opted in to email alerts.',
            sentAt: '',
          }).catch(() => {});
        }
      } else if (!gmailBackendStatus?.emailNotificationsConfigured) {
        emailStatus = 'unconfigured';
      } else {
        let sentCount = 0;
        let failCount = 0;
        for (const member of emailRecipients) {
          const alreadySent =
            !forceRetry &&
            notificationLogs.some(
              (l) =>
                l.alertId === alert.alertId &&
                l.userId === member.userId &&
                l.channel === 'email' &&
                l.status === 'sent'
            );
          if (alreadySent) {
            sentCount += 1;
            continue;
          }
          try {
            const res = await sendCompanyEmailNotificationApi(idToken, targetCompany.companyId, {
              toEmail: member.email,
              companyName: targetCompany.name,
              departmentName: alert.departmentName,
              priority: alert.priority,
              sender: alert.sender || alert.senderEmail,
              subject: alert.subject,
              preview: alert.aiSummary || alert.bodyPreview,
            });
            if (res.status === 'sent') sentCount += 1;
            else if (res.status === 'failed') failCount += 1;
            await saveCompanyNotificationLog(targetCompany.companyId, {
              alertId: alert.alertId,
              gmailMessageId: alert.gmailMessageId,
              userId: member.userId,
              userName: member.displayName,
              channel: 'email',
              recipient: member.email,
              status: res.status,
              attempts: forceRetry ? 2 : 1,
              errorDetails: res.error || '',
              sentAt: res.status === 'sent' ? new Date().toISOString() : '',
            });
          } catch (err) {
            failCount += 1;
            await saveCompanyNotificationLog(targetCompany.companyId, {
              alertId: alert.alertId,
              gmailMessageId: alert.gmailMessageId,
              userId: member.userId,
              userName: member.displayName,
              channel: 'email',
              recipient: member.email,
              status: 'failed',
              attempts: forceRetry ? 2 : 1,
              errorDetails: err instanceof Error ? err.message : 'Email notification failed',
              sentAt: '',
            });
          }
        }
        emailStatus = sentCount > 0 ? 'sent' : failCount > 0 ? 'failed' : 'unconfigured';
      }

      await updateCompanyAlertDispatchStatus(targetCompany.companyId, alert.alertId, {
        whatsappDispatchStatus: waStatus,
        emailDispatchStatus: emailStatus,
      });
    },
    [
      gmailBackendStatus?.emailNotificationsConfigured,
      isCompanyAdmin,
      members,
      notificationLogs,
      requireIdToken,
      uid,
      whatsappRecipients,
      whatsappState?.hasPersistedSession,
      whatsappState?.status,
    ]
  );

  const connectSharedGmail = useCallback(async () => {
    if (!company || !user || !isCompanyAdmin) return;
    setConnectingGmail(true);
    try {
      const { gmailAccessToken } = await connectGmailAccount();
      const idToken = await requireIdToken();
      const resp = await connectCompanyGmailBackend(idToken, company.companyId, gmailAccessToken);
      await updateCompanySettings(company.companyId, {
        gmailMeta: {
          gmailAddress: resp.gmailAddress,
          connectionStatus: 'connected',
          lastSyncTime: company.gmailMeta.lastSyncTime || '',
          historyId: resp.historyId || company.gmailMeta.historyId || '',
          lastError: '',
          connectedByUid: user.uid,
          connectedByEmail: user.email || '',
        },
      });
      await refreshBackendGmailStatus();
      showToast('success', `Connected shared company Gmail: ${resp.gmailAddress}`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to connect shared Gmail.');
    } finally {
      setConnectingGmail(false);
    }
  }, [company, isCompanyAdmin, refreshBackendGmailStatus, requireIdToken, showToast, user]);

  const disconnectSharedGmail = useCallback(async () => {
    if (!company || !isCompanyAdmin) return;
    try {
      const idToken = await requireIdToken();
      await disconnectCompanyGmailBackend(idToken, company.companyId);
      await updateCompanySettings(company.companyId, {
        gmailMeta: {
          ...company.gmailMeta,
          connectionStatus: 'disconnected',
          lastError: '',
        },
      });
      await refreshBackendGmailStatus();
      showToast('info', 'Shared company Gmail disconnected.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to disconnect shared Gmail.');
    }
  }, [company, isCompanyAdmin, refreshBackendGmailStatus, requireIdToken, showToast]);

  const syncSharedGmail = useCallback(
    async (forceFullSync = false) => {
      if (!company || !isCompanyAdmin || syncingGmail) return;
      setSyncingGmail(true);
      try {
        const idToken = await requireIdToken();
        const knownIds = alerts.map((a) => a.gmailMessageId);
        const activeDepartments = departments
          .filter((d) => d.active)
          .map((d) => ({ deptId: d.deptId, name: d.name, description: d.description || '' }));
        const syncResp = await syncCompanyGmailBackend(idToken, company.companyId, {
          historyId: forceFullSync ? undefined : company.gmailMeta.historyId || undefined,
          knownMessageIds: knownIds,
          forceFullSync,
          maxResults: 20,
          classifyEmails: true,
          spamDetectionEnabled: true,
          departments: activeDepartments,
        });

        let createdCount = 0;
        let suppressedCount = 0;

        for (const msg of syncResp.messages) {
          const decision = routeCompanyEmail(
            {
              gmailMessageId: msg.gmailMessageId,
              sender: msg.sender,
              senderEmail: msg.senderEmail,
              subject: msg.subject,
              bodyPreview: msg.bodyPreview,
              aiSummary: msg.aiSummary,
              classification: msg.classification,
              isSpam: msg.isSpam,
              suggestedDepartmentId: msg.suggestedDepartmentId,
              suggestedDepartmentReason: msg.suggestedDepartmentReason,
            },
            departments,
            rules,
            members,
            {
              defaultDepartmentId: company.defaultDepartmentId,
              alertRules: company.alertRules,
            }
          );

          if (decision.suppressed) {
            suppressedCount += 1;
            continue;
          }

          const saved = await saveCompanyMailAlertIfNew(company.companyId, {
            gmailMessageId: msg.gmailMessageId,
            threadId: msg.threadId,
            sender: msg.sender,
            senderEmail: msg.senderEmail,
            subject: msg.subject,
            bodyPreview: msg.bodyPreview,
            bodyText: msg.bodyText,
            receivedAt: msg.receivedAt,
            priority: msg.classification,
            importanceScore: msg.importanceScore,
            urgency: msg.urgency,
            aiSummary: msg.aiSummary,
            actionRequired: msg.actionRequired,
            deadline: msg.deadline,
            isSpam: msg.isSpam,
            spamScore: msg.spamScore,
            attachments: msg.attachments,
            departmentId: decision.departmentId,
            departmentName: decision.departmentName,
            matchedRuleId: decision.matchedRuleId,
            matchedRuleName: decision.matchedRuleName,
            alertRuleOutcome: decision.alertRuleOutcome,
            assignedUserIds: decision.assignedUserIds,
            whatsappDispatchStatus: 'queued',
            emailDispatchStatus: 'queued',
          });

          if (saved.created) {
            createdCount += 1;
            const fullAlert: CompanyMailAlert = {
              alertId: saved.alertId,
              companyId: company.companyId,
              gmailMessageId: msg.gmailMessageId,
              threadId: msg.threadId,
              sender: msg.sender,
              senderEmail: msg.senderEmail,
              subject: msg.subject,
              bodyPreview: msg.bodyPreview,
              bodyText: msg.bodyText,
              receivedAt: msg.receivedAt,
              priority: msg.classification,
              importanceScore: msg.importanceScore,
              urgency: msg.urgency,
              aiSummary: msg.aiSummary,
              actionRequired: msg.actionRequired,
              deadline: msg.deadline,
              isSpam: msg.isSpam,
              spamScore: msg.spamScore,
              attachments: msg.attachments,
              departmentId: decision.departmentId,
              departmentName: decision.departmentName,
              matchedRuleId: decision.matchedRuleId,
              matchedRuleName: decision.matchedRuleName,
              alertRuleOutcome: decision.alertRuleOutcome,
              assignedUserIds: decision.assignedUserIds,
              readByUserIds: [],
              acknowledgedUserIds: [],
              acknowledgedCount: 0,
              pendingCount: decision.assignedUserIds.length,
              whatsappDispatchStatus: 'queued',
              emailDispatchStatus: 'queued',
            };
            await dispatchAlertChannels(fullAlert, company, false);
          }
        }

        await updateCompanySettings(company.companyId, {
          gmailMeta: {
            ...company.gmailMeta,
            gmailAddress: syncResp.emailAddress || company.gmailMeta.gmailAddress,
            connectionStatus: 'connected',
            lastSyncTime: syncResp.syncedAt,
            historyId: syncResp.historyId || company.gmailMeta.historyId,
            lastError: syncResp.apiErrors[0] || '',
          },
        });

        showToast(
          'success',
          `Mail sync complete: ${createdCount} new alert(s) routed${suppressedCount ? `, ${suppressedCount} muted/spam blocked` : ''}.`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Shared Gmail sync failed.';
        showToast('error', msg);
        await updateCompanySettings(company.companyId, {
          gmailMeta: {
            ...company.gmailMeta,
            connectionStatus: 'error',
            lastError: msg,
          },
        }).catch(() => {});
        await refreshBackendGmailStatus();
      } finally {
        setSyncingGmail(false);
      }
    },
    [
      alerts,
      company,
      departments,
      dispatchAlertChannels,
      isCompanyAdmin,
      members,
      refreshBackendGmailStatus,
      requireIdToken,
      rules,
      showToast,
      syncingGmail,
    ]
  );

  const markAlertRead = useCallback(
    async (alert: CompanyMailAlert) => {
      if (!company || !uid) return;
      await markCompanyAlertRead(company.companyId, alert.alertId, uid);
    },
    [company, uid]
  );

  const acknowledgeAlert = useCallback(
    async (alert: CompanyMailAlert, note: string) => {
      if (!company || !currentMember) return;
      await acknowledgeCompanyAlert(company.companyId, alert.alertId, currentMember, note);
      showToast('success', 'Alert explicitly acknowledged.');
    },
    [company, currentMember, showToast]
  );

  const rerouteAlert = useCallback(
    async (alert: CompanyMailAlert, targetDeptId: string) => {
      if (!company || !isCompanyAdmin) return;
      const targetDept =
        targetDeptId === 'unassigned'
          ? { deptId: '', name: 'Unassigned' }
          : departments.find((d) => d.deptId === targetDeptId);
      if (!targetDept) return;
      const assignedIds = targetDept.deptId
        ? members
            .filter((m) => m.status === 'active' && m.departmentIds.includes(targetDept.deptId))
            .map((m) => m.userId)
        : members.filter((m) => m.status === 'active' && m.role === 'company_admin').map((m) => m.userId);
      await rerouteCompanyAlert(company.companyId, alert.alertId, targetDept, assignedIds);
      showToast('success', `Alert routed to ${targetDept.name}.`);
    },
    [company, departments, isCompanyAdmin, members, showToast]
  );

  const retryAlertNotifications = useCallback(
    async (alert: CompanyMailAlert) => {
      if (!company || !isCompanyAdmin) return;
      await dispatchAlertChannels(alert, company, true);
      showToast('info', 'Notification delivery retry attempted.');
    },
    [company, dispatchAlertChannels, isCompanyAdmin, showToast]
  );

  const createDepartment = useCallback(
    async (input: { name: string; description: string; isDefault: boolean }) => {
      if (!company || !isCompanyAdmin) return;
      await createCompanyDepartment(company.companyId, input);
      showToast('success', `Department "${input.name}" added.`);
    },
    [company, isCompanyAdmin, showToast]
  );

  const updateDepartment = useCallback(
    async (
      deptId: string,
      updates: Partial<Pick<CompanyDepartment, 'name' | 'description' | 'isDefault' | 'active'>>
    ) => {
      if (!company || !isCompanyAdmin) return;
      await updateCompanyDepartment(company.companyId, deptId, updates);
      showToast('success', 'Department updated.');
    },
    [company, isCompanyAdmin, showToast]
  );

  const deleteDepartment = useCallback(
    async (deptId: string) => {
      if (!company || !isCompanyAdmin) return;
      await deleteCompanyDepartment(company.companyId, deptId);
      showToast('info', 'Department deleted.');
    },
    [company, isCompanyAdmin, showToast]
  );

  const saveRule = useCallback(
    async (rule: Omit<CompanyRoutingRule, 'ruleId' | 'companyId'> & { ruleId?: string }) => {
      if (!company || !isCompanyAdmin) return;
      await saveCompanyRoutingRule(company.companyId, rule);
      showToast('success', `Routing rule "${rule.name}" saved.`);
    },
    [company, isCompanyAdmin, showToast]
  );

  const deleteRule = useCallback(
    async (ruleId: string) => {
      if (!company || !isCompanyAdmin) return;
      await deleteCompanyRoutingRule(company.companyId, ruleId);
      showToast('info', 'Routing rule removed.');
    },
    [company, isCompanyAdmin, showToast]
  );

  const saveCompanyAlertRules = useCallback(
    async (alertRules: AlertRulesPreferences) => {
      if (!company || !isCompanyAdmin) return;
      await updateCompanySettings(company.companyId, { alertRules });
      showToast('success', 'VIP, muted domain & keyword rules synced for routed mail.');
    },
    [company, isCompanyAdmin, showToast]
  );

  const updateChannelSettings = useCallback(
    async (updates: {
      whatsappNotificationsEnabled?: boolean;
      emailNotificationsEnabled?: boolean;
    }) => {
      if (!company || !isCompanyAdmin) return;
      await updateCompanySettings(company.companyId, updates);
      showToast('success', 'Notification channel preferences updated.');
    },
    [company, isCompanyAdmin, showToast]
  );

  const inviteMember = useCallback(
    async (input: { email: string; role: CompanyRole; departmentIds: string[] }) => {
      if (!company || !user || !isCompanyAdmin) return;
      await createCompanyInvitation(company, user, input);
      showToast('success', `Invitation created for ${input.email}.`);
    },
    [company, isCompanyAdmin, showToast, user]
  );

  const revokeInvitation = useCallback(
    async (inviteId: string) => {
      if (!isCompanyAdmin) return;
      await revokeCompanyInvitation(inviteId);
      showToast('info', 'Invitation revoked.');
    },
    [isCompanyAdmin, showToast]
  );

  const updateMemberAdmin = useCallback(
    async (
      targetUserId: string,
      updates: Partial<Pick<CompanyMember, 'role' | 'departmentIds' | 'status'>>
    ) => {
      if (!company || !isCompanyAdmin) return;
      await updateCompanyMemberAdmin(company.companyId, company.name, targetUserId, updates);
      showToast('success', 'Team member updated.');
    },
    [company, isCompanyAdmin, showToast]
  );

  const saveOwnPreferences = useCallback(
    async (
      prefs: Pick<CompanyMember, 'displayName' | 'whatsappPhone' | 'notifyInApp' | 'notifyWhatsApp' | 'notifyEmail'>
    ) => {
      if (!company || !uid) return;
      const trimmedDisplayName = prefs.displayName.trim();
      if (!trimmedDisplayName) {
        const msg = 'Display name cannot be empty.';
        showToast('error', msg);
        throw new Error(msg);
      }
      const phoneCheck = validateRecipientPhone(prefs.whatsappPhone);
      if (!phoneCheck.valid) {
        showToast('error', phoneCheck.error || 'Enter a valid WhatsApp phone number with country code.');
        throw new Error(phoneCheck.error || 'Invalid phone number.');
      }
      await updateOwnCompanyMemberPreferences(company.companyId, uid, {
        ...prefs,
        displayName: trimmedDisplayName,
        whatsappPhone: phoneCheck.normalized,
      });
      showToast('success', 'Your alert notification preferences were saved.');
    },
    [company, showToast, uid]
  );

  const saveWhatsAppRecipient = useCallback(
    async (input: EmployeeRecipientInput, recipientId?: string) => {
      if (!company || !uid || !isCompanyAdmin) {
        throw new Error('Only authorized Admins can manage employee WhatsApp recipients.');
      }
      const conflicts = findRecipientConflicts(
        whatsappRecipients,
        { employeeId: input.employeeId, whatsappPhone: input.whatsappPhone, status: input.status },
        recipientId
      );
      if (conflicts.duplicateEmployeeId) {
        const msg = `Employee ID "${conflicts.duplicateEmployeeId.employeeId}" is already assigned to ${conflicts.duplicateEmployeeId.fullName}.`;
        showToast('error', msg);
        throw new Error(msg);
      }
      if (conflicts.duplicatePhone) {
        const msg = `This WhatsApp number is already assigned to active employee ${conflicts.duplicatePhone.fullName} (${conflicts.duplicatePhone.employeeId}).`;
        showToast('error', msg);
        throw new Error(msg);
      }
      await saveEmployeeWhatsAppRecipient(company.companyId, uid, input, recipientId);
      showToast('success', recipientId ? 'Employee recipient updated.' : 'Employee recipient added.');
    },
    [company, isCompanyAdmin, showToast, uid, whatsappRecipients]
  );

  const toggleWhatsAppRecipientStatus = useCallback(
    async (recipient: EmployeeWhatsAppRecipient) => {
      if (!company || !uid || !isCompanyAdmin) return;
      const nextStatus = recipient.status === 'active' ? 'inactive' : 'active';
      if (nextStatus === 'active') {
        const conflicts = findRecipientConflicts(
          whatsappRecipients,
          {
            employeeId: recipient.employeeId,
            whatsappPhone: recipient.whatsappPhone,
            status: 'active',
          },
          recipient.recipientId
        );
        if (conflicts.duplicatePhone) {
          showToast(
            'error',
            `Cannot activate: WhatsApp number is already used by active employee ${conflicts.duplicatePhone.fullName}.`
          );
          return;
        }
      }
      await saveEmployeeWhatsAppRecipient(
        company.companyId,
        uid,
        {
          employeeId: recipient.employeeId,
          fullName: recipient.fullName,
          whatsappPhone: recipient.whatsappPhone,
          position: recipient.position,
          departmentId: recipient.departmentId,
          departmentName: recipient.departmentName,
          role: recipient.role,
          status: nextStatus,
          notifyWhatsApp: recipient.notifyWhatsApp,
          linkedUserId: recipient.linkedUserId,
        },
        recipient.recipientId
      );
      showToast(
        'info',
        nextStatus === 'active'
          ? `${recipient.fullName} reactivated for WhatsApp alerts.`
          : `${recipient.fullName} deactivated from WhatsApp alerts.`
      );
    },
    [company, isCompanyAdmin, showToast, uid, whatsappRecipients]
  );

  const deleteWhatsAppRecipient = useCallback(
    async (recipientId: string) => {
      if (!company || !isCompanyAdmin) return;
      await deleteEmployeeWhatsAppRecipient(company.companyId, recipientId);
      showToast('info', 'Employee recipient deleted.');
    },
    [company, isCompanyAdmin, showToast]
  );

  return {
    loading,
    activeCompanyId,
    company,
    currentMember,
    isCompanyAdmin,
    members,
    departments,
    rules,
    alerts,
    invitations,
    whatsappRecipients,
    notificationLogs,
    pendingInvites,
    kpis,
    ackReports,
    recipientStats,
    myPendingAckCount,
    gmailBackendStatus,
    connectingGmail,
    syncingGmail,
    initializing,
    acceptingInviteId,
    realtimeError,
    reload,
    initializeWorkspace,
    acceptInvite,
    connectSharedGmail,
    disconnectSharedGmail,
    syncSharedGmail,
    markAlertRead,
    acknowledgeAlert,
    rerouteAlert,
    retryAlertNotifications,
    createDepartment,
    updateDepartment,
    deleteDepartment,
    saveRule,
    deleteRule,
    saveCompanyAlertRules,
    updateChannelSettings,
    inviteMember,
    revokeInvitation,
    updateMemberAdmin,
    saveOwnPreferences,
    saveWhatsAppRecipient,
    toggleWhatsAppRecipientStatus,
    deleteWhatsAppRecipient,
  };
}
