import {
  RefreshCw,
  Send,
  Mail,
  QrCode,
  ArrowUpRight,
  AlertTriangle,
  ShieldAlert,
  Inbox,
  Bell,
  Settings,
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

import { validateRecipientPhone } from '../utils/phone';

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
}

const CHART_COLORS: Record<string, string> = {
  CRITICAL: '#DC2626',
  IMPORTANT: '#6D28D9',
  NORMAL: '#64748B',
  PROMOTIONS: '#0EA5E9',
  SPAM: '#D97706',
};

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
}: DashboardViewProps) {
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
            Live overview of your Gmail triage, spam protection, and personal WhatsApp alerts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onSyncNow}
            disabled={syncing}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Syncing Inbox...' : 'Sync Now'}
          </button>
          <button
            type="button"
            onClick={onTestWhatsApp}
            disabled={testingWhatsApp || whatsappState?.status !== 'connected'}
            title={whatsappState?.status !== 'connected' ? 'Connect WhatsApp in Settings first' : undefined}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white border border-[#E4E1EE] text-[#0F172A] text-sm font-medium hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Send className="w-4 h-4 text-[#6D28D9]" />
            {testingWhatsApp ? 'Sending...' : 'Test WhatsApp Alert'}
          </button>
        </div>
      </div>

      {/* Connection Status Strip */}
      <div className="bg-white border border-[#E4E1EE] rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="min-w-0">
          <p className="text-xs text-[#64748B] mb-1">Gmail Connection</p>
          <p className="text-sm font-semibold text-[#0F172A] truncate">
            {gmailTokenActive
              ? 'Connected'
              : gmailMeta?.gmailAddress
              ? 'Reconnect Gmail'
              : 'Not Connected'}
          </p>
          <p className="text-xs text-[#64748B] truncate mt-0.5">
            {gmailMeta?.gmailAddress || 'No Gmail linked yet'}
          </p>
          {!gmailTokenActive && (
            <button
              type="button"
              onClick={onConnectGmail}
              className="text-xs text-[#6D28D9] hover:underline mt-0.5 whitespace-nowrap"
            >
              {gmailMeta?.gmailAddress ? 'Authorize Gmail sync' : 'Connect Gmail'}
            </button>
          )}
        </div>
        <div className="min-w-0">
          <p className="text-xs text-[#64748B] mb-1">Personal WhatsApp</p>
          <p className="text-sm font-semibold text-[#0F172A]">
            {whatsappState?.status === 'connected'
              ? 'Connected'
              : whatsappState?.status === 'qr_ready'
              ? 'Waiting for QR Scan'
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
            {whatsappState?.status === 'connected' ? 'Manage QR & number' : 'Connect WhatsApp'}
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
            {formatDateTime(gmailMeta?.lastSyncTime)}
          </p>
          <p className="text-xs text-[#64748B] mt-0.5">
            {gmailMeta?.historyId ? 'History tracking active' : 'Full inbox ready'}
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

      {/* 6 KPI Stat Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        {kpis.map((item) => (
          <div key={item.label} className="bg-white border border-[#E4E1EE] rounded-xl p-4">
            <p className="text-xs text-[#64748B] mb-2">{item.label}</p>
            <p className={`text-2xl font-bold tabular-nums ${item.tone}`}>{item.value}</p>
          </div>
        ))}
      </div>

      {/* Analytics + Quick Navigation */}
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
                  ? 'Click Sync Now to fetch messages from your real Gmail inbox and run Gemini AI classification.'
                  : 'Connect your personal Gmail account with read-only OAuth to fetch and classify your emails.'}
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
                  View All Emails
                </span>
                <span className="text-xs text-[#64748B] tabular-nums">{counts.total}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('notifications')}
                className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-sm text-[#0F172A]"
              >
                <span className="inline-flex items-center gap-2.5 font-medium">
                  <Bell className="w-4 h-4 text-[#6D28D9]" />
                  WhatsApp Notifications
                </span>
                <span className="text-xs text-[#64748B] tabular-nums">{notifications.length}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] transition-colors text-sm text-[#0F172A]"
              >
                <span className="inline-flex items-center gap-2.5 font-medium">
                  <QrCode className="w-4 h-4 text-[#6D28D9]" />
                  WhatsApp QR &amp; Settings
                </span>
                <Settings className="w-4 h-4 text-[#94A3B8]" />
              </button>
            </div>
          </div>

          {whatsappState?.status !== 'connected' && (
            <div className="p-3.5 rounded-xl bg-[#F5F3FF] border border-[#DDD6FE] text-xs text-[#4C1D95] leading-relaxed">
              Personal WhatsApp Web is not currently linked. Open Settings to view the QR linking setup or check your deployed worker status.
            </div>
          )}
        </div>
      </div>

      {/* Recent Important/Critical + Spam Highlights */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-[#E4E1EE] rounded-xl p-5">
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
    </div>
  );
}
