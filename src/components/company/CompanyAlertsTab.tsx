import { useEffect, useMemo, useState } from 'react';
import {
  Search,
  CheckCircle2,
  Clock,
  MailOpen,
  MessageSquare,
  Mail,
  RefreshCw,
  AlertCircle,
  Eye,
} from 'lucide-react';
import type { EmailClassification } from '../../types/app';
import type {
  CompanyAcknowledgementReports,
  CompanyAlertAcknowledgement,
  CompanyDepartment,
  CompanyEmailFilterState,
  CompanyMailAlert,
  CompanyMember,
  CompanyNotificationLog,
} from '../../types/company';
import {
  canUserAcknowledgeAlert,
  canUserViewAckDetails,
  computeAcknowledgementSummary,
  filterCompanyAlerts,
  getEmployeeAckStatus,
  isAlertOverdue,
} from '../../utils/companyRouting';
import { subscribeAlertAcknowledgements } from '../../lib/companyStore';

interface CompanyAlertsTabProps {
  companyId: string;
  alerts: CompanyMailAlert[];
  departments: CompanyDepartment[];
  members: CompanyMember[];
  notificationLogs: CompanyNotificationLog[];
  currentMember: CompanyMember;
  ackReports?: CompanyAcknowledgementReports;
  initialFilter?: Partial<CompanyEmailFilterState>;
  initialSelectedAlertId?: string | null;
  onMarkRead: (alert: CompanyMailAlert) => Promise<void>;
  onAcknowledge: (alert: CompanyMailAlert, note: string) => Promise<void>;
  onRerouteAlert?: (alert: CompanyMailAlert, targetDeptId: string) => Promise<void>;
  onRetryNotifications: (alert: CompanyMailAlert) => Promise<void>;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function priorityStyle(priority: EmailClassification): string {
  if (priority === 'CRITICAL') return 'bg-[#FEF2F2] text-[#DC2626]';
  if (priority === 'IMPORTANT') return 'bg-[#EDE9FE] text-[#5B21B6]';
  if (priority === 'SPAM') return 'bg-[#FEF3C7] text-[#B45309]';
  return 'bg-[#F1F5F9] text-[#475569]';
}

export function CompanyAlertsTab({
  companyId,
  alerts,
  departments,
  members,
  notificationLogs,
  currentMember,
  ackReports,
  initialFilter,
  initialSelectedAlertId,
  onMarkRead,
  onAcknowledge,
  onRerouteAlert,
  onRetryNotifications,
}: CompanyAlertsTabProps) {
  const [filters, setFilters] = useState<CompanyEmailFilterState>({
    departmentId: initialFilter?.departmentId || 'ALL',
    priority: initialFilter?.priority || 'ALL',
    ackStatus: initialFilter?.ackStatus || 'ALL',
    dateRange: initialFilter?.dateRange || 'ALL',
    searchQuery: initialFilter?.searchQuery || '',
  });
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedAlertId || null);
  const [ackNote, setAckNote] = useState('');
  const [acking, setAcking] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [ackRecords, setAckRecords] = useState<CompanyAlertAcknowledgement[]>([]);
  const [ackError, setAckError] = useState<string | null>(null);
  const [showReports, setShowReports] = useState(false);

  useEffect(() => {
    if (initialSelectedAlertId) {
      setSelectedId(initialSelectedAlertId);
    }
  }, [initialSelectedAlertId]);

  useEffect(() => {
    if (initialFilter && (initialFilter.departmentId || initialFilter.ackStatus)) {
      setFilters((prev) => ({
        ...prev,
        ...(initialFilter.departmentId ? { departmentId: initialFilter.departmentId } : {}),
        ...(initialFilter.ackStatus ? { ackStatus: initialFilter.ackStatus } : {}),
      }));
    }
  }, [initialFilter]);

  const membersByUid = useMemo(() => new Map(members.map((m) => [m.userId, m])), [members]);
  const isCompanyAdmin = currentMember.role === 'company_admin';
  const canViewReports = isCompanyAdmin || currentMember.role === 'team_leader';

  // Scope reports so team leaders only view departments they belong to or lead
  const scopedReports = useMemo(() => {
    if (!ackReports) return null;
    if (isCompanyAdmin) return ackReports;
    const allowedDepts = new Set(currentMember.departmentIds);
    departments.forEach((d) => {
      if (d.leaderUserIds.includes(currentMember.userId)) allowedDepts.add(d.deptId);
    });
    return {
      byDepartment: ackReports.byDepartment.filter((r) => allowedDepts.has(r.departmentId)),
      byEmployee: ackReports.byEmployee.filter((e) => e.departmentIds.some((id) => allowedDepts.has(id))),
    };
  }, [ackReports, currentMember.departmentIds, currentMember.userId, departments, isCompanyAdmin]);

  const filtered = useMemo(
    () => filterCompanyAlerts(alerts, filters, currentMember.userId),
    [alerts, filters, currentMember.userId]
  );

  const selectedAlert = useMemo(() => {
    if (selectedId) {
      const match = alerts.find((a) => a.alertId === selectedId);
      if (match) return match;
    }
    return filtered[0] || null;
  }, [alerts, filtered, selectedId]);

  const canViewAckDetails = selectedAlert
    ? canUserViewAckDetails(selectedAlert, currentMember, departments)
    : false;

  // Mark alert read when opened (strictly separate from acknowledgement!)
  useEffect(() => {
    if (!selectedAlert) return;
    if (!selectedAlert.readByUserIds.includes(currentMember.userId)) {
      void onMarkRead(selectedAlert);
    }
  }, [selectedAlert?.alertId, currentMember.userId]);

  // Subscribe to explicit acknowledgement records ONLY for Company Admins & authorized Team Leaders
  useEffect(() => {
    setAckRecords([]);
    setAckError(null);
    if (!selectedAlert || !canViewAckDetails) return;
    const unsub = subscribeAlertAcknowledgements(
      companyId,
      selectedAlert.alertId,
      (rows) => setAckRecords(rows),
      (err) => setAckError(err instanceof Error ? err.message : 'Unable to load acknowledgement list.')
    );
    return () => unsub();
  }, [companyId, selectedAlert?.alertId, canViewAckDetails]);

  const ackSummary = useMemo(() => {
    if (!selectedAlert) return null;
    return computeAcknowledgementSummary(selectedAlert.assignedUserIds, ackRecords, membersByUid);
  }, [selectedAlert, ackRecords, membersByUid]);

  const alertLogs = useMemo(() => {
    if (!selectedAlert) return [];
    return notificationLogs.filter((l) => l.alertId === selectedAlert.alertId);
  }, [notificationLogs, selectedAlert]);

  const canAck = selectedAlert ? canUserAcknowledgeAlert(selectedAlert, currentMember) : false;
  const userAlreadyAcked = selectedAlert
    ? selectedAlert.acknowledgedUserIds.includes(currentMember.userId)
    : false;

  const handleAcknowledgeClick = async () => {
    if (!selectedAlert || acking || userAlreadyAcked) return;
    setAcking(true);
    try {
      await onAcknowledge(selectedAlert, ackNote);
      setAckNote('');
    } finally {
      setAcking(false);
    }
  };

  const handleRetryClick = async () => {
    if (!selectedAlert || retrying) return;
    setRetrying(true);
    try {
      await onRetryNotifications(selectedAlert);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter Bar */}
      <div className="bg-white border border-[#E4E1EE] rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="relative lg:col-span-1">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={filters.searchQuery}
            onChange={(e) => setFilters((p) => ({ ...p, searchQuery: e.target.value }))}
            placeholder="Search subject, sender…"
            className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
          />
        </div>

        <select
          value={filters.departmentId}
          onChange={(e) => setFilters((p) => ({ ...p, departmentId: e.target.value }))}
          aria-label="Filter by department"
          className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs bg-white focus:outline-none focus:border-[#6D28D9]"
        >
          <option value="ALL">All Departments</option>
          {departments.map((d) => (
            <option key={d.deptId} value={d.deptId}>
              {d.name}
            </option>
          ))}
          <option value="unassigned">Unassigned</option>
        </select>

        <select
          value={filters.priority}
          onChange={(e) =>
            setFilters((p) => ({ ...p, priority: e.target.value as CompanyEmailFilterState['priority'] }))
          }
          aria-label="Filter by priority"
          className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs bg-white focus:outline-none focus:border-[#6D28D9]"
        >
          <option value="ALL">All Priorities</option>
          <option value="CRITICAL">Critical</option>
          <option value="IMPORTANT">Important</option>
          <option value="NORMAL">Normal</option>
          <option value="PROMOTIONS">Promotions</option>
        </select>

        <select
          value={filters.ackStatus}
          onChange={(e) =>
            setFilters((p) => ({ ...p, ackStatus: e.target.value as CompanyEmailFilterState['ackStatus'] }))
          }
          aria-label="Filter by acknowledgement status"
          className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs bg-white focus:outline-none focus:border-[#6D28D9]"
        >
          <option value="ALL">All Ack Statuses</option>
          <option value="MY_PENDING">My Pending Acks</option>
          <option value="PENDING">Any Pending</option>
          <option value="OVERDUE">Overdue</option>
          <option value="PARTIAL">Partially Acknowledged</option>
          <option value="ACKNOWLEDGED">Fully Acknowledged</option>
        </select>

        <select
          value={filters.dateRange}
          onChange={(e) =>
            setFilters((p) => ({ ...p, dateRange: e.target.value as CompanyEmailFilterState['dateRange'] }))
          }
          aria-label="Filter by date range"
          className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs bg-white focus:outline-none focus:border-[#6D28D9]"
        >
          <option value="ALL">All Time</option>
          <option value="TODAY">Last 24 Hours</option>
          <option value="7D">Last 7 Days</option>
          <option value="30D">Last 30 Days</option>
        </select>
      </div>

      {/* Split Alert List & Detail Pane */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 bg-white border border-[#E4E1EE] rounded-xl overflow-hidden flex flex-col max-h-[680px]">
          <div className="px-4 py-3 border-b border-[#E4E1EE] flex items-center justify-between text-xs text-[#64748B]">
            <span className="font-semibold text-[#0F172A]">Mail Alerts ({filtered.length})</span>
            <span>Read ≠ Acknowledged</span>
          </div>

          <div className="overflow-y-auto divide-y divide-[#F1F5F9]">
            {filtered.length === 0 ? (
              <div className="p-10 text-center space-y-1">
                <MailOpen className="w-6 h-6 text-[#94A3B8] mx-auto" />
                <p className="text-xs font-medium text-[#475569]">No alerts match your filters.</p>
              </div>
            ) : (
              filtered.map((alert) => {
                const isSelected = selectedAlert?.alertId === alert.alertId;
                const isRead = alert.readByUserIds.includes(currentMember.userId);
                const myAck = alert.acknowledgedUserIds.includes(currentMember.userId);
                return (
                  <button
                    key={alert.alertId}
                    type="button"
                    onClick={() => setSelectedId(alert.alertId)}
                    className={`w-full p-3.5 text-left transition-colors space-y-1 ${
                      isSelected ? 'bg-[#F5F3FF]' : 'hover:bg-[#F8F7FC]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${priorityStyle(alert.priority)}`}>
                          {alert.priority}
                        </span>
                        <span className="text-[11px] font-medium text-[#5B21B6] truncate">
                          {alert.departmentName || 'Unassigned'}
                        </span>
                      </div>
                      <span className="text-[10px] text-[#64748B] tabular-nums shrink-0">
                        {formatDateTime(alert.receivedAt)}
                      </span>
                    </div>

                    <p className={`text-xs truncate ${isRead ? 'text-[#334155] font-medium' : 'text-[#0F172A] font-bold'}`}>
                      {alert.subject || '(No subject)'}
                    </p>
                    <p className="text-[11px] text-[#64748B] truncate">{alert.sender || alert.senderEmail}</p>

                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
                      {(() => {
                        const myStatus = alert.assignedUserIds.includes(currentMember.userId)
                          ? getEmployeeAckStatus(alert, currentMember.userId)
                          : null;
                        const overdue = isAlertOverdue(alert);
                        if (myStatus === 'acknowledged') {
                          return <span className="font-medium text-[#15803D]">✓ Acknowledged</span>;
                        }
                        if (myStatus === 'overdue') {
                          return <span className="font-semibold text-[#DC2626]">Overdue: Pending your ack</span>;
                        }
                        if (myStatus === 'pending') {
                          return <span className="font-medium text-[#B45309]">Pending your ack</span>;
                        }
                        if (overdue) {
                          return <span className="font-semibold text-[#DC2626]">Overdue ({alert.pendingCount} pending)</span>;
                        }
                        return (
                          <span className="font-medium text-[#475569]">
                            {alert.pendingCount === 0 && alert.acknowledgedCount > 0
                              ? 'Acknowledged'
                              : `${alert.acknowledgedCount}/${alert.assignedUserIds.length} ack`}
                          </span>
                        );
                      })()}
                      <span className="text-[#64748B] tabular-nums">
                        {alert.acknowledgedCount}/{alert.assignedUserIds.length}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Detail Pane */}
        <div className="lg:col-span-7 bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-5">
          {!selectedAlert ? (
            <div className="h-64 flex flex-col items-center justify-center text-center text-[#64748B]">
              <MailOpen className="w-7 h-7 text-[#94A3B8] mb-2" />
              <p className="text-sm font-medium text-[#475569]">Select a mail alert</p>
              <p className="text-xs mt-1">View routing details, delivery status, and acknowledge explicitly.</p>
            </div>
          ) : (
            <>
              <div className="space-y-2 border-b border-[#F1F5F9] pb-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase ${priorityStyle(selectedAlert.priority)}`}>
                    {selectedAlert.priority}
                  </span>
                  <span className="text-xs font-semibold text-[#5B21B6]">
                    Dept: {selectedAlert.departmentName || 'Unassigned'}
                  </span>
                  {isCompanyAdmin && onRerouteAlert && departments.length > 0 && (
                    <select
                      aria-label="Re-route alert department"
                      value={selectedAlert.departmentId || 'unassigned'}
                      disabled={rerouting}
                      onChange={async (e) => {
                        const nextDept = e.target.value;
                        if (nextDept === (selectedAlert.departmentId || 'unassigned')) return;
                        setRerouting(true);
                        try {
                          await onRerouteAlert(selectedAlert, nextDept);
                        } finally {
                          setRerouting(false);
                        }
                      }}
                      className="px-2 py-0.5 rounded border border-[#DDD6FE] bg-[#F5F3FF] text-[11px] font-medium text-[#5B21B6] focus:outline-none disabled:opacity-60"
                    >
                      {departments.filter((d) => d.active).map((d) => (
                        <option key={d.deptId} value={d.deptId}>
                          Move to {d.name}
                        </option>
                      ))}
                      <option value="unassigned">Unassigned</option>
                    </select>
                  )}
                  {selectedAlert.matchedRuleName && (
                    <span className="text-[11px] text-[#64748B]">
                      Rule: {selectedAlert.matchedRuleName}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 text-[11px] text-[#64748B] ml-auto">
                    <Eye className="w-3 h-3" />
                    Read (does not acknowledge)
                  </span>
                </div>
                <h2 className="text-base font-bold text-[#0F172A] leading-snug">
                  {selectedAlert.subject || '(No subject)'}
                </h2>
                <p className="text-xs text-[#64748B]">
                  From <span className="font-medium text-[#334155]">{selectedAlert.sender}</span> ({selectedAlert.senderEmail}) ·{' '}
                  {formatDateTime(selectedAlert.receivedAt)}
                </p>
              </div>

              {/* Explicit Acknowledgement Action Box */}
              <div
                className={`rounded-xl border p-4 space-y-3 ${
                  userAlreadyAcked
                    ? 'bg-[#F0FDF4] border-[#BBF7D0]'
                    : 'bg-[#FFFBEB] border-[#FDE68A]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {userAlreadyAcked ? (
                      <CheckCircle2 className="w-4 h-4 text-[#15803D]" />
                    ) : (
                      <Clock className="w-4 h-4 text-[#B45309]" />
                    )}
                    <span className="text-xs font-semibold text-[#0F172A]">
                      {userAlreadyAcked
                        ? 'You have explicitly acknowledged this alert.'
                        : canAck
                          ? 'Acknowledgement Required'
                          : 'You are viewing this alert as an observer.'}
                    </span>
                  </div>
                  <span className="text-xs font-medium text-[#475569] tabular-nums">
                    {selectedAlert.acknowledgedCount} acknowledged · {selectedAlert.pendingCount} pending
                  </span>
                </div>

                {canAck && !userAlreadyAcked && (
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={ackNote}
                      onChange={(e) => setAckNote(e.target.value)}
                      placeholder="Optional note (e.g. Reviewing invoice now)"
                      maxLength={240}
                      className="flex-1 px-3 py-2 rounded-lg border border-[#FCD34D] bg-white text-xs focus:outline-none focus:border-[#6D28D9]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAcknowledgeClick()}
                      disabled={acking}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {acking ? 'Saving…' : 'Acknowledge Alert'}
                    </button>
                  </div>
                )}
              </div>

              {/* AI Summary & Email Body */}
              <div className="space-y-2">
                {selectedAlert.aiSummary && (
                  <div className="rounded-lg bg-[#F8F7FC] border border-[#E4E1EE] p-3 text-xs text-[#334155] space-y-1">
                    <p className="font-semibold text-[#5B21B6]">Summary</p>
                    <p className="leading-relaxed">{selectedAlert.aiSummary}</p>
                    {selectedAlert.actionRequired && (
                      <p className="text-[#0F172A] pt-1">
                        <span className="font-semibold">Action:</span> {selectedAlert.actionRequired}
                      </p>
                    )}
                  </div>
                )}
                <div className="text-xs text-[#334155] whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto border border-[#F1F5F9] rounded-lg p-3 bg-white">
                  {selectedAlert.bodyText || selectedAlert.bodyPreview || 'No email body content stored.'}
                </div>
              </div>

              {/* Delivery Status & Retry */}
              <div className="border-t border-[#F1F5F9] pt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="inline-flex items-center gap-1.5 text-[#475569]">
                    <MessageSquare className="w-3.5 h-3.5 text-[#15803D]" />
                    WhatsApp:{' '}
                    <strong className="capitalize text-[#0F172A]">{selectedAlert.whatsappDispatchStatus}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[#475569]">
                    <Mail className="w-3.5 h-3.5 text-[#6D28D9]" />
                    Email:{' '}
                    <strong className="capitalize text-[#0F172A]">{selectedAlert.emailDispatchStatus}</strong>
                  </span>
                </div>
                {isCompanyAdmin && (
                  <button
                    type="button"
                    onClick={() => void handleRetryClick()}
                    disabled={retrying}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#475569] hover:bg-[#F8F7FC] disabled:opacity-60 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
                    {retrying ? 'Sending…' : 'Retry Notifications'}
                  </button>
                )}
              </div>

              {alertLogs.length > 0 && (
                <div className="border border-[#E4E1EE] rounded-lg divide-y divide-[#F1F5F9] text-[11px]">
                  {alertLogs.map((log) => (
                    <div key={log.logId} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[#334155]">
                        <strong>{log.userName}</strong> · {log.channel.toUpperCase()} ({log.recipient || 'in-app'})
                      </span>
                      <span
                        className={`font-semibold capitalize ${
                          log.status === 'sent'
                            ? 'text-[#15803D]'
                            : log.status === 'failed'
                              ? 'text-[#DC2626]'
                              : 'text-[#64748B]'
                        }`}
                      >
                        {log.status}
                        {log.errorDetails ? ` — ${log.errorDetails}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Who Acknowledged / Pending (Company Admins & Authorized Team Leaders only) */}
              {canViewAckDetails && ackSummary && (
                <div className="border-t border-[#F1F5F9] pt-4 space-y-3">
                  <h4 className="text-xs font-semibold text-[#0F172A]">Acknowledgement Tracking</h4>
                  {ackError && (
                    <p className="text-xs text-[#B91C1C] flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5" />
                      {ackError}
                    </p>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="rounded-lg border border-[#BBF7D0] bg-[#F0FDF4]/60 p-3 space-y-1.5">
                      <p className="font-semibold text-[#166534]">
                        Acknowledged ({ackSummary.acknowledgedUsers.length})
                      </p>
                      {ackSummary.acknowledgedUsers.length === 0 ? (
                        <p className="text-[11px] text-[#64748B]">None yet.</p>
                      ) : (
                        ackSummary.acknowledgedUsers.map((u) => {
                          const detail = ackRecords.find((r) => r.userId === u.userId);
                          return (
                            <div key={u.userId} className="text-[11px] text-[#14532D]">
                              <span className="font-semibold">{u.userName}</span> ·{' '}
                              <span className="tabular-nums">{formatDateTime(u.acknowledgedAt)}</span>
                              {detail?.note && <p className="text-[#166534]/80 italic">"{detail.note}"</p>}
                            </div>
                          );
                        })
                      )}
                    </div>
                    <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB]/60 p-3 space-y-1.5">
                      <p className="font-semibold text-[#92400E]">Pending / Overdue ({ackSummary.pendingUsers.length})</p>
                      {ackSummary.pendingUsers.length === 0 ? (
                        <p className="text-[11px] text-[#15803D]">Everyone has acknowledged.</p>
                      ) : (
                        ackSummary.pendingUsers.map((u) => {
                          const st = getEmployeeAckStatus(selectedAlert, u.userId);
                          return (
                            <div key={u.userId} className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="text-[#78350F]">{u.userName}</span>
                              <span
                                className={`font-semibold uppercase text-[10px] ${
                                  st === 'overdue' ? 'text-[#DC2626]' : 'text-[#B45309]'
                                }`}
                              >
                                {st}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Department-wise & Employee-wise Acknowledgement Reports (Admins & Department Leaders) */}
      {canViewReports && scopedReports && (
        <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A]">Acknowledgement Reports</h3>
              <p className="text-xs text-[#64748B]">
                Individual tracking per department and employee (Pending, Acknowledged, Overdue).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowReports((prev) => !prev)}
              className="px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#5B21B6] hover:bg-[#F5F3FF] whitespace-nowrap"
            >
              {showReports ? 'Hide Reports' : 'View Reports'}
            </button>
          </div>

          {showReports && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="border border-[#E4E1EE] rounded-lg overflow-hidden">
                <div className="px-3.5 py-2.5 bg-[#F8F7FC] border-b border-[#E4E1EE] text-xs font-semibold text-[#0F172A]">
                  By Department
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-[#64748B] border-b border-[#F1F5F9]">
                        <th className="px-3 py-2 font-medium">Department</th>
                        <th className="px-2 py-2 font-medium text-right">Alerts</th>
                        <th className="px-2 py-2 font-medium text-right">Ack</th>
                        <th className="px-2 py-2 font-medium text-right">Pending</th>
                        <th className="px-3 py-2 font-medium text-right">Overdue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5F9]">
                      {scopedReports.byDepartment.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-3 py-4 text-center text-[#64748B]">
                            No department acknowledgement data yet.
                          </td>
                        </tr>
                      ) : (
                        scopedReports.byDepartment.map((row) => (
                          <tr key={row.departmentId}>
                            <td className="px-3 py-2 font-medium text-[#0F172A]">{row.departmentName}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#334155]">{row.totalAlerts}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#15803D] font-medium">{row.acknowledged}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#B45309] font-medium">{row.pending}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-[#DC2626] font-semibold">{row.overdue}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="border border-[#E4E1EE] rounded-lg overflow-hidden">
                <div className="px-3.5 py-2.5 bg-[#F8F7FC] border-b border-[#E4E1EE] text-xs font-semibold text-[#0F172A]">
                  By Employee
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-[#64748B] border-b border-[#F1F5F9]">
                        <th className="px-3 py-2 font-medium">Employee</th>
                        <th className="px-2 py-2 font-medium text-right">Assigned</th>
                        <th className="px-2 py-2 font-medium text-right">Ack</th>
                        <th className="px-2 py-2 font-medium text-right">Pending</th>
                        <th className="px-3 py-2 font-medium text-right">Overdue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5F9]">
                      {scopedReports.byEmployee.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-3 py-4 text-center text-[#64748B]">
                            No employee acknowledgement assignments yet.
                          </td>
                        </tr>
                      ) : (
                        scopedReports.byEmployee.map((row) => (
                          <tr key={row.userId}>
                            <td className="px-3 py-2">
                              <p className="font-medium text-[#0F172A]">{row.name}</p>
                              <p className="text-[10px] text-[#64748B]">
                                {row.employeeId ? `${row.employeeId} · ` : ''}
                                {row.departmentNames.join(', ') || 'Unassigned'}
                              </p>
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#334155]">{row.assigned}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#15803D] font-medium">{row.acknowledged}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#B45309] font-medium">{row.pending}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-[#DC2626] font-semibold">{row.overdue}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
