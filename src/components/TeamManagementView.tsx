import { useState } from 'react';
import { Building2, MailCheck, Plus, AlertCircle } from 'lucide-react';
import type { CompanyWorkspaceController } from '../hooks/useCompanyWorkspace';
import { CompanyTeamTab } from './company/CompanyTeamTab';

interface TeamManagementViewProps {
  workspace: CompanyWorkspaceController;
}

export function TeamManagementView({ workspace }: TeamManagementViewProps) {
  const [orgName, setOrgName] = useState('');

  const handleInitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgName.trim() || workspace.initializing) return;
    try {
      await workspace.initializeWorkspace(orgName.trim());
      setOrgName('');
    } catch {
      // Error toast already handled in hook
    }
  };

  if (workspace.loading && !workspace.activeCompanyId) {
    return (
      <div className="py-20 text-center space-y-2">
        <div className="w-7 h-7 border-2 border-[#DDD6FE] border-t-[#6D28D9] rounded-full animate-spin mx-auto" />
        <p className="text-xs text-[#64748B]">Loading team workspace…</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Team Management</h1>
        <p className="text-sm text-[#64748B]">
          {workspace.company
            ? `Manage employees, roles, department assignments, and personal alert preferences for ${workspace.company.name}.`
            : 'Accept a team invitation or initialize your organization workspace once.'}
        </p>
      </div>

      {workspace.realtimeError && (
        <div className="bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-4 py-3 flex items-center gap-2 text-xs text-[#991B1B]">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{workspace.realtimeError}</span>
        </div>
      )}

      {workspace.pendingInvites.length > 0 && (
        <div className="bg-white border border-[#DDD6FE] rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[#5B21B6] flex items-center gap-2">
            <MailCheck className="w-4 h-4" />
            Pending Invitations
          </h2>
          <div className="divide-y divide-[#F1F5F9]">
            {workspace.pendingInvites.map((inv) => (
              <div key={inv.inviteId} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-[#0F172A]">{inv.companyName}</p>
                  <p className="text-xs text-[#64748B]">
                    Invited by {inv.invitedByName} as{' '}
                    <span className="capitalize">{inv.role.replace('_', ' ')}</span>
                  </p>
                </div>
                <button
                  type="button"
                  disabled={workspace.acceptingInviteId === inv.inviteId}
                  onClick={() => void workspace.acceptInvite(inv)}
                  className="px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
                >
                  {workspace.acceptingInviteId === inv.inviteId ? 'Joining…' : 'Accept Invitation'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!workspace.activeCompanyId ? (
        <form
          onSubmit={handleInitSubmit}
          className="bg-white border border-[#E4E1EE] rounded-xl p-6 space-y-4 max-w-xl"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">Initialize Organization Workspace</h2>
              <p className="text-xs text-[#64748B]">
                One-time setup with HR, Sales, Support (default), and Accounts departments. You will be assigned as Admin.
              </p>
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-[#475569]">Organization Name</span>
            <input
              type="text"
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              placeholder="e.g. Acme Operations"
              required
              maxLength={120}
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#E4E1EE] text-sm focus:outline-none focus:border-[#6D28D9]"
            />
          </label>

          <button
            type="submit"
            disabled={workspace.initializing}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            {workspace.initializing ? 'Initializing…' : 'Initialize Workspace'}
          </button>
        </form>
      ) : workspace.company && workspace.currentMember ? (
        <CompanyTeamTab
          currentMember={workspace.currentMember}
          members={workspace.members}
          departments={workspace.departments}
          invitations={workspace.invitations}
          isCompanyAdmin={workspace.isCompanyAdmin}
          emailNotificationsConfigured={Boolean(workspace.gmailBackendStatus?.emailNotificationsConfigured)}
          onInviteMember={workspace.inviteMember}
          onRevokeInvitation={workspace.revokeInvitation}
          onUpdateMemberAdmin={workspace.updateMemberAdmin}
          onSaveOwnPreferences={workspace.saveOwnPreferences}
          whatsappRecipients={workspace.whatsappRecipients}
          onSaveWhatsAppRecipient={workspace.saveWhatsAppRecipient}
          onToggleWhatsAppRecipientStatus={workspace.toggleWhatsAppRecipientStatus}
          onDeleteWhatsAppRecipient={workspace.deleteWhatsAppRecipient}
        />
      ) : (
        <div className="py-16 text-center text-xs text-[#64748B]">
          Loading team directory…
        </div>
      )}
    </div>
  );
}
