import { useEffect, useState } from 'react';
import {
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
  SlidersHorizontal,
  Plus,
  X,
  Activity,
  Link2,
  Unlink,
  Smartphone,
  Copy,
  Check,
} from 'lucide-react';
import type {
  AlertRulesPreferences,
  CriticalSoundPreset,
  GmailConnectionMeta,
  SoundPreset,
  UserSettings,
  WhatsAppAdminDiagnosticsReport,
  WhatsAppLiveState,
} from '../types/app';
import {
  CRITICAL_SOUND_OPTIONS,
  STANDARD_SOUND_OPTIONS,
} from '../utils/notificationSound';
import {
  MAX_ALERT_RULES_PER_LIST,
  normalizeKeywordRule,
  normalizeMutedDomainRule,
  normalizeVipSenderRule,
} from '../utils/alertRules';
import type { BrowserPushCapabilities } from '../utils/pushNotifications';
import {
  formatPairingCode,
  validatePairingPhone,
  validateRecipientPhone,
} from '../utils/phone';
import type {
  BackendCompanyGmailStatus,
  CompanyDepartment,
  CompanyRoutingRule,
  CompanyWorkspace,
} from '../types/company';
import { PWAInstallButton } from './PWAInstallButton';
import { ConfirmDialog } from './ConfirmDialog';
import { CompanyRoutingTab } from './company/CompanyRoutingTab';

export interface SettingsCompanyContext {
  company: CompanyWorkspace;
  departments: CompanyDepartment[];
  rules: CompanyRoutingRule[];
  isCompanyAdmin: boolean;
  gmailBackendStatus: BackendCompanyGmailStatus | null;
  connectingGmail: boolean;
  syncingGmail: boolean;
  onConnectSharedGmail: () => void;
  onDisconnectSharedGmail: () => void;
  onSyncSharedGmail: (force?: boolean) => void;
  onUpdateChannelSettings: (updates: {
    whatsappNotificationsEnabled?: boolean;
    emailNotificationsEnabled?: boolean;
  }) => Promise<void>;
  onCreateDepartment: (input: { name: string; description: string; isDefault: boolean }) => Promise<void>;
  onUpdateDepartment: (
    deptId: string,
    updates: Partial<Pick<CompanyDepartment, 'name' | 'description' | 'isDefault' | 'active'>>
  ) => Promise<void>;
  onDeleteDepartment: (deptId: string) => Promise<void>;
  onSaveRule: (
    rule: Omit<CompanyRoutingRule, 'ruleId' | 'companyId'> & { ruleId?: string }
  ) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
  onSaveCompanyAlertRules: (rules: AlertRulesPreferences) => Promise<void>;
}

export interface WhatsAppTestResult {
  confirmed: boolean;
  status: 'sent' | 'failed' | 'unknown';
  messageId?: string;
  recipient?: string;
  sentAt?: string;
  error?: string;
  resumed?: boolean;
  resuming?: boolean;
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
  pairingBusy?: boolean;
  testingWhatsApp: boolean;
  savingSettings: boolean;
  onSaveSettings: (next: UserSettings) => void;
  onSyncNow: (force?: boolean) => void;
  onReconnectGmail: () => void;
  onConnectWhatsApp: () => void;
  onRequestPairingCode?: (phoneNumber: string) => void;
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
  isAdmin?: boolean;
  adminConfigured?: boolean;
  adminDiagnostics?: WhatsAppAdminDiagnosticsReport | null;
  adminDiagBusy?: boolean;
  adminDiagError?: string | null;
  onRunAdminDiagnostics?: (options: { probeBrowser: boolean }) => void;
  companyContext?: SettingsCompanyContext | null;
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
  pairingBusy = false,
  testingWhatsApp,
  savingSettings,
  onSaveSettings,
  onSyncNow,
  onReconnectGmail,
  onConnectWhatsApp,
  onRequestPairingCode,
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
  isAdmin = false,
  adminConfigured = true,
  adminDiagnostics = null,
  adminDiagBusy = false,
  adminDiagError = null,
  onRunAdminDiagnostics,
  companyContext = null,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<UserSettings>(settings);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmLogoutWaOpen, setConfirmLogoutWaOpen] = useState(false);
  const [deletingData, setDeletingData] = useState(false);
  const [pairingPhoneInput, setPairingPhoneInput] = useState('');
  const [copiedPairingCode, setCopiedPairingCode] = useState(false);

  const [vipInput, setVipInput] = useState('');
  const [mutedDomainInput, setMutedDomainInput] = useState('');
  const [priorityKeywordInput, setPriorityKeywordInput] = useState('');
  const [muteKeywordInput, setMuteKeywordInput] = useState('');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const pairingPhoneCheck = validatePairingPhone(pairingPhoneInput);
  const displayPairingCode = formatPairingCode(whatsappState?.pairingCode);

  const handleCopyPairingCode = async () => {
    const rawCode = String(whatsappState?.pairingCode || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (!rawCode) return;
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopiedPairingCode(true);
      window.setTimeout(() => setCopiedPairingCode(false), 2000);
    } catch {
      // Fallback for clipboard-restricted iframes
      const el = document.createElement('textarea');
      el.value = rawCode;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      try {
        document.execCommand('copy');
        setCopiedPairingCode(true);
        window.setTimeout(() => setCopiedPairingCode(false), 2000);
      } finally {
        document.body.removeChild(el);
      }
    }
  };

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const addAlertRule = (
    field: keyof AlertRulesPreferences,
    rawValue: string,
    normalizer: (raw: string) => string | null,
    invalidMessage: string,
    clearInput: () => void
  ) => {
    setRuleError(null);
    const current = draft.alertRules[field];
    if (current.length >= MAX_ALERT_RULES_PER_LIST) {
      setRuleError(`Maximum ${MAX_ALERT_RULES_PER_LIST} rules reached for this list.`);
      return;
    }
    const normalized = normalizer(rawValue);
    if (!normalized) {
      setRuleError(invalidMessage);
      return;
    }
    if (current.some((item) => item.toLowerCase() === normalized.toLowerCase())) {
      setRuleError(`"${normalized}" is already in this list.`);
      return;
    }
    setDraft({
      ...draft,
      alertRules: {
        ...draft.alertRules,
        [field]: [...current, normalized],
      },
    });
    clearInput();
  };

  const removeAlertRule = (field: keyof AlertRulesPreferences, valueToRemove: string) => {
    setRuleError(null);
    setDraft({
      ...draft,
      alertRules: {
        ...draft.alertRules,
        [field]: draft.alertRules[field].filter((item) => item !== valueToRemove),
      },
    });
  };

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
    if (
      companyContext?.isCompanyAdmin &&
      JSON.stringify(normalizedSettings.alertRules) !== JSON.stringify(companyContext.company.alertRules)
    ) {
      void companyContext.onSaveCompanyAlertRules(normalizedSettings.alertRules);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Settings</h1>
          <p className="text-sm text-[#64748B] mt-0.5">
            Configure your Gmail connection, WhatsApp phone pairing session, recipient number, AI rules, and privacy.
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

      {/* Section 1: WhatsApp Connection (Phone Number Pairing Code Only) */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
              <Smartphone className="w-5 h-5 text-[#6D28D9]" />
              WhatsApp Connection (Phone Pairing Code)
            </h2>
            <p className="text-xs text-[#64748B] mt-1">
              Link the primary WhatsApp account using an 8-character pairing code on the existing whatsapp-web.js singleton client.
            </p>
          </div>
          <span
            className={`text-xs font-semibold ${
              whatsappState?.status === 'connected'
                ? 'text-[#15803D]'
                : whatsappState?.status === 'error'
                ? 'text-[#DC2626]'
                : whatsappState?.status === 'pairing_code_ready' ||
                  whatsappState?.status === 'connecting'
                ? 'text-[#6D28D9]'
                : 'text-[#0F172A]'
            }`}
          >
            {whatsappState?.status === 'connected'
              ? 'Connected'
              : whatsappState?.status === 'pairing_code_ready'
              ? 'Pairing Code Ready'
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
              This app does not display fake pairing codes or simulate delivery. Running real personal WhatsApp Web sessions requires a persistent Node.js server with headless Chromium and durable disk storage. Deploy the included <code className="font-mono bg-[#EDE9FE] px-1 py-0.5 rounded">whatsapp-service/</code> Docker service and set these environment secrets:
            </p>
            <ul className="list-disc pl-5 space-y-1 font-mono text-[11px] text-[#4C1D95]">
              <li>WHATSAPP_SERVICE_URL=https://your-whatsapp-worker.example.com</li>
              <li>WHATSAPP_SERVICE_SECRET=your-shared-secret</li>
            </ul>
          </div>
        )}

        {/* Phone Number Pairing Code Interface */}
        {whatsappState?.status !== 'connected' && (
          <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#DDD6FE] space-y-3.5">
            {!isAdmin ? (
              adminConfigured ? (
                <p className="text-xs text-[#475569] leading-relaxed">
                  <strong>Administrator access required:</strong> Only an authorized administrator can generate a WhatsApp Phone Number Pairing Code. Ask your workspace admin to link the primary WhatsApp number.
                </p>
              ) : (
                <p className="text-xs text-[#78350F] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg p-3 leading-relaxed">
                  <strong>Administrator access is not configured yet:</strong> Set the server-side{' '}
                  <code className="font-mono bg-[#FEF3C7] px-1 py-0.5 rounded">ADMIN_EMAILS</code> environment variable to your verified administrator email address, restart the server, and reload this page to unlock WhatsApp Phone Number Pairing Code linking.
                </p>
              )
            ) : (
              <>
                <div className="space-y-1">
                  <label htmlFor="wa-pairing-phone" className="text-xs font-semibold text-[#0F172A]">
                    Primary WhatsApp Phone Number (with country code)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="wa-pairing-phone"
                      type="tel"
                      placeholder="e.g. +14155552671 or +919876543210"
                      value={pairingPhoneInput}
                      onChange={(e) => setPairingPhoneInput(e.target.value)}
                      disabled={pairingBusy}
                      className={`flex-1 px-3 py-2 rounded-lg border text-sm bg-white focus:outline-none ${
                        !pairingPhoneInput || pairingPhoneCheck.valid
                          ? 'border-[#E4E1EE] focus:border-[#6D28D9]'
                          : 'border-[#FCA5A5] focus:border-[#DC2626]'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => onRequestPairingCode?.(pairingPhoneCheck.normalized)}
                      disabled={pairingBusy || whatsappBusy || !pairingPhoneCheck.valid}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] transition-colors disabled:opacity-60 whitespace-nowrap"
                    >
                      {pairingBusy ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          Generating Code...
                        </>
                      ) : (
                        <>
                          <Smartphone className="w-3.5 h-3.5" />
                          Request Pairing Code
                        </>
                      )}
                    </button>
                  </div>
                  {pairingPhoneInput && !pairingPhoneCheck.valid && (
                    <p className="text-[11px] text-[#DC2626]">{pairingPhoneCheck.error}</p>
                  )}
                  <p className="text-[11px] text-[#64748B]">
                    Uses your existing singleton WhatsApp client and preserves <code className="font-mono">/data/sessions</code>. Connection is marked complete only after WhatsApp emits <code className="font-mono">ready</code>. Pairing codes do not fix Puppeteer browser socket startup timeouts.
                  </p>
                </div>

                {/* Generated 8-character pairing code display */}
                {whatsappState?.status === 'pairing_code_ready' && whatsappState.pairingCode && (
                  <div className="p-4 rounded-xl bg-white border border-[#DDD6FE] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-[11px] font-medium uppercase tracking-wide text-[#64748B]">
                          8-Character Pairing Code
                          {whatsappState.pairingPhoneMasked ? ` · ${whatsappState.pairingPhoneMasked}` : ''}
                        </p>
                        <p
                          className="text-2xl sm:text-3xl font-bold font-mono tracking-[0.22em] text-[#4C1D95] mt-1 select-all tabular-nums"
                          data-testid="whatsapp-pairing-code"
                        >
                          {displayPairingCode}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyPairingCode()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#DDD6FE] bg-[#F5F3FF] text-[#4C1D95] text-xs font-semibold hover:bg-[#EDE9FE] transition-colors whitespace-nowrap"
                      >
                        {copiedPairingCode ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#15803D]" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy Code
                          </>
                        )}
                      </button>
                    </div>
                    <div className="p-3 rounded-lg bg-[#F5F3FF] border border-[#EDE9FE] text-xs text-[#334155] space-y-1">
                      <p className="font-semibold text-[#0F172A]">Link instructions</p>
                      <p className="leading-relaxed">
                        WhatsApp Mobile → Linked Devices → Link a device → Link with phone number instead → Enter pairing code.
                      </p>
                    </div>
                    {whatsappState.pairingCodeExpiresAt && (
                      <p className="text-[11px] text-[#64748B] tabular-nums">
                        Code refreshes every 3 minutes · Current code valid until{' '}
                        {new Date(whatsappState.pairingCodeExpiresAt).toLocaleTimeString()}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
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
              Saved WhatsApp session paused to save memory — auto-resumes on send
              {whatsappState.accountPhone ? ` (${whatsappState.accountPhone})` : ''}
            </p>
            <p className="leading-relaxed">
              {whatsappState.message ||
                'Your WhatsApp Web session is saved on disk. When a new alert arrives or you send a test message, the worker wakes this session automatically, or click Resume WhatsApp Session below now.'}
            </p>
          </div>
        )}

        {/* Connecting / pending feedback */}
        {whatsappState?.status === 'connecting' && (
          <div className="p-3.5 rounded-xl bg-[#F5F3FF] border border-[#DDD6FE] text-xs text-[#4C1D95] flex items-center gap-2.5">
            <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
            <span>
              {whatsappState.message ||
                'Initializing WhatsApp Web browser page for phone pairing code... First launch can take 15–45 seconds.'}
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
                ? lastTestResult.resumed
                  ? 'Saved WhatsApp session auto-resumed and test message delivered'
                  : 'Test message delivery confirmed'
                : lastTestResult.resuming
                ? 'Saved WhatsApp session is resuming in the background'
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
          {(whatsappState?.hasPersistedSession || whatsappState?.status === 'connected') && (
            <button
              type="button"
              onClick={onConnectWhatsApp}
              disabled={whatsappBusy || pairingBusy || (whatsappState?.status === 'connecting' && !whatsappState?.message?.includes('restarting'))}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              <Smartphone className="w-4 h-4" />
              {whatsappBusy
                ? 'Connecting...'
                : whatsappState?.status === 'connecting' && !whatsappState?.message?.includes('restarting')
                ? 'Initializing Session...'
                : whatsappState?.status === 'connected' || whatsappState?.status === 'error'
                ? 'Reconnect Session'
                : 'Resume WhatsApp Session'}
            </button>
          )}
          <button
            type="button"
            onClick={onRefreshWhatsApp}
            disabled={whatsappBusy || pairingBusy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${whatsappBusy ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
          <button
            type="button"
            onClick={onTestWhatsApp}
            disabled={
              testingWhatsApp ||
              (whatsappState?.status !== 'connected' && !whatsappState?.hasPersistedSession) ||
              !phoneCheck.valid
            }
            title={
              whatsappState?.status !== 'connected' && !whatsappState?.hasPersistedSession
                ? 'Connect WhatsApp first to send a test message'
                : undefined
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-50"
          >
            {testingWhatsApp ? (
              <RefreshCw className="w-3.5 h-3.5 text-[#6D28D9] animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5 text-[#6D28D9]" />
            )}
            {testingWhatsApp
              ? whatsappState?.status !== 'connected' && whatsappState?.hasPersistedSession
                ? 'Resuming & Sending...'
                : 'Sending Test...'
              : whatsappState?.status !== 'connected' && whatsappState?.hasPersistedSession
              ? 'Resume & Test WhatsApp'
              : 'Test WhatsApp Message'}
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

      {/* Section 2B: Shared Company Gmail, Departments & Email Routing Rules */}
      {companyContext && (
        <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
                <Mail className="w-5 h-5 text-[#6D28D9]" />
                Shared Company Gmail &amp; Routing ({companyContext.company.name})
              </h2>
              <p className="text-xs text-[#64748B] mt-1">
                Connect the organization&apos;s shared Gmail inbox once. Incoming mail is routed automatically to one department and tracked for individual employee acknowledgement.
              </p>
            </div>
            {(() => {
              const label =
                companyContext.syncingGmail || companyContext.gmailBackendStatus?.syncState === 'syncing'
                  ? 'Syncing'
                  : companyContext.gmailBackendStatus?.syncState === 'failed' ||
                    companyContext.company.gmailMeta.connectionStatus === 'error'
                  ? 'Failed'
                  : companyContext.gmailBackendStatus?.tokenActive
                  ? 'Connected'
                  : 'Disconnected';
              const tone =
                label === 'Connected'
                  ? 'text-[#15803D]'
                  : label === 'Syncing'
                  ? 'text-[#6D28D9]'
                  : label === 'Failed'
                  ? 'text-[#DC2626]'
                  : 'text-[#64748B]';
              return (
                <div className="text-right">
                  <span className={`text-xs font-semibold ${tone}`}>{label}</span>
                  {companyContext.gmailBackendStatus?.hasRefreshToken && (
                    <p className="text-[10px] text-[#64748B] mt-0.5">Encrypted auto-refresh active</p>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-xs text-[#64748B]">Shared Inbox Address</p>
              <p className="font-medium text-[#0F172A] mt-0.5">
                {companyContext.company.gmailMeta.gmailAddress ||
                  companyContext.gmailBackendStatus?.gmailAddress ||
                  'Not linked yet'}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#64748B]">Last Successful Sync</p>
              <p className="font-medium text-[#0F172A] mt-0.5 tabular-nums">
                {companyContext.company.gmailMeta.lastSyncTime
                  ? new Date(companyContext.company.gmailMeta.lastSyncTime).toLocaleString()
                  : 'Never'}
              </p>
            </div>
          </div>

          {companyContext.company.gmailMeta.lastError && (
            <p className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">
              {companyContext.company.gmailMeta.lastError}
            </p>
          )}

          {companyContext.isCompanyAdmin && (
            <>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={companyContext.onConnectSharedGmail}
                  disabled={companyContext.connectingGmail}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  {companyContext.connectingGmail
                    ? 'Connecting...'
                    : companyContext.gmailBackendStatus?.tokenActive
                      ? 'Reconnect Shared Gmail'
                      : 'Connect Shared Gmail'}
                </button>
                {companyContext.gmailBackendStatus?.tokenActive && (
                  <>
                    <button
                      type="button"
                      onClick={() => companyContext.onSyncSharedGmail(false)}
                      disabled={companyContext.syncingGmail}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${companyContext.syncingGmail ? 'animate-spin' : ''}`} />
                      {companyContext.syncingGmail ? 'Syncing...' : 'Sync Shared Mail'}
                    </button>
                    <button
                      type="button"
                      onClick={companyContext.onDisconnectSharedGmail}
                      disabled={companyContext.syncingGmail || companyContext.connectingGmail}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#475569] hover:bg-[#FEF2F2] hover:text-[#B91C1C] hover:border-[#FECACA] whitespace-nowrap disabled:opacity-60"
                    >
                      <Unlink className="w-3.5 h-3.5" />
                      Disconnect
                    </button>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-5 pt-1 text-xs text-[#334155]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={companyContext.company.whatsappNotificationsEnabled}
                    onChange={(e) =>
                      void companyContext.onUpdateChannelSettings({
                        whatsappNotificationsEnabled: e.target.checked,
                      })
                    }
                    className="accent-[#6D28D9]"
                  />
                  Send routed alerts via WhatsApp
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={companyContext.company.emailNotificationsEnabled}
                    onChange={(e) =>
                      void companyContext.onUpdateChannelSettings({
                        emailNotificationsEnabled: e.target.checked,
                      })
                    }
                    className="accent-[#6D28D9]"
                  />
                  Send routed alerts via Email{' '}
                  {companyContext.gmailBackendStatus &&
                    !companyContext.gmailBackendStatus.emailNotificationsConfigured && (
                      <span className="text-[#B45309]">(set RESEND_API_KEY &amp; COMPANY_EMAIL_FROM)</span>
                    )}
                </label>
              </div>
            </>
          )}

          <div className="pt-2 border-t border-[#F1F5F9]">
            <CompanyRoutingTab
              company={companyContext.company}
              departments={companyContext.departments}
              rules={companyContext.rules}
              isCompanyAdmin={companyContext.isCompanyAdmin}
              showAlertRules={false}
              onCreateDepartment={companyContext.onCreateDepartment}
              onUpdateDepartment={companyContext.onUpdateDepartment}
              onDeleteDepartment={companyContext.onDeleteDepartment}
              onSaveRule={companyContext.onSaveRule}
              onDeleteRule={companyContext.onDeleteRule}
            />
          </div>
        </section>
      )}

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

      {/* Section 4B: VIP Senders, Muted Domains & Keyword Alert Rules */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
              <SlidersHorizontal className="w-5 h-5 text-[#6D28D9]" />
              VIP Senders, Muted Domains &amp; Keyword Rules
            </h2>
            <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
              Customize which emails trigger instant alerts or stay quiet. Precedence: Spam is always blocked first, then Muted Domains and Mute Keywords suppress alerts, and finally VIP Senders and Priority Keywords boost alerts above quiet hours.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSaveNormalized}
            disabled={savingSettings || !phoneCheck.valid || !hasUnsavedChanges}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {savingSettings ? 'Saving...' : 'Save Rules'}
          </button>
        </div>

        {ruleError && (
          <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
            {ruleError}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* VIP Senders */}
          <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="rule-vip-sender" className="text-xs font-semibold text-[#0F172A]">
                VIP Senders (Always Alert)
              </label>
              <span className="text-[11px] text-[#64748B] tabular-nums">
                {draft.alertRules.vipSenders.length}/{MAX_ALERT_RULES_PER_LIST}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                id="rule-vip-sender"
                type="text"
                value={vipInput}
                onChange={(e) => setVipInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addAlertRule(
                      'vipSenders',
                      vipInput,
                      normalizeVipSenderRule,
                      'Enter a valid email address (boss@company.com) or @domain.com.',
                      () => setVipInput('')
                    );
                  }
                }}
                placeholder="ceo@company.com or @bank.com"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#6D28D9]/20"
              />
              <button
                type="button"
                onClick={() =>
                  addAlertRule(
                    'vipSenders',
                    vipInput,
                    normalizeVipSenderRule,
                    'Enter a valid email address (boss@company.com) or @domain.com.',
                    () => setVipInput('')
                  )
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#DDD6FE] bg-white text-xs font-medium text-[#5B21B6] hover:bg-[#EDE9FE] whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 min-h-[28px]">
              {draft.alertRules.vipSenders.length === 0 ? (
                <span className="text-[11px] text-[#64748B]">No VIP senders configured.</span>
              ) : (
                draft.alertRules.vipSenders.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    onClick={() => removeAlertRule('vipSenders', entry)}
                    aria-label={`Remove VIP sender ${entry}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-[#DDD6FE] text-xs text-[#4C1D95] hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#991B1B] transition-colors"
                  >
                    <span>{entry}</span>
                    <X className="w-3 h-3" />
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Muted Domains */}
          <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="rule-muted-domain" className="text-xs font-semibold text-[#0F172A]">
                Muted Domains (Suppress Alerts)
              </label>
              <span className="text-[11px] text-[#64748B] tabular-nums">
                {draft.alertRules.mutedDomains.length}/{MAX_ALERT_RULES_PER_LIST}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                id="rule-muted-domain"
                type="text"
                value={mutedDomainInput}
                onChange={(e) => setMutedDomainInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addAlertRule(
                      'mutedDomains',
                      mutedDomainInput,
                      normalizeMutedDomainRule,
                      'Enter a valid domain such as newsletter.example.com.',
                      () => setMutedDomainInput('')
                    );
                  }
                }}
                placeholder="marketing.example.com"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#6D28D9]/20"
              />
              <button
                type="button"
                onClick={() =>
                  addAlertRule(
                    'mutedDomains',
                    mutedDomainInput,
                    normalizeMutedDomainRule,
                    'Enter a valid domain such as newsletter.example.com.',
                    () => setMutedDomainInput('')
                  )
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 min-h-[28px]">
              {draft.alertRules.mutedDomains.length === 0 ? (
                <span className="text-[11px] text-[#64748B]">No muted domains configured.</span>
              ) : (
                draft.alertRules.mutedDomains.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    onClick={() => removeAlertRule('mutedDomains', entry)}
                    aria-label={`Remove muted domain ${entry}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-[#E4E1EE] text-xs text-[#334155] hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#991B1B] transition-colors"
                  >
                    <span>{entry}</span>
                    <X className="w-3 h-3" />
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Priority Keywords */}
          <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="rule-priority-kw" className="text-xs font-semibold text-[#0F172A]">
                Priority Keywords (Boost Alerts)
              </label>
              <span className="text-[11px] text-[#64748B] tabular-nums">
                {draft.alertRules.priorityKeywords.length}/{MAX_ALERT_RULES_PER_LIST}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                id="rule-priority-kw"
                type="text"
                value={priorityKeywordInput}
                onChange={(e) => setPriorityKeywordInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addAlertRule(
                      'priorityKeywords',
                      priorityKeywordInput,
                      normalizeKeywordRule,
                      'Keyword must be between 2 and 80 characters.',
                      () => setPriorityKeywordInput('')
                    );
                  }
                }}
                placeholder="wire transfer, outage, flight"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#6D28D9]/20"
              />
              <button
                type="button"
                onClick={() =>
                  addAlertRule(
                    'priorityKeywords',
                    priorityKeywordInput,
                    normalizeKeywordRule,
                    'Keyword must be between 2 and 80 characters.',
                    () => setPriorityKeywordInput('')
                  )
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#DDD6FE] bg-white text-xs font-medium text-[#5B21B6] hover:bg-[#EDE9FE] whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 min-h-[28px]">
              {draft.alertRules.priorityKeywords.length === 0 ? (
                <span className="text-[11px] text-[#64748B]">No priority keywords configured.</span>
              ) : (
                draft.alertRules.priorityKeywords.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    onClick={() => removeAlertRule('priorityKeywords', entry)}
                    aria-label={`Remove priority keyword ${entry}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-[#DDD6FE] text-xs text-[#4C1D95] hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#991B1B] transition-colors"
                  >
                    <span>{entry}</span>
                    <X className="w-3 h-3" />
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Mute Keywords */}
          <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="rule-mute-kw" className="text-xs font-semibold text-[#0F172A]">
                Mute Keywords (Suppress Alerts)
              </label>
              <span className="text-[11px] text-[#64748B] tabular-nums">
                {draft.alertRules.muteKeywords.length}/{MAX_ALERT_RULES_PER_LIST}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                id="rule-mute-kw"
                type="text"
                value={muteKeywordInput}
                onChange={(e) => setMuteKeywordInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addAlertRule(
                      'muteKeywords',
                      muteKeywordInput,
                      normalizeKeywordRule,
                      'Keyword must be between 2 and 80 characters.',
                      () => setMuteKeywordInput('')
                    );
                  }
                }}
                placeholder="weekly digest, unsubscribe"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#6D28D9]/20"
              />
              <button
                type="button"
                onClick={() =>
                  addAlertRule(
                    'muteKeywords',
                    muteKeywordInput,
                    normalizeKeywordRule,
                    'Keyword must be between 2 and 80 characters.',
                    () => setMuteKeywordInput('')
                  )
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 min-h-[28px]">
              {draft.alertRules.muteKeywords.length === 0 ? (
                <span className="text-[11px] text-[#64748B]">No mute keywords configured.</span>
              ) : (
                draft.alertRules.muteKeywords.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    onClick={() => removeAlertRule('muteKeywords', entry)}
                    aria-label={`Remove mute keyword ${entry}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-[#E4E1EE] text-xs text-[#334155] hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#991B1B] transition-colors"
                  >
                    <span>{entry}</span>
                    <X className="w-3 h-3" />
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Section 4C: Admin-Only WhatsApp Worker Diagnostics */}
      {isAdmin && onRunAdminDiagnostics && (
        <section className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
                <Activity className="w-5 h-5 text-[#6D28D9]" />
                WhatsApp Worker Diagnostics (Admin Only)
              </h2>
              <p className="text-xs text-[#64748B] mt-1">
                Inspect worker container RAM, MAX_SESSIONS capacity, DNS resolution, HTTPS reachability to web.whatsapp.com, and Chromium initialization without exposing session credentials or pairing codes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onRunAdminDiagnostics({ probeBrowser: false })}
                disabled={adminDiagBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#6D28D9] ${adminDiagBusy ? 'animate-spin' : ''}`} />
                {adminDiagBusy ? 'Running...' : 'Run Network Check'}
              </button>
              <button
                type="button"
                onClick={() => onRunAdminDiagnostics({ probeBrowser: true })}
                disabled={adminDiagBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
              >
                <Activity className="w-3.5 h-3.5" />
                Run Browser Probe
              </button>
            </div>
          </div>

          {adminDiagError && (
            <div className="p-3.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
              {adminDiagError}
            </div>
          )}

          {!adminDiagnostics && !adminDiagBusy && !adminDiagError && (
            <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] text-xs text-[#475569]">
              Click <strong>Run Network Check</strong> for fast DNS, HTTPS, and container memory telemetry, or <strong>Run Browser Probe</strong> to test an isolated Chromium load of WhatsApp Web when headroom permits.
            </div>
          )}

          {adminDiagnostics && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 tabular-nums">
                {/* Capacity */}
                <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-1.5">
                  <p className="font-semibold text-[#0F172A]">Session Capacity</p>
                  <p className="text-[#475569]">
                    MAX_SESSIONS:{' '}
                    <strong className="text-[#0F172A]">
                      {adminDiagnostics.capacity?.maxSessions ?? '—'}
                    </strong>{' '}
                    · Active:{' '}
                    <strong className="text-[#0F172A]">
                      {adminDiagnostics.capacity?.activeSessions ?? 0}
                    </strong>
                  </p>
                  <p className="text-[#475569]">
                    Recommended Max:{' '}
                    <strong className="text-[#0F172A]">
                      {adminDiagnostics.capacity?.recommendedMaxSessions ?? '—'}
                    </strong>
                    {adminDiagnostics.capacity?.overcommitted && (
                      <span className="ml-2 font-semibold text-[#B91C1C]">Overcommitted</span>
                    )}
                  </p>
                  <p className="text-[#64748B]">
                    Saved profiles: {adminDiagnostics.storage?.persistedProfileCount ?? 0} · Active markers:{' '}
                    {adminDiagnostics.storage?.activeMarkerCount ?? 0}
                  </p>
                  {adminDiagnostics.capacity?.recommendationReason && (
                    <p className="text-[#64748B] leading-relaxed">
                      {adminDiagnostics.capacity.recommendationReason}
                    </p>
                  )}
                </div>

                {/* Container & Chromium Memory */}
                <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-1.5">
                  <p className="font-semibold text-[#0F172A]">Container &amp; Chromium RAM</p>
                  <p className="text-[#475569]">
                    Cgroup:{' '}
                    <strong className="text-[#0F172A]">
                      {adminDiagnostics.cgroup?.currentMb ?? '—'} MB
                    </strong>{' '}
                    / {adminDiagnostics.cgroup?.maxMb ?? '—'} MB
                  </p>
                  <p className="text-[#475569]">
                    Chromium:{' '}
                    <strong className="text-[#0F172A]">
                      {adminDiagnostics.chromium?.totalRssMb ?? 0} MB
                    </strong>{' '}
                    ({adminDiagnostics.chromium?.count ?? 0} proc)
                  </p>
                  <p className="text-[#64748B]">
                    Node RSS: {adminDiagnostics.node?.rssMb ?? '—'} MB · OOM kills:{' '}
                    {adminDiagnostics.cgroup?.oomKill ?? 0}
                  </p>
                </div>

                {/* DNS & HTTPS Check */}
                <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-1.5">
                  <p className="font-semibold text-[#0F172A]">DNS &amp; HTTPS (web.whatsapp.com)</p>
                  {adminDiagnostics.networkDiagnostic ? (
                    <>
                      <p className="text-[#475569]">
                        DNS:{' '}
                        <strong
                          className={
                            adminDiagnostics.networkDiagnostic.dns?.ok
                              ? 'text-[#15803D]'
                              : 'text-[#B91C1C]'
                          }
                        >
                          {adminDiagnostics.networkDiagnostic.dns?.ok ? 'OK' : 'Failed'}
                        </strong>{' '}
                        ({adminDiagnostics.networkDiagnostic.dns?.durationMs ?? '—'} ms)
                      </p>
                      <p className="text-[#475569]">
                        HTTPS:{' '}
                        <strong
                          className={
                            adminDiagnostics.networkDiagnostic.https?.ok
                              ? 'text-[#15803D]'
                              : 'text-[#B91C1C]'
                          }
                        >
                          {adminDiagnostics.networkDiagnostic.https?.statusCode ?? 'Error'}
                        </strong>{' '}
                        · {adminDiagnostics.networkDiagnostic.https?.tlsProtocol || 'TLS —'}
                      </p>
                      <p className="text-[#64748B]">
                        Connect {adminDiagnostics.networkDiagnostic.https?.timingsMs?.connectMs ?? '—'} ms · TTFB{' '}
                        {adminDiagnostics.networkDiagnostic.https?.timingsMs?.ttfbMs ?? '—'} ms · Total{' '}
                        {adminDiagnostics.networkDiagnostic.https?.timingsMs?.totalMs ?? '—'} ms
                      </p>
                      {adminDiagnostics.networkDiagnostic.https?.challengeOrBlockDetected && (
                        <p className="font-semibold text-[#B45309]">
                          Challenge or block page detected in HTTP response.
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-[#64748B]">No network check data returned.</p>
                  )}
                </div>
              </div>

              {/* Browser Probe Result */}
              {adminDiagnostics.browserDiagnostic && (
                <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-1.5 tabular-nums">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-[#0F172A]">Isolated Chromium Navigation Probe</p>
                    <span
                      className={`font-semibold ${
                        adminDiagnostics.browserDiagnostic.skipped
                          ? 'text-[#B45309]'
                          : adminDiagnostics.browserDiagnostic.ok
                          ? 'text-[#15803D]'
                          : 'text-[#B91C1C]'
                      }`}
                    >
                      {adminDiagnostics.browserDiagnostic.skipped
                        ? 'Skipped (Memory Guard)'
                        : adminDiagnostics.browserDiagnostic.ok
                        ? 'Succeeded'
                        : 'Failed'}
                    </span>
                  </div>
                  {adminDiagnostics.browserDiagnostic.skipped ? (
                    <p className="text-[#78350F]">
                      {adminDiagnostics.browserDiagnostic.message ||
                        adminDiagnostics.browserDiagnostic.reason ||
                        'Skipped to protect active sessions from memory pressure.'}
                    </p>
                  ) : (
                    <>
                      <p className="text-[#475569]">
                        Launch: {adminDiagnostics.browserDiagnostic.launchMs ?? '—'} ms · DOMContentLoaded:{' '}
                        {adminDiagnostics.browserDiagnostic.domContentLoadedMs ?? '—'} ms · Load:{' '}
                        {adminDiagnostics.browserDiagnostic.loadMs ?? '—'} ms · Total:{' '}
                        {adminDiagnostics.browserDiagnostic.totalMs ?? '—'} ms
                      </p>
                      <p className="text-[#64748B]">
                        Socket state: {adminDiagnostics.browserDiagnostic.pageState?.waSocketState || 'unknown'} · Request failures:{' '}
                        {adminDiagnostics.browserDiagnostic.requestFailures?.length ?? 0} · HTTP errors:{' '}
                        {adminDiagnostics.browserDiagnostic.httpErrors?.length ?? 0}
                      </p>
                      {adminDiagnostics.browserDiagnostic.errorMessage && (
                        <p className="text-[#991B1B] break-words">
                          {adminDiagnostics.browserDiagnostic.errorMessage}
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Anonymized Active Slots */}
              {adminDiagnostics.sessionsSummary && adminDiagnostics.sessionsSummary.length > 0 && (
                <div className="overflow-x-auto border border-[#E4E1EE] rounded-xl">
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead className="bg-[#F8F7FC] text-[#475569] border-b border-[#E4E1EE]">
                      <tr>
                        <th className="py-2 px-3 font-semibold">Slot</th>
                        <th className="py-2 px-3 font-semibold">Status</th>
                        <th className="py-2 px-3 font-semibold">WA State</th>
                        <th className="py-2 px-3 font-semibold">Boot / QR / Ready</th>
                        <th className="py-2 px-3 font-semibold">Last Error</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4E1EE] text-[#334155]">
                      {adminDiagnostics.sessionsSummary.map((slot) => (
                        <tr key={slot.accountTag}>
                          <td className="py-2 px-3 font-mono">{slot.accountTag}</td>
                          <td className="py-2 px-3">{slot.status}</td>
                          <td className="py-2 px-3">{slot.waState || '—'}</td>
                          <td className="py-2 px-3">
                            {slot.timings?.browserAttachedMs ?? '—'}ms / {slot.timings?.firstQrMs ?? '—'}ms /{' '}
                            {slot.timings?.readyMs ?? '—'}ms
                          </td>
                          <td className="py-2 px-3 text-[#64748B] max-w-xs truncate">
                            {slot.lastCrashReason || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}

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
        description="This unlinks your personal WhatsApp Web session from the worker. You will need to generate a new pairing code to reconnect."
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
