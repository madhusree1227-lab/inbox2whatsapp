import { useEffect, useState } from 'react';
import { UserPlus, Users, Bell, Save, Ban } from 'lucide-react';
import type {
  CompanyDepartment,
  CompanyInvitation,
  CompanyMember,
  CompanyRole,
  EmployeeWhatsAppRecipient,
} from '../../types/company';
import type { EmployeeRecipientInput } from '../../utils/employeeRecipients';
import { validateRecipientPhone } from '../../utils/phone';
import { EmployeeRecipientsSection } from './EmployeeRecipientsSection';

interface CompanyTeamTabProps {
  currentMember: CompanyMember;
  members: CompanyMember[];
  departments: CompanyDepartment[];
  invitations: CompanyInvitation[];
  isCompanyAdmin: boolean;
  emailNotificationsConfigured: boolean;
  onInviteMember: (input: { email: string; role: CompanyRole; departmentIds: string[] }) => Promise<void>;
  onRevokeInvitation: (inviteId: string) => Promise<void>;
  onUpdateMemberAdmin: (
    targetUserId: string,
    updates: Partial<Pick<CompanyMember, 'role' | 'departmentIds' | 'status'>>
  ) => Promise<void>;
  onSaveOwnPreferences: (
    prefs: Pick<CompanyMember, 'displayName' | 'whatsappPhone' | 'notifyInApp' | 'notifyWhatsApp' | 'notifyEmail'>
  ) => Promise<void>;
  whatsappRecipients: EmployeeWhatsAppRecipient[];
  onSaveWhatsAppRecipient: (input: EmployeeRecipientInput, recipientId?: string) => Promise<void>;
  onToggleWhatsAppRecipientStatus: (recipient: EmployeeWhatsAppRecipient) => Promise<void>;
  onDeleteWhatsAppRecipient: (recipientId: string) => Promise<void>;
}

const ROLE_LABELS: Record<CompanyRole, string> = {
  company_admin: 'Admin',
  team_leader: 'Team Leader',
  team_member: 'Team Member',
};

export function CompanyTeamTab({
  currentMember,
  members,
  departments,
  invitations,
  isCompanyAdmin,
  emailNotificationsConfigured,
  onInviteMember,
  onRevokeInvitation,
  onUpdateMemberAdmin,
  onSaveOwnPreferences,
  whatsappRecipients,
  onSaveWhatsAppRecipient,
  onToggleWhatsAppRecipientStatus,
  onDeleteWhatsAppRecipient,
}: CompanyTeamTabProps) {
  // Own preferences
  const [displayName, setDisplayName] = useState(currentMember.displayName);
  const [whatsappPhone, setWhatsappPhone] = useState(currentMember.whatsappPhone);
  const [notifyInApp, setNotifyInApp] = useState(currentMember.notifyInApp);
  const [notifyWhatsApp, setNotifyWhatsApp] = useState(currentMember.notifyWhatsApp);
  const [notifyEmail, setNotifyEmail] = useState(currentMember.notifyEmail);
  const [savingPrefs, setSavingPrefs] = useState(false);

  // Invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<CompanyRole>('team_member');
  const [inviteDeptIds, setInviteDeptIds] = useState<string[]>(
    departments[0] ? [departments[0].deptId] : []
  );
  const [inviting, setInviting] = useState(false);

  useEffect(() => {
    setDisplayName(currentMember.displayName);
    setWhatsappPhone(currentMember.whatsappPhone);
    setNotifyInApp(currentMember.notifyInApp);
    setNotifyWhatsApp(currentMember.notifyWhatsApp);
    setNotifyEmail(currentMember.notifyEmail);
  }, [
    currentMember.userId,
    currentMember.displayName,
    currentMember.whatsappPhone,
    currentMember.notifyInApp,
    currentMember.notifyWhatsApp,
    currentMember.notifyEmail,
  ]);

  useEffect(() => {
    setInviteDeptIds((prev) => {
      const valid = prev.filter((id) => departments.some((d) => d.deptId === id));
      if (valid.length > 0) return valid;
      return departments[0] ? [departments[0].deptId] : [];
    });
  }, [departments]);

  const phoneCheck = validateRecipientPhone(whatsappPhone);

  const toggleInviteDept = (deptId: string) => {
    setInviteDeptIds((prev) =>
      prev.includes(deptId) ? prev.filter((id) => id !== deptId) : [...prev, deptId]
    );
  };

  const handleSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneCheck.valid) return;
    setSavingPrefs(true);
    try {
      await onSaveOwnPreferences({
        displayName,
        whatsappPhone: phoneCheck.normalized,
        notifyInApp,
        notifyWhatsApp,
        notifyEmail,
      });
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim() || inviting) return;
    setInviting(true);
    try {
      await onInviteMember({
        email: inviteEmail.trim(),
        role: inviteRole,
        departmentIds: inviteDeptIds,
      });
      setInviteEmail('');
      setInviteRole('team_member');
    } finally {
      setInviting(false);
    }
  };

  const toggleMemberDept = (member: CompanyMember, deptId: string) => {
    const next = member.departmentIds.includes(deptId)
      ? member.departmentIds.filter((id) => id !== deptId)
      : [...member.departmentIds, deptId];
    void onUpdateMemberAdmin(member.userId, { departmentIds: next });
  };

  const pendingInvites = invitations.filter((i) => i.status === 'pending');

  return (
    <div className="space-y-6">
      {/* Own Notification Preferences */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Bell className="w-4 h-4 text-[#6D28D9]" />
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">My Alert Preferences</h3>
            <p className="text-xs text-[#64748B]">
              Choose how alerts routed to your departments reach you. Signed in as {currentMember.email}.
            </p>
          </div>
        </div>

        <form onSubmit={handleSavePrefs} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-xs font-medium text-[#475569]">Display Name</span>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                maxLength={120}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs font-medium text-[#475569]">WhatsApp Number (with country code)</span>
              <input
                type="tel"
                value={whatsappPhone}
                onChange={(e) => setWhatsappPhone(e.target.value)}
                placeholder="e.g. +919876543210"
                maxLength={32}
                className={`w-full px-3 py-2 rounded-lg border text-xs tabular-nums focus:outline-none ${
                  phoneCheck.valid
                    ? 'border-[#E4E1EE] focus:border-[#6D28D9]'
                    : 'border-[#FCA5A5] focus:border-[#DC2626]'
                }`}
              />
              {!phoneCheck.valid && (
                <span className="block text-[11px] text-[#DC2626]">{phoneCheck.error}</span>
              )}
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs text-[#334155]">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={notifyInApp}
                onChange={(e) => setNotifyInApp(e.target.checked)}
                className="accent-[#6D28D9]"
              />
              In-App Alerts
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={notifyWhatsApp}
                onChange={(e) => setNotifyWhatsApp(e.target.checked)}
                className="accent-[#6D28D9]"
              />
              WhatsApp Notifications
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={notifyEmail}
                onChange={(e) => setNotifyEmail(e.target.checked)}
                className="accent-[#6D28D9]"
              />
              Email Notifications {!emailNotificationsConfigured && '(server unconfigured)'}
            </label>
          </div>

          <button
            type="submit"
            disabled={savingPrefs || !phoneCheck.valid}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {savingPrefs ? 'Saving…' : 'Save My Preferences'}
          </button>
        </form>
      </section>

      {/* Employee WhatsApp Recipient Management */}
      <EmployeeRecipientsSection
        recipients={whatsappRecipients}
        departments={departments}
        isCompanyAdmin={isCompanyAdmin}
        onSaveRecipient={onSaveWhatsAppRecipient}
        onToggleStatus={onToggleWhatsAppRecipientStatus}
        onDeleteRecipient={onDeleteWhatsAppRecipient}
      />

      {/* Invite Team Member (Company Admin only) */}
      {isCompanyAdmin && (
        <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <UserPlus className="w-4 h-4 text-[#6D28D9]" />
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A]">Invite Employee</h3>
              <p className="text-xs text-[#64748B]">
                Invited employees sign in with their verified email and accept the invitation directly inside the app.
              </p>
            </div>
          </div>

          <form onSubmit={handleInviteSubmit} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@company.com"
                required
                className="md:col-span-6 px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as CompanyRole)}
                className="md:col-span-3 px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs bg-white focus:outline-none focus:border-[#6D28D9]"
              >
                <option value="team_member">Team Member</option>
                <option value="team_leader">Team Leader</option>
                <option value="company_admin">Admin</option>
              </select>
              <button
                type="submit"
                disabled={inviting}
                className="md:col-span-3 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5" />
                {inviting ? 'Sending…' : 'Send Invite'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-[#475569]">
              <span className="text-[#64748B]">Assign departments:</span>
              {departments.map((d) => (
                <label key={d.deptId} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={inviteDeptIds.includes(d.deptId)}
                    onChange={() => toggleInviteDept(d.deptId)}
                    className="accent-[#6D28D9]"
                  />
                  {d.name}
                </label>
              ))}
            </div>
          </form>

          {pendingInvites.length > 0 && (
            <div className="pt-3 border-t border-[#F1F5F9] space-y-2">
              <p className="text-xs font-semibold text-[#334155]">Pending Invitations ({pendingInvites.length})</p>
              <div className="divide-y divide-[#F1F5F9] border border-[#E4E1EE] rounded-lg overflow-hidden">
                {pendingInvites.map((inv) => (
                  <div key={inv.inviteId} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-medium text-[#0F172A]">{inv.email}</span>
                      <span className="ml-2 text-[#5B21B6]">{ROLE_LABELS[inv.role]}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onRevokeInvitation(inv.inviteId)}
                      className="inline-flex items-center gap-1 text-[#B91C1C] hover:underline whitespace-nowrap"
                    >
                      <Ban className="w-3 h-3" />
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Team Members Directory */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Users className="w-4 h-4 text-[#6D28D9]" />
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">Team Members ({members.length})</h3>
            <p className="text-xs text-[#64748B]">
              {isCompanyAdmin
                ? 'Manage employee roles, department assignments, and active status.'
                : 'Active colleagues assigned to your organization.'}
            </p>
          </div>
        </div>

        <div className="overflow-x-auto border border-[#E4E1EE] rounded-lg">
          <table className="w-full text-xs">
            <thead className="bg-[#F8F7FC] text-[#64748B] border-b border-[#E4E1EE]">
              <tr className="text-left">
                <th className="py-2.5 px-3 font-medium">Member</th>
                <th className="py-2.5 px-3 font-medium">Role</th>
                <th className="py-2.5 px-3 font-medium">Departments</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                {isCompanyAdmin && <th className="py-2.5 px-3 font-medium text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {members.map((member) => {
                const isSelf = member.userId === currentMember.userId;
                return (
                  <tr key={member.userId} className="align-top">
                    <td className="py-3 px-3">
                      <p className="font-semibold text-[#0F172A]">
                        {member.displayName} {isSelf && <span className="text-[11px] font-normal text-[#64748B]">(You)</span>}
                      </p>
                      <p className="text-[11px] text-[#64748B]">{member.email}</p>
                      {member.whatsappPhone && (
                        <p className="text-[11px] text-[#64748B] tabular-nums">WA: {member.whatsappPhone}</p>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      {isCompanyAdmin && !isSelf ? (
                        <select
                          value={member.role}
                          onChange={(e) =>
                            void onUpdateMemberAdmin(member.userId, { role: e.target.value as CompanyRole })
                          }
                          className="px-2 py-1 rounded border border-[#E4E1EE] bg-white text-xs"
                        >
                          <option value="team_member">Team Member</option>
                          <option value="team_leader">Team Leader</option>
                          <option value="company_admin">Admin</option>
                        </select>
                      ) : (
                        <span className="font-medium text-[#5B21B6]">{ROLE_LABELS[member.role]}</span>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex flex-wrap gap-2">
                        {isCompanyAdmin ? (
                          departments.map((d) => (
                            <label key={d.deptId} className="inline-flex items-center gap-1 text-[11px] text-[#334155]">
                              <input
                                type="checkbox"
                                checked={member.departmentIds.includes(d.deptId)}
                                onChange={() => toggleMemberDept(member, d.deptId)}
                                className="accent-[#6D28D9]"
                              />
                              {d.name}
                            </label>
                          ))
                        ) : member.departmentIds.length > 0 ? (
                          member.departmentIds.map((id) => (
                            <span key={id} className="px-2 py-0.5 rounded bg-[#F1F5F9] text-[11px] text-[#334155]">
                              {departments.find((d) => d.deptId === id)?.name || id}
                            </span>
                          ))
                        ) : (
                          <span className="text-[#94A3B8]">None</span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`font-semibold ${
                          member.status === 'active' ? 'text-[#15803D]' : 'text-[#64748B]'
                        }`}
                      >
                        {member.status === 'active' ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {isCompanyAdmin && (
                      <td className="py-3 px-3 text-right">
                        {!isSelf && (
                          <button
                            type="button"
                            onClick={() =>
                              void onUpdateMemberAdmin(member.userId, {
                                status: member.status === 'active' ? 'inactive' : 'active',
                              })
                            }
                            className="px-2.5 py-1 rounded border border-[#E4E1EE] text-[11px] font-medium text-[#475569] hover:bg-[#F8F7FC] whitespace-nowrap"
                          >
                            {member.status === 'active' ? 'Deactivate' : 'Reactivate'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
