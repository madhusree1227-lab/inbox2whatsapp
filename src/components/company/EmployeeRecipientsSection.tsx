import { useMemo, useState } from 'react';
import { Pencil, Plus, Power, Search, ShieldCheck, Trash2, Users, X } from 'lucide-react';
import type {
  CompanyDepartment,
  CompanyRole,
  EmployeeWhatsAppRecipient,
} from '../../types/company';
import {
  filterEmployeeRecipients,
  findRecipientConflicts,
  validateEmployeeRecipientInput,
  type EmployeeRecipientInput,
} from '../../utils/employeeRecipients';
import { validateEmployeeWhatsAppPhone } from '../../utils/whatsappMapping';

interface EmployeeRecipientsSectionProps {
  recipients: EmployeeWhatsAppRecipient[];
  departments: CompanyDepartment[];
  isCompanyAdmin: boolean;
  onSaveRecipient: (input: EmployeeRecipientInput, recipientId?: string) => Promise<void>;
  onToggleStatus: (recipient: EmployeeWhatsAppRecipient) => Promise<void>;
  onDeleteRecipient: (recipientId: string) => Promise<void>;
}

const ROLE_LABELS: Record<CompanyRole, string> = {
  company_admin: 'Admin',
  team_leader: 'Team Leader',
  team_member: 'Team Member',
};

const EMPTY_FORM = (defaultDept: CompanyDepartment | undefined): EmployeeRecipientInput => ({
  employeeId: '',
  fullName: '',
  whatsappPhone: '',
  position: '',
  departmentId: defaultDept?.deptId || '',
  departmentName: defaultDept?.name || '',
  role: 'team_member',
  status: 'active',
  notifyWhatsApp: true,
});

export function EmployeeRecipientsSection({
  recipients,
  departments,
  isCompanyAdmin,
  onSaveRecipient,
  onToggleStatus,
  onDeleteRecipient,
}: EmployeeRecipientsSectionProps) {
  const activeDepts = useMemo(() => departments.filter((d) => d.active !== false), [departments]);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [form, setForm] = useState<EmployeeRecipientInput>(() => EMPTY_FORM(activeDepts[0]));
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const filtered = useMemo(
    () => filterEmployeeRecipients(recipients, searchQuery, statusFilter),
    [recipients, searchQuery, statusFilter]
  );

  if (!isCompanyAdmin) {
    return (
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-[#F5F3FF] text-[#6D28D9] flex items-center justify-center shrink-0">
          <ShieldCheck className="w-4 h-4" />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-[#0F172A]">Employee WhatsApp Recipients</h3>
          <p className="text-xs text-[#64748B] mt-0.5">
            Restricted to authorized Admins to protect employee contact information. Update your own WhatsApp number above under My Alert Preferences.
          </p>
        </div>
      </section>
    );
  }

  const openAddForm = () => {
    setEditingId(undefined);
    setForm(EMPTY_FORM(activeDepts[0]));
    setFormError('');
    setFormOpen(true);
  };

  const openEditForm = (rec: EmployeeWhatsAppRecipient) => {
    setEditingId(rec.recipientId);
    setForm({
      employeeId: rec.employeeId,
      fullName: rec.fullName,
      whatsappPhone: rec.whatsappPhone.startsWith('+') ? rec.whatsappPhone : `+${rec.whatsappPhone}`,
      position: rec.position,
      departmentId: rec.departmentId,
      departmentName: rec.departmentName,
      role: rec.role,
      status: rec.status,
      notifyWhatsApp: rec.notifyWhatsApp,
      linkedUserId: rec.linkedUserId,
    });
    setFormError('');
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(undefined);
    setFormError('');
  };

  const phoneLiveCheck = form.whatsappPhone.trim()
    ? validateEmployeeWhatsAppPhone(form.whatsappPhone)
    : null;

  const liveConflicts =
    form.employeeId.trim() || form.whatsappPhone.trim()
      ? findRecipientConflicts(
          recipients,
          {
            employeeId: form.employeeId,
            whatsappPhone: form.whatsappPhone,
            status: form.status,
          },
          editingId
        )
      : {};

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const validation = validateEmployeeRecipientInput(form);
    if (!validation.valid) {
      setFormError(validation.error || 'Please check the employee details.');
      return;
    }

    if (liveConflicts.duplicateEmployeeId) {
      setFormError(
        `Employee ID "${liveConflicts.duplicateEmployeeId.employeeId}" is already assigned to ${liveConflicts.duplicateEmployeeId.fullName}.`
      );
      return;
    }
    if (liveConflicts.duplicatePhone) {
      setFormError(
        `Duplicate active WhatsApp number: already used by ${liveConflicts.duplicatePhone.fullName} (${liveConflicts.duplicatePhone.employeeId}).`
      );
      return;
    }

    setSaving(true);
    try {
      await onSaveRecipient(
        {
          ...form,
          employeeId: validation.normalizedEmployeeId,
          whatsappPhone: validation.normalizedPhone,
        },
        editingId
      );
      closeForm();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save employee recipient.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteId) return;
    setDeleting(true);
    try {
      await onDeleteRecipient(confirmDeleteId);
      setConfirmDeleteId(null);
    } finally {
      setDeleting(false);
    }
  };

  const activeCount = recipients.filter((r) => r.status === 'active').length;

  return (
    <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Users className="w-4 h-4 text-[#6D28D9] mt-0.5 shrink-0" />
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Employee WhatsApp Recipients ({recipients.length})
            </h3>
            <p className="text-xs text-[#64748B]">
              Department-routed alerts are sent through your existing QR-connected WhatsApp account to {activeCount} active recipient(s).
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={openAddForm}
          disabled={activeDepts.length === 0}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Employee
        </button>
      </div>

      {/* Add / Edit Inline Form */}
      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="bg-[#F8F7FC] border border-[#DDD6FE] rounded-xl p-4 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[#0F172A]">
              {editingId ? 'Edit Employee Recipient' : 'Add Employee Recipient'}
            </h4>
            <button
              type="button"
              onClick={closeForm}
              className="p-1 rounded hover:bg-[#EDE9FE] text-[#64748B]"
              aria-label="Close form"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#475569]">Employee ID *</span>
              <input
                type="text"
                value={form.employeeId}
                onChange={(e) => setForm((f) => ({ ...f, employeeId: e.target.value }))}
                placeholder="EMP-101"
                required
                maxLength={40}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs uppercase focus:outline-none focus:border-[#6D28D9]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#475569]">Full Name *</span>
              <input
                type="text"
                value={form.fullName}
                onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
                placeholder="e.g. Asha Rao"
                required
                maxLength={120}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs focus:outline-none focus:border-[#6D28D9]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#475569]">WhatsApp Number (with country code) *</span>
              <input
                type="tel"
                value={form.whatsappPhone}
                onChange={(e) => setForm((f) => ({ ...f, whatsappPhone: e.target.value }))}
                placeholder="+919876543210"
                required
                maxLength={32}
                className={`w-full px-3 py-2 rounded-lg border bg-white text-xs tabular-nums focus:outline-none ${
                  phoneLiveCheck && !phoneLiveCheck.valid
                    ? 'border-[#FCA5A5] focus:border-[#DC2626]'
                    : 'border-[#E4E1EE] focus:border-[#6D28D9]'
                }`}
              />
              {phoneLiveCheck && !phoneLiveCheck.valid && (
                <span className="block text-[11px] text-[#DC2626]">{phoneLiveCheck.error}</span>
              )}
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#475569]">Position / Designation *</span>
              <input
                type="text"
                value={form.position}
                onChange={(e) => setForm((f) => ({ ...f, position: e.target.value }))}
                placeholder="e.g. Support Engineer"
                required
                maxLength={100}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs focus:outline-none focus:border-[#6D28D9]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#475569]">Department *</span>
              <select
                value={form.departmentId}
                onChange={(e) => {
                  const dept = activeDepts.find((d) => d.deptId === e.target.value);
                  setForm((f) => ({
                    ...f,
                    departmentId: e.target.value,
                    departmentName: dept?.name || '',
                  }));
                }}
                required
                className="w-full px-3 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs focus:outline-none focus:border-[#6D28D9]"
              >
                {activeDepts.length === 0 && <option value="">No active departments</option>}
                {activeDepts.map((d) => (
                  <option key={d.deptId} value={d.deptId}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[#475569]">Role *</span>
                <select
                  value={form.role}
                  onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as CompanyRole }))}
                  className="w-full px-2.5 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs focus:outline-none focus:border-[#6D28D9]"
                >
                  <option value="team_member">Team Member</option>
                  <option value="team_leader">Team Leader</option>
                  <option value="company_admin">Admin</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[#475569]">Status *</span>
                <select
                  value={form.status}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, status: e.target.value as 'active' | 'inactive' }))
                  }
                  className="w-full px-2.5 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs focus:outline-none focus:border-[#6D28D9]"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </label>
            </div>
          </div>

          {(formError || liveConflicts.duplicateEmployeeId || liveConflicts.duplicatePhone) && (
            <p className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">
              {formError ||
                (liveConflicts.duplicateEmployeeId
                  ? `Employee ID "${liveConflicts.duplicateEmployeeId.employeeId}" is already used by ${liveConflicts.duplicateEmployeeId.fullName}.`
                  : `WhatsApp number is already assigned to active employee ${liveConflicts.duplicatePhone?.fullName}.`)}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
            >
              {saving ? 'Saving…' : editingId ? 'Save Changes' : 'Add Recipient'}
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="px-3.5 py-2 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#475569] hover:bg-[#F8F7FC] whitespace-nowrap"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Search & Status Filters */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name, department, position, or Employee ID…"
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
          className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs bg-white focus:outline-none focus:border-[#6D28D9] sm:w-40"
        >
          <option value="all">All Statuses</option>
          <option value="active">Active Only</option>
          <option value="inactive">Inactive Only</option>
        </select>
      </div>

      {/* Recipients Table */}
      <div className="overflow-x-auto border border-[#E4E1EE] rounded-lg">
        <table className="w-full text-xs">
          <thead className="bg-[#F8F7FC] text-[#64748B] border-b border-[#E4E1EE]">
            <tr className="text-left">
              <th className="py-2.5 px-3 font-medium">Employee ID</th>
              <th className="py-2.5 px-3 font-medium">Name &amp; Position</th>
              <th className="py-2.5 px-3 font-medium">WhatsApp Number</th>
              <th className="py-2.5 px-3 font-medium">Department</th>
              <th className="py-2.5 px-3 font-medium">Role</th>
              <th className="py-2.5 px-3 font-medium">Status</th>
              <th className="py-2.5 px-3 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F1F5F9]">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-[#64748B]">
                  {recipients.length === 0
                    ? 'No employee WhatsApp recipients added yet. Click "Add Employee" to start routing alerts.'
                    : 'No recipients match your current search or filter.'}
                </td>
              </tr>
            ) : (
              filtered.map((rec) => (
                <tr key={rec.recipientId} className="align-middle hover:bg-[#FAF9FD]">
                  <td className="py-3 px-3 font-mono text-[11px] font-semibold text-[#334155] whitespace-nowrap">
                    {rec.employeeId}
                  </td>
                  <td className="py-3 px-3">
                    <p className="font-semibold text-[#0F172A]">{rec.fullName}</p>
                    <p className="text-[11px] text-[#64748B]">{rec.position}</p>
                  </td>
                  <td className="py-3 px-3 tabular-nums text-[#0F172A] whitespace-nowrap">
                    +{rec.whatsappPhone.replace(/^\+/, '')}
                  </td>
                  <td className="py-3 px-3 text-[#334155] whitespace-nowrap">{rec.departmentName}</td>
                  <td className="py-3 px-3 text-[#5B21B6] font-medium whitespace-nowrap">
                    {ROLE_LABELS[rec.role]}
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <span
                      className={`font-semibold ${
                        rec.status === 'active' ? 'text-[#15803D]' : 'text-[#64748B]'
                      }`}
                    >
                      {rec.status === 'active' ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditForm(rec)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E4E1EE] text-[11px] font-medium text-[#334155] hover:bg-[#F3F0FA]"
                        title="Edit employee"
                      >
                        <Pencil className="w-3 h-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void onToggleStatus(rec)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E4E1EE] text-[11px] font-medium text-[#475569] hover:bg-[#F3F0FA]"
                        title={rec.status === 'active' ? 'Deactivate' : 'Activate'}
                      >
                        <Power className="w-3 h-3" />
                        {rec.status === 'active' ? 'Deactivate' : 'Activate'}
                      </button>
                      {confirmDeleteId === rec.recipientId ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deleting}
                            onClick={() => void handleConfirmDelete()}
                            className="px-2 py-1 rounded bg-[#DC2626] text-white text-[11px] font-semibold hover:bg-[#B91C1C]"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-1.5 py-1 rounded border border-[#E4E1EE] text-[11px] text-[#475569]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(rec.recipientId)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#FECACA] text-[11px] font-medium text-[#B91C1C] hover:bg-[#FEF2F2]"
                          title="Delete employee"
                        >
                          <Trash2 className="w-3 h-3" />
                          Delete
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
