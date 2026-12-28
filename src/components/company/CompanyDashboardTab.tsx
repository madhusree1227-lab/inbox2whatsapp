import {
  Mail,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Inbox,
  Building2,
  Link2,
  Unlink,
  ArrowUpRight,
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
  BackendCompanyGmailStatus,
  CompanyDashboardKPIs,
  CompanyMailAlert,
  CompanyWorkspace,
} from '../../types/company';

interface CompanyDashboardTabProps {
  company: CompanyWorkspace;
  kpis: CompanyDashboardKPIs;
  alerts: CompanyMailAlert[];
  isCompanyAdmin: boolean;
  gmailBackendStatus: BackendCompanyGmailStatus | null;
  connectingGmail: boolean;
  syncingGmail: boolean;
  currentUserId: string;
  onConnectGmail: () => void;
  onDisconnectGmail: () => void;
  onSyncGmail: () => void;
  onOpenAlert: (alert: CompanyMailAlert) => void;
  onOpenAlertsTab: (filter?: { departmentId?: string; ackStatus?: 'ALL' | 'PENDING' | 'MY_PENDING' }) => void;
  onOpenRoutingTab: () => void;
}

const DEPT_COLORS = ['#6D28D9', '#0EA5E9', '#15803D', '#D97706', '#DC2626', '#475569'];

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

function priorityTone(priority: CompanyMailAlert['priority']): string {
  if (priority === 'CRITICAL') return 'text-[#DC2626] bg-[#FEF2F2]';
  if (priority === 'IMPORTANT') return 'text-[#5B21B6] bg-[#EDE9FE]';
  if (priority === 'SPAM') return 'text-[#B45309] bg-[#FEF3C7]';
  return 'text-[#475569] bg-[#F1F5F9]';
}

export function CompanyDashboardTab({
  company,
  kpis,
  alerts,
  isCompanyAdmin,
  gmailBackendStatus,
  connectingGmail,
  syncingGmail,
  currentUserId,
  onConnectGmail,
  onDisconnectGmail,
  onSyncGmail,
  onOpenAlert,
  onOpenAlertsTab,
  onOpenRoutingTab,
}: CompanyDashboardTabProps) {
  const tokenActive = Boolean(gmailBackendStatus?.tokenActive);
  const gmailAddress = company.gmailMeta.gmailAddress || gmailBackendStatus?.gmailAddress || '';
  const recentAlerts = alerts.filter((a) => !a.isSpam && a.priority !== 'SPAM').slice(0, 8);

  const kpiCards = [
    { label: 'Total Alerts', value: kpis.totalEmails, tone: 'text-[#0F172A]', icon: Inbox },
    { label: 'Unread', value: kpis.unreadEmails, tone: 'text-[#5B21B6]', icon: Mail },
    { label: 'Pending Ack', value: kpis.pendingAcknowledgements, tone: 'text-[#B45309]', icon: Clock },
    { label: 'Acknowledged', value: kpis.acknowledgedEmails, tone: 'text-[#15803D]', icon: CheckCircle2 },
    { label: 'Urgent', value: kpis.urgentEmails, tone: 'text-[#DC2626]', icon: AlertTriangle },
  ];

  const chartData = kpis.departmentCounts.slice(0, 8).map((d) => ({
    name: d.departmentName.length > 14 ? `${d.departmentName.slice(0, 12)}…` : d.departmentName,
    fullName: d.departmentName,
    departmentId: d.departmentId,
    total: d.total,
    pending: d.pending,
    urgent: d.urgent,
  }));

  return (
    <div className="space-y-6">
      {/* Shared Company Gmail Status Bar */}
      <div className="bg-white border border-[#E4E1EE] rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center shrink-0">
            <Mail className="w-5 h-5" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-[#0F172A]">Shared Company Gmail</h2>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                  tokenActive
                    ? 'bg-[#DCFCE7] text-[#166534]'
                    : gmailAddress
                      ? 'bg-[#FEF3C7] text-[#92400E]'
                      : 'bg-[#F1F5F9] text-[#475569]'
                }`}
              >
                {tokenActive ? 'Connected & Active' : gmailAddress ? 'Reconnect Required' : 'Not Connected'}
              </span>
            </div>
            <p className="text-xs text-[#64748B] truncate">
              {gmailAddress
                ? `${gmailAddress} · Last synced: ${formatDateTime(company.gmailMeta.lastSyncTime)}`
                : isCompanyAdmin
                  ? 'Connect one shared company Gmail account to route incoming alerts by department.'
                  : 'Waiting for a Company Admin to connect the shared company Gmail account.'}
            </p>
            {gmailBackendStatus?.expiresAt && tokenActive && (
              <p className="text-[11px] text-[#64748B]">
                Session token encrypted in backend vault until {formatDateTime(gmailBackendStatus.expiresAt)}.
              </p>
            )}
            {company.gmailMeta.lastError && (
              <p className="text-[11px] text-[#B91C1C]">{company.gmailMeta.lastError}</p>
            )}
          </div>
        </div>

        {isCompanyAdmin && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {tokenActive ? (
              <>
                <button
                  type="button"
                  onClick={onSyncGmail}
                  disabled={syncingGmail}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingGmail ? 'animate-spin' : ''}`} />
                  {syncingGmail ? 'Syncing…' : 'Sync Company Mail'}
                </button>
                <button
                  type="button"
                  onClick={onDisconnectGmail}
                  disabled={syncingGmail || connectingGmail}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#475569] hover:bg-[#FEF2F2] hover:text-[#B91C1C] hover:border-[#FECACA] whitespace-nowrap transition-colors"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  Disconnect
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onConnectGmail}
                disabled={connectingGmail}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap transition-colors"
              >
                <Link2 className="w-3.5 h-3.5" />
                {connectingGmail
                  ? 'Connecting…'
                  : gmailAddress
                    ? 'Reconnect Shared Gmail'
                    : 'Connect Shared Gmail'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-4">
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="bg-white border border-[#E4E1EE] rounded-xl p-4 flex flex-col justify-between gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#64748B] truncate">{card.label}</span>
                <Icon className="w-4 h-4 text-[#94A3B8] shrink-0" />
              </div>
              <span className={`text-2xl font-bold tabular-nums tracking-tight ${card.tone}`}>
                {card.value}
              </span>
            </div>
          );
        })}
      </div>

      {/* Department Breakdown Chart + Table */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        <div className="lg:col-span-3 bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A]">Department Alert Volume</h3>
              <p className="text-xs text-[#64748B]">Routed incoming emails grouped by winning department.</p>
            </div>
            {isCompanyAdmin && (
              <button
                type="button"
                onClick={onOpenRoutingTab}
                className="text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
              >
                Manage routing
              </button>
            )}
          </div>

          {chartData.length > 0 && chartData.some((d) => d.total > 0) ? (
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 8, right: 8, left: -20, bottom: 4 }}>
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
                    {chartData.map((entry, idx) => (
                      <Cell key={entry.departmentId} fill={DEPT_COLORS[idx % DEPT_COLORS.length]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-44 flex flex-col items-center justify-center text-center border border-dashed border-[#E4E1EE] rounded-lg bg-[#F8F7FC]">
              <Building2 className="w-6 h-6 text-[#94A3B8] mb-2" />
              <p className="text-xs font-medium text-[#475569]">No routed company emails yet</p>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Sync the shared company Gmail account to populate department counts.
              </p>
            </div>
          )}
        </div>

        <div className="lg:col-span-2 bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0F172A]">Department Summary</h3>
            <button
              type="button"
              onClick={() => onOpenAlertsTab({ ackStatus: 'PENDING' })}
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
                  <th className="py-2 font-medium text-right">Urgent</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {kpis.departmentCounts.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-[#64748B]">
                      No departments configured yet.
                    </td>
                  </tr>
                ) : (
                  kpis.departmentCounts.map((dept) => (
                    <tr
                      key={dept.departmentId}
                      className="hover:bg-[#F8F7FC] cursor-pointer transition-colors"
                      onClick={() => onOpenAlertsTab({ departmentId: dept.departmentId })}
                    >
                      <td className="py-2.5 font-medium text-[#0F172A] truncate max-w-[140px]">
                        {dept.departmentName}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-[#334155]">{dept.total}</td>
                      <td className="py-2.5 text-right tabular-nums text-[#B45309] font-medium">
                        {dept.pending}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-[#DC2626] font-medium">
                        {dept.urgent}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Recent Mail Alerts */}
      <div className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">Recent Company Mail Alerts</h3>
            <p className="text-xs text-[#64748B]">Click an alert to inspect details or explicitly acknowledge receipt.</p>
          </div>
          <button
            type="button"
            onClick={() => onOpenAlertsTab({ ackStatus: 'ALL' })}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
          >
            All alerts
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {recentAlerts.length === 0 ? (
          <div className="py-10 text-center border border-dashed border-[#E4E1EE] rounded-lg bg-[#F8F7FC]">
            <p className="text-xs font-medium text-[#475569]">No company alerts available for your account yet.</p>
          </div>
        ) : (
          <div className="divide-y divide-[#F1F5F9]">
            {recentAlerts.map((alert) => {
              const isRead = alert.readByUserIds.includes(currentUserId);
              const userAcked = alert.acknowledgedUserIds.includes(currentUserId);
              return (
                <button
                  key={alert.alertId}
                  type="button"
                  onClick={() => onOpenAlert(alert)}
                  className="w-full py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left hover:bg-[#F8F7FC] px-2 -mx-2 rounded-lg transition-colors"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${priorityTone(alert.priority)}`}>
                        {alert.priority}
                      </span>
                      <span className="text-[11px] font-medium text-[#5B21B6]">
                        {alert.departmentName || 'Unassigned'}
                      </span>
                      {!isRead && (
                        <span className="text-[10px] font-semibold text-[#0F172A]">• Unread</span>
                      )}
                    </div>
                    <p className={`text-sm truncate ${isRead ? 'font-medium text-[#334155]' : 'font-semibold text-[#0F172A]'}`}>
                      {alert.subject || '(No subject)'}
                    </p>
                    <p className="text-xs text-[#64748B] truncate">
                      {alert.sender || alert.senderEmail} · {alert.aiSummary || alert.bodyPreview || 'No preview'}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 text-xs">
                    <span
                      className={`font-medium whitespace-nowrap ${
                        userAcked
                          ? 'text-[#15803D]'
                          : alert.pendingCount === 0 && alert.acknowledgedCount > 0
                            ? 'text-[#15803D]'
                            : 'text-[#B45309]'
                      }`}
                    >
                      {userAcked
                        ? 'Acknowledged by you'
                        : `${alert.acknowledgedCount}/${alert.assignedUserIds.length} ack`}
                    </span>
                    <span className="text-[11px] text-[#64748B] tabular-nums whitespace-nowrap">
                      {formatDateTime(alert.receivedAt)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
