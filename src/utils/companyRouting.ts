import type { AlertRulesPreferences, EmailClassification } from '../types/app';
import type {
  AcknowledgementStatus,
  CompanyAcknowledgementReports,
  CompanyAlertAcknowledgement,
  CompanyDashboardKPIs,
  CompanyDepartment,
  CompanyEmailFilterState,
  CompanyMailAlert,
  CompanyMember,
  CompanyNotificationChannel,
  CompanyRoutingRule,
  DepartmentAckReportRow,
  EmployeeAckReportRow,
  EmployeeWhatsAppRecipient,
} from '../types/company';
import {
  evaluateAlertRules,
  extractSenderDomain,
  matchesDomainOrSubdomain,
  sanitizeAlertRules,
} from './alertRules';
import { sanitizeFirestoreId } from './emailParser';

export const MAX_DEPARTMENTS = 25;
export const MAX_ROUTING_RULES = 50;
export const MAX_ASSIGNED_MEMBERS_PER_ALERT = 50;

export const DEFAULT_ACK_SLA_HOURS: Record<EmailClassification, number> = {
  CRITICAL: 4,
  IMPORTANT: 24,
  NORMAL: 48,
  PROMOTIONS: 0,
  SPAM: 0,
};

export interface RouteEmailCandidate {
  gmailMessageId: string;
  sender: string;
  senderEmail: string;
  subject: string;
  bodyPreview?: string;
  aiSummary?: string;
  classification: EmailClassification;
  isSpam: boolean;
  suggestedDepartmentId?: string;
  suggestedDepartmentReason?: string;
}

export interface DepartmentRoutingDecision {
  suppressed: boolean;
  suppressionReason: string | null;
  alertRuleOutcome: 'spam_blocked' | 'muted' | 'boosted' | 'neutral';
  departmentId: string;
  departmentName: string;
  matchedRuleId: string;
  matchedRuleName: string;
  assignedUserIds: string[];
  routeReason: string;
}

export function buildCompanyAlertId(gmailMessageId: string): string {
  const safe = sanitizeFirestoreId(String(gmailMessageId || '').trim());
  return `msg_${safe.slice(0, 110)}`;
}

export function buildCompanyMembershipIndexId(userId: string, companyId: string): string {
  return `${sanitizeFirestoreId(userId)}_${sanitizeFirestoreId(companyId)}`.slice(0, 128);
}

export function buildCompanyNotificationLogId(
  alertId: string,
  userId: string,
  channel: CompanyNotificationChannel
): string {
  return `${sanitizeFirestoreId(alertId)}_${sanitizeFirestoreId(userId)}_${channel}`.slice(0, 128);
}

function normalizeEmailList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  return Array.from(
    new Set(
      values
        .map((v) => String(v || '').trim().toLowerCase())
        .filter((v) => v.includes('@') && v.length <= 254)
    )
  ).slice(0, 25);
}

function normalizeDomainList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  return Array.from(
    new Set(
      values
        .map((v) => String(v || '').trim().toLowerCase().replace(/^@/, '').replace(/^https?:\/\//, '').split(/[/?#]/)[0])
        .filter((v) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v) && v.length <= 120)
    )
  ).slice(0, 25);
}

function normalizeKeywordList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  return Array.from(
    new Set(
      values
        .map((v) => String(v || '').replace(/\s+/g, ' ').trim())
        .filter((v) => v.length >= 2 && v.length <= 80)
    )
  ).slice(0, 25);
}

function matchesRule(email: RouteEmailCandidate, rule: CompanyRoutingRule): boolean {
  if (!rule.active) return false;

  const senderEmail = (email.senderEmail || '').trim().toLowerCase();
  const senderDomain = extractSenderDomain(senderEmail);
  const searchable = [email.subject, email.aiSummary, email.bodyPreview, email.sender]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();

  const senderRules = normalizeEmailList(rule.matchSenderEmails);
  const domainRules = normalizeDomainList(rule.matchDomains);
  const keywordRules = normalizeKeywordList(rule.matchKeywords);
  const priorityRules = Array.isArray(rule.matchPriorities) ? rule.matchPriorities : [];

  const hasAnyCriterion =
    senderRules.length > 0 ||
    domainRules.length > 0 ||
    keywordRules.length > 0 ||
    priorityRules.length > 0;

  if (!hasAnyCriterion) return false;

  // Match if sender/domain/keyword matches, and if priorities are set require priority match too.
  // If ONLY priorities are set, match solely by priority.
  const priorityMatched =
    priorityRules.length === 0 ||
    priorityRules.includes(email.classification as 'CRITICAL' | 'IMPORTANT' | 'NORMAL');

  const hasContentCriteria =
    senderRules.length > 0 || domainRules.length > 0 || keywordRules.length > 0;

  if (!hasContentCriteria) {
    return priorityMatched;
  }

  if (!priorityMatched) return false;

  if (senderRules.some((target) => senderEmail === target)) return true;
  if (domainRules.some((domain) => matchesDomainOrSubdomain(senderDomain, domain))) return true;
  if (keywordRules.some((kw) => searchable.includes(kw.toLowerCase()))) return true;

  return false;
}

/**
 * Evaluates existing VIP/muted/keyword alert rules plus department routing rules
 * and returns ONE winning department assignment so duplicate alerts are never created.
 */
export function routeCompanyEmail(
  email: RouteEmailCandidate,
  departments: CompanyDepartment[],
  rules: CompanyRoutingRule[],
  members: CompanyMember[],
  options: {
    defaultDepartmentId?: string;
    alertRules?: Partial<AlertRulesPreferences> | null;
  } = {}
): DepartmentRoutingDecision {
  const alertEval = evaluateAlertRules(
    {
      classification: email.classification,
      isSpam: email.isSpam,
      sender: email.sender,
      senderEmail: email.senderEmail,
      subject: email.subject,
      bodyPreview: email.bodyPreview,
      aiSummary: email.aiSummary,
    },
    sanitizeAlertRules(options.alertRules)
  );

  const activeDepartments = departments.filter((d) => d.active);
  const deptById = new Map(activeDepartments.map((d) => [d.deptId, d]));

  if (alertEval.outcome === 'spam_blocked' || alertEval.outcome === 'muted') {
    return {
      suppressed: true,
      suppressionReason: alertEval.reason,
      alertRuleOutcome: alertEval.outcome,
      departmentId: '',
      departmentName: 'Unassigned',
      matchedRuleId: '',
      matchedRuleName: '',
      assignedUserIds: [],
      routeReason: alertEval.reason,
    };
  }

  // Sort deterministically so lower priorityOrder wins first (tie-break by ruleId)
  const orderedRules = [...rules]
    .filter((r) => r.active && deptById.has(r.departmentId))
    .sort((a, b) => {
      if (a.priorityOrder !== b.priorityOrder) return a.priorityOrder - b.priorityOrder;
      return a.ruleId.localeCompare(b.ruleId);
    });

  let chosenDept: CompanyDepartment | null = null;
  let matchedRuleId = '';
  let matchedRuleName = '';
  let routeReason = '';

  for (const rule of orderedRules) {
    if (matchesRule(email, rule)) {
      chosenDept = deptById.get(rule.departmentId) || null;
      if (chosenDept) {
        matchedRuleId = rule.ruleId;
        matchedRuleName = rule.name;
        routeReason = `Matched routing rule "${rule.name}" → ${chosenDept.name}.`;
        break;
      }
    }
  }

  // When no explicit admin rule matches, honor a valid active department suggested by Gemini AI
  if (!chosenDept && email.suggestedDepartmentId && deptById.has(email.suggestedDepartmentId)) {
    chosenDept = deptById.get(email.suggestedDepartmentId)!;
    const reasonText = (email.suggestedDepartmentReason || '').trim();
    routeReason = reasonText
      ? `AI classified → ${chosenDept.name}: ${reasonText}`
      : `AI classified based on subject and content → ${chosenDept.name}.`;
  }

  if (!chosenDept) {
    const defaultId = options.defaultDepartmentId || '';
    if (defaultId && deptById.has(defaultId)) {
      chosenDept = deptById.get(defaultId)!;
      routeReason = `Assigned to default department: ${chosenDept.name}.`;
    } else {
      const flaggedDefault = activeDepartments.find((d) => d.isDefault);
      if (flaggedDefault) {
        chosenDept = flaggedDefault;
        routeReason = `Assigned to default department: ${chosenDept.name}.`;
      } else {
        routeReason = 'No routing rule matched; placed in Unassigned alerts.';
      }
    }
  }

  const departmentId = chosenDept?.deptId || '';
  const departmentName = chosenDept?.name || 'Unassigned';

  const activeMembers = members.filter((m) => m.status === 'active');
  let assignedMembers: CompanyMember[];
  if (departmentId) {
    assignedMembers = activeMembers.filter((m) => m.departmentIds.includes(departmentId));
  } else {
    // Unassigned alerts go to Company Admins so urgent mail is never silently dropped
    assignedMembers = activeMembers.filter((m) => m.role === 'company_admin');
  }

  const assignedUserIds = Array.from(new Set(assignedMembers.map((m) => m.userId))).slice(
    0,
    MAX_ASSIGNED_MEMBERS_PER_ALERT
  );

  return {
    suppressed: false,
    suppressionReason: null,
    alertRuleOutcome: alertEval.outcome,
    departmentId,
    departmentName,
    matchedRuleId,
    matchedRuleName,
    assignedUserIds,
    routeReason: alertEval.outcome === 'boosted' ? `${alertEval.reason} ${routeReason}` : routeReason,
  };
}

/**
 * Selects eligible notification recipients for a routed alert, respecting
 * member active status and each member's personal notification preferences.
 */
export function selectDepartmentRecipients(
  alert: Pick<CompanyMailAlert, 'assignedUserIds' | 'priority' | 'isSpam' | 'alertRuleOutcome'>,
  members: CompanyMember[],
  channel: CompanyNotificationChannel
): CompanyMember[] {
  if (alert.isSpam || alert.priority === 'SPAM' || alert.priority === 'PROMOTIONS') {
    return [];
  }
  if (alert.alertRuleOutcome === 'muted' || alert.alertRuleOutcome === 'spam_blocked') {
    return [];
  }

  const assignedSet = new Set(alert.assignedUserIds);
  const out: CompanyMember[] = [];
  const seen = new Set<string>();

  for (const member of members) {
    if (member.status !== 'active') continue;
    if (!assignedSet.has(member.userId)) continue;
    if (seen.has(member.userId)) continue;

    if (channel === 'in_app' && !member.notifyInApp) continue;
    if (channel === 'whatsapp') {
      if (!member.notifyWhatsApp) continue;
      if (!member.whatsappPhone || member.whatsappPhone.replace(/\D/g, '').length < 7) continue;
    }
    if (channel === 'email') {
      if (!member.notifyEmail) continue;
      if (!member.email || !member.email.includes('@')) continue;
    }

    seen.add(member.userId);
    out.push(member);
  }

  return out;
}

/**
 * Computes email acknowledgement progress strictly from explicit member acknowledgements.
 * Opening/reading an email (`readByUserIds`) or WhatsApp delivery (`whatsappDispatchStatus`)
 * never counts toward acknowledgement.
 */
export function computeAcknowledgementSummary(
  assignedUserIds: string[],
  acknowledgements: Array<Pick<CompanyAlertAcknowledgement, 'userId' | 'userName' | 'acknowledgedAt'>>,
  membersByUid: Map<string, CompanyMember>
): {
  acknowledgedCount: number;
  pendingCount: number;
  acknowledgedUsers: Array<{ userId: string; userName: string; acknowledgedAt: string }>;
  pendingUsers: Array<{ userId: string; userName: string }>;
  isFullyAcknowledged: boolean;
} {
  const uniqueAssigned = Array.from(new Set(assignedUserIds));
  const ackMap = new Map<string, { userId: string; userName: string; acknowledgedAt: string }>();
  for (const ack of acknowledgements) {
    if (!ackMap.has(ack.userId)) {
      ackMap.set(ack.userId, {
        userId: ack.userId,
        userName: ack.userName || membersByUid.get(ack.userId)?.displayName || 'Team Member',
        acknowledgedAt: ack.acknowledgedAt,
      });
    }
  }

  const acknowledgedUsers: Array<{ userId: string; userName: string; acknowledgedAt: string }> = [];
  const pendingUsers: Array<{ userId: string; userName: string }> = [];

  for (const uid of uniqueAssigned) {
    const existingAck = ackMap.get(uid);
    if (existingAck) {
      acknowledgedUsers.push(existingAck);
    } else {
      pendingUsers.push({
        userId: uid,
        userName: membersByUid.get(uid)?.displayName || membersByUid.get(uid)?.email || 'Team Member',
      });
    }
  }

  // Include any ad-hoc admin acknowledgement even if added outside assigned snapshot
  for (const [uid, ack] of ackMap.entries()) {
    if (!uniqueAssigned.includes(uid)) {
      acknowledgedUsers.push(ack);
    }
  }

  return {
    acknowledgedCount: acknowledgedUsers.length,
    pendingCount: pendingUsers.length,
    acknowledgedUsers,
    pendingUsers,
    isFullyAcknowledged: uniqueAssigned.length > 0 && pendingUsers.length === 0,
  };
}

export function getAckSlaHours(priority: EmailClassification, slaHoursOverride?: number): number {
  if (typeof slaHoursOverride === 'number' && Number.isFinite(slaHoursOverride) && slaHoursOverride >= 0) {
    return slaHoursOverride;
  }
  return DEFAULT_ACK_SLA_HOURS[priority] ?? 24;
}

/**
 * Computes individual employee acknowledgement status strictly from explicit acknowledgement records.
 * Returns 'acknowledged' only if THAT specific userId is in acknowledgedUserIds.
 * Otherwise returns 'overdue' once past the SLA window, or 'pending'.
 */
export function getEmployeeAckStatus(
  alert: Pick<CompanyMailAlert, 'receivedAt' | 'priority' | 'acknowledgedUserIds' | 'isSpam'>,
  userId: string,
  nowMs: number = Date.now(),
  slaHoursOverride?: number
): AcknowledgementStatus {
  if (alert.acknowledgedUserIds?.includes(userId)) {
    return 'acknowledged';
  }
  if (alert.isSpam || alert.priority === 'SPAM' || alert.priority === 'PROMOTIONS') {
    return 'pending';
  }
  const slaHours = getAckSlaHours(alert.priority, slaHoursOverride);
  if (slaHours <= 0) return 'pending';
  const receivedMs = new Date(alert.receivedAt).getTime();
  if (!Number.isFinite(receivedMs)) return 'pending';
  return nowMs - receivedMs > slaHours * 60 * 60 * 1000 ? 'overdue' : 'pending';
}

export function isAlertOverdue(
  alert: Pick<CompanyMailAlert, 'receivedAt' | 'priority' | 'assignedUserIds' | 'acknowledgedUserIds' | 'isSpam'>,
  nowMs: number = Date.now(),
  slaHoursOverride?: number
): boolean {
  if (alert.isSpam || alert.priority === 'SPAM' || alert.priority === 'PROMOTIONS') {
    return false;
  }
  const assigned = alert.assignedUserIds || [];
  if (assigned.length === 0) return false;
  return assigned.some(
    (uid) => getEmployeeAckStatus(alert, uid, nowMs, slaHoursOverride) === 'overdue'
  );
}

/**
 * Aggregates department-wise and employee-wise acknowledgement reports strictly per employee.
 * One employee's acknowledgement never marks another employee as acknowledged.
 */
export function computeAcknowledgementReports(
  alerts: CompanyMailAlert[],
  departments: CompanyDepartment[],
  members: CompanyMember[],
  whatsappRecipients: EmployeeWhatsAppRecipient[] = [],
  nowMs: number = Date.now(),
  slaHoursOverride?: number
): CompanyAcknowledgementReports {
  const nonSpam = alerts.filter((a) => !a.isSpam && a.priority !== 'SPAM');
  const deptNameById = new Map(departments.map((d) => [d.deptId, d.name]));
  const membersByUid = new Map(members.map((m) => [m.userId, m]));
  const recipientByLinkedUid = new Map<string, EmployeeWhatsAppRecipient>();
  for (const rec of whatsappRecipients) {
    if (rec.linkedUserId) {
      recipientByLinkedUid.set(rec.linkedUserId, rec);
    }
  }

  const deptBuckets = new Map<string, DepartmentAckReportRow>();
  for (const dept of departments) {
    deptBuckets.set(dept.deptId, {
      departmentId: dept.deptId,
      departmentName: dept.name,
      totalAlerts: 0,
      totalAssignments: 0,
      acknowledged: 0,
      pending: 0,
      overdue: 0,
    });
  }

  const empBuckets = new Map<string, EmployeeAckReportRow>();
  for (const member of members) {
    const linkedRec = recipientByLinkedUid.get(member.userId);
    const deptNames = member.departmentIds
      .map((id) => deptNameById.get(id) || id)
      .filter(Boolean);
    empBuckets.set(member.userId, {
      userId: member.userId,
      employeeId: linkedRec?.employeeId || '',
      name: member.displayName || member.email || member.userId,
      departmentIds: [...member.departmentIds],
      departmentNames: deptNames,
      assigned: 0,
      acknowledged: 0,
      pending: 0,
      overdue: 0,
    });
  }

  for (const alert of nonSpam) {
    const deptKey = alert.departmentId || 'unassigned';
    const deptLabel = alert.departmentName || deptNameById.get(deptKey) || 'Unassigned';
    if (!deptBuckets.has(deptKey)) {
      deptBuckets.set(deptKey, {
        departmentId: deptKey,
        departmentName: deptLabel,
        totalAlerts: 0,
        totalAssignments: 0,
        acknowledged: 0,
        pending: 0,
        overdue: 0,
      });
    }
    const deptBucket = deptBuckets.get(deptKey)!;
    deptBucket.totalAlerts += 1;

    const uniqueAssigned = Array.from(new Set(alert.assignedUserIds || []));
    for (const uid of uniqueAssigned) {
      const status = getEmployeeAckStatus(alert, uid, nowMs, slaHoursOverride);
      deptBucket.totalAssignments += 1;
      if (status === 'acknowledged') deptBucket.acknowledged += 1;
      else if (status === 'overdue') deptBucket.overdue += 1;
      else deptBucket.pending += 1;

      if (!empBuckets.has(uid)) {
        const m = membersByUid.get(uid);
        const linkedRec = recipientByLinkedUid.get(uid);
        const deptIds = m?.departmentIds || (alert.departmentId ? [alert.departmentId] : []);
        empBuckets.set(uid, {
          userId: uid,
          employeeId: linkedRec?.employeeId || '',
          name: m?.displayName || m?.email || uid,
          departmentIds: deptIds,
          departmentNames: deptIds.map((id) => deptNameById.get(id) || id),
          assigned: 0,
          acknowledged: 0,
          pending: 0,
          overdue: 0,
        });
      }
      const emp = empBuckets.get(uid)!;
      emp.assigned += 1;
      if (status === 'acknowledged') emp.acknowledged += 1;
      else if (status === 'overdue') emp.overdue += 1;
      else emp.pending += 1;
    }
  }

  return {
    byDepartment: Array.from(deptBuckets.values()).sort(
      (a, b) => b.overdue - a.overdue || b.pending - a.pending || b.totalAlerts - a.totalAlerts
    ),
    byEmployee: Array.from(empBuckets.values())
      .filter((e) => e.assigned > 0 || membersByUid.get(e.userId)?.status === 'active')
      .sort((a, b) => b.overdue - a.overdue || b.pending - a.pending || a.name.localeCompare(b.name)),
  };
}

export function computeCompanyDashboardKPIs(
  alerts: CompanyMailAlert[],
  departments: CompanyDepartment[],
  currentUserId: string,
  nowMs: number = Date.now(),
  slaHoursOverride?: number
): CompanyDashboardKPIs {
  const nonSpam = alerts.filter((a) => !a.isSpam && a.priority !== 'SPAM');
  const deptMap = new Map<
    string,
    {
      departmentId: string;
      departmentName: string;
      total: number;
      pending: number;
      acknowledged: number;
      overdue: number;
      urgent: number;
    }
  >();

  for (const dept of departments) {
    deptMap.set(dept.deptId, {
      departmentId: dept.deptId,
      departmentName: dept.name,
      total: 0,
      pending: 0,
      acknowledged: 0,
      overdue: 0,
      urgent: 0,
    });
  }

  let unreadEmails = 0;
  let pendingAcknowledgements = 0;
  let acknowledgedEmails = 0;
  let overdueAcknowledgements = 0;
  let urgentEmails = 0;

  for (const alert of nonSpam) {
    const isRead = alert.readByUserIds?.includes(currentUserId);
    if (!isRead) unreadEmails += 1;

    const hasPending = alert.pendingCount > 0 || (alert.assignedUserIds.length > 0 && alert.acknowledgedCount === 0);
    const isFullyAcked =
      alert.assignedUserIds.length > 0 && alert.pendingCount === 0 && alert.acknowledgedCount > 0;
    const overdue = isAlertOverdue(alert, nowMs, slaHoursOverride);

    if (hasPending) pendingAcknowledgements += 1;
    if (isFullyAcked) acknowledgedEmails += 1;
    if (overdue) overdueAcknowledgements += 1;

    const isUrgent = alert.priority === 'CRITICAL' || alert.urgency === 'critical';
    if (isUrgent) urgentEmails += 1;

    const key = alert.departmentId || 'unassigned';
    const label = alert.departmentName || 'Unassigned';
    if (!deptMap.has(key)) {
      deptMap.set(key, {
        departmentId: key,
        departmentName: label,
        total: 0,
        pending: 0,
        acknowledged: 0,
        overdue: 0,
        urgent: 0,
      });
    }
    const bucket = deptMap.get(key)!;
    bucket.total += 1;
    if (hasPending) bucket.pending += 1;
    if (isFullyAcked) bucket.acknowledged += 1;
    if (overdue) bucket.overdue += 1;
    if (isUrgent) bucket.urgent += 1;
  }

  return {
    totalEmails: nonSpam.length,
    unreadEmails,
    pendingAcknowledgements,
    acknowledgedEmails,
    overdueAcknowledgements,
    urgentEmails,
    departmentCounts: Array.from(deptMap.values()).sort((a, b) => b.total - a.total),
  };
}

export function filterCompanyAlerts(
  alerts: CompanyMailAlert[],
  filters: CompanyEmailFilterState,
  currentUserId: string,
  nowMs: number = Date.now(),
  slaHoursOverride?: number
): CompanyMailAlert[] {
  const q = filters.searchQuery.trim().toLowerCase();

  return alerts.filter((alert) => {
    if (filters.departmentId && filters.departmentId !== 'ALL') {
      const target = filters.departmentId === 'unassigned' ? '' : filters.departmentId;
      if ((alert.departmentId || '') !== target) return false;
    }

    if (filters.priority && filters.priority !== 'ALL' && alert.priority !== filters.priority) {
      return false;
    }

    if (filters.ackStatus && filters.ackStatus !== 'ALL') {
      const userAcked = alert.acknowledgedUserIds?.includes(currentUserId);
      const userAssigned = alert.assignedUserIds?.includes(currentUserId);
      if (filters.ackStatus === 'PENDING' && alert.pendingCount === 0) return false;
      if (
        filters.ackStatus === 'OVERDUE' &&
        !isAlertOverdue(alert, nowMs, slaHoursOverride)
      ) {
        return false;
      }
      if (
        filters.ackStatus === 'ACKNOWLEDGED' &&
        !(alert.assignedUserIds.length > 0 && alert.pendingCount === 0 && alert.acknowledgedCount > 0)
      ) {
        return false;
      }
      if (
        filters.ackStatus === 'PARTIAL' &&
        !(alert.acknowledgedCount > 0 && alert.pendingCount > 0)
      ) {
        return false;
      }
      if (filters.ackStatus === 'MY_PENDING' && !(userAssigned && !userAcked)) {
        return false;
      }
    }

    if (filters.dateRange && filters.dateRange !== 'ALL') {
      const ts = new Date(alert.receivedAt).getTime();
      if (!Number.isFinite(ts)) return false;
      const ageMs = nowMs - ts;
      if (filters.dateRange === 'TODAY' && ageMs > 24 * 60 * 60 * 1000) return false;
      if (filters.dateRange === '7D' && ageMs > 7 * 24 * 60 * 60 * 1000) return false;
      if (filters.dateRange === '30D' && ageMs > 30 * 24 * 60 * 60 * 1000) return false;
    }

    if (q) {
      const hay = [
        alert.subject,
        alert.sender,
        alert.senderEmail,
        alert.bodyPreview,
        alert.departmentName,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });
}

export function canUserAcknowledgeAlert(
  alert: Pick<CompanyMailAlert, 'assignedUserIds'>,
  member: CompanyMember | null
): boolean {
  if (!member || member.status !== 'active') return false;
  return alert.assignedUserIds.includes(member.userId);
}

export function canUserViewAckDetails(
  alert: Pick<CompanyMailAlert, 'departmentId'>,
  member: CompanyMember | null,
  departments: CompanyDepartment[]
): boolean {
  if (!member || member.status !== 'active') return false;
  if (member.role === 'company_admin') return true;
  if (member.role === 'team_leader') {
    if (!alert.departmentId) return false;
    if (member.departmentIds.includes(alert.departmentId)) return true;
    const dept = departments.find((d) => d.deptId === alert.departmentId);
    return Boolean(dept?.leaderUserIds?.includes(member.userId));
  }
  return false;
}
