import type {
  AdminEmployeeGmailStatusSummary,
  CompanyDepartment,
  CompanyMember,
  EmployeeGmailSyncState,
  EmployeeWhatsAppRecipient,
} from '../types/company';

export interface ResolvedEmployeeWhatsAppTarget {
  phone: string;
  source: 'team_recipient' | 'company_member' | 'personal_settings' | 'none';
  recipientName: string;
}

/**
 * Resolves the WhatsApp destination strictly for the signed-in employee's own Gmail alerts.
 * Never falls back to another employee's WhatsApp number.
 */
export function resolveEmployeeWhatsAppTarget(params: {
  userId: string;
  member?: CompanyMember | null;
  recipients?: EmployeeWhatsAppRecipient[];
  settingsRecipientPhone?: string;
}): ResolvedEmployeeWhatsAppTarget {
  const uid = String(params.userId || '').trim();

  if (uid && Array.isArray(params.recipients)) {
    const linked = params.recipients.find(
      (r) =>
        r.status === 'active' &&
        r.notifyWhatsApp !== false &&
        String(r.linkedUserId || '').trim() === uid &&
        String(r.whatsappPhone || '').trim().length > 0
    );
    if (linked) {
      return {
        phone: linked.whatsappPhone.trim(),
        source: 'team_recipient',
        recipientName: linked.fullName || 'Employee',
      };
    }
  }

  if (
    params.member &&
    params.member.userId === uid &&
    params.member.status === 'active' &&
    params.member.notifyWhatsApp !== false &&
    String(params.member.whatsappPhone || '').trim().length > 0
  ) {
    return {
      phone: params.member.whatsappPhone.trim(),
      source: 'company_member',
      recipientName: params.member.displayName || params.member.email || 'Employee',
    };
  }

  const fallbackPhone = String(params.settingsRecipientPhone || '').trim();
  if (fallbackPhone) {
    return {
      phone: fallbackPhone,
      source: 'personal_settings',
      recipientName: params.member?.displayName || 'Self',
    };
  }

  return {
    phone: '',
    source: 'none',
    recipientName: '',
  };
}

export interface EmployeeMonitoringRow {
  userId: string;
  displayName: string;
  email: string;
  role: CompanyMember['role'];
  departmentIds: string[];
  departmentNames: string[];
  whatsappPhone: string;
  gmailConnected: boolean;
  gmailAddress: string;
  syncState: EmployeeGmailSyncState;
  lastSyncTime: string;
  lastError: string;
  hasRefreshToken: boolean;
}

export interface DepartmentMonitoringStatRow {
  departmentId: string;
  departmentName: string;
  totalEmployees: number;
  connectedCount: number;
  disconnectedCount: number;
  failedCount: number;
  syncingCount: number;
}

export interface AdminEmployeeGmailStats {
  totalEmployees: number;
  connectedCount: number;
  disconnectedCount: number;
  failedCount: number;
  syncingCount: number;
  employees: EmployeeMonitoringRow[];
  byDepartment: DepartmentMonitoringStatRow[];
}

export function computeEmployeeGmailAdminStats(params: {
  members: CompanyMember[];
  departments: CompanyDepartment[];
  recipients?: EmployeeWhatsAppRecipient[];
  backendStatuses?: AdminEmployeeGmailStatusSummary[];
}): AdminEmployeeGmailStats {
  const activeMembers = params.members.filter((m) => m.status === 'active');
  const deptNameById = new Map<string, string>();
  for (const dept of params.departments) {
    deptNameById.set(dept.deptId, dept.name);
  }

  const backendByUid = new Map<string, AdminEmployeeGmailStatusSummary>();
  for (const st of params.backendStatuses || []) {
    if (st.userId) backendByUid.set(st.userId, st);
  }

  const recipientPhoneByUid = new Map<string, string>();
  for (const r of params.recipients || []) {
    if (r.status === 'active' && r.linkedUserId && r.whatsappPhone) {
      recipientPhoneByUid.set(r.linkedUserId, r.whatsappPhone);
    }
  }

  const employees: EmployeeMonitoringRow[] = activeMembers.map((m) => {
    const backend = backendByUid.get(m.userId);
    const gmailConnected = backend
      ? backend.connected
      : Boolean(m.gmailConnected);
    const syncState: EmployeeGmailSyncState = backend
      ? backend.syncState
      : m.gmailSyncStatus || (m.gmailConnected ? 'connected' : 'disconnected');
    const gmailAddress = backend?.gmailAddress || m.gmailAddress || '';
    const lastSyncTime = backend?.lastSyncTime || m.gmailLastSyncTime || '';
    const lastError = backend?.lastError || m.gmailLastError || '';
    const departmentNames =
      m.departmentIds.length > 0
        ? m.departmentIds.map((id) => deptNameById.get(id) || 'Department')
        : ['Unassigned'];

    return {
      userId: m.userId,
      displayName: m.displayName || m.email || 'Employee',
      email: m.email,
      role: m.role,
      departmentIds: m.departmentIds,
      departmentNames,
      whatsappPhone: recipientPhoneByUid.get(m.userId) || m.whatsappPhone || '',
      gmailConnected,
      gmailAddress,
      syncState,
      lastSyncTime,
      lastError,
      hasRefreshToken: Boolean(backend?.hasRefreshToken),
    };
  });

  employees.sort((a, b) => a.displayName.localeCompare(b.displayName));

  let connectedCount = 0;
  let disconnectedCount = 0;
  let failedCount = 0;
  let syncingCount = 0;

  for (const emp of employees) {
    if (emp.syncState === 'syncing') {
      syncingCount += 1;
      connectedCount += 1;
    } else if (emp.syncState === 'failed') {
      failedCount += 1;
      if (emp.gmailConnected) connectedCount += 1;
      else disconnectedCount += 1;
    } else if (emp.gmailConnected && emp.syncState === 'connected') {
      connectedCount += 1;
    } else {
      disconnectedCount += 1;
    }
  }

  const deptBuckets = new Map<string, DepartmentMonitoringStatRow>();
  for (const dept of params.departments.filter((d) => d.active)) {
    deptBuckets.set(dept.deptId, {
      departmentId: dept.deptId,
      departmentName: dept.name,
      totalEmployees: 0,
      connectedCount: 0,
      disconnectedCount: 0,
      failedCount: 0,
      syncingCount: 0,
    });
  }

  for (const emp of employees) {
    const targetIds = emp.departmentIds.length > 0 ? emp.departmentIds : ['unassigned'];
    for (const deptId of targetIds) {
      let bucket = deptBuckets.get(deptId);
      if (!bucket) {
        bucket = {
          departmentId: deptId,
          departmentName: deptId === 'unassigned' ? 'Unassigned' : deptNameById.get(deptId) || 'Department',
          totalEmployees: 0,
          connectedCount: 0,
          disconnectedCount: 0,
          failedCount: 0,
          syncingCount: 0,
        };
        deptBuckets.set(deptId, bucket);
      }
      bucket.totalEmployees += 1;
      if (emp.syncState === 'syncing') {
        bucket.syncingCount += 1;
        bucket.connectedCount += 1;
      } else if (emp.syncState === 'failed') {
        bucket.failedCount += 1;
        if (emp.gmailConnected) bucket.connectedCount += 1;
        else bucket.disconnectedCount += 1;
      } else if (emp.gmailConnected && emp.syncState === 'connected') {
        bucket.connectedCount += 1;
      } else {
        bucket.disconnectedCount += 1;
      }
    }
  }

  const byDepartment = Array.from(deptBuckets.values())
    .filter((d) => d.totalEmployees > 0 || d.departmentId !== 'unassigned')
    .sort((a, b) => a.departmentName.localeCompare(b.departmentName));

  return {
    totalEmployees: employees.length,
    connectedCount,
    disconnectedCount,
    failedCount,
    syncingCount,
    employees,
    byDepartment,
  };
}
