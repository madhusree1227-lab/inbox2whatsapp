import { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Link2,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Unlink,
  AlertCircle,
} from 'lucide-react';
import type { EmailRecord, GmailConnectionMeta, NotificationRecord } from '../types/app';
import type { BackendEmployeeGmailStatus, EmployeeGmailSyncState } from '../types/company';
import { ConfirmDialog } from './ConfirmDialog';

interface EmployeeGmailPanelProps {
  backendStatus: BackendEmployeeGmailStatus | null;
  gmailMeta: GmailConnectionMeta | null;
  gmailTokenActive: boolean;
  syncing: boolean;
  connecting: boolean;
  disconnecting: boolean;
  personalWhatsAppPhone: string;
  personalWhatsAppSource: 'team_recipient' | 'company_member' | 'personal_settings' | 'none';
  notifications: NotificationRecord[];
  emails: EmailRecord[];
  onConnectGmail: () => void;
  onSyncNow: () => void;
  onDisconnectGmail: () => void;
  onSelectEmail: (email: EmailRecord) => void;
}

function formatSyncTimestamp(iso: string | null | undefined): string {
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

function statusMeta(state: EmployeeGmailSyncState): { label: string; className: string } {
  switch (state) {
    case 'connected':
      return { label: 'Connected', className: 'bg-[#DCFCE7] text-[#15803D]' };
    case 'syncing':
      return { label: 'Syncing', className: 'bg-[#EDE9FE] text-[#6D28D9]' };
    case 'failed':
      return { label: 'Failed', className: 'bg-[#FEF2F2] text-[#DC2626]' };
    case 'expired':
      return { label: 'Expired', className: 'bg-[#FEF3C7] text-[#B45309]' };
    default:
      return { label: 'Disconnected', className: 'bg-[#F1F5F9] text-[#475569]' };
  }
}

export function EmployeeGmailPanel({
  backendStatus,
  gmailMeta,
  gmailTokenActive,
  syncing,
  connecting,
  disconnecting,
  personalWhatsAppPhone,
  personalWhatsAppSource,
  notifications,
  emails,
  onConnectGmail,
  onSyncNow,
  onDisconnectGmail,
  onSelectEmail,
}: EmployeeGmailPanelProps) {
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);

  const isBackendConnected = Boolean(backendStatus?.connected);
  const isConnected = isBackendConnected || gmailTokenActive;
  const connectedAddress =
    backendStatus?.gmailAddress || gmailMeta?.gmailAddress || '';
  const lastSyncTime =
    backendStatus?.lastSyncTime || gmailMeta?.lastSyncTime || '';
  const lastError =
    backendStatus?.lastError || gmailMeta?.lastError || '';

  const effectiveState: EmployeeGmailSyncState = syncing
    ? 'syncing'
    : backendStatus?.syncState === 'failed'
      ? 'failed'
      : isConnected
        ? 'connected'
        : backendStatus?.syncState === 'expired'
          ? 'expired'
          : lastError
            ? 'failed'
            : 'disconnected';

  const badge = statusMeta(effectiveState);
  const recentNotifications = notifications.slice(0, 6);

  const sourceLabel =
    personalWhatsAppSource === 'team_recipient'
      ? 'Team Management directory'
      : personalWhatsAppSource === 'company_member'
        ? 'Your member profile'
        : personalWhatsAppSource === 'personal_settings'
          ? 'Personal Settings'
          : 'Not configured yet';

  const handleOpenNotification = (notif: NotificationRecord) => {
    const match = emails.find(
      (e) => e.emailId === notif.emailId || e.gmailMessageId === notif.gmailMessageId
    );
    if (match) onSelectEmail(match);
  };

  return (
    <section
      className="bg-white border border-[#E4E1EE] rounded-2xl p-6 space-y-5"
      aria-label="My personal Gmail monitoring"
    >
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center shrink-0">
              <Mail className="w-4 h-4" />
            </div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              My Personal Gmail Monitoring
            </h2>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${badge.className}`}
            >
              {badge.label}
            </span>
            {backendStatus?.hasRefreshToken && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#047857]">
                <Lock className="w-3 h-3" />
                Encrypted auto-refresh
              </span>
            )}
          </div>
          <p className="text-sm text-[#64748B]">
            Connect your own Google account (read-only Gmail access). Your emails stay private to your account and notifications are sent only to your own WhatsApp number.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isConnected ? (
            <button
              type="button"
              onClick={onConnectGmail}
              disabled={connecting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-sm font-medium transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              <Link2 className="w-4 h-4" />
              {connecting ? 'Connecting...' : 'Connect Gmail'}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onSyncNow}
                disabled={syncing}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-sm font-medium transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing...' : 'Sync Now'}
              </button>
              <button
                type="button"
                onClick={onConnectGmail}
                disabled={connecting || syncing}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] text-[#334155] text-sm font-medium transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <Link2 className="w-4 h-4" />
                Reconnect
              </button>
              <button
                type="button"
                onClick={() => setConfirmDisconnectOpen(true)}
                disabled={disconnecting || syncing}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#FECACA] hover:bg-[#FEF2F2] text-[#DC2626] text-sm font-medium transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <Unlink className="w-4 h-4" />
                {disconnecting ? 'Disconnecting...' : 'Disconnect'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Status summary strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#64748B] mb-1">
            <CheckCircle2 className="w-3.5 h-3.5" />
            Connected Gmail Address
          </div>
          <div className="text-sm font-medium text-[#0F172A] truncate">
            {connectedAddress || 'Not connected'}
          </div>
        </div>

        <div className="rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#64748B] mb-1">
            <Clock className="w-3.5 h-3.5" />
            Last Successful Sync
          </div>
          <div className="text-sm font-medium text-[#0F172A]">
            {formatSyncTimestamp(lastSyncTime)}
          </div>
        </div>

        <div className="rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#64748B] mb-1">
            <Smartphone className="w-3.5 h-3.5" />
            WhatsApp Alert Target
          </div>
          <div className="text-sm font-medium text-[#0F172A] truncate">
            {personalWhatsAppPhone || 'Add your WhatsApp number'}
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5 truncate">{sourceLabel}</div>
        </div>
      </div>

      {lastError && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <span className="font-medium">Sync notice: </span>
            {lastError}
          </div>
        </div>
      )}

      {/* Privacy & personal notification history */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#0F172A]">
            Personal Email Notification History
          </h3>
          <span className="inline-flex items-center gap-1 text-xs text-[#64748B]">
            <ShieldCheck className="w-3.5 h-3.5 text-[#15803D]" />
            Private to your account
          </span>
        </div>

        {recentNotifications.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#E4E1EE] py-6 px-4 text-center text-sm text-[#64748B]">
            {isConnected
              ? 'No personal notifications recorded yet. Click Sync Now to check your inbox.'
              : 'Connect your personal Gmail account to start receiving private email summaries and WhatsApp alerts.'}
          </div>
        ) : (
          <div className="overflow-x-auto border border-[#E4E1EE] rounded-xl">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#F8F7FC] text-xs font-medium text-[#64748B] border-b border-[#E4E1EE]">
                <tr>
                  <th className="py-2.5 px-3">Email</th>
                  <th className="py-2.5 px-3">Priority</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1EEF8]">
                {recentNotifications.map((n) => (
                  <tr
                    key={n.notificationId}
                    onClick={() => handleOpenNotification(n)}
                    className="hover:bg-[#F8F7FC] cursor-pointer transition-colors"
                  >
                    <td className="py-2.5 px-3 max-w-[260px]">
                      <div className="font-medium text-[#0F172A] truncate">{n.subject || '(No subject)'}</div>
                      <div className="text-xs text-[#64748B] truncate">{n.sender}</div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          n.priority === 'CRITICAL'
                            ? 'bg-[#FEF2F2] text-[#DC2626]'
                            : 'bg-[#EDE9FE] text-[#6D28D9]'
                        }`}
                      >
                        {n.priority}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          n.status === 'sent'
                            ? 'bg-[#DCFCE7] text-[#15803D]'
                            : n.status === 'failed'
                              ? 'bg-[#FEF2F2] text-[#DC2626]'
                              : 'bg-[#F1F5F9] text-[#475569]'
                        }`}
                      >
                        {n.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-xs text-[#64748B] whitespace-nowrap">
                      {formatSyncTimestamp(n.sentAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmDisconnectOpen}
        title="Disconnect personal Gmail?"
        description="This removes your encrypted Gmail OAuth tokens from Inbox2WhatsApp and stops automatic email monitoring for your account. Other employees' accounts will not be affected."
        confirmLabel="Disconnect Gmail"
        destructive
        busy={disconnecting}
        onCancel={() => setConfirmDisconnectOpen(false)}
        onConfirm={() => {
          setConfirmDisconnectOpen(false);
          onDisconnectGmail();
        }}
      />
    </section>
  );
}
