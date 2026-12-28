import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  LayoutDashboard,
  Inbox,
  GitBranch,
  Users,
  Plus,
  MailCheck,
  AlertCircle,
  Settings,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { AlertRulesPreferences, HealthStatus, WhatsAppLiveState } from '../../types/app';
import type {
  BackendCompanyGmailStatus,
  CompanyDeliveryStatus,
  CompanyDepartment,
  CompanyEmailFilterState,
  CompanyInvitation,
  CompanyMailAlert,
  CompanyMember,
  CompanyNotificationLog,
  CompanyRole,
  CompanyRoutingRule,
  CompanyWorkspace,
  UserCompanyMembershipIndex,
} from '../../types/company';
import { connectGmailAccount } from '../../lib/firebase';
import { sendWhatsAppMessageApi } from '../../lib/apiClient';
import {
  connectCompanyGmailBackend,
  disconnectCompanyGmailBackend,
  fetchCompanyGmailBackendStatus,
  sendCompanyEmailNotificationApi,
  syncCompanyGmailBackend,
} from '../../lib/companyApiClient';
import {
  acceptCompanyInvitation,
  acknowledgeCompanyAlert,
  createCompanyDepartment,
  createCompanyInvitation,
  createCompanyWorkspace,
  deleteCompanyDepartment,
  deleteCompanyRoutingRule,
  loadPendingInvitationsForEmail,
  loadUserCompanyMemberships,
  markCompanyAlertRead,
  revokeCompanyInvitation,
  saveCompanyMailAlertIfNew,
  saveCompanyNotificationLog,
  saveCompanyRoutingRule,
  subscribeCompanyAlerts,
  subscribeCompanyDepartments,
  subscribeCompanyInvitations,
  subscribeCompanyMembers,
  subscribeCompanyNotificationLogs,
  subscribeCompanyRoutingRules,
  subscribeCompanyWorkspace,
  updateCompanyAlertDispatchStatus,
  updateCompanyDepartment,
  updateCompanyMemberAdmin,
  updateCompanySettings,
  updateOwnCompanyMemberPreferences,
} from '../../lib/companyStore';
import {
  computeCompanyDashboardKPIs,
  routeCompanyEmail,
  selectDepartmentRecipients,
} from '../../utils/companyRouting';
import { CompanyDashboardTab } from './CompanyDashboardTab';
import { CompanyAlertsTab } from './CompanyAlertsTab';
import { CompanyRoutingTab } from './CompanyRoutingTab';
import { CompanyTeamTab } from './CompanyTeamTab';

type CompanyTab = 'dashboard' | 'alerts' | 'routing' | 'team';

interface CompanyEditionViewProps {
  user: User;
  requireIdToken: () => Promise<string>;
  whatsappState: WhatsAppLiveState | null;
  health: HealthStatus | null;
  showToast: (kind: 'success' | 'info' | 'error', text: string) => void;
  onNavigateSettings: () => void;
}

export function CompanyEditionView({
  user,
  requireIdToken,
  whatsappState,
  showToast,
  onNavigateSettings,
}: CompanyEditionViewProps) {
  const [loadingInit, setLoadingInit] = useState(true);
  const [memberships, setMemberships] = useState<UserCompanyMembershipIndex[]>([]);
  const [pendingInvites, setPendingInvites] = useState<CompanyInvitation[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<CompanyTab>('dashboard');
  const [alertsInitFilter, setAlertsInitFilter] = useState<Partial<CompanyEmailFilterState>>({});
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);

  // Create company form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newCompanyName, setNewCompanyName] = useState('');
  const [creatingCompany, setCreatingCompany] = useState(false);
  const [acceptingInviteId, setAcceptingInviteId] = useState<string | null>(null);

  // Real-time workspace state
  const [company, setCompany] = useState<CompanyWorkspace | null>(null);
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [departments, setDepartments] = useState<CompanyDepartment[]>([]);
  const [rules, setRules] = useState<CompanyRoutingRule[]>([]);
  const [alerts, setAlerts] = useState<CompanyMailAlert[]>([]);
  const [companyInvitations, setCompanyInvitations] = useState<CompanyInvitation[]>([]);
  const [notificationLogs, setNotificationLogs] = useState<CompanyNotificationLog[]>([]);
  const [realtimeError, setRealtimeError] = useState<string | null>(null);

  // Shared Gmail backend status & operations
  const [gmailBackendStatus, setGmailBackendStatus] = useState<BackendCompanyGmailStatus | null>(null);
  const [connectingGmail, setConnectingGmail] = useState(false);
  const [syncingGmail, setSyncingGmail] = useState(false);

  const loadBootstrap = useCallback(async () => {
    setLoadingInit(true);
    try {
      const [mList, invList] = await Promise.all([
        loadUserCompanyMemberships(user.uid),
        user.email ? loadPendingInvitationsForEmail(user.email) : Promise.resolve([]),
      ]);
      const activeList = mList.filter((m) => m.status === 'active');
      setMemberships(activeList);
      setPendingInvites(invList);
      if (activeList.length > 0) {
        setActiveCompanyId((prev) =>
          prev && activeList.some((m) => m.companyId === prev) ? prev : activeList[0].companyId
        );
      } else {
        setActiveCompanyId('');
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to load company workspaces.');
    } finally {
      setLoadingInit(false);
    }
  }, [showToast, user.email, user.uid]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const currentMember = useMemo(
    () => members.find((m) => m.userId === user.uid) || null,
    [members, user.uid]
  );

  const activeMembership = useMemo(
    () => memberships.find((m) => m.companyId === activeCompanyId) || null,
    [memberships, activeCompanyId]
  );

  const isCompanyAdmin = (currentMember?.role || activeMembership?.role) === 'company_admin';

  // Real-time Firestore listeners for active company
  useEffect(() => {
    if (!activeCompanyId) {
      setCompany(null);
      setMembers([]);
      setDepartments([]);
      setRules([]);
      setAlerts([]);
      setCompanyInvitations([]);
      setNotificationLogs([]);
      return;
    }

    setRealtimeError(null);
    const onErr = (err: unknown) => {
      setRealtimeError(err instanceof Error ? err.message : 'Realtime sync error.');
    };

    const unsubs = [
      subscribeCompanyWorkspace(activeCompanyId, setCompany, onErr),
      subscribeCompanyMembers(activeCompanyId, setMembers, onErr),
      subscribeCompanyDepartments(activeCompanyId, setDepartments, onErr),
      subscribeCompanyRoutingRules(activeCompanyId, setRules, onErr),
      subscribeCompanyAlerts(activeCompanyId, user.uid, isCompanyAdmin, setAlerts, onErr),
      subscribeCompanyNotificationLogs(activeCompanyId, user.uid, isCompanyAdmin, setNotificationLogs, onErr),
    ];

    if (isCompanyAdmin) {
      unsubs.push(subscribeCompanyInvitations(activeCompanyId, setCompanyInvitations, onErr));
    } else {
      setCompanyInvitations([]);
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [activeCompanyId, isCompanyAdmin, user.uid]);

  // Fetch backend encrypted Gmail vault status
  const refreshBackendGmailStatus = useCallback(async () => {
    if (!activeCompanyId) {
      setGmailBackendStatus(null);
      return;
    }
    try {
      const idToken = await requireIdToken();
      const status = await fetchCompanyGmailBackendStatus(idToken, activeCompanyId);
      setGmailBackendStatus(status);
    } catch {
      // Fail softly; Firestore meta still renders
    }
  }, [activeCompanyId, requireIdToken]);

  useEffect(() => {
    void refreshBackendGmailStatus();
  }, [refreshBackendGmailStatus]);

  const kpis = useMemo(
    () => computeCompanyDashboardKPIs(alerts, departments, user.uid),
    [alerts, departments, user.uid]
  );

  const handleCreateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCompanyName.trim() || creatingCompany) return;
    setCreatingCompany(true);
    try {
      const created = await createCompanyWorkspace(user, { name: newCompanyName.trim() });
      setNewCompanyName('');
      setShowCreateForm(false);
      await loadBootstrap();
      setActiveCompanyId(created.companyId);
      setActiveTab('dashboard');
      showToast('success', `Company workspace "${created.name}" created with default departments.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create company workspace.');
    } finally {
      setCreatingCompany(false);
    }
  };

  const handleAcceptInvite = async (invite: CompanyInvitation) => {
    setAcceptingInviteId(invite.inviteId);
    try {
      await acceptCompanyInvitation(user, invite);
      await loadBootstrap();
      setActiveCompanyId(invite.companyId);
      setActiveTab('dashboard');
      showToast('success', `Joined ${invite.companyName}!`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to accept invitation.');
    } finally {
      setAcceptingInviteId(null);
    }
  };

  const dispatchAlertChannels = useCallback(
    async (alert: CompanyMailAlert, targetCompany: CompanyWorkspace, forceRetry = false) => {
      const idToken = await requireIdToken();
      const canUseWhatsApp =
        targetCompany.whatsappNotificationsEnabled &&
        (whatsappState?.status === 'connected' || Boolean(whatsappState?.hasPersistedSession));

      let waStatus: CompanyDeliveryStatus = 'skipped';
      let emailStatus: CompanyDeliveryStatus = 'skipped';

      const waRecipients = selectDepartmentRecipients(alert, members, 'whatsapp');
      if (targetCompany.whatsappNotificationsEnabled && waRecipients.length > 0) {
        if (!canUseWhatsApp) {
          waStatus = 'failed';
        } else {
          let sentCount = 0;
          let failCount = 0;
          for (const member of waRecipients) {
            const alreadySent =
              !forceRetry &&
              notificationLogs.some(
                (l) =>
                  l.alertId === alert.alertId &&
                  l.userId === member.userId &&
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
              'Please open Company Edition to explicitly acknowledge.',
            ]
              .filter(Boolean)
              .join('\n');

            try {
              const res = await sendWhatsAppMessageApi(idToken, {
                recipientPhone: member.whatsappPhone,
                message: text,
              });
              const status: CompanyDeliveryStatus = res.confirmed ? 'sent' : 'failed';
              if (res.confirmed) sentCount += 1;
              else failCount += 1;
              await saveCompanyNotificationLog(targetCompany.companyId, {
                alertId: alert.alertId,
                gmailMessageId: alert.gmailMessageId,
                userId: member.userId,
                userName: member.displayName,
                channel: 'whatsapp',
                recipient: member.whatsappPhone,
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
                userId: member.userId,
                userName: member.displayName,
                channel: 'whatsapp',
                recipient: member.whatsappPhone,
                status: 'failed',
                attempts: forceRetry ? 2 : 1,
                errorDetails: err instanceof Error ? err.message : 'WhatsApp delivery error',
                sentAt: '',
              });
            }
          }
          waStatus = sentCount > 0 ? 'sent' : failCount > 0 ? 'failed' : 'skipped';
        }
      }

      const emailRecipients = selectDepartmentRecipients(alert, members, 'email');
      if (targetCompany.emailNotificationsEnabled && emailRecipients.length > 0) {
        if (!gmailBackendStatus?.emailNotificationsConfigured) {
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
      }

      await updateCompanyAlertDispatchStatus(targetCompany.companyId, alert.alertId, {
        whatsappDispatchStatus: waStatus,
        emailDispatchStatus: emailStatus,
      });
    },
    [
      gmailBackendStatus?.emailNotificationsConfigured,
      members,
      notificationLogs,
      requireIdToken,
      whatsappState?.hasPersistedSession,
      whatsappState?.status,
    ]
  );

  const handleConnectSharedGmail = async () => {
    if (!company || !isCompanyAdmin) return;
    setConnectingGmail(true);
    try {
      const accessToken = await connectGmailAccount();
      const idToken = await requireIdToken();
      const resp = await connectCompanyGmailBackend(idToken, company.companyId, accessToken);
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
      showToast('success', `Connected shared Gmail account: ${resp.gmailAddress}`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to connect shared Gmail.');
    } finally {
      setConnectingGmail(false);
    }
  };

  const handleDisconnectSharedGmail = async () => {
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
  };

  const handleSyncSharedGmail = async () => {
    if (!company || !isCompanyAdmin || syncingGmail) return;
    setSyncingGmail(true);
    try {
      const idToken = await requireIdToken();
      const knownIds = alerts.map((a) => a.gmailMessageId);
      const syncResp = await syncCompanyGmailBackend(idToken, company.companyId, {
        historyId: company.gmailMeta.historyId || undefined,
        knownMessageIds: knownIds,
        maxResults: 20,
        classifyEmails: true,
        spamDetectionEnabled: true,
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
        `Company sync complete: ${createdCount} new alert(s) routed${suppressedCount ? `, ${suppressedCount} muted/spam blocked` : ''}.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Company Gmail sync failed.';
      showToast('error', msg);
      if (company) {
        await updateCompanySettings(company.companyId, {
          gmailMeta: {
            ...company.gmailMeta,
            lastError: msg,
          },
        }).catch(() => {});
      }
      await refreshBackendGmailStatus();
    } finally {
      setSyncingGmail(false);
    }
  };

  if (loadingInit) {
    return (
      <div className="py-20 text-center space-y-2">
        <div className="w-7 h-7 border-2 border-[#DDD6FE] border-t-[#6D28D9] rounded-full animate-spin mx-auto" />
        <p className="text-xs text-[#64748B]">Loading Company Edition…</p>
      </div>
    );
  }

  // Empty state or pending invitations onboarding
  if (!activeCompanyId || showCreateForm) {
    return (
      <div className="max-w-2xl mx-auto space-y-6 py-4">
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-[#0F172A] tracking-tight" style={{ fontFamily: 'var(--font-display)' }}>
            Company Edition
          </h1>
          <p className="text-sm text-[#64748B]">
            Shared company Gmail, department-based routing, and explicit team acknowledgements.
          </p>
        </div>

        {pendingInvites.length > 0 && (
          <div className="bg-white border border-[#DDD6FE] rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#5B21B6] flex items-center gap-2">
              <MailCheck className="w-4 h-4" />
              Pending Company Invitations
            </h2>
            <div className="divide-y divide-[#F1F5F9]">
              {pendingInvites.map((inv) => (
                <div key={inv.inviteId} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-[#0F172A]">{inv.companyName}</p>
                    <p className="text-xs text-[#64748B]">
                      Invited by {inv.invitedByName} as <span className="capitalize">{inv.role.replace('_', ' ')}</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={acceptingInviteId === inv.inviteId}
                    onClick={() => void handleAcceptInvite(inv)}
                    className="px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
                  >
                    {acceptingInviteId === inv.inviteId ? 'Joining…' : 'Accept Invitation'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={handleCreateCompany} className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">Create a Company Workspace</h2>
              <p className="text-xs text-[#64748B]">
                Starts with HR, Sales, Support (default), and Accounts departments.
              </p>
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-[#475569]">Company Name</span>
            <input
              type="text"
              value={newCompanyName}
              onChange={(e) => setNewCompanyName(e.target.value)}
              placeholder="e.g. Acme Technologies"
              required
              maxLength={120}
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#E4E1EE] text-sm focus:outline-none focus:border-[#6D28D9]"
            />
          </label>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={creatingCompany}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {creatingCompany ? 'Creating…' : 'Create Workspace'}
            </button>
            {activeCompanyId && (
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#475569]"
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>
    );
  }

  const tabs: Array<{ id: CompanyTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
    { id: 'alerts', label: `Mail Alerts (${alerts.length})`, icon: Inbox },
    { id: 'routing', label: 'Departments & Routing', icon: GitBranch },
    { id: 'team', label: `Team (${members.length})`, icon: Users },
  ];

  const myPendingAckCount = alerts.filter(
    (a) => a.assignedUserIds.includes(user.uid) && !a.acknowledgedUserIds.includes(user.uid)
  ).length;

  return (
    <div className="space-y-5">
      {/* Header & Workspace Switcher */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-[#0F172A] tracking-tight truncate" style={{ fontFamily: 'var(--font-display)' }}>
              {company?.name || activeMembership?.companyName || 'Company Edition'}
            </h1>
            {myPendingAckCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAlertsInitFilter({ ackStatus: 'MY_PENDING' });
                  setActiveTab('alerts');
                }}
                className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] text-[11px] font-semibold tabular-nums whitespace-nowrap"
              >
                {myPendingAckCount} awaiting your ack
              </button>
            )}
          </div>
          <p className="text-xs text-[#64748B]">
            Company Edition · Shared Gmail, department routing, and required acknowledgements.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {memberships.length > 1 && (
            <select
              value={activeCompanyId}
              onChange={(e) => setActiveCompanyId(e.target.value)}
              aria-label="Switch company workspace"
              className="px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155]"
            >
              {memberships.map((m) => (
                <option key={m.companyId} value={m.companyId}>
                  {m.companyName}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setShowCreateForm(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#475569] hover:bg-[#F8F7FC] whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            New Workspace
          </button>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#475569] hover:bg-[#F8F7FC] whitespace-nowrap"
          >
            <Settings className="w-3.5 h-3.5" />
            WhatsApp Setup
          </button>
        </div>
      </div>

      {/* Pending invite banner even when already in a workspace */}
      {pendingInvites.length > 0 && (
        <div className="bg-[#F5F3FF] border border-[#DDD6FE] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-[#5B21B6] font-medium">
            You have {pendingInvites.length} pending company invitation(s) for {user.email}.
          </span>
          <button
            type="button"
            onClick={() => void handleAcceptInvite(pendingInvites[0])}
            className="font-semibold text-[#6D28D9] hover:underline whitespace-nowrap"
          >
            Join {pendingInvites[0].companyName}
          </button>
        </div>
      )}

      {realtimeError && (
        <div className="bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-4 py-3 flex items-center gap-2 text-xs text-[#991B1B]">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{realtimeError}</span>
        </div>
      )}

      {/* Channel configuration notice */}
      {isCompanyAdmin && company && (
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#64748B] px-1">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={company.whatsappNotificationsEnabled}
              onChange={(e) =>
                void updateCompanySettings(company.companyId, {
                  whatsappNotificationsEnabled: e.target.checked,
                })
              }
              className="accent-[#6D28D9]"
            />
            WhatsApp alerts enabled{' '}
            {whatsappState?.status !== 'connected' && !whatsappState?.hasPersistedSession && (
              <span className="text-[#B45309]">(connect WhatsApp in Settings to send)</span>
            )}
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={company.emailNotificationsEnabled}
              onChange={(e) =>
                void updateCompanySettings(company.companyId, {
                  emailNotificationsEnabled: e.target.checked,
                })
              }
              className="accent-[#6D28D9]"
            />
            Email alerts enabled{' '}
            {gmailBackendStatus && !gmailBackendStatus.emailNotificationsConfigured && (
              <span className="text-[#B45309]">(set RESEND_API_KEY &amp; COMPANY_EMAIL_FROM on server)</span>
            )}
          </label>
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-[#E4E1EE] flex items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                active
                  ? 'border-[#6D28D9] text-[#5B21B6]'
                  : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Active Tab Body */}
      {company && currentMember ? (
        <>
          {activeTab === 'dashboard' && (
            <CompanyDashboardTab
              company={company}
              kpis={kpis}
              alerts={alerts}
              isCompanyAdmin={isCompanyAdmin}
              gmailBackendStatus={gmailBackendStatus}
              connectingGmail={connectingGmail}
              syncingGmail={syncingGmail}
              currentUserId={user.uid}
              onConnectGmail={() => void handleConnectSharedGmail()}
              onDisconnectGmail={() => void handleDisconnectSharedGmail()}
              onSyncGmail={() => void handleSyncSharedGmail()}
              onOpenAlert={(alert) => {
                setSelectedAlertId(alert.alertId);
                setActiveTab('alerts');
              }}
              onOpenAlertsTab={(filter) => {
                setAlertsInitFilter(filter || { ackStatus: 'ALL', departmentId: 'ALL' });
                setActiveTab('alerts');
              }}
              onOpenRoutingTab={() => setActiveTab('routing')}
            />
          )}

          {activeTab === 'alerts' && (
            <CompanyAlertsTab
              companyId={company.companyId}
              alerts={alerts}
              departments={departments}
              members={members}
              notificationLogs={notificationLogs}
              currentMember={currentMember}
              initialFilter={alertsInitFilter}
              initialSelectedAlertId={selectedAlertId}
              onMarkRead={(alert) => markCompanyAlertRead(company.companyId, alert.alertId, user.uid)}
              onAcknowledge={async (alert, note) => {
                await acknowledgeCompanyAlert(company.companyId, alert.alertId, currentMember, note);
                showToast('success', 'Alert explicitly acknowledged.');
              }}
              onRetryNotifications={async (alert) => {
                await dispatchAlertChannels(alert, company, true);
                showToast('info', 'Notification delivery retry attempted.');
              }}
            />
          )}

          {activeTab === 'routing' && (
            <CompanyRoutingTab
              company={company}
              departments={departments}
              rules={rules}
              isCompanyAdmin={isCompanyAdmin}
              onCreateDepartment={async (input) => {
                await createCompanyDepartment(company.companyId, input);
                showToast('success', `Department "${input.name}" added.`);
              }}
              onUpdateDepartment={async (deptId, updates) => {
                await updateCompanyDepartment(company.companyId, deptId, updates);
                showToast('success', 'Department updated.');
              }}
              onDeleteDepartment={async (deptId) => {
                await deleteCompanyDepartment(company.companyId, deptId);
                showToast('info', 'Department deleted.');
              }}
              onSaveRule={async (rule) => {
                await saveCompanyRoutingRule(company.companyId, rule);
                showToast('success', `Routing rule "${rule.name}" saved.`);
              }}
              onDeleteRule={async (ruleId) => {
                await deleteCompanyRoutingRule(company.companyId, ruleId);
                showToast('info', 'Routing rule removed.');
              }}
              onSaveAlertRules={async (alertRules: AlertRulesPreferences) => {
                await updateCompanySettings(company.companyId, { alertRules });
                showToast('success', 'Company VIP, muted domain & keyword rules saved.');
              }}
            />
          )}

          {activeTab === 'team' && (
            <CompanyTeamTab
              currentMember={currentMember}
              members={members}
              departments={departments}
              invitations={companyInvitations}
              isCompanyAdmin={isCompanyAdmin}
              emailNotificationsConfigured={Boolean(gmailBackendStatus?.emailNotificationsConfigured)}
              onInviteMember={async (input) => {
                await createCompanyInvitation(company, user, input);
                showToast('success', `Invitation created for ${input.email}.`);
              }}
              onRevokeInvitation={async (inviteId) => {
                await revokeCompanyInvitation(inviteId);
                showToast('info', 'Invitation revoked.');
              }}
              onUpdateMemberAdmin={async (targetUserId, updates) => {
                await updateCompanyMemberAdmin(company.companyId, company.name, targetUserId, updates);
                showToast('success', 'Member updated.');
              }}
              onSaveOwnPreferences={async (prefs) => {
                await updateOwnCompanyMemberPreferences(company.companyId, user.uid, prefs);
                showToast('success', 'Your company notification preferences were saved.');
              }}
            />
          )}
        </>
      ) : (
        <div className="py-12 text-center text-xs text-[#64748B]">
          Loading workspace details…
        </div>
      )}
    </div>
  );
}
