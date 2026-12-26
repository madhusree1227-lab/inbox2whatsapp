export type EmailClassification =
  | 'CRITICAL'
  | 'IMPORTANT'
  | 'NORMAL'
  | 'PROMOTIONS'
  | 'SPAM';

export type EmailUrgency = 'critical' | 'high' | 'medium' | 'low' | 'none';

export type AIStatus = 'analyzed' | 'pending' | 'error';

export type GmailConnectionStatus = 'connected' | 'disconnected' | 'expired' | 'error';

export type WhatsAppConnectionStatus =
  | 'connected'
  | 'connecting'
  | 'qr_ready'
  | 'disconnected'
  | 'error'
  | 'service_unconfigured';

export type NotificationStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'unknown';

export type AlertPriority = 'CRITICAL' | 'IMPORTANT' | 'NORMAL';

export type SoundPreset = 'chime' | 'bell' | 'pulse' | 'soft';

export type CriticalSoundPreset = 'urgent' | 'double_chime' | 'bell' | 'alarm';

export type AppView =
  | 'dashboard'
  | 'inbox'
  | 'important'
  | 'spam'
  | 'notifications'
  | 'analytics'
  | 'settings';

export interface EmailAttachmentMeta {
  filename: string;
  mimeType: string;
  size: number;
  risky: boolean;
  riskReason?: string;
}

export interface EmailRecord {
  emailId: string;
  userId: string;
  gmailMessageId: string;
  threadId: string;
  sender: string;
  senderEmail: string;
  recipient: string;
  subject: string;
  bodyPreview: string;
  bodyText: string;
  receivedAt: string;
  classification: EmailClassification;
  userCorrected?: boolean;
  importanceScore: number;
  urgency: EmailUrgency;
  aiSummary: string;
  reason: string;
  actionRequired: string;
  deadline: string;
  isSpam: boolean;
  spamScore: number;
  spamSignals: string[];
  attachments: EmailAttachmentMeta[];
  aiStatus: AIStatus;
  processedAt: string;
}

export interface GmailConnectionMeta {
  userId: string;
  gmailAddress: string;
  connectionStatus: GmailConnectionStatus;
  lastSyncTime: string;
  historyId: string;
  lastError: string;
}

export interface GmailSyncStats {
  syncMode: 'incremental' | 'full_fallback' | 'initial';
  syncedAt: string;
  gmailTotalMessages: number;
  messagesFetched: number;
  messagesProcessed: number;
  messagesSaved: number;
  messagesSkipped: number;
  failedWrites: number;
  apiErrors: string[];
}

export interface WhatsAppSessionMeta {
  userId: string;
  connectionStatus: WhatsAppConnectionStatus;
  accountName: string;
  accountPhone: string;
  connectedAt: string;
  lastActiveAt: string;
  lastError: string;
}

export interface WhatsAppLiveState {
  available: boolean;
  mode: 'external_service' | 'embedded_local' | 'unconfigured';
  status: WhatsAppConnectionStatus;
  hibernated?: boolean;
  hasPersistedSession?: boolean;
  qrCodeDataUrl: string | null;
  qrExpiresAt: string | null;
  accountName: string | null;
  accountPhone: string | null;
  connectedAt: string | null;
  lastActiveAt: string | null;
  message: string;
  error: string | null;
}

export interface NotificationRecord {
  notificationId: string;
  userId: string;
  emailId: string;
  gmailMessageId: string;
  sender: string;
  senderEmail: string;
  subject: string;
  priority: 'CRITICAL' | 'IMPORTANT';
  aiSummary: string;
  whatsappRecipient: string;
  messageContent: string;
  status: NotificationStatus;
  permanentFailure: boolean;
  attempts: number;
  errorDetails: string;
  sentAt: string;
}

export interface InAppAlertRecord {
  alertId: string;
  userId: string;
  emailId: string;
  gmailMessageId: string;
  sender: string;
  senderEmail: string;
  subject: string;
  priority: AlertPriority;
  preview: string;
  receivedAt: string;
  read: boolean;
  pushStatus: 'sent' | 'skipped' | 'failed' | 'unconfigured' | 'no_subscription';
  whatsappStatus?: NotificationStatus | 'skipped';
  createdAt?: string;
}

export interface StoredPushSubscription {
  subscriptionId: string;
  userId: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  platform: string;
  active: boolean;
  updatedAt?: string;
}

export interface NotificationPreferences {
  criticalAlerts: boolean;
  importantAlerts: boolean;
  normalAlerts: boolean;
  promotionsAlerts: boolean;
  autoSend: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  recipientPhone: string;
  pushEnabled: boolean;
  soundEnabled: boolean;
  soundPreset: SoundPreset;
  criticalSoundPreset: CriticalSoundPreset;
}

export interface SyncPreferences {
  autoSyncEnabled: boolean;
  intervalMinutes: number;
  maxEmailsPerSync: number;
}

export interface AIPreferences {
  enabled: boolean;
  importanceThreshold: number;
  spamDetectionEnabled: boolean;
  summaryLength: 'short' | 'medium' | 'detailed';
}

export interface PrivacyPreferences {
  storeFullBody: boolean;
  redactSensitivePreview: boolean;
}

export interface UserSettings {
  userId: string;
  notificationPreferences: NotificationPreferences;
  syncPreferences: SyncPreferences;
  aiPreferences: AIPreferences;
  privacyPreferences: PrivacyPreferences;
  correctionHints: string[];
}

export interface AIClassificationResult {
  classification: EmailClassification;
  importance_score: number;
  urgency: EmailUrgency;
  short_summary: string;
  reason: string;
  action_required: string;
  deadline: string;
  is_spam: boolean;
  spam_score: number;
  spam_indicators: string[];
}

export interface ParsedGmailMessage {
  gmailMessageId: string;
  threadId: string;
  sender: string;
  senderEmail: string;
  recipient: string;
  subject: string;
  bodyText: string;
  bodyPreview: string;
  receivedAt: string;
  attachments: EmailAttachmentMeta[];
  spamSignals: string[];
  spamHeuristicScore: number;
  linksCount: number;
}

export interface HealthStatus {
  ok: boolean;
  aiConfigured: boolean;
  whatsappMode: 'external_service' | 'embedded_local' | 'unconfigured';
  whatsappConfigured: boolean;
  pushConfigured?: boolean;
  timestamp: string;
}

export const DEFAULT_USER_SETTINGS = (userId: string): UserSettings => ({
  userId,
  notificationPreferences: {
    criticalAlerts: true,
    importantAlerts: true,
    normalAlerts: false,
    promotionsAlerts: false,
    autoSend: true,
    quietHoursEnabled: false,
    quietHoursStart: '22:00',
    quietHoursEnd: '07:00',
    recipientPhone: '',
    pushEnabled: false,
    soundEnabled: true,
    soundPreset: 'chime',
    criticalSoundPreset: 'urgent',
  },
  syncPreferences: {
    autoSyncEnabled: false,
    intervalMinutes: 5,
    maxEmailsPerSync: 20,
  },
  aiPreferences: {
    enabled: true,
    importanceThreshold: 60,
    spamDetectionEnabled: true,
    summaryLength: 'short',
  },
  privacyPreferences: {
    storeFullBody: false,
    redactSensitivePreview: true,
  },
  correctionHints: [],
});
