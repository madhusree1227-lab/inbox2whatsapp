import { useEffect, useState } from 'react';
import {
  QrCode,
  RefreshCw,
  LogOut,
  Send,
  AlertTriangle,
  Trash2,
  Mail,
  ShieldCheck,
  Bell,
  Save,
  Volume2,
  BellRing,
  BellOff,
  ExternalLink,
} from 'lucide-react';
import type {
  CriticalSoundPreset,
  GmailConnectionMeta,
  SoundPreset,
  UserSettings,
  WhatsAppLiveState,
} from '../types/app';
import {
  CRITICAL_SOUND_OPTIONS,
  STANDARD_SOUND_OPTIONS,
} from '../utils/notificationSound';
import type { BrowserPushCapabilities } from '../utils/pushNotifications';
import { validateRecipientPhone } from '../utils/phone';
import { PWAInstallButton } from './PWAInstallButton';
import { ConfirmDialog } from './ConfirmDialog';

export interface WhatsAppTestResult {
  confirmed: boolean;
  status: 'sent' | 'failed' | 'unknown';
  messageId?: string;
  recipient?: string;
  sentAt?: string;
  error?: string;
}

interface SettingsViewProps {
  settings: UserSettings;
  gmailMeta: GmailConnectionMeta | null;
  gmailTokenActive: boolean;
  connectingGmail: boolean;
  whatsappState: WhatsAppLiveState | null;
  lastTestResult: WhatsAppTestResult | null;
  syncing: boolean;
  whatsappBusy: boolean;
  testingWhatsApp: boolean;
  savingSettings: boolean;
  onSaveSettings: (next: UserSettings) => void;
  onSyncNow: (force?: boolean) => void;
  onReconnectGmail: () => void;
  onConnectWhatsApp: () => void;
  onRefreshWhatsApp: () => void;
  onDisconnectWhatsApp: (logout: boolean) => void;
  onTestWhatsApp: () => void;
  pushCapabilities: BrowserPushCapabilities;
  pushConfigured: boolean;
  pushBusy: boolean;
  pushSubscribed: boolean;
  pushError?: string | null;
  testingPush: boolean;
  onEnablePush: () => void;
  onDisablePush: () => void;
  onRefreshPushStatus: () => void;
  onTestPush: () => void;
  onTestSound: (preset: SoundPreset | CriticalSoundPreset, isCritical: boolean) => void;
  onDeleteAllData: () => Promise<void>;
  onLogout: () => void;
}

export function SettingsView({
  settings,
  gmailMeta,
  gmailTokenActive,
  connectingGmail,
  whatsappState,
  lastTestResult,
  syncing,
  whatsappBusy,
  testingWhatsApp,
  savingSettings,
  onSaveSettings,
  onSyncNow,
  onReconnectGmail,
  onConnectWhatsApp,
  onRefreshWhatsApp,
  onDisconnectWhatsApp,
  onTestWhatsApp,
  pushCapabilities,
  pushConfigured,
  pushBusy,
  pushSubscribed,
  pushError,
  testingPush,
  onEnablePush,
  onDisablePush,
  onRefreshPushStatus,
  onTestPush,
  onTestSound,
  onDeleteAllData,
  onLogout,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<UserSettings>(settings);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmLogoutWaOpen, setConfirmLogoutWaOpen] = useState(false);
  const [deletingData, setDeletingData] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const handleDeleteConfirm = async () => {
    setDeletingData(true);
    try {
      await onDeleteAllData();
      setConfirmDeleteOpen(false);
    } finally {
      setDeletingData(false);
    }
  };

  const phoneCheck = validateRecipientPhone(draft.notificationPreferences.recipientPhone);
  const hasUnsavedChanges = JSON.stringify(draft) !== JSON.stringify(settings);

  const handleSaveNormalized = () => {
    if (!phoneCheck.valid) return;
    const normalizedSettings: UserSettings = {
      ...draft,
      notificationPreferences: {
        ...draft.notificationPreferences,
        recipientPhone: phoneCheck.normalized,
      },
    };
    setDraft(normalizedSettings);
    onSaveSettings(normalizedSettings);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Settings</h1>
          <p className="text-sm text-[#64748B] mt-0.5">
            Configure your Gmail connection, independent WhatsApp QR session, recipient number, AI rules, and privacy.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {hasUnsavedChanges && (
            <span className="text-xs font-medium text-[#B45309]">Unsaved changes</span>
          )}
          <button
            type="button"
            onClick={handleSaveNormalized}
            disabled={savingSettings || !phoneCheck.valid}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <Save className="w-4 h-4" />
            {savingSettings ? 'Saving...' : 'Save Preferences'}
          </button>
        </div>
      </div>

      {/* Section 1: Personal WhatsApp Web QR Linking */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
              <QrCode className="w-5 h-5 text-[#6D28D9]" />
              Personal WhatsApp Web (QR Code)
            </h2>
            <p className="text-xs text-[#64748B] mt-1">
              Links your personal WhatsApp account using whatsapp-web.js QR authentication. No WhatsApp Business API required.
            </p>
          </div>
          <span
            className={`text-xs font-semibold ${
              whatsappState?.status === 'connected'
                ? 'text-[#15803D]'
                : whatsappState?.status === 'error'
                ? 'text-[#DC2626]'
                : whatsappState?.status === 'qr_ready' || whatsappState?.status === 'connecting'
                ? 'text-[#6D28D9]'
                : 'text-[#0F172A]'
            }`}
          >
            {whatsappState?.status === 'connected'
              ? 'Connected'
              : whatsappState?.status === 'qr_ready'
              ? 'Waiting for QR'
              : whatsappState?.status === 'connecting'
              ? 'Connecting'
              : whatsappState?.hibernated
              ? 'Paused (Saved)'
              : whatsappState?.status === 'error'
              ? 'Error'
              : whatsappState?.status === 'service_unconfigured'
              ? 'Worker Not Connected'
              : 'Disconnected'}
          </span>
        </div>

        {/* Mandatory unofficial library disclosure */}
        <div className="p-3.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#78350F] flex items-start gap-2.5 leading-relaxed">
          <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
          <p>
            <strong>Important disclosure:</strong> whatsapp-web.js is an unofficial third-party integration and is not endorsed by WhatsApp. It may stop working when WhatsApp Web updates or result in account restrictions. You can disconnect or log out at any time below.
          </p>
        </div>

        {/* Unconfigured Worker Notice */}
        {whatsappState?.status === 'service_unconfigured' && (
          <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-2 text-xs text-[#334155]">
            <p className="font-semibold text-[#0F172A]">
              Persistent WhatsApp Web worker required
            </p>
            <p className="leading-relaxed text-[#475569]">
              This app does not display fake QR codes or simulate delivery. Running real personal WhatsApp Web sessions requires a persistent Node.js server with headless Chromium and durable disk storage. Deploy the included <code className="font-mono bg-[#EDE9FE] px-1 py-0.5 rounded">whatsapp-service/</code> Docker service and set these environment secrets:
            </p>
            <ul className="list-disc pl-5 space-y-1 font-mono text-[11px] text-[#4C1D95]">
              <li>WHATSAPP_SERVICE_URL=https://your-whatsapp-worker.example.com</li>
              <li>WHATSAPP_SERVICE_SECRET=your-shared-secret</li>
            </ul>
          </div>
        )}

        {/* Real QR Code Display */}
        {whatsappState?.qrCodeDataUrl && whatsappState.status === 'qr_ready' && (
          <div className="flex flex-col sm:flex-row items-center gap-6 p-5 rounded-xl bg-[#F8F7FC] border border-[#DDD6FE]">
            <div className="bg-white p-3 rounded-xl border border-[#E4E1EE] shrink-0">
              <img
                src={whatsappState.qrCodeDataUrl}
                alt="WhatsApp Web QR code for linking personal device"
                className="w-52 h-52 block"
              />
            </div>
            <div className="space-y-2 text-sm text-[#334155]">
              <p className="font-semibold text-[#0F172A]">Scan with your phone</p>
              <ol className="list-decimal pl-5 space-y-1 text-xs text-[#475569]">
                <li>Open WhatsApp on your phone.</li>
                <li>Tap <strong>Linked Devices</strong>.</li>
                <li>Tap <strong>Link a Device</strong> and scan this QR code.</li>
              </ol>
              {whatsappState.qrExpiresAt && (
                <p className="text-xs text-[#64748B] tabular-nums">
                  Expires at {new Date(whatsappState.qrExpiresAt).toLocaleTimeString()}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Connected Account Info */}
        {whatsappState?.status === 'connected' && (
          <div className="p-4 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534] space-y-1">
            <p className="font-semibold">
              Connected: {whatsappState.accountName || 'Personal WhatsApp'}
              {whatsappState.accountPhone ? ` (${whatsappState.accountPhone})` : ''}
            </p>
            {whatsappState.connectedAt && (
              <p className="tabular-nums">
                Connected since {new Date(whatsappState.connectedAt).toLocaleString()}
              </p>
            )}
          </div>
        )}

        {/* Hibernated / Persisted Session Notice */}
        {whatsappState?.status === 'disconnected' && whatsappState?.hasPersistedSession && (
          <div className="p-3.5 rounded-xl bg-[#F5F3FF] border border-[#DDD6FE] text-xs text-[#4C1D95] space-y-1">
            <p className="font-semibold">
              Saved WhatsApp session ready to resume
              {whatsappState.accountPhone ? ` (${whatsappState.accountPhone})` : ''}
            </p>
            <p className="leading-relaxed">
              {whatsappState.message ||
                'Your WhatsApp Web session is saved on the worker. Click Resume WhatsApp Session below to reconnect without scanning a new QR code.'}
            </p>
          </div>
        )}

        {/* Connecting / QR pending feedback */}
        {(whatsappState?.status === 'connecting' || (whatsappState?.status === 'qr_ready' && !whatsappState.qrCodeDataUrl)) && (
          <div className="p-3.5 rounded-xl bg-[#F5F3FF] border border-[#DDD6FE] text-xs text-[#4C1D95] flex items-center gap-2.5">
            <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
            <span>
              {whatsappState.message ||
                (whatsappState.status === 'qr_ready'
                  ? 'Waiting for QR image from the WhatsApp worker...'
                  : 'Starting WhatsApp Web browser session... First launch or QR generation can take 15–45 seconds.')}
            </span>
          </div>
        )}

        {(whatsappState?.error || whatsappState?.status === 'error') && (
          <div className="p-3.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B] space-y-1.5">
            <p className="font-semibold">WhatsApp connection error</p>
            <p className="break-words leading-relaxed">
              {whatsappState.error || whatsappState.message || 'Unable to connect to the WhatsApp Web worker.'}
            </p>
          </div>
        )}

        {/* Inline test-message delivery confirmation (shows messageId only when confirmed) */}
        {lastTestResult && (
          <div
            className={`p-3.5 rounded-lg border text-xs space-y-1 ${
              lastTestResult.confirmed
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                : lastTestResult.status === 'unknown'
                ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#78350F]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
            }`}
          >
            <p className="font-semibold">
              {lastTestResult.confirmed
                ? 'Test message delivery confirmed'
                : lastTestResult.status === 'unknown'
                ? 'Test message delivery status unknown'
                : 'Test message not sent'}
            </p>
            {lastTestResult.confirmed ? (
              <div className="space-y-0.5 tabular-nums">
                {lastTestResult.messageId && (
                  <p className="font-mono break-all">Message ID: {lastTestResult.messageId}</p>
                )}
                {lastTestResult.recipient && <p>Recipient: +{lastTestResult.recipient}</p>}
                {lastTestResult.sentAt && <p>Confirmed at: {new Date(lastTestResult.sentAt).toLocaleString()}</p>}
              </div>
            ) : (
              <p className="break-words leading-relaxed">
                {lastTestResult.error ||
                  (lastTestResult.status === 'unknown'
                    ? 'Check your WhatsApp chat before retrying to avoid duplicate messages.'
                    : 'Delivery failed before confirmation.')}
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={onConnectWhatsApp}
            disabled={whatsappBusy || (whatsappState?.status === 'connecting' && !whatsappState?.message?.includes('restarting'))}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors disabled:opacity-60 whitespace-nowrap"
          >
            <QrCode className="w-4 h-4" />
            {whatsappBusy
              ? 'Connecting...'
              : whatsappState?.status === 'connecting' && !whatsappState?.message?.includes('restarting')
              ? 'Initializing Session...'
              : whatsappState?.status === 'connected' || whatsappState?.status === 'error'
              ? 'Reconnect Session'
              : whatsappState?.hasPersistedSession
              ? 'Resume WhatsApp Session'
              : 'Connect Personal WhatsApp'}
          </button>
          <button
            type="button"
            onClick={onRefreshWhatsApp}
            disabled={whatsappBusy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${whatsappBusy ? 'animate-spin' : ''}`} />
            Refresh Status / QR
          </button>
          <button
            type="button"
            onClick={onTestWhatsApp}
            disabled={testingWhatsApp || whatsappState?.status !== 'connected' || !phoneCheck.valid}
            title={whatsappState?.status !== 'connected' ? 'Connect WhatsApp first to send a test message' : undefined}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-50"
          >
            {testingWhatsApp ? (
              <RefreshCw className="w-3.5 h-3.5 text-[#6D28D9] animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5 text-[#6D28D9]" />
            )}
            {testingWhatsApp ? 'Sending Test...' : 'Test WhatsApp Message'}
          </button>
          {whatsappState?.status === 'connected' && (
            <>
              <button
                type="button"
                onClick={() => onDisconnectWhatsApp(false)}
                disabled={whatsappBusy}
                className="px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap"
              >
                Disconnect
              </button>
              <button
                type="button"
                onClick={() => setConfirmLogoutWaOpen(true)}
                disabled={whatsappBusy}
                className="px-3.5 py-2 rounded-lg border border-[#FECACA] text-xs font-medium text-[#B91C1C] hover:bg-[#FEF2F2] whitespace-nowrap"
              >
                Logout Device
              </button>
            </>
          )}
        </div>

        {/* Dedicated Per-User Recipient WhatsApp Number */}
        <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="wa-recipient" className="text-xs font-semibold text-[#0F172A]">
              Recipient WhatsApp Number (for your alerts)
            </label>
            <span className="text-[11px] font-medium text-[#6D28D9]">
              Active target: {validateRecipientPhone(settings.notificationPreferences.recipientPhone).formatted}
            </span>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="wa-recipient"
              type="tel"
              placeholder="e.g. +14155552671 (leave blank for self-chat)"
              value={draft.notificationPreferences.recipientPhone}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  notificationPreferences: {
                    ...draft.notificationPreferences,
                    recipientPhone: e.target.value,
                  },
                })
              }
              className={`flex-1 px-3 py-2 rounded-lg border text-sm bg-white focus:outline-none ${
                phoneCheck.valid
                  ? 'border-[#E4E1EE] focus:border-[#6D28D9]'
                  : 'border-[#FCA5A5] focus:border-[#DC2626]'
              }`}
            />
            <button
              type="button"
              onClick={handleSaveNormalized}
              disabled={savingSettings || !phoneCheck.valid}
              className="px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-50"
            >
              {savingSettings ? 'Saving...' : 'Save Recipient Number'}
            </button>
          </div>
          {!phoneCheck.valid ? (
            <p className="text-xs text-[#DC2626]">{phoneCheck.error}</p>
          ) : (
            <p className="text-[11px] text-[#64748B] leading-snug">
              Include country code (7–15 digits) to deliver alerts to a dedicated WhatsApp chat with audible phone ringtones, or leave blank to message yourself.
            </p>
          )}
        </div>
      </section>

      {/* Section 2: Gmail Settings */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
            <Mail className="w-5 h-5 text-[#6D28D9]" />
            Gmail Synchronization
          </h2>
          <span
            className={`text-xs font-semibold ${
              gmailTokenActive ? 'text-[#15803D]' : 'text-[#64748B]'
            }`}
          >
            {gmailTokenActive ? 'OAuth Active' : 'OAuth Authorization Needed'}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div>
            <p className="text-xs text-[#64748B]">Linked Gmail Account</p>
            <p className="font-medium text-[#0F172A] mt-0.5">
              {gmailMeta?.gmailAddress || 'Not linked yet'}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64748B]">Last Successful Sync</p>
            <p className="font-medium text-[#0F172A] mt-0.5 tabular-nums">
              {gmailMeta?.lastSyncTime ? new Date(gmailMeta.lastSyncTime).toLocaleString() : 'Never'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
          <label className="flex items-center gap-2.5 text-sm text-[#334155]">
            <input
              type="checkbox"
              checked={draft.syncPreferences.autoSyncEnabled}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  syncPreferences: { ...draft.syncPreferences, autoSyncEnabled: e.target.checked },
                })
              }
              className="rounded border-[#CCC6DE] accent-[#6D28D9]"
            />
            Auto-sync while open
          </label>
          <div>
            <label htmlFor="sync-interval" className="block text-xs text-[#64748B] mb-1">
              Sync interval (minutes)
            </label>
            <input
              id="sync-interval"
              type="number"
              min={1}
              max={60}
              value={draft.syncPreferences.intervalMinutes}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  syncPreferences: {
                    ...draft.syncPreferences,
                    intervalMinutes: Number(e.target.value) || 5,
                  },
                })
              }
              className="w-full px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-sm tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="sync-max" className="block text-xs text-[#64748B] mb-1">
              Max emails per sync
            </label>
            <input
              id="sync-max"
              type="number"
              min={5}
              max={50}
              value={draft.syncPreferences.maxEmailsPerSync}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  syncPreferences: {
                    ...draft.syncPreferences,
                    maxEmailsPerSync: Number(e.target.value) || 20,
                  },
                })
              }
              className="w-full px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-sm tabular-nums"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2.5 pt-2">
          <button
            type="button"
            onClick={onReconnectGmail}
            disabled={connectingGmail}
            className="px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
          >
            {connectingGmail
              ? 'Connecting Gmail...'
              : gmailMeta?.gmailAddress
              ? 'Reconnect or Switch Gmail Account'
              : 'Connect Gmail Account'}
          </button>
          <button
            type="button"
            onClick={() => onSyncNow(false)}
            disabled={syncing}
            className="px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap"
          >
            {syncing ? 'Syncing...' : 'Sync Now (Check New)'}
          </button>
          <button
            type="button"
            onClick={() => onSyncNow(true)}
            disabled={syncing}
            className="px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap"
          >
            {syncing ? 'Syncing...' : 'Full Inbox Resync'}
          </button>
        </div>
      </section>

      {/* Section 3: AI Settings */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-[#6D28D9]" />
          AI Classification &amp; Spam Detection
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="flex items-center gap-2.5 text-sm text-[#334155]">
            <input
              type="checkbox"
              checked={draft.aiPreferences.enabled}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  aiPreferences: { ...draft.aiPreferences, enabled: e.target.checked },
                })
              }
              className="accent-[#6D28D9]"
            />
            Enable Gemini AI classification
          </label>
          <label className="flex items-center gap-2.5 text-sm text-[#334155]">
            <input
              type="checkbox"
              checked={draft.aiPreferences.spamDetectionEnabled}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  aiPreferences: { ...draft.aiPreferences, spamDetectionEnabled: e.target.checked },
                })
              }
              className="accent-[#6D28D9]"
            />
            Enable phishing &amp; spam indicators
          </label>
          <div>
            <label htmlFor="ai-threshold" className="block text-xs text-[#64748B] mb-1 tabular-nums">
              Important alert threshold: {draft.aiPreferences.importanceThreshold}/100
            </label>
            <input
              id="ai-threshold"
              type="range"
              min={20}
              max={95}
              value={draft.aiPreferences.importanceThreshold}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  aiPreferences: {
                    ...draft.aiPreferences,
                    importanceThreshold: Number(e.target.value),
                  },
                })
              }
              className="w-full accent-[#6D28D9]"
            />
          </div>
          <div>
            <label htmlFor="ai-length" className="block text-xs text-[#64748B] mb-1">
              AI summary length
            </label>
            <select
              id="ai-length"
              value={draft.aiPreferences.summaryLength}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  aiPreferences: {
                    ...draft.aiPreferences,
                    summaryLength: e.target.value as 'short' | 'medium' | 'detailed',
                  },
                })
              }
              className="w-full px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-sm bg-white"
            >
              <option value="short">Short (1 crisp sentence)</option>
              <option value="medium">Medium (2 sentences)</option>
              <option value="detailed">Detailed (3–4 sentences)</option>
            </select>
          </div>
        </div>
      </section>

      {/* Section 4: Notification Preferences (Web Push, Sound & Priority Rules) */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
              <Bell className="w-5 h-5 text-[#6D28D9]" />
              Desktop, Mobile Push &amp; Alert Preferences
            </h2>
            <p className="text-xs text-[#64748B] mt-1">
              Receive real-time banners, sound alerts, and OS push notifications on desktop, Android Chrome, and installed iPhone Home Screen web apps.
            </p>
          </div>
          <span
            className={`text-xs font-semibold ${
              pushSubscribed && pushCapabilities.permission === 'granted'
                ? 'text-[#15803D]'
                : pushCapabilities.permission === 'granted'
                  ? 'text-[#15803D]'
                  : pushCapabilities.isInIframe && pushCapabilities.permission === 'denied'
                    ? 'text-[#B45309]'
                    : pushCapabilities.permission === 'denied'
                      ? 'text-[#DC2626]'
                      : 'text-[#64748B]'
            }`}
          >
            {pushSubscribed && pushCapabilities.permission === 'granted'
              ? 'Push Active'
              : pushCapabilities.permission === 'granted'
                ? pushConfigured
                  ? 'Permission Granted'
                  : 'Browser Alerts Active'
                : pushCapabilities.isInIframe && pushCapabilities.permission === 'denied'
                  ? 'Preview Frame Blocked'
                  : pushCapabilities.permission === 'denied'
                    ? 'Permission Blocked'
                    : pushCapabilities.requiresIOSInstall
                      ? 'Install on iPhone Required'
                      : !pushCapabilities.supported
                        ? 'Not Supported'
                        : 'Not Enabled'}
          </span>
        </div>

        {/* Browser Push Status & Controls */}
        <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {pushSubscribed && pushCapabilities.permission === 'granted' ? (
              <button
                type="button"
                onClick={onDisablePush}
                disabled={pushBusy}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155] hover:bg-[#FEF2F2] hover:text-[#B91C1C] transition-colors whitespace-nowrap disabled:opacity-60"
              >
                <BellOff className="w-4 h-4" />
                {pushBusy ? 'Disabling...' : 'Disable Push Notifications'}
              </button>
            ) : pushCapabilities.permission === 'granted' && !pushConfigured ? (
              <span className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] text-xs font-semibold text-[#15803D] whitespace-nowrap">
                <BellRing className="w-4 h-4" />
                Browser Notifications Allowed
              </span>
            ) : pushCapabilities.permission === 'denied' && pushCapabilities.isInIframe ? (
              <a
                href={typeof window !== 'undefined' ? window.location.href : '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-4 h-4" />
                Open in New Tab to Enable
              </a>
            ) : pushCapabilities.permission === 'denied' ? (
              <>
                <button
                  type="button"
                  disabled
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-xs font-medium text-[#991B1B] whitespace-nowrap opacity-80 cursor-not-allowed"
                >
                  <BellOff className="w-4 h-4" />
                  Blocked in Browser
                </button>
                <button
                  type="button"
                  onClick={onRefreshPushStatus}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#6D28D9]" />
                  Re-check Permission
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onEnablePush}
                disabled={pushBusy || !pushCapabilities.supported}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <BellRing className="w-4 h-4" />
                {pushBusy ? 'Enabling...' : 'Enable Notifications'}
              </button>
            )}
            <button
              type="button"
              onClick={onTestPush}
              disabled={testingPush || pushCapabilities.permission !== 'granted'}
              title={
                pushCapabilities.permission !== 'granted'
                  ? 'Allow browser notifications first'
                  : undefined
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <Bell className="w-3.5 h-3.5 text-[#6D28D9]" />
              {testingPush ? 'Sending...' : 'Test Notification'}
            </button>
            <PWAInstallButton />
          </div>

          {pushCapabilities.permission === 'denied' && pushCapabilities.isInIframe && (
            <p className="text-xs text-[#78350F] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg p-2.5 leading-relaxed">
              Browser notification permissions cannot be changed inside an embedded preview frame. Click <strong>Open in New Tab to Enable</strong> above (or open your deployed site directly) to grant OS push permission. In-app banners and alert sounds still work right here.
            </p>
          )}
          {pushCapabilities.permission === 'denied' && !pushCapabilities.isInIframe && (
            <p className="text-xs text-[#991B1B] leading-relaxed">
              Notifications are blocked by your browser for this site. Click the site settings/lock icon in your address bar, change <strong>Notifications</strong> to <strong>Allow</strong>, then click <strong>Re-check Permission</strong> (or refresh).
            </p>
          )}
          {pushCapabilities.requiresIOSInstall && (
            <p className="text-xs text-[#4C1D95] leading-relaxed">
              On iPhone or iPad, tap <strong>Share → Add to Home Screen</strong> in Safari, then open the installed app to enable Web Push notifications.
            </p>
          )}
          {pushError && (
            <p className="text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg p-2.5 leading-relaxed">
              {pushError}
            </p>
          )}
          {!pushConfigured && (
            <p className="text-xs text-[#78350F] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg p-2.5 leading-relaxed">
              Server VAPID keys are not configured yet. In-app alert banners, sounds, and foreground browser alerts work when permitted; set <code className="font-mono">VAPID_PUBLIC_KEY</code>, <code className="font-mono">VAPID_PRIVATE_KEY</code>, and <code className="font-mono">VAPID_SUBJECT</code> in server secrets to activate background Web Push delivery when the app is closed.
            </p>
          )}
        </div>

        {/* Sound Controls */}
        <div className="space-y-3 pt-1 border-t border-[#E4E1EE]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2.5 text-sm font-medium text-[#0F172A]">
              <input
                type="checkbox"
                checked={draft.notificationPreferences.soundEnabled}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    notificationPreferences: {
                      ...draft.notificationPreferences,
                      soundEnabled: e.target.checked,
                    },
                  })
                }
                className="accent-[#6D28D9]"
              />
              Enable notification sound
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onTestSound(draft.notificationPreferences.soundPreset, false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap"
              >
                <Volume2 className="w-3.5 h-3.5 text-[#6D28D9]" />
                Test Sound
              </button>
              <button
                type="button"
                onClick={() => onTestSound(draft.notificationPreferences.criticalSoundPreset, true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#FECACA] text-xs font-medium text-[#B91C1C] hover:bg-[#FEF2F2] whitespace-nowrap"
              >
                <Volume2 className="w-3.5 h-3.5" />
                Test Critical Sound
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="standard-sound" className="block text-xs text-[#64748B] mb-1">
                Standard email sound (Important / Normal)
              </label>
              <select
                id="standard-sound"
                value={draft.notificationPreferences.soundPreset}
                disabled={!draft.notificationPreferences.soundEnabled}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    notificationPreferences: {
                      ...draft.notificationPreferences,
                      soundPreset: e.target.value as SoundPreset,
                    },
                  })
                }
                className="w-full px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-sm bg-white disabled:opacity-50"
              >
                {STANDARD_SOUND_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="critical-sound" className="block text-xs text-[#64748B] mb-1">
                Critical email alert sound
              </label>
              <select
                id="critical-sound"
                value={draft.notificationPreferences.criticalSoundPreset}
                disabled={!draft.notificationPreferences.soundEnabled}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    notificationPreferences: {
                      ...draft.notificationPreferences,
                      criticalSoundPreset: e.target.value as CriticalSoundPreset,
                    },
                  })
                }
                className="w-full px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-sm bg-white disabled:opacity-50"
              >
                {CRITICAL_SOUND_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Priority Alert Toggles */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm text-[#334155] pt-2 border-t border-[#E4E1EE]">
          <label className="flex items-center gap-2.5">
            <input
              type="checkbox"
              checked={draft.notificationPreferences.criticalAlerts}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  notificationPreferences: {
                    ...draft.notificationPreferences,
                    criticalAlerts: e.target.checked,
                  },
                })
              }
              className="accent-[#6D28D9]"
            />
            Critical Email Alerts
          </label>
          <label className="flex items-center gap-2.5">
            <input
              type="checkbox"
              checked={draft.notificationPreferences.importantAlerts}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  notificationPreferences: {
                    ...draft.notificationPreferences,
                    importantAlerts: e.target.checked,
                  },
                })
              }
              className="accent-[#6D28D9]"
            />
            Important Email Alerts
          </label>
          <label className="flex items-center gap-2.5">
            <input
              type="checkbox"
              checked={draft.notificationPreferences.normalAlerts}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  notificationPreferences: {
                    ...draft.notificationPreferences,
                    normalAlerts: e.target.checked,
                  },
                })
              }
              className="accent-[#6D28D9]"
            />
            Normal Email Alerts (optional)
          </label>
          <label className="flex items-center gap-2.5">
            <input
              type="checkbox"
              checked={draft.notificationPreferences.autoSend}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  notificationPreferences: {
                    ...draft.notificationPreferences,
                    autoSend: e.target.checked,
                  },
                })
              }
              className="accent-[#6D28D9]"
            />
            Auto-send WhatsApp alerts after sync
          </label>
          <label className="flex items-center gap-2.5 sm:col-span-2">
            <input
              type="checkbox"
              checked={draft.notificationPreferences.quietHoursEnabled}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  notificationPreferences: {
                    ...draft.notificationPreferences,
                    quietHoursEnabled: e.target.checked,
                  },
                })
              }
              className="accent-[#6D28D9]"
            />
            Quiet hours for Important WhatsApp alerts (Spam never triggers alerts or sounds)
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            <label htmlFor="qh-start" className="block text-xs text-[#64748B] mb-1">
              Quiet hours start
            </label>
            <input
              id="qh-start"
              type="time"
              value={draft.notificationPreferences.quietHoursStart}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  notificationPreferences: {
                    ...draft.notificationPreferences,
                    quietHoursStart: e.target.value,
                  },
                })
              }
              className="w-full px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-sm tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="qh-end" className="block text-xs text-[#64748B] mb-1">
              Quiet hours end
            </label>
            <input
              id="qh-end"
              type="time"
              value={draft.notificationPreferences.quietHoursEnd}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  notificationPreferences: {
                    ...draft.notificationPreferences,
                    quietHoursEnd: e.target.value,
                  },
                })
              }
              className="w-full px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-sm tabular-nums"
            />
          </div>
        </div>
      </section>

      {/* Section 5: Privacy & Account */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-[#0F172A]">Privacy &amp; Data Controls</h2>
        <div className="space-y-2.5 text-sm text-[#334155]">
          <label className="flex items-center gap-2.5">
            <input
              type="checkbox"
              checked={draft.privacyPreferences.storeFullBody}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  privacyPreferences: {
                    ...draft.privacyPreferences,
                    storeFullBody: e.target.checked,
                  },
                })
              }
              className="accent-[#6D28D9]"
            />
            Store full plain-text email bodies in Firestore (unchecked stores summaries &amp; previews only)
          </label>
          <label className="flex items-center gap-2.5">
            <input
              type="checkbox"
              checked={draft.privacyPreferences.redactSensitivePreview}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  privacyPreferences: {
                    ...draft.privacyPreferences,
                    redactSensitivePreview: e.target.checked,
                  },
                })
              }
              className="accent-[#6D28D9]"
            />
            Automatically redact card numbers and OTP codes from stored previews
          </label>
        </div>

        <div className="pt-3 border-t border-[#E4E1EE] flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-xs font-medium text-[#B91C1C] hover:bg-[#FEE2E2] whitespace-nowrap"
          >
            <Trash2 className="w-4 h-4" />
            Delete Application Data
          </button>
        </div>

        <p className="text-xs text-[#64748B] pt-1">
          Support &amp; full account deletion requests:{' '}
          <a
            href="mailto:inbox2whatsapp.support@gmail.com"
            className="font-medium text-[#6D28D9] hover:underline"
          >
            inbox2whatsapp.support@gmail.com
          </a>
        </p>
      </section>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Delete all application data?"
        description="This permanently deletes your synced email metadata, AI classifications, WhatsApp notification history, and saved settings from Firestore. Your actual Gmail inbox is never modified."
        confirmLabel="Delete My Data"
        destructive
        busy={deletingData}
        onConfirm={handleDeleteConfirm}
        onCancel={() => setConfirmDeleteOpen(false)}
      />

      <ConfirmDialog
        open={confirmLogoutWaOpen}
        title="Log out linked WhatsApp device?"
        description="This unlinks your personal WhatsApp Web session from the worker. You will need to scan a new QR code to reconnect."
        confirmLabel="Log Out Device"
        destructive
        busy={whatsappBusy}
        onConfirm={() => {
          setConfirmLogoutWaOpen(false);
          onDisconnectWhatsApp(true);
        }}
        onCancel={() => setConfirmLogoutWaOpen(false)}
      />
    </div>
  );
}
