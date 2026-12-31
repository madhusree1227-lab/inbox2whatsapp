import {
  RefreshCw,
  Send,
  Mail,
  Smartphone,
  ArrowUpRight,
  AlertTriangle,
  ShieldAlert,
  Inbox,
  Bell,
  Settings,
  Users,
  Building2,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Cell,
} from 'recharts';
import type {
  AppView,
  EmailRecord,
  GmailConnectionMeta,
  GmailSyncStats,
  HealthStatus,
  NotificationRecord,
  WhatsAppLiveState,
} from '../types/app';

import type {
  BackendCompanyGmailStatus,
  BackendEmployeeGmailStatus,
  CompanyDashboardKPIs,
  CompanyEmailFilterState,
  CompanyMailAlert,
  CompanyWorkspace,
  EmployeeRecipientDashboardStats,
} from '../types/company';
import { validateRecipientPhone } from '../utils/phone';
import type { AdminEmployeeGmailStats } from '../utils/employeeGmailMonitoring';
import { EmployeeGmailPanel } from './EmployeeGmailPanel';
import { AdminEmployeeGmailPanel } from './AdminEmployeeGmailPanel';

export interface DashboardEmployeeGmailContext {
  backendStatus: BackendEmployeeGmailStatus | null;
  connecting: boolean;
  disconnecting: boolean;
  personalWhatsAppPhone: string;
  personalWhatsAppSource: 'team_recipient' | 'company_member' | 'personal_settings' | 'none';
  onDisconnectGmail: () => void;
  adminStats?: AdminEmployeeGmailStats | null;
  loadingAdminStatuses?: boolean;
  onRefreshAdminStatuses?: () => void;
}

export interface DashboardCompanyContext {
  company: CompanyWorkspace;
  kpis: CompanyDashboardKPIs;
  alerts: CompanyMailAlert[];
  isCompanyAdmin: boolean;
  gmailBackendStatus: BackendCompanyGmailStatus | null;
  connectingGmail: boolean;
  syncingGmail: boolean;
  currentUserId: string;
  memberCount: number;
  recipientStats?: EmployeeRecipientDashboardStats;
  onConnectSharedGmail: () => void;
  onSyncSharedGmail: () => void;
  onOpenAlert: (alert: CompanyMailAlert) => void;
  onOpenMailAlerts: (filter?: Partial<CompanyEmailFilterState>) => void;
}

interface DashboardViewProps {
  emails: EmailRecord[];
  notifications: NotificationRecord[];
  gmailMeta: GmailConnectionMeta | null;
  gmailTokenActive: boolean;
  recipientPhone: string;
  whatsappState: WhatsAppLiveState | null;
  health: HealthStatus | null;
  lastSyncStats: GmailSyncStats | null;
  syncing: boolean;
  testingWhatsApp: boolean;
  onSyncNow: () => void;
  onConnectGmail: () => void;
  onTestWhatsApp: () => void;
  onNavigate: (view: AppView) => void;
  onSelectEmail: (email: EmailRecord) => void;
  companyContext?: DashboardCompanyContext | null;
  employeeGmailContext?: DashboardEmployeeGmailContext | null;
  pendingInviteCount?: number;
}

const CHART_COLORS: Record<string, string> = {
  CRITICAL: '#DC2626',
  IMPORTANT: '#6D28D9',
  NORMAL: '#64748B',
  PROMOTIONS: '#0EA5E9',
  SPAM: '#D97706',
};

const DEPT_COLORS = ['#6D28D9', '#0EA5E9', '#15803D', '#D97706', '#DC2626', '#475569'];

function priorityBadgeTone(priority: CompanyMailAlert['priority']): string {
  if (priority === 'CRITICAL') return 'bg-[#FEF2F2] text-[#DC2626]';
  if (priority === 'IMPORTANT') return 'bg-[#EDE9FE] text-[#5B21B6]';
  if (priority === 'SPAM') return 'bg-[#FEF3C7] text-[#B45309]';
  return 'bg-[#F1F5F9] text-[#475569]';
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function DashboardView({
  emails,
  notifications,
  gmailMeta,
  gmailTokenActive,
  recipientPhone,
  whatsappState,
  health,
  lastSyncStats,
  syncing,
  testingWhatsApp,
  onSyncNow,
  onConnectGmail,
  onTestWhatsApp,
  onNavigate,
  onSelectEmail,
  companyContext = null,
  employeeGmailContext = null,
  pendingInviteCount = 0,
}: DashboardViewProps) {
  const companyActive = Boolean(companyContext?.company);
  const sharedTokenActive = Boolean(companyContext?.gmailBackendStatus?.tokenActive);
  const sharedGmailAddress =
    companyContext?.company.gmailMeta.gmailAddress ||
    companyContext?.gmailBackendStatus?.gmailAddress ||
    '';
  const sharedGmailState: 'Connected' | 'Syncing' | 'Failed' | 'Disconnected' = companyContext
    ? companyContext.syncingGmail || companyContext.gmailBackendStatus?.syncState === 'syncing'
      ? 'Syncing'
      : companyContext.gmailBackendStatus?.syncState === 'failed' ||
        companyContext.company.gmailMeta.connectionStatus === 'error'
      ? 'Failed'
      : sharedTokenActive
      ? 'Connected'
      : 'Disconnected'
    : 'Disconnected';
  const companyRecentAlerts = companyContext
    ? companyContext.alerts.filter((a) => !a.isSpam && a.priority !== 'SPAM').slice(0, 6)
    : [];
  const deptChartData = companyContext
    ? companyContext.kpis.departmentCounts.slice(0, 8).map((d) => ({
        name: d.departmentName.length > 14 ? `${d.departmentName.slice(0, 12)}…` : d.departmentName,
        departmentId: d.departmentId,
        total: d.total,
        pending: d.pending,
        overdue: d.overdue,
        urgent: d.urgent,
      }))
    : [];

  const counts = {
    total: emails.length,
    critical: emails.filter((e) => e.classification === 'CRITICAL').length,
    important: emails.filter((e) => e.classification === 'IMPORTANT').length,
    normal: emails.filter((e) => e.classification === 'NORMAL').length,
    promotions: emails.filter((e) => e.classification === 'PROMOTIONS').length,
    spam: emails.filter((e) => e.classification === 'SPAM' || e.isSpam).length,
    sent: notifications.filter((n) => n.status === 'sent').length,
  };

  const chartData = [
    { category: 'Critical', key: 'CRITICAL', count: counts.critical },
    { category: 'Important', key: 'IMPORTANT', count: counts.important },
    { category: 'Normal', key: 'NORMAL', count: counts.normal },
    { category: 'Promotions', key: 'PROMOTIONS', count: counts.promotions },
    { category: 'Spam', key: 'SPAM', count: counts.spam },
  ];

  const recentHighPriority = emails
    .filter((e) => e.classification === 'CRITICAL' || e.classification === 'IMPORTANT')
    .slice(0, 5);

  const recentSpam = emails.filter((e) => e.classification === 'SPAM' || e.isSpam).slice(0, 4);
  const lastSentNotification = notifications.find((n) => n.status === 'sent');

  const kpis = [
    { label: 'Total Emails', value: counts.total, tone: 'text-[#0F172A]' },
    { label: 'Important', value: counts.important, tone: 'text-[#6D28D9]' },
    { label: 'Critical', value: counts.critical, tone: 'text-[#DC2626]' },
    { label: 'Normal', value: counts.normal, tone: 'text-[#334155]' },
    { label: 'Spam Blocked', value: counts.spam, tone: 'text-[#B45309]' },
    { label: 'Alerts Sent', value: counts.sent, tone: 'text-[#15803D]' },
  ];

  return (
    <div className="space-y-6">
      {/* Header row with primary actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Dashboard</h1>
          <p className="text-sm text-[#64748B] mt-0.5">
            {companyActive && companyContext
              ? `${companyContext.company.name} — internal email alerts, department routing, and WhatsApp delivery.`
              : 'Live overview of your Gmail triage, spam protection, and WhatsApp alerts.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {companyActive && companyContext?.isCompanyAdmin ? (
            <button
              type="button"
              onClick={
                sharedTokenActive
                  ? companyContext.onSyncSharedGmail
                  : companyContext.onConnectSharedGmail
              }
              disabled={companyContext.syncingGmail || companyContext.connectingGmail}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw
                className={`w-4 h-4 ${
                  companyContext.syncingGmail || companyContext.connectingGmail ? 'animate-spin' : ''
                }`}
              />
              {companyContext.syncingGmail
                ? 'Syncing Mail...'
                : companyContext.connectingGmail
                ? 'Connecting...'
                : sharedTokenActive
                ? 'Sync Shared Gmail'
                : 'Connect Shared Gmail'}
            </button>
          ) : (
            <button
              type="button"
              onClick={onSyncNow}
              disabled={syncing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing Inbox...' : 'Sync Now'}
            </button>
          )}
          <button
            type="button"
            onClick={onTestWhatsApp}
            disabled={testingWhatsApp || (whatsappState?.status !== 'connected' && !whatsappState?.hasPersistedSession)}
            title={
              whatsappState?.status !== 'connected' && !whatsappState?.hasPersistedSession
                ? 'Connect WhatsApp in Settings first'
                : undefined
            }
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white border border-[#E4E1EE] text-[#0F172A] text-sm font-medium hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Send className="w-4 h-4 text-[#6D28D9]" />
            {testingWhatsApp ? 'Sending...' : 'Test WhatsApp Alert'}
          </button>
        </div>
      </div>

      {/* Onboarding hint when no company workspace is active yet */}
      {!companyActive && (
        <div className="bg-white border border-[#DDD6FE] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#0F172A]">
                {pendingInviteCount > 0
                  ? `You have ${pendingInviteCount} pending team invitation(s)`
                  : 'Set up your team workspace'}
              </p>
              <p className="text-xs text-[#64748B]">
                {pendingInviteCount > 0
                  ? 'Accept your invitation to receive department-routed email alerts and track acknowledgements.'
                  : 'Initialize the organization workspace once to share a company Gmail inbox, configure departments, and invite employees.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('team')}
            className="px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] whitespace-nowrap shrink-0"
          >
            {pendingInviteCount > 0 ? 'View Invitation' : 'Open Team Management'}
          </button>
        </div>
      )}

      {/* Connection Status Strip */}
      <div className="bg-white border border-[#E4E1EE] rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="min-w-0">
          <p className="text-xs text-[#64748B] mb-1">
            {companyActive ? 'Shared Company Gmail' : 'Gmail Connection'}
          </p>
          <p
            className={`text-sm font-semibold truncate ${
              companyActive
                ? sharedGmailState === 'Connected'
                  ? 'text-[#15803D]'
                  : sharedGmailState === 'Syncing'
                  ? 'text-[#6D28D9]'
                  : sharedGmailState === 'Failed'
                  ? 'text-[#DC2626]'
                  : 'text-[#64748B]'
                : 'text-[#0F172A]'
            }`}
          >
            {companyActive
              ? sharedGmailState
              : gmailTokenActive
              ? 'Connected'
              : gmailMeta?.gmailAddress
              ? 'Reconnect Gmail'
              : 'Not Connected'}
          </p>
          <p className="text-xs text-[#64748B] truncate mt-0.5">
            {companyActive
              ? sharedGmailAddress || 'Not linked yet'
              : gmailMeta?.gmailAddress || 'No Gmail linked yet'}
          </p>
          {companyActive && companyContext ? (
            companyContext.isCompanyAdmin && !sharedTokenActive ? (
              <button
                type="button"
                onClick={companyContext.onConnectSharedGmail}
                className="text-xs text-[#6D28D9] hover:underline mt-0.5 whitespace-nowrap"
              >
                {sharedGmailAddress ? 'Reconnect shared Gmail' : 'Connect shared Gmail'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="text-xs text-[#6D28D9] hover:underline mt-0.5 whitespace-nowrap"
              >
                Manage in Settings
              </button>
            )
          ) : (
            !gmailTokenActive && (
              <button
                type="button"
                onClick={onConnectGmail}
                className="text-xs text-[#6D28D9] hover:underline mt-0.5 whitespace-nowrap"
              >
                {gmailMeta?.gmailAddress ? 'Authorize Gmail sync' : 'Connect Gmail'}
              </button>
            )
          )}
        </div>
        <div className="min-w-0">
          <p className="text-xs text-[#64748B] mb-1">Personal WhatsApp</p>
          <p className="text-sm font-semibold text-[#0F172A]">
            {whatsappState?.status === 'connected'
              ? 'Connected'
              : whatsappState?.status === 'pairing_code_ready'
              ? 'Pairing Code Ready'
              : whatsappState?.status === 'connecting'
              ? 'Connecting...'
              : whatsappState?.hibernated
              ? 'Paused (Saved)'
              : whatsappState?.status === 'error'
              ? 'Connection Error'
              : whatsappState?.status === 'service_unconfigured'
              ? 'Worker Not Set Up'
              : 'Disconnected'}
          </p>
          <p className="text-xs text-[#64748B] truncate mt-0.5">
            Target: {validateRecipientPhone(recipientPhone).formatted}
          </p>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="text-xs text-[#6D28D9] hover:underline mt-0.5 whitespace-nowrap"
          >
            {whatsappState?.status === 'connected'
              ? 'Manage linking & number'
              : whatsappState?.status === 'pairing_code_ready'
              ? 'View pairing code'
              : 'Connect WhatsApp'}
          </button>
        </div>
        <div className="min-w-0">
          <p className="text-xs text-[#64748B] mb-1">AI Classification</p>
          <p className="text-sm font-semibold text-[#0F172A]">
            {health?.aiConfigured ? 'Available' : 'Unavailable'}
          </p>
          <p className="text-xs text-[#64748B] mt-0.5">Gemini analysis</p>
        </div>
        <div className="min-w-0">
          <p className="text-xs text-[#64748B] mb-1">Last Gmail Sync</p>
          <p className="text-sm font-semibold text-[#0F172A] tabular-nums">
            {formatDateTime(
              companyActive ? companyContext?.company.gmailMeta.lastSyncTime : gmailMeta?.lastSyncTime
            )}
          </p>
          <p className="text-xs text-[#64748B] mt-0.5">
            {(companyActive ? companyContext?.company.gmailMeta.historyId : gmailMeta?.historyId)
              ? 'History tracking active'
              : 'Full inbox ready'}
          </p>
        </div>
        <div className="min-w-0">
          <p className="text-xs text-[#64748B] mb-1">Last WhatsApp Alert</p>
          <p className="text-sm font-semibold text-[#0F172A] tabular-nums">
            {formatDateTime(lastSentNotification?.sentAt)}
          </p>
          <p className="text-xs text-[#64748B] mt-0.5">
            {counts.sent > 0 ? `${counts.sent} confirmed sent` : 'No confirmed alerts'}
          </p>
        </div>
      </div>

      {/* Last Gmail Sync Statistics */}
      {lastSyncStats && (
        <div
          className={`rounded-xl border p-4 space-y-3 ${
            lastSyncStats.failedWrites > 0 || lastSyncStats.apiErrors.length > 0 || (lastSyncStats.messagesFetched === 0 && emails.length === 0)
              ? 'bg-[#FEF2F2] border-[#FECACA]'
              : 'bg-white border-[#E4E1EE]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[#0F172A]">
              Last Sync Breakdown ({lastSyncStats.syncMode.replace('_', ' ')})
            </p>
            <p className="text-xs text-[#64748B] tabular-nums">
              Mailbox total: {lastSyncStats.gmailTotalMessages} · {formatDateTime(lastSyncStats.syncedAt)}
            </p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 text-xs">
            <div>
              <p className="text-[#64748B]">Fetched</p>
              <p className="font-semibold text-[#0F172A] tabular-nums">{lastSyncStats.messagesFetched}</p>
            </div>
            <div>
              <p className="text-[#64748B]">Processed</p>
              <p className="font-semibold text-[#0F172A] tabular-nums">{lastSyncStats.messagesProcessed}</p>
            </div>
            <div>
              <p className="text-[#64748B]">Saved</p>
              <p className="font-semibold text-[#15803D] tabular-nums">{lastSyncStats.messagesSaved}</p>
            </div>
            <div>
              <p className="text-[#64748B]">Skipped</p>
              <p className="font-semibold text-[#475569] tabular-nums">{lastSyncStats.messagesSkipped}</p>
            </div>
            <div>
              <p className="text-[#64748B]">Failed Writes</p>
              <p className={`font-semibold tabular-nums ${lastSyncStats.failedWrites > 0 ? 'text-[#DC2626]' : 'text-[#0F172A]'}`}>
                {lastSyncStats.failedWrites}
              </p>
            </div>
            <div>
              <p className="text-[#64748B]">API Errors</p>
              <p className={`font-semibold tabular-nums ${lastSyncStats.apiErrors.length > 0 ? 'text-[#DC2626]' : 'text-[#0F172A]'}`}>
                {lastSyncStats.apiErrors.length}
              </p>
            </div>
          </div>
          {lastSyncStats.apiErrors.length > 0 && (
            <div className="text-xs text-[#991B1B] space-y-1 pt-1 border-t border-[#FECACA]">
              {lastSyncStats.apiErrors.map((errMsg, idx) => (
                <p key={idx} className="break-words">{errMsg}</p>
              ))}
            </div>
          )}
        </div>
      )}

      {/* KPI Stat Cards */}
      {companyActive && companyContext ? (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
          {[
            { label: 'Total Emails', value: companyContext.kpis.totalEmails, tone: 'text-[#0F172A]', icon: Inbox },
            { label: 'Unread Emails', value: companyContext.kpis.unreadEmails, tone: 'text-[#6D28D9]', icon: Mail },
            {
              label: 'Pending Acknowledgements',
              value: companyContext.kpis.pendingAcknowledgements,
              tone: 'text-[#B45309]',
              icon: Clock,
            },
            {
              label: 'Completed Acknowledgements',
              value: companyContext.kpis.acknowledgedEmails,
              tone: 'text-[#15803D]',
              icon: CheckCircle2,
            },
            {
              label: 'Overdue Acknowledgements',
              value: companyContext.kpis.overdueAcknowledgements,
              tone: 'text-[#DC2626]',
              icon: ShieldAlert,
            },
            { label: 'Urgent Emails', value: companyContext.kpis.urgentEmails, tone: 'text-[#DC2626]', icon: AlertTriangle },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.label} className="bg-white border border-[#E4E1EE] rounded-xl p-4 flex flex-col justify-between gap-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-[#64748B] truncate">{item.label}</p>
                  <Icon className="w-4 h-4 text-[#94A3B8] shrink-0" />
                </div>
                <p className={`text-2xl font-bold tabular-nums ${item.tone}`}>{item.value}</p>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
          {kpis.map((item) => (
            <div key={item.label} className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-2">{item.label}</p>
              <p className={`text-2xl font-bold tabular-nums ${item.tone}`}>{item.value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Employee & WhatsApp Delivery Overview (company workspace) */}
      {companyActive && companyContext && companyContext.recipientStats && (
        <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">Employees &amp; Notification Delivery</h2>
              <p className="text-xs text-[#64748B]">
                {companyContext.isCompanyAdmin
                  ? 'Registered employees and live WhatsApp and email alert delivery statistics.'
                  : 'Organization department count and your alert delivery status.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('team')}
              className="text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
            >
              {companyContext.isCompanyAdmin ? 'Manage recipients' : 'Open Team Management'}
            </button>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <div className="border border-[#E4E1EE] rounded-lg p-3.5 bg-[#F8F7FC]/50">
              <p className="text-xs text-[#64748B]">Total Employees</p>
              <p className="text-xl font-bold text-[#0F172A] tabular-nums mt-1">
                {companyContext.recipientStats.totalEmployees}
              </p>
            </div>
            <div className="border border-[#E4E1EE] rounded-lg p-3.5 bg-[#F8F7FC]/50">
              <p className="text-xs text-[#64748B]">Active Recipients</p>
              <p className="text-xl font-bold text-[#15803D] tabular-nums mt-1">
                {companyContext.recipientStats.activeRecipients}
              </p>
            </div>
            <div className="border border-[#E4E1EE] rounded-lg p-3.5 bg-[#F8F7FC]/50">
              <p className="text-xs text-[#64748B]">Inactive Recipients</p>
              <p className="text-xl font-bold text-[#64748B] tabular-nums mt-1">
                {companyContext.recipientStats.inactiveRecipients}
              </p>
            </div>
            <div className="border border-[#E4E1EE] rounded-lg p-3.5 bg-[#F8F7FC]/50">
              <p className="text-xs text-[#64748B]">Total Departments</p>
              <p className="text-xl font-bold text-[#6D28D9] tabular-nums mt-1">
                {companyContext.recipientStats.totalDepartments}
              </p>
            </div>
            <div className="border border-[#E4E1EE] rounded-lg p-3.5 bg-[#F8F7FC]/50">
              <p className="text-xs text-[#64748B]">WhatsApp Delivery</p>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-1.5 text-xs tabular-nums">
                <span className="font-semibold text-[#15803D]">
                  {companyContext.recipientStats.whatsappSent} Sent
                </span>
                <span className="font-semibold text-[#DC2626]">
                  {companyContext.recipientStats.whatsappFailed} Failed
                </span>
                <span className="font-medium text-[#64748B]">
                  {companyContext.recipientStats.whatsappSkipped} Skipped
                </span>
              </div>
            </div>
            <div className="border border-[#E4E1EE] rounded-lg p-3.5 bg-[#F8F7FC]/50">
              <p className="text-xs text-[#64748B]">Email Delivery</p>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-1.5 text-xs tabular-nums">
                <span className="font-semibold text-[#15803D]">
                  {companyContext.recipientStats.emailSent} Sent
                </span>
                <span className="font-semibold text-[#DC2626]">
                  {companyContext.recipientStats.emailFailed} Failed
                </span>
                <span className="font-medium text-[#64748B]">
                  {companyContext.recipientStats.emailSkipped} Skipped
                </span>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Department Breakdown (when active) OR Classification Breakdown + Quick Actions */}
      {companyActive && companyContext ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">Department Alert Volume</h2>
                <p className="text-xs text-[#64748B]">Routed mail grouped by winning department</p>
              </div>
              {companyContext.isCompanyAdmin && (
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
                >
                  Routing rules
                </button>
              )}
            </div>
            {deptChartData.length > 0 && deptChartData.some((d) => d.total > 0) ? (
              <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={deptChartData} margin={{ top: 8, right: 8, left: -20, bottom: 4 }}>
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        border: '1px solid #E4E1EE',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="total" name="Alerts" radius={[6, 6, 0, 0]} maxBarSize={44}>
                      {deptChartData.map((entry, idx) => (
                        <Cell key={entry.departmentId} fill={DEPT_COLORS[idx % DEPT_COLORS.length]} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-[220px] flex flex-col items-center justify-center text-center border border-dashed border-[#DDD6FE] rounded-xl bg-[#F8F7FC]/60 p-6">
                <Building2 className="w-7 h-7 text-[#6D28D9] mb-2" />
                <p className="text-sm font-medium text-[#0F172A] mb-1">No routed mail yet</p>
                <p className="text-xs text-[#64748B] max-w-xs">
                  Sync the shared company Gmail account to populate department counts.
                </p>
              </div>
            )}
          </div>

          <div className="lg:col-span-4 bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#0F172A]">Department Counts</h2>
              <button
                type="button"
                onClick={() => companyContext.onOpenMailAlerts({ ackStatus: 'PENDING' })}
                className="text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
              >
                View pending
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[#64748B] border-b border-[#E4E1EE]">
                    <th className="py-2 font-medium">Department</th>
                    <th className="py-2 font-medium text-right">Total</th>
                    <th className="py-2 font-medium text-right">Pending</th>
                    <th className="py-2 font-medium text-right">Ack</th>
                    <th className="py-2 font-medium text-right">Overdue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {companyContext.kpis.departmentCounts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-[#64748B]">
                        No departments configured yet.
                      </td>
                    </tr>
                  ) : (
                    companyContext.kpis.departmentCounts.map((dept) => (
                      <tr
                        key={dept.departmentId}
                        className="hover:bg-[#F8F7FC] cursor-pointer transition-colors"
                        onClick={() => companyContext.onOpenMailAlerts({ departmentId: dept.departmentId })}
                      >
                        <td className="py-2.5 font-medium text-[#0F172A] truncate max-w-[120px]">
                          {dept.departmentName}
                        </td>
                        <td className="py-2.5 text-right tabular-nums text-[#334155]">{dept.total}</td>
                        <td className="py-2.5 text-right tabular-nums text-[#B45309] font-medium">{dept.pending}</td>
                        <td className="py-2.5 text-right tabular-nums text-[#15803D] font-medium">{dept.acknowledged}</td>
                        <td className="py-2.5 text-right tabular-nums text-[#DC2626] font-medium">{dept.overdue}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-3 bg-white border border-[#E4E1EE] rounded-xl p-5 flex flex-col justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A] mb-1">Quick Actions</h2>
              <p className="text-xs text-[#64748B] mb-4">Jump to an internal module</p>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => companyContext.onOpenMailAlerts({ ackStatus: 'MY_PENDING' })}
                  className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-xs font-medium text-[#0F172A]"
                >
                  <span className="inline-flex items-center gap-2">
                    <Inbox className="w-4 h-4 text-[#6D28D9]" />
                    Mail Alerts
                  </span>
                  <span className="text-[#64748B] tabular-nums">{companyContext.kpis.totalEmails}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('team')}
                  className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-xs font-medium text-[#0F172A]"
                >
                  <span className="inline-flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#6D28D9]" />
                    Team Management
                  </span>
                  <span className="text-[#64748B] tabular-nums">{companyContext.memberCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('notifications')}
                  className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-xs font-medium text-[#0F172A]"
                >
                  <span className="inline-flex items-center gap-2">
                    <Bell className="w-4 h-4 text-[#6D28D9]" />
                    Notifications
                  </span>
                  <span className="text-[#64748B] tabular-nums">{notifications.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-xs font-medium text-[#0F172A]"
                >
                  <span className="inline-flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-[#6D28D9]" />
                    Settings &amp; Routing
                  </span>
                  <Settings className="w-3.5 h-3.5 text-[#94A3B8]" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 bg-white border border-[#E4E1EE] rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">Classification Breakdown</h2>
                <p className="text-xs text-[#64748B]">Real distribution across your synced emails</p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('analytics')}
                className="text-xs font-medium text-[#6D28D9] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
              >
                Full analytics
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
            {emails.length === 0 ? (
              <div className="h-[220px] flex flex-col items-center justify-center text-center border border-dashed border-[#DDD6FE] rounded-xl bg-[#F8F7FC]/60 p-6">
                <Mail className="w-8 h-8 text-[#6D28D9] mb-2" />
                <p className="text-sm font-medium text-[#0F172A] mb-1">No emails synced yet</p>
                <p className="text-xs text-[#64748B] max-w-xs mb-3">
                  {gmailTokenActive
                    ? 'Click Sync Now to fetch messages from your Gmail inbox and run Gemini AI classification.'
                    : 'Connect your Gmail account with read-only OAuth to fetch and classify your emails.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {!gmailTokenActive && (
                    <button
                      type="button"
                      onClick={onConnectGmail}
                      className="px-3.5 py-1.5 rounded-lg border border-[#6D28D9] text-[#6D28D9] text-xs font-medium hover:bg-[#F5F3FF] transition-colors"
                    >
                      Connect Gmail
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onSyncNow}
                    disabled={syncing}
                    className="px-3.5 py-1.5 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors"
                  >
                    {gmailTokenActive ? 'Sync Gmail Inbox' : 'Connect & Sync Gmail'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                    <XAxis dataKey="category" tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      cursor={{ fill: '#F3F0FA' }}
                      contentStyle={{
                        background: '#FFFFFF',
                        border: '1px solid #E4E1EE',
                        borderRadius: '10px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="count" radius={[6, 6, 0, 0]}>
                      {chartData.map((entry) => (
                        <Cell key={entry.key} fill={CHART_COLORS[entry.key]} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Quick Links & Status Card */}
          <div className="lg:col-span-4 bg-white border border-[#E4E1EE] rounded-xl p-5 flex flex-col justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A] mb-1">Quick Actions</h2>
              <p className="text-xs text-[#64748B] mb-4">Jump directly to a workspace module</p>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => onNavigate('inbox')}
                  className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-sm text-[#0F172A]"
                >
                  <span className="inline-flex items-center gap-2.5 font-medium">
                    <Inbox className="w-4 h-4 text-[#6D28D9]" />
                    Mail Alerts
                  </span>
                  <span className="text-xs text-[#64748B] tabular-nums">{counts.total}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('team')}
                  className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-sm text-[#0F172A]"
                >
                  <span className="inline-flex items-center gap-2.5 font-medium">
                    <Users className="w-4 h-4 text-[#6D28D9]" />
                    Team Management
                  </span>
                  <ArrowUpRight className="w-4 h-4 text-[#94A3B8]" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('notifications')}
                  className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-sm text-[#0F172A]"
                >
                  <span className="inline-flex items-center gap-2.5 font-medium">
                    <Bell className="w-4 h-4 text-[#6D28D9]" />
                    Notifications
                  </span>
                  <span className="text-xs text-[#64748B] tabular-nums">{notifications.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-sm text-[#0F172A]"
                >
                  <span className="inline-flex items-center gap-2.5 font-medium">
                    <Smartphone className="w-4 h-4 text-[#6D28D9]" />
                    WhatsApp Pairing &amp; Settings
                  </span>
                  <Settings className="w-4 h-4 text-[#94A3B8]" />
                </button>
              </div>
            </div>

            {whatsappState?.status !== 'connected' && (
              <div className="p-3.5 rounded-xl bg-[#F5F3FF] border border-[#DDD6FE] text-xs text-[#4C1D95] leading-relaxed">
                WhatsApp Web is not currently linked. Open Settings to connect using a Phone Number Pairing Code or check your deployed worker status.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Recent Important/Critical + Spam Highlights */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-[#E4E1EE] rounded-xl p-5">
          {companyActive && companyContext ? (
            <>
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A]">Recent Email Alerts</h2>
                  <p className="text-xs text-[#64748B]">Click an alert to view details or explicitly acknowledge receipt</p>
                </div>
                <button
                  type="button"
                  onClick={() => companyContext.onOpenMailAlerts({ ackStatus: 'ALL' })}
                  className="text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
                >
                  All alerts
                </button>
              </div>
              {companyRecentAlerts.length === 0 ? (
                <p className="text-sm text-[#64748B] py-6 text-center">
                  No email alerts routed to your account yet.
                </p>
              ) : (
                <div className="divide-y divide-[#E4E1EE]">
                  {companyRecentAlerts.map((alert) => {
                    const isRead = alert.readByUserIds.includes(companyContext.currentUserId);
                    const userAcked = alert.acknowledgedUserIds.includes(companyContext.currentUserId);
                    return (
                      <button
                        key={alert.alertId}
                        type="button"
                        onClick={() => companyContext.onOpenAlert(alert)}
                        className="w-full text-left py-3 first:pt-0 last:pb-0 hover:bg-[#F8F7FC] -mx-2 px-2 rounded-lg transition-colors"
                      >
                        <div className="flex items-center justify-between gap-3 mb-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${priorityBadgeTone(alert.priority)}`}>
                              {alert.priority}
                            </span>
                            <span className="text-[11px] font-medium text-[#5B21B6] shrink-0">
                              {alert.departmentName || 'Unassigned'}
                            </span>
                            {!isRead && (
                              <span className="text-[10px] font-semibold text-[#0F172A] shrink-0">• Unread</span>
                            )}
                          </div>
                          <span
                            className={`text-[11px] font-medium shrink-0 tabular-nums ${
                              userAcked || (alert.pendingCount === 0 && alert.acknowledgedCount > 0)
                                ? 'text-[#15803D]'
                                : 'text-[#B45309]'
                            }`}
                          >
                            {userAcked ? 'Acked by you' : `${alert.acknowledgedCount}/${alert.assignedUserIds.length} ack`}
                          </span>
                        </div>
                        <p className={`text-sm truncate ${isRead ? 'font-medium text-[#334155]' : 'font-semibold text-[#0F172A]'}`}>
                          {alert.subject || '(No subject)'}
                        </p>
                        <p className="text-xs text-[#64748B] truncate mt-0.5">
                          {alert.sender || alert.senderEmail} · {formatDateTime(alert.receivedAt)}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-base font-semibold text-[#0F172A]">Important &amp; Critical Emails</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('important')}
                  className="text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
                >
                  View all
                </button>
              </div>
              {recentHighPriority.length === 0 ? (
                <p className="text-sm text-[#64748B] py-6 text-center">
                  No critical or important emails detected yet.
                </p>
              ) : (
                <div className="divide-y divide-[#E4E1EE]">
                  {recentHighPriority.map((email) => (
                    <button
                      key={email.emailId}
                      type="button"
                      onClick={() => onSelectEmail(email)}
                      className="w-full text-left py-3 first:pt-0 last:pb-0 hover:bg-[#F8F7FC] -mx-2 px-2 rounded-lg transition-colors"
                    >
                      <div className="flex items-center justify-between gap-3 mb-1">
                        <span className="text-sm font-semibold text-[#0F172A] truncate">
                          {email.subject}
                        </span>
                        <span
                          className={`text-xs font-semibold shrink-0 tabular-nums ${
                            email.classification === 'CRITICAL' ? 'text-[#DC2626]' : 'text-[#6D28D9]'
                          }`}
                        >
                          {email.classification} · {email.importanceScore}
                        </span>
                      </div>
                      <p className="text-xs text-[#475569] line-clamp-1 mb-1">
                        {email.aiSummary || email.bodyPreview}
                      </p>
                      <p className="text-xs text-[#64748B] truncate">
                        {email.sender} · {formatDateTime(email.receivedAt)}
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <div className="lg:col-span-5 bg-white border border-[#E4E1EE] rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-[#0F172A]">Spam Detection</h2>
            <button
              type="button"
              onClick={() => onNavigate('spam')}
              className="text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
            >
              Inspect spam
            </button>
          </div>
          {recentSpam.length === 0 ? (
            <div className="py-6 text-center">
              <ShieldAlert className="w-7 h-7 text-[#94A3B8] mx-auto mb-2" />
              <p className="text-sm text-[#64748B]">No suspicious or spam emails detected.</p>
            </div>
          ) : (
            <div className="divide-y divide-[#E4E1EE]">
              {recentSpam.map((email) => (
                <button
                  key={email.emailId}
                  type="button"
                  onClick={() => onSelectEmail(email)}
                  className="w-full text-left py-3 first:pt-0 last:pb-0 hover:bg-[#F8F7FC] -mx-2 px-2 rounded-lg transition-colors"
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-sm font-medium text-[#0F172A] truncate flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                      {email.subject}
                    </span>
                    <span className="text-xs font-medium text-[#B45309] tabular-nums shrink-0">
                      Risk {email.spamScore}
                    </span>
                  </div>
                  <p className="text-xs text-[#64748B] truncate">
                    {email.senderEmail} · {email.spamSignals[0] || 'Flagged as spam'}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {/* Individual Employee Personal Gmail Monitoring (visible to every employee) */}
      {employeeGmailContext && (
        <EmployeeGmailPanel
          backendStatus={employeeGmailContext.backendStatus}
          gmailMeta={gmailMeta}
          gmailTokenActive={gmailTokenActive}
          syncing={syncing}
          connecting={employeeGmailContext.connecting}
          disconnecting={employeeGmailContext.disconnecting}
          personalWhatsAppPhone={employeeGmailContext.personalWhatsAppPhone}
          personalWhatsAppSource={employeeGmailContext.personalWhatsAppSource}
          notifications={notifications}
          emails={emails}
          onConnectGmail={onConnectGmail}
          onSyncNow={onSyncNow}
          onDisconnectGmail={employeeGmailContext.onDisconnectGmail}
          onSelectEmail={onSelectEmail}
        />
      )}

      {/* Admin Status-Only Employee Gmail Monitoring Overview (no private email contents) */}
      {employeeGmailContext?.adminStats && (
        <AdminEmployeeGmailPanel
          stats={employeeGmailContext.adminStats}
          loadingStatuses={Boolean(employeeGmailContext.loadingAdminStatuses)}
          onRefreshStatuses={employeeGmailContext.onRefreshAdminStatuses || (() => {})}
        />
      )}
    </div>
  );
}
