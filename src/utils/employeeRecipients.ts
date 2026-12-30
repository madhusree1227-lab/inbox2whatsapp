import type {
  CompanyDepartment,
  CompanyMailAlert,
  CompanyMember,
  CompanyNotificationLog,
  CompanyRole,
  EmployeeRecipientDashboardStats,
  EmployeeWhatsAppRecipient,
  RoutedWhatsAppTarget,
} from '../types/company';
import { normalizeRecipientPhone } from './phone';
import { validateEmployeeWhatsAppPhone } from './whatsappMapping';

export interface EmployeeRecipientInput {
  employeeId: string;
  fullName: string;
  whatsappPhone: string;
  position: string;
  departmentId: string;
  departmentName: string;
  role: CompanyRole;
  status: 'active' | 'inactive';
  notifyWhatsApp?: boolean;
  linkedUserId?: string;
}

export interface EmployeeRecipientValidationResult {
  valid: boolean;
  error?: string;
  normalizedEmployeeId: string;
  normalizedPhone: string;
}

const VALID_EMPLOYEE_ID_RE = /^[a-zA-Z0-9_-]{2,40}$/;

export function normalizeEmployeeId(raw: string | undefined | null): string {
  return String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '-');
}

export function validateEmployeeRecipientInput(
  input: EmployeeRecipientInput
): EmployeeRecipientValidationResult {
  const employeeId = normalizeEmployeeId(input.employeeId);
  if (!VALID_EMPLOYEE_ID_RE.test(employeeId)) {
    return {
      valid: false,
      normalizedEmployeeId: '',
      normalizedPhone: '',
      error: 'Employee ID must be 2–40 characters using letters, numbers, hyphens, or underscores.',
    };
  }

  const fullName = String(input.fullName || '').trim();
  if (fullName.length < 2 || fullName.length > 120) {
    return {
      valid: false,
      normalizedEmployeeId: employeeId,
      normalizedPhone: '',
      error: 'Enter the employee full name (2–120 characters).',
    };
  }

  const phoneCheck = validateEmployeeWhatsAppPhone(input.whatsappPhone);
  if (!phoneCheck.valid) {
    return {
      valid: false,
      normalizedEmployeeId: employeeId,
      normalizedPhone: '',
      error: phoneCheck.error || 'Enter a valid WhatsApp number with country code.',
    };
  }

  const position = String(input.position || '').trim();
  if (position.length < 2 || position.length > 100) {
    return {
      valid: false,
      normalizedEmployeeId: employeeId,
      normalizedPhone: phoneCheck.normalized,
      error: 'Enter the employee position or designation (2–100 characters).',
    };
  }

  if (!String(input.departmentId || '').trim() || !String(input.departmentName || '').trim()) {
    return {
      valid: false,
      normalizedEmployeeId: employeeId,
      normalizedPhone: phoneCheck.normalized,
      error: 'Select a department for this employee.',
    };
  }

  return {
    valid: true,
    normalizedEmployeeId: employeeId,
    normalizedPhone: phoneCheck.normalized,
  };
}

export interface RecipientConflictResult {
  duplicatePhone?: EmployeeWhatsAppRecipient;
  duplicateEmployeeId?: EmployeeWhatsAppRecipient;
}

/**
 * Checks for duplicate Employee IDs (all records) and duplicate WhatsApp numbers
 * among ACTIVE recipients so duplicate alerts are prevented.
 */
export function findRecipientConflicts(
  recipients: EmployeeWhatsAppRecipient[],
  candidate: { employeeId: string; whatsappPhone: string; status: 'active' | 'inactive' },
  excludeRecipientId?: string
): RecipientConflictResult {
  const targetEmpId = normalizeEmployeeId(candidate.employeeId);
  const targetPhone = normalizeRecipientPhone(candidate.whatsappPhone);
  const out: RecipientConflictResult = {};

  for (const rec of recipients) {
    if (excludeRecipientId && rec.recipientId === excludeRecipientId) continue;

    if (!out.duplicateEmployeeId && normalizeEmployeeId(rec.employeeId) === targetEmpId) {
      out.duplicateEmployeeId = rec;
    }

    if (
      !out.duplicatePhone &&
      candidate.status === 'active' &&
      rec.status === 'active' &&
      targetPhone &&
      normalizeRecipientPhone(rec.whatsappPhone) === targetPhone
    ) {
      out.duplicatePhone = rec;
    }
  }

  return out;
}

export function filterEmployeeRecipients(
  recipients: EmployeeWhatsAppRecipient[],
  searchQuery: string,
  statusFilter: 'all' | 'active' | 'inactive' = 'all'
): EmployeeWhatsAppRecipient[] {
  const q = searchQuery.trim().toLowerCase();
  return recipients.filter((rec) => {
    if (statusFilter !== 'all' && rec.status !== statusFilter) return false;
    if (!q) return true;
    const hay = [rec.fullName, rec.departmentName, rec.position, rec.employeeId]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

/**
 * Combines registered department WhatsApp recipients and active Firebase team members
 * for the alert's winning department, strictly deduplicating by normalized phone number.
 */
export function selectRoutedWhatsAppTargets(
  alert: Pick<CompanyMailAlert, 'departmentId' | 'assignedUserIds' | 'priority' | 'isSpam' | 'alertRuleOutcome'>,
  recipients: EmployeeWhatsAppRecipient[],
  members: CompanyMember[]
): RoutedWhatsAppTarget[] {
  if (alert.isSpam || alert.priority === 'SPAM' || alert.priority === 'PROMOTIONS') {
    return [];
  }
  if (alert.alertRuleOutcome === 'muted' || alert.alertRuleOutcome === 'spam_blocked') {
    return [];
  }

  const out: RoutedWhatsAppTarget[] = [];
  const seenPhones = new Set<string>();
  const seenKeys = new Set<string>();

  // 1. Registered Employee WhatsApp Recipients assigned to the winning department
  for (const rec of recipients) {
    if (rec.status !== 'active') continue;
    if (!rec.notifyWhatsApp) continue;
    if (alert.departmentId && rec.departmentId !== alert.departmentId) continue;
    if (!alert.departmentId && rec.role !== 'company_admin') continue;

    const phoneDigits = normalizeRecipientPhone(rec.whatsappPhone);
    if (phoneDigits.length < 7) continue;
    if (seenPhones.has(phoneDigits) || seenKeys.has(rec.recipientId)) continue;

    seenPhones.add(phoneDigits);
    seenKeys.add(rec.recipientId);
    out.push({
      recipientKey: rec.recipientId,
      displayName: rec.fullName,
      whatsappPhone: phoneDigits,
      departmentId: rec.departmentId,
      source: 'recipient',
    });
  }

  // 2. Existing active signed-in team members in the winning department (deduped by phone)
  const assignedSet = new Set(alert.assignedUserIds);
  for (const member of members) {
    if (member.status !== 'active') continue;
    if (!member.notifyWhatsApp) continue;
    if (!assignedSet.has(member.userId)) continue;

    const phoneDigits = normalizeRecipientPhone(member.whatsappPhone);
    if (phoneDigits.length < 7) continue;
    if (seenPhones.has(phoneDigits) || seenKeys.has(member.userId)) continue;

    seenPhones.add(phoneDigits);
    seenKeys.add(member.userId);
    out.push({
      recipientKey: member.userId,
      displayName: member.displayName || member.email || 'Team Member',
      whatsappPhone: phoneDigits,
      departmentId: alert.departmentId,
      source: 'member',
    });
  }

  return out;
}

export function computeRecipientDashboardStats(
  recipients: EmployeeWhatsAppRecipient[],
  departments: CompanyDepartment[],
  notificationLogs: CompanyNotificationLog[],
  fallbackMemberCount = 0
): EmployeeRecipientDashboardStats {
  const activeRecipients = recipients.filter((r) => r.status === 'active').length;
  const inactiveRecipients = recipients.filter((r) => r.status !== 'active').length;
  const totalEmployees = recipients.length > 0 ? recipients.length : fallbackMemberCount;
  const totalDepartments = departments.filter((d) => d.active !== false).length;

  let whatsappSent = 0;
  let whatsappFailed = 0;
  let whatsappSkipped = 0;
  let emailSent = 0;
  let emailFailed = 0;
  let emailSkipped = 0;
  for (const log of notificationLogs) {
    if (log.channel === 'whatsapp') {
      if (log.status === 'sent') whatsappSent += 1;
      else if (log.status === 'failed') whatsappFailed += 1;
      else whatsappSkipped += 1;
    } else if (log.channel === 'email') {
      if (log.status === 'sent') emailSent += 1;
      else if (log.status === 'failed') emailFailed += 1;
      else emailSkipped += 1;
    }
  }

  return {
    totalEmployees,
    activeRecipients,
    inactiveRecipients,
    totalDepartments,
    whatsappSent,
    whatsappFailed,
    whatsappSkipped,
    emailSent,
    emailFailed,
    emailSkipped,
  };
}
