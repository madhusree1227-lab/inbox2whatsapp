import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Lock,
  RefreshCw,
  Users,
  XCircle,
} from 'lucide-react';
import type { AdminEmployeeGmailStats } from '../utils/employeeGmailMonitoring';
import type { EmployeeGmailSyncState } from '../types/company';

interface AdminEmployeeGmailPanelProps {
  stats: AdminEmployeeGmailStats;
  loadingStatuses: boolean;
  onRefreshStatuses: () => void;
}

function formatLastSync(iso: string): string {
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

function statusPill(state: EmployeeGmailSyncState): { label: string; className: string } {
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

export function AdminEmployeeGmailPanel({
  stats,
  loadingStatuses,
  onRefreshStatuses,
}: AdminEmployeeGmailPanelProps) {
  return (
    <section
      className="bg-white border border-[#E4E1EE] rounded-2xl p-6 space-y-6"
      aria-label="Employee Gmail monitoring overview"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#6D28D9]" />
            <h2 className="text-base font-semibold text-[#0F172A]">
              Employee Gmail Monitoring Overview
            </h2>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#F3F0FA] text-[#5B21B6]">
              <Lock className="w-3 h-3" />
              Status only
            </span>
          </div>
          <p className="text-sm text-[#64748B]">
            Monitor connection health across every employee and department. Private email contents and OAuth tokens are never visible to administrators.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefreshStatuses}
          disabled={loadingStatuses}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] hover:bg-[#F3F0FA] text-sm font-medium text-[#334155] transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-4 h-4 ${loadingStatuses ? 'animate-spin' : ''}`} />
          {loadingStatuses ? 'Refreshing...' : 'Refresh Status'}
        </button>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#64748B] mb-1">
            <span>Total Employees</span>
            <Users className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-bold text-[#0F172A] tabular-nums">
            {stats.totalEmployees}
          </div>
        </div>

        <div className="rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#15803D] mb-1">
            <span>Connected Gmail</span>
            <CheckCircle2 className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-bold text-[#14532D] tabular-nums">
            {stats.connectedCount}
          </div>
        </div>

        <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#475569] mb-1">
            <span>Disconnected Gmail</span>
            <XCircle className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-bold text-[#0F172A] tabular-nums">
            {stats.disconnectedCount}
          </div>
        </div>

        <div className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#DC2626] mb-1">
            <span>Sync Failures</span>
            <AlertTriangle className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-bold text-[#991B1B] tabular-nums">
            {stats.failedCount}
          </div>
        </div>
      </div>

      {/* Individual employee monitoring status table */}
      <div className="space-y-2.5">
        <h3 className="text-sm font-semibold text-[#0F172A]">
          Individual Monitoring Status
        </h3>
        {stats.employees.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#E4E1EE] py-6 px-4 text-center text-sm text-[#64748B]">
            No active employees found yet.
          </div>
        ) : (
          <div className="overflow-x-auto border border-[#E4E1EE] rounded-xl">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#F8F7FC] text-xs font-medium text-[#64748B] border-b border-[#E4E1EE]">
                <tr>
                  <th className="py-2.5 px-3">Employee</th>
                  <th className="py-2.5 px-3">Department</th>
                  <th className="py-2.5 px-3">Connected Gmail</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Last Sync</th>
                  <th className="py-2.5 px-3">WhatsApp Number</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1EEF8]">
                {stats.employees.map((emp) => {
                  const pill = statusPill(emp.syncState);
                  return (
                    <tr key={emp.userId} className="hover:bg-[#F8F7FC]">
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-[#0F172A]">{emp.displayName}</div>
                        <div className="text-xs text-[#64748B]">{emp.email}</div>
                      </td>
                      <td className="py-2.5 px-3 text-xs text-[#334155]">
                        {emp.departmentNames.join(', ')}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-[#0F172A]">
                        {emp.gmailAddress || <span className="text-[#94A3B8]">—</span>}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${pill.className}`}>
                          {pill.label}
                        </span>
                        {emp.lastError && (
                          <div className="text-[11px] text-[#DC2626] mt-0.5 max-w-[180px] truncate" title={emp.lastError}>
                            {emp.lastError}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-[#64748B] whitespace-nowrap">
                        {formatLastSync(emp.lastSyncTime)}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-[#334155] whitespace-nowrap">
                        {emp.whatsappPhone || <span className="text-[#94A3B8]">Unset</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Department-wise monitoring statistics */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-1.5">
          <Building2 className="w-4 h-4 text-[#64748B]" />
          <h3 className="text-sm font-semibold text-[#0F172A]">
            Department-wise Monitoring Statistics
          </h3>
        </div>
        {stats.byDepartment.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#E4E1EE] py-5 px-4 text-center text-sm text-[#64748B]">
            No departments configured yet.
          </div>
        ) : (
          <div className="overflow-x-auto border border-[#E4E1EE] rounded-xl">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#F8F7FC] text-xs font-medium text-[#64748B] border-b border-[#E4E1EE]">
                <tr>
                  <th className="py-2.5 px-3">Department</th>
                  <th className="py-2.5 px-3 text-right">Employees</th>
                  <th className="py-2.5 px-3 text-right">Connected</th>
                  <th className="py-2.5 px-3 text-right">Disconnected</th>
                  <th className="py-2.5 px-3 text-right">Failed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1EEF8]">
                {stats.byDepartment.map((dept) => (
                  <tr key={dept.departmentId} className="hover:bg-[#F8F7FC]">
                    <td className="py-2.5 px-3 font-medium text-[#0F172A]">{dept.departmentName}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#334155]">
                      {dept.totalEmployees}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-medium text-[#15803D]">
                      {dept.connectedCount}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#475569]">
                      {dept.disconnectedCount}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#DC2626]">
                      {dept.failedCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
