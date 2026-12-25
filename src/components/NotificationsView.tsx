import { useMemo, useState } from 'react';
import { Bell, Search, RotateCcw, X, Send, AlertCircle } from 'lucide-react';
import type { NotificationRecord, NotificationStatus } from '../types/app';
import { canRetryNotification } from '../utils/notificationFormatter';

interface NotificationsViewProps {
  notifications: NotificationRecord[];
  retryingId: string | null;
  onRetry: (notif: NotificationRecord) => void;
  onTestWhatsApp: () => void;
  testingWhatsApp: boolean;
  whatsappConnected: boolean;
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

export function NotificationsView({
  notifications,
  retryingId,
  onRetry,
  onTestWhatsApp,
  testingWhatsApp,
  whatsappConnected,
}: NotificationsViewProps) {
  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | 'CRITICAL' | 'IMPORTANT'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | NotificationStatus>('ALL');
  const [selected, setSelected] = useState<NotificationRecord | null>(null);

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

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">WhatsApp Notifications</h1>
          <p className="text-sm text-[#64748B] mt-0.5">
            Queue and verified delivery history. Status shows Sent only after WhatsApp Web confirms delivery.
          </p>
        </div>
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
      </div>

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
                      <tr
                        key={n.notificationId}
                        className="hover:bg-[#F8F7FC] transition-colors"
                      >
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
                          {n.sentAt ? new Date(n.sentAt).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          }) : 'Pending'}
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
  );
}
