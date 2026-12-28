import type { CompanyDepartment, CompanyMember } from '../types/company';
import { normalizeRecipientPhone, validateRecipientPhone } from './phone';

export interface EmployeePhoneValidationResult {
  valid: boolean;
  normalized: string;
  e164: string;
  masked: string;
  error?: string;
}

/**
 * Validates an employee WhatsApp recipient number requiring an explicit country code
 * (7-15 digits E.164). Blank values are rejected because employees must register a
 * real recipient number (unlike personal self-chat).
 */
export function validateEmployeeWhatsAppPhone(raw: string | undefined | null): EmployeePhoneValidationResult {
  const input = String(raw ?? '').trim();
  if (!input) {
    return {
      valid: false,
      normalized: '',
      e164: '',
      masked: '',
      error: 'Enter a WhatsApp number with country code (e.g. +919876543210).',
    };
  }

  // Require an international prefix (+ or 00) or at least 10 digits with country code
  const hasPlusPrefix = input.startsWith('+') || input.startsWith('00');
  const check = validateRecipientPhone(input);
  if (!check.valid || !check.normalized) {
    return {
      valid: false,
      normalized: '',
      e164: '',
      masked: '',
      error: check.error || 'Enter a valid international WhatsApp number with country code.',
    };
  }

  if (!hasPlusPrefix && check.normalized.length < 10) {
    return {
      valid: false,
      normalized: '',
      e164: '',
      masked: '',
      error: 'Include the country code prefix (e.g. +91 or +1) before the phone number.',
    };
  }

  return {
    valid: true,
    normalized: check.normalized,
    e164: `+${check.normalized}`,
    masked: maskPhoneNumber(check.normalized),
  };
}

/**
 * Masks a phone number for safe display in logs, audit events, and restricted views.
 * Example: "+919876543210" -> "+91••••3210"
 */
export function maskPhoneNumber(raw: string | undefined | null): string {
  const digits = normalizeRecipientPhone(String(raw ?? ''));
  if (!digits) return '';
  if (digits.length <= 4) return '••••';
  const last4 = digits.slice(-4);
  if (digits.length <= 7) {
    return `••••${last4}`;
  }
  const ccLen = digits.length >= 11 ? 2 : 1;
  return `+${digits.slice(0, ccLen)}••••${last4}`;
}

export interface DuplicatePhoneConflict {
  userId: string;
  displayName: string;
  email: string;
  departmentIds: string[];
  maskedPhone: string;
}

/**
 * Finds other active employees already assigned to the same normalized WhatsApp number.
 */
export function findDuplicateActiveNumbers(
  members: Array<Pick<CompanyMember, 'userId' | 'displayName' | 'email' | 'departmentIds' | 'status' | 'whatsappPhone'>>,
  candidatePhone: string,
  excludeUserId?: string
): DuplicatePhoneConflict[] {
  const normalizedCandidate = normalizeRecipientPhone(candidatePhone);
  if (!normalizedCandidate || normalizedCandidate.length < 7) return [];

  const conflicts: DuplicatePhoneConflict[] = [];
  for (const member of members) {
    if (member.status !== 'active') continue;
    if (excludeUserId && member.userId === excludeUserId) continue;
    const memberDigits = normalizeRecipientPhone(member.whatsappPhone);
    if (memberDigits && memberDigits === normalizedCandidate) {
      conflicts.push({
        userId: member.userId,
        displayName: member.displayName || member.email || 'Team Member',
        email: member.email || '',
        departmentIds: Array.isArray(member.departmentIds) ? member.departmentIds : [],
        maskedPhone: maskPhoneNumber(memberDigits),
      });
    }
  }
  return conflicts;
}

export interface EmployeeVerificationKPIs {
  totalEmployees: number;
  activeEmployees: number;
  inactiveEmployees: number;
  registeredWhatsAppCount: number;
  verifiedWhatsAppCount: number;
  unverifiedWhatsAppCount: number;
}

/**
 * Computes employee counts and WhatsApp verification metrics.
 * Accepts an explicit set of verified user IDs (e.g. from backend temporary state
 * during Option B development, or persisted backend records once Admin SDK is enabled).
 */
export function computeEmployeeVerificationKPIs(
  members: Array<Pick<CompanyMember, 'userId' | 'status' | 'whatsappPhone'>>,
  verifiedUserIds: ReadonlySet<string>
): EmployeeVerificationKPIs {
  let activeEmployees = 0;
  let inactiveEmployees = 0;
  let registeredWhatsAppCount = 0;
  let verifiedWhatsAppCount = 0;
  let unverifiedWhatsAppCount = 0;

  for (const member of members) {
    if (member.status === 'active') {
      activeEmployees += 1;
    } else {
      inactiveEmployees += 1;
    }

    const hasPhone = normalizeRecipientPhone(member.whatsappPhone).length >= 7;
    if (hasPhone) {
      registeredWhatsAppCount += 1;
      if (verifiedUserIds.has(member.userId) && member.status === 'active') {
        verifiedWhatsAppCount += 1;
      } else {
        unverifiedWhatsAppCount += 1;
      }
    } else {
      unverifiedWhatsAppCount += 1;
    }
  }

  return {
    totalEmployees: members.length,
    activeEmployees,
    inactiveEmployees,
    registeredWhatsAppCount,
    verifiedWhatsAppCount,
    unverifiedWhatsAppCount,
  };
}

export interface DepartmentDeliveryStat {
  departmentId: string;
  departmentName: string;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
}

export function computeDepartmentDeliveryStats(
  departments: Array<Pick<CompanyDepartment, 'deptId' | 'name'>>,
  records: Array<{
    departmentId: string;
    status: string;
  }>
): DepartmentDeliveryStat[] {
  const map = new Map<string, DepartmentDeliveryStat>();
  for (const dept of departments) {
    map.set(dept.deptId, {
      departmentId: dept.deptId,
      departmentName: dept.name,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
      skipped: 0,
    });
  }

  for (const rec of records) {
    const key = rec.departmentId || 'unassigned';
    if (!map.has(key)) {
      map.set(key, {
        departmentId: key,
        departmentName: key === 'unassigned' ? 'Unassigned' : key,
        sent: 0,
        delivered: 0,
        read: 0,
        failed: 0,
        skipped: 0,
      });
    }
    const bucket = map.get(key)!;
    if (rec.status === 'read') bucket.read += 1;
    else if (rec.status === 'delivered') bucket.delivered += 1;
    else if (rec.status === 'sent' || rec.status === 'queued') bucket.sent += 1;
    else if (rec.status === 'failed') bucket.failed += 1;
    else if (rec.status === 'skipped' || rec.status === 'unconfigured') bucket.skipped += 1;
  }

  return Array.from(map.values()).sort(
    (a, b) =>
      b.sent + b.delivered + b.read + b.failed - (a.sent + a.delivered + a.read + a.failed)
  );
}
