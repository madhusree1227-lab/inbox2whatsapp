import { useMemo, useState } from 'react';
import {
  Bell,
  Search,
  RotateCcw,
  X,
  Send,
  AlertCircle,
  CheckCheck,
  Trash2,
  MailOpen,
  MessageSquare,
} from 'lucide-react';
import type {
  AlertPriority,
  InAppAlertRecord,
  NotificationRecord,
  NotificationStatus,
} from '../types/app';
import { canRetryNotification } from '../utils/notificationFormatter';
import { formatAlertTime } from '../utils/pushNotifications';
import { ConfirmDialog } from './ConfirmDialog';

interface NotificationsViewProps {
  alerts: InAppAlertRecord[];
  notifications: NotificationRecord[];
  retryingId: string | null;
  onRetry: (notif: NotificationRecord) => void;
  onTestWhatsApp: () => void;
  testingWhatsApp: boolean;
  whatsappConnected: boolean;
  onOpenAlertEmail: (alert: InAppAlertRecord) => void;
  onMarkAlertRead: (alertId: string) => void;
  onMarkAllAlertsRead: () => void;
  onClearAllAlerts: () => Promise<void>;
}

function statusLabelColor(status: NotificationStatus): string {
  switch (status) {
    case 'sent':
      return 'text-[#15803D]';
    case 'sending':
    case 'queued':
      return 'text-[#6D28D9]';
    case 'failed':
      return 'text-[#DC2626]';
    case 'unknown':
    default:
      return 'text-[#B45309]';
  }
}

function pushStatusText(status: InAppAlertRecord['pushStatus']): { label: string; className: string } {
  switch (status) {
    case 'sent':
      return { label: 'Push sent', className: 'text-[#15803D]' };
    case 'failed':
      return { label: 'Push failed', className: 'text-[#DC2626]' };
    case 'unconfigured':
      return { label: 'In-app only (VAPID unset)', className: 'text-[#64748B]' };
    case 'no_subscription':
      return { label: 'In-app only (Push off)', className: 'text-[#64748B]' };
    case 'skipped':
    default:
      return { label: 'In-app alert', className: 'text-[#64748B]' };
  }
}

export function NotificationsView({
  alerts,
  notifications,
  retryingId,
  onRetry,
  onTestWhatsApp,
  testingWhatsApp,
  whatsappConnected,
  onOpenAlertEmail,
  onMarkAlertRead,
  onMarkAllAlertsRead,
  onClearAllAlerts,
}: NotificationsViewProps) {
  const [activeTab, setActiveTab] = useState<'alerts' | 'whatsapp'>('alerts');
  const [search, setSearch] = useState('');
  const [alertPriorityFilter, setAlertPriorityFilter] = useState<'ALL' | AlertPriority>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | 'CRITICAL' | 'IMPORTANT'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | NotificationStatus>('ALL');
  const [selected, setSelected] = useState<NotificationRecord | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  const unreadCount = useMemo(() => alerts.filter((a) => !a.read).length, [alerts]);

  const filteredAlerts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return alerts.filter((a) => {
      if (alertPriorityFilter !== 'ALL' && a.priority !== alertPriorityFilter) return false;
      if (q) {
        const hay = `${a.subject} ${a.sender} ${a.senderEmail} ${a.preview}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [alerts, search, alertPriorityFilter]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return notifications.filter((n) => {
      if (priorityFilter !== 'ALL' && n.priority !== priorityFilter) return false;
      if (statusFilter !== 'ALL' && n.status !== statusFilter) return false;
      if (q) {
        const hay = `${n.subject} ${n.sender} ${n.senderEmail} ${n.aiSummary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [notifications, search, priorityFilter, statusFilter]);

  const counts = {
    total: notifications.length,
    sent: notifications.filter((n) => n.status === 'sent').length,
    failed: notifications.filter((n) => n.status === 'failed').length,
    unknown: notifications.filter((n) => n.status === 'unknown').length,
  };

  const handleConfirmClear = async () => {
    setClearing(true);
    try {
      await onClearAllAlerts();
      setConfirmClearOpen(false);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Notifications &amp; Alerts</h1>
          <p className="text-sm text-[#64748B] mt-0.5">
            In-app and Web Push alert history alongside verified WhatsApp Web delivery logs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {activeTab === 'alerts' && alerts.length > 0 && (
            <>
              <button
                type="button"
                onClick={onMarkAllAlertsRead}
                disabled={unreadCount === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <CheckCheck className="w-3.5 h-3.5 text-[#6D28D9]" />
                Mark All Read
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#FECACA] bg-white text-xs font-medium text-[#B91C1C] hover:bg-[#FEF2F2] transition-colors whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear All
              </button>
            </>
          )}
          {activeTab === 'whatsapp' && (
            <button
              type="button"
              onClick={onTestWhatsApp}
              disabled={testingWhatsApp || !whatsappConnected}
              title={!whatsappConnected ? 'Connect WhatsApp in Settings first' : undefined}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              {testingWhatsApp ? 'Sending...' : 'Send Test Alert'}
            </button>
          )}
        </div>
      </div>

      {/* Tabs inside the existing Notifications page */}
      <div className="flex items-center gap-2 border-b border-[#E4E1EE]">
        <button
          type="button"
          onClick={() => setActiveTab('alerts')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'alerts'
              ? 'border-[#6D28D9] text-[#5B21B6]'
              : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
          }`}
        >
          <Bell className="w-4 h-4" />
          Alert History
          {unreadCount > 0 && (
            <span className="ml-0.5 px-1.5 py-0.5 rounded-full bg-[#DC2626] text-white text-[10px] font-bold tabular-nums leading-none">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('whatsapp')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'whatsapp'
              ? 'border-[#6D28D9] text-[#5B21B6]'
              : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
          }`}
        >
          <MessageSquare className="w-4 h-4" />
          WhatsApp Delivery
          <span className="text-xs text-[#64748B] tabular-nums">{notifications.length}</span>
        </button>
      </div>

      {activeTab === 'alerts' ? (
        <div className="space-y-4">
          {/* Alert summary strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-1">Total Alerts</p>
              <p className="text-xl font-bold tabular-nums text-[#0F172A]">{alerts.length}</p>
            </div>
            <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-1">Unread</p>
              <p className={`text-xl font-bold tabular-nums ${unreadCount > 0 ? 'text-[#DC2626]' : 'text-[#0F172A]'}`}>
                {unreadCount}
              </p>
            </div>
            <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-1">Critical</p>
              <p className="text-xl font-bold tabular-nums text-[#DC2626]">
                {alerts.filter((a) => a.priority === 'CRITICAL').length}
              </p>
            </div>
            <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-1">Web Push Sent</p>
              <p className="text-xl font-bold tabular-nums text-[#15803D]">
                {alerts.filter((a) => a.pushStatus === 'sent').length}
              </p>
            </div>
          </div>

          {/* Filter toolbar */}
          <div className="bg-white border border-[#E4E1EE] rounded-xl p-3.5 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
              <label htmlFor="alert-search" className="sr-only">
                Search alert history
              </label>
              <input
                id="alert-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search alerts by sender, subject, or preview..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-[#E4E1EE] text-sm focus:border-[#6D28D9] focus:outline-none"
              />
            </div>
            <select
              aria-label="Filter alerts by priority"
              value={alertPriorityFilter}
              onChange={(e) => setAlertPriorityFilter(e.target.value as 'ALL' | AlertPriority)}
              className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm bg-white"
            >
              <option value="ALL">All Priorities</option>
              <option value="CRITICAL">Critical</option>
              <option value="IMPORTANT">Important</option>
              <option value="NORMAL">Normal</option>
            </select>
          </div>

          {/* Alert History List */}
          <div className="bg-white border border-[#E4E1EE] rounded-xl overflow-hidden">
            {filteredAlerts.length === 0 ? (
              <div className="py-14 px-6 text-center">
                <Bell className="w-9 h-9 text-[#94A3B8] mx-auto mb-3" />
                <p className="text-sm font-semibold text-[#0F172A] mb-1">No alerts yet</p>
                <p className="text-xs text-[#64748B] max-w-sm mx-auto">
                  When new Critical, Important, or enabled Normal emails are synced and classified, they appear here. Spam is never alerted.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#E4E1EE]">
                {filteredAlerts.map((alert) => {
                  const pushInfo = pushStatusText(alert.pushStatus);
                  return (
                    <div
                      key={alert.alertId}
                      className={`p-4 flex flex-col sm:flex-row sm:items-start gap-3 transition-colors ${
                        alert.read ? 'bg-white hover:bg-[#F8F7FC]' : 'bg-[#F5F3FF]/60 hover:bg-[#F3F0FA]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onOpenAlertEmail(alert)}
                        className="flex-1 min-w-0 text-left space-y-1"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          {!alert.read && (
                            <span
                              className="w-2 h-2 rounded-full bg-[#6D28D9] shrink-0"
                              aria-label="Unread alert"
                            />
                          )}
                          <span
                            className={`text-[11px] font-bold uppercase tracking-wide ${
                              alert.priority === 'CRITICAL'
                                ? 'text-[#DC2626]'
                                : alert.priority === 'IMPORTANT'
                                  ? 'text-[#6D28D9]'
                                  : 'text-[#475569]'
                            }`}
                          >
                            {alert.priority}
                          </span>
                          <span className="text-xs text-[#64748B] tabular-nums">
                            {formatAlertTime(alert.receivedAt)}
                          </span>
                          <span className={`text-[11px] font-medium ${pushInfo.className}`}>
                            · {pushInfo.label}
                          </span>
                        </div>
                        <p className={`text-sm truncate ${alert.read ? 'font-medium text-[#0F172A]' : 'font-bold text-[#0F172A]'}`}>
                          {alert.subject || '(No subject)'}
                        </p>
                        <p className="text-xs text-[#475569] truncate">
                          From: {alert.sender || alert.senderEmail}
                        </p>
                        {alert.preview && (
                          <p className="text-xs text-[#64748B] line-clamp-2">{alert.preview}</p>
                        )}
                      </button>
                      <div className="flex items-center gap-2 shrink-0">
                        {!alert.read && (
                          <button
                            type="button"
                            onClick={() => onMarkAlertRead(alert.alertId)}
                            className="px-2.5 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap"
                          >
                            Mark Read
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenAlertEmail(alert)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EDE9FE] text-[#5B21B6] text-xs font-medium hover:bg-[#DDD6FE] whitespace-nowrap"
                        >
                          <MailOpen className="w-3.5 h-3.5" />
                          Open
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Summary metrics */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-1">Total Alerts</p>
              <p className="text-xl font-bold tabular-nums text-[#0F172A]">{counts.total}</p>
            </div>
            <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-1">Confirmed Sent</p>
              <p className="text-xl font-bold tabular-nums text-[#15803D]">{counts.sent}</p>
            </div>
            <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-1">Failed</p>
              <p className="text-xl font-bold tabular-nums text-[#DC2626]">{counts.failed}</p>
            </div>
            <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
              <p className="text-xs text-[#64748B] mb-1">Unknown Delivery</p>
              <p className="text-xl font-bold tabular-nums text-[#B45309]">{counts.unknown}</p>
            </div>
          </div>

          {/* Filter toolbar */}
          <div className="bg-white border border-[#E4E1EE] rounded-xl p-3.5 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
              <label htmlFor="notif-search" className="sr-only">
                Search notifications
              </label>
              <input
                id="notif-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by subject, sender, or summary..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-[#E4E1EE] text-sm focus:border-[#6D28D9] focus:outline-none"
              />
            </div>
            <select
              aria-label="Filter by priority"
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'ALL' | 'CRITICAL' | 'IMPORTANT')}
              className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm bg-white"
            >
              <option value="ALL">All Priorities</option>
              <option value="CRITICAL">Critical</option>
              <option value="IMPORTANT">Important</option>
            </select>
            <select
              aria-label="Filter by delivery status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | NotificationStatus)}
              className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm bg-white"
            >
              <option value="ALL">All Statuses</option>
              <option value="queued">Queued</option>
              <option value="sending">Sending</option>
              <option value="sent">Sent</option>
              <option value="failed">Failed</option>
              <option value="unknown">Unknown</option>
            </select>
          </div>

          {/* List & Detail */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div
              className={`bg-white border border-[#E4E1EE] rounded-xl overflow-hidden ${
                selected ? 'lg:col-span-7' : 'lg:col-span-12'
              }`}
            >
              {filtered.length === 0 ? (
                <div className="py-14 px-6 text-center">
                  <Bell className="w-9 h-9 text-[#94A3B8] mx-auto mb-3" />
                  <p className="text-sm font-semibold text-[#0F172A] mb-1">
                    No WhatsApp notifications yet
                  </p>
                  <p className="text-xs text-[#64748B] max-w-sm mx-auto">
                    When critical or important emails arrive (and automatic alerts are enabled), delivery attempts appear here.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E4E1EE] bg-[#F8F7FC] text-xs font-medium text-[#64748B]">
                        <th className="py-3 px-4">Email Subject</th>
                        <th className="py-3 px-4">Priority</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Timestamp</th>
                        <th className="py-3 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4E1EE] text-sm">
                      {filtered.map((n) => {
                        const retryAllowed = canRetryNotification(n.status, n.permanentFailure, n.attempts);
                        return (
                          <tr key={n.notificationId} className="hover:bg-[#F8F7FC] transition-colors">
                            <td className="py-3 px-4 max-w-[260px]">
                              <button
                                type="button"
                                onClick={() => setSelected(n)}
                                className="text-left block w-full"
                              >
                                <p className="font-medium text-[#0F172A] truncate">{n.subject}</p>
                                <p className="text-xs text-[#64748B] truncate">{n.sender}</p>
                              </button>
                            </td>
                            <td className="py-3 px-4 text-xs font-semibold">
                              <span className={n.priority === 'CRITICAL' ? 'text-[#DC2626]' : 'text-[#6D28D9]'}>
                                {n.priority}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-xs font-semibold capitalize">
                              <span className={statusLabelColor(n.status)}>{n.status}</span>
                              {n.attempts > 1 && (
                                <span className="text-[#64748B] font-normal ml-1 tabular-nums">
                                  ({n.attempts})
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-xs text-[#64748B] tabular-nums whitespace-nowrap">
                              {n.sentAt ? formatAlertTime(n.sentAt) : 'Pending'}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              {retryAllowed ? (
                                <button
                                  type="button"
                                  onClick={() => onRetry(n)}
                                  disabled={retryingId === n.notificationId}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] disabled:opacity-60"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  {retryingId === n.notificationId ? 'Retrying...' : 'Retry'}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setSelected(n)}
                                  className="text-xs font-medium text-[#6D28D9] hover:underline"
                                >
                                  Details
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {selected && (
              <div className="lg:col-span-5 bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className={`text-xs font-semibold capitalize ${statusLabelColor(selected.status)}`}>
                      {selected.status} · {selected.priority}
                    </p>
                    <h2 className="text-base font-bold text-[#0F172A] mt-0.5">{selected.subject}</h2>
                    <p className="text-xs text-[#64748B] mt-0.5">
                      {selected.sender} · {selected.senderEmail}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelected(null)}
                    aria-label="Close notification details"
                    className="p-1 rounded hover:bg-[#F3F0FA]"
                  >
                    <X className="w-4 h-4 text-[#64748B]" />
                  </button>
                </div>

                {selected.errorDetails && (
                  <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B] flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold mb-0.5">
                        {selected.permanentFailure ? 'Permanent failure (auto-retry stopped)' : 'Delivery error'}
                      </p>
                      <p className="break-words">{selected.errorDetails}</p>
                    </div>
                  </div>
                )}

                <div>
                  <p className="text-xs font-semibold text-[#334155] mb-1.5">Formatted WhatsApp Message</p>
                  <pre className="p-3.5 rounded-lg bg-[#F8F7FC] border border-[#E4E1EE] text-xs text-[#334155] whitespace-pre-wrap font-sans leading-relaxed">
                    {selected.messageContent}
                  </pre>
                </div>

                <div className="text-xs text-[#64748B] space-y-1 tabular-nums">
                  <p>Gmail Message ID: {selected.gmailMessageId}</p>
                  <p>Recipient: {selected.whatsappRecipient || 'Self-chat (connected WhatsApp account)'}</p>
                  <p>Attempts: {selected.attempts}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        title="Clear all alert history?"
        description="This deletes your in-app and Web Push alert history from Firestore. Your emails and WhatsApp delivery logs are not affected."
        confirmLabel="Clear All"
        destructive
        busy={clearing}
        onConfirm={handleConfirmClear}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}
