import type {
  AlertRulesPreferences,
  EmailAttachmentMeta,
  EmailClassification,
  EmailUrgency,
} from './app';

export type CompanyRole = 'company_admin' | 'team_leader' | 'team_member';

export type CompanyMemberStatus = 'active' | 'inactive';

export type CompanyInvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export type CompanyGmailConnectionStatus =
  | 'connected'
  | 'disconnected'
  | 'expired'
  | 'error';

export type EmployeeGmailSyncState =
  | 'connected'
  | 'syncing'
  | 'failed'
  | 'disconnected'
  | 'expired';

export type CompanyNotificationChannel = 'in_app' | 'whatsapp' | 'email';

export type CompanyDeliveryStatus = 'queued' | 'sent' | 'failed' | 'skipped' | 'unconfigured';

export type AcknowledgementStatus = 'pending' | 'acknowledged' | 'overdue';

export interface CompanyGmailMeta {
  gmailAddress: string;
  connectionStatus: CompanyGmailConnectionStatus;
  lastSyncTime: string;
  historyId: string;
  lastError: string;
  connectedByUid: string;
  connectedByEmail: string;
}

export interface CompanyWorkspace {
  companyId: string;
  name: string;
  defaultDepartmentId: string;
  gmailMeta: CompanyGmailMeta;
  alertRules: AlertRulesPreferences;
  emailNotificationsEnabled: boolean;
  whatsappNotificationsEnabled: boolean;
  createdBy: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CompanyMember {
  userId: string;
  companyId: string;
  email: string;
  displayName: string;
  role: CompanyRole;
  departmentIds: string[];
  status: CompanyMemberStatus;
  whatsappPhone: string;
  notifyInApp: boolean;
  notifyWhatsApp: boolean;
  notifyEmail: boolean;
  gmailConnected?: boolean;
  gmailAddress?: string;
  gmailSyncStatus?: EmployeeGmailSyncState;
  gmailLastSyncTime?: string;
  gmailLastError?: string;
  joinedAt?: string;
  updatedAt?: string;
}

export interface UserCompanyMembershipIndex {
  indexId: string;
  userId: string;
  companyId: string;
  companyName: string;
  role: CompanyRole;
  status: CompanyMemberStatus;
  updatedAt?: string;
}

export interface CompanyDepartment {
  deptId: string;
  companyId: string;
  name: string;
  description: string;
  leaderUserIds: string[];
  isDefault: boolean;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface CompanyRoutingRule {
  ruleId: string;
  companyId: string;
  name: string;
  departmentId: string;
  priorityOrder: number;
  matchSenderEmails: string[];
  matchDomains: string[];
  matchKeywords: string[];
  matchPriorities: Array<'CRITICAL' | 'IMPORTANT' | 'NORMAL'>;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface CompanyInvitation {
  inviteId: string;
  companyId: string;
  companyName: string;
  email: string;
  role: CompanyRole;
  departmentIds: string[];
  status: CompanyInvitationStatus;
  invitedByUid: string;
  invitedByName: string;
  expiresAt: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CompanyMailAlert {
  alertId: string;
  companyId: string;
  gmailMessageId: string;
  threadId: string;
  sender: string;
  senderEmail: string;
  subject: string;
  bodyPreview: string;
  bodyText: string;
  receivedAt: string;
  priority: EmailClassification;
  importanceScore: number;
  urgency: EmailUrgency;
  aiSummary: string;
  actionRequired: string;
  deadline: string;
  isSpam: boolean;
  spamScore: number;
  attachments: EmailAttachmentMeta[];
  departmentId: string;
  departmentName: string;
  matchedRuleId: string;
  matchedRuleName: string;
  alertRuleOutcome: 'spam_blocked' | 'muted' | 'boosted' | 'neutral';
  assignedUserIds: string[];
  readByUserIds: string[];
  acknowledgedUserIds: string[];
  acknowledgedCount: number;
  pendingCount: number;
  whatsappDispatchStatus: CompanyDeliveryStatus;
  emailDispatchStatus: CompanyDeliveryStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface CompanyAlertAcknowledgement {
  userId: string;
  companyId: string;
  alertId: string;
  userName: string;
  userEmail: string;
  departmentId: string;
  gmailMessageId?: string;
  status?: 'acknowledged';
  note: string;
  acknowledgedAt: string;
}

export interface CompanyNotificationLog {
  logId: string;
  companyId: string;
  alertId: string;
  gmailMessageId: string;
  userId: string;
  userName: string;
  channel: CompanyNotificationChannel;
  recipient: string;
  status: CompanyDeliveryStatus;
  attempts: number;
  errorDetails: string;
  sentAt: string;
  updatedAt?: string;
}

export interface CompanyDashboardKPIs {
  totalEmails: number;
  unreadEmails: number;
  pendingAcknowledgements: number;
  acknowledgedEmails: number;
  overdueAcknowledgements: number;
  urgentEmails: number;
  departmentCounts: Array<{
    departmentId: string;
    departmentName: string;
    total: number;
    pending: number;
    acknowledged: number;
    overdue: number;
    urgent: number;
  }>;
}

export interface DepartmentAckReportRow {
  departmentId: string;
  departmentName: string;
  totalAlerts: number;
  totalAssignments: number;
  acknowledged: number;
  pending: number;
  overdue: number;
}

export interface EmployeeAckReportRow {
  userId: string;
  employeeId: string;
  name: string;
  departmentIds: string[];
  departmentNames: string[];
  assigned: number;
  acknowledged: number;
  pending: number;
  overdue: number;
}

export interface CompanyAcknowledgementReports {
  byDepartment: DepartmentAckReportRow[];
  byEmployee: EmployeeAckReportRow[];
}

export interface CompanyEmailFilterState {
  departmentId: string;
  priority: 'ALL' | EmailClassification;
  ackStatus: 'ALL' | 'PENDING' | 'OVERDUE' | 'ACKNOWLEDGED' | 'PARTIAL' | 'MY_PENDING';
  dateRange: 'ALL' | 'TODAY' | '7D' | '30D';
  searchQuery: string;
}

export interface BackendCompanyGmailStatus {
  companyId: string;
  tokenActive: boolean;
  hasRefreshToken?: boolean;
  persistentVault?: boolean;
  oauthRefreshConfigured?: boolean;
  syncState?: 'connected' | 'syncing' | 'failed' | 'disconnected';
  gmailAddress: string;
  expiresAt: string | null;
  connectedByEmail: string;
  lastError?: string;
  emailNotificationsConfigured: boolean;
}

export interface BackendEmployeeGmailStatus {
  userId: string;
  connected: boolean;
  tokenActive: boolean;
  hasRefreshToken: boolean;
  persistentVault: boolean;
  oauthRedirectConfigured: boolean;
  syncState: EmployeeGmailSyncState;
  gmailAddress: string;
  connectedAt: string | null;
  expiresAt: string | null;
  lastSyncTime: string;
  historyId: string;
  lastError: string;
}

export interface AdminEmployeeGmailStatusSummary {
  userId: string;
  connected: boolean;
  hasRefreshToken: boolean;
  syncState: EmployeeGmailSyncState;
  gmailAddress: string;
  lastSyncTime: string;
  lastError: string;
}

export interface EmployeeWhatsAppRecipient {
  recipientId: string;
  companyId: string;
  employeeId: string;
  fullName: string;
  whatsappPhone: string;
  position: string;
  departmentId: string;
  departmentName: string;
  role: CompanyRole;
  status: CompanyMemberStatus;
  notifyWhatsApp: boolean;
  linkedUserId: string;
  createdByUid: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface RoutedWhatsAppTarget {
  recipientKey: string;
  displayName: string;
  whatsappPhone: string;
  departmentId: string;
  source: 'recipient' | 'member';
}

export interface EmployeeRecipientDashboardStats {
  totalEmployees: number;
  activeRecipients: number;
  inactiveRecipients: number;
  totalDepartments: number;
  whatsappSent: number;
  whatsappFailed: number;
  whatsappSkipped: number;
  emailSent: number;
  emailFailed: number;
  emailSkipped: number;
}

