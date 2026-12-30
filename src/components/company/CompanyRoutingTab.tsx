import { useEffect, useState } from 'react';
import { Plus, Trash2, GitBranch, Building2, Star, ShieldOff, Save, Pencil, X } from 'lucide-react';
import type { AlertRulesPreferences } from '../../types/app';
import type {
  CompanyDepartment,
  CompanyRoutingRule,
  CompanyWorkspace,
} from '../../types/company';
import {
  normalizeKeywordRule,
  normalizeMutedDomainRule,
  normalizeVipSenderRule,
} from '../../utils/alertRules';

interface CompanyRoutingTabProps {
  company: CompanyWorkspace;
  departments: CompanyDepartment[];
  rules: CompanyRoutingRule[];
  isCompanyAdmin: boolean;
  onCreateDepartment: (input: { name: string; description: string; isDefault: boolean }) => Promise<void>;
  onUpdateDepartment: (
    deptId: string,
    updates: Partial<Pick<CompanyDepartment, 'name' | 'description' | 'isDefault' | 'active'>>
  ) => Promise<void>;
  onDeleteDepartment: (deptId: string) => Promise<void>;
  onSaveRule: (
    rule: Omit<CompanyRoutingRule, 'ruleId' | 'companyId'> & { ruleId?: string }
  ) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
  onSaveAlertRules?: (rules: AlertRulesPreferences) => Promise<void>;
  showAlertRules?: boolean;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function CompanyRoutingTab({
  company,
  departments,
  rules,
  isCompanyAdmin,
  onCreateDepartment,
  onUpdateDepartment,
  onDeleteDepartment,
  onSaveRule,
  onDeleteRule,
  onSaveAlertRules,
  showAlertRules = true,
}: CompanyRoutingTabProps) {
  // Department form
  const [deptName, setDeptName] = useState('');
  const [deptDesc, setDeptDesc] = useState('');
  const [deptIsDefault, setDeptIsDefault] = useState(false);
  const [deptBusy, setDeptBusy] = useState(false);

  // Routing rule form
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editingRuleActive, setEditingRuleActive] = useState<boolean>(true);
  const [ruleName, setRuleName] = useState('');
  const [ruleDeptId, setRuleDeptId] = useState(departments[0]?.deptId || '');
  const [ruleOrder, setRuleOrder] = useState('10');
  const [ruleSenders, setRuleSenders] = useState('');
  const [ruleDomains, setRuleDomains] = useState('');
  const [ruleKeywords, setRuleKeywords] = useState('');
  const [rulePriorities, setRulePriorities] = useState<Array<'CRITICAL' | 'IMPORTANT' | 'NORMAL'>>([]);
  const [ruleBusy, setRuleBusy] = useState(false);

  // Company-wide VIP / muted / keyword alert rules
  const [vipInput, setVipInput] = useState('');
  const [mutedInput, setMutedInput] = useState('');
  const [priorityKwInput, setPriorityKwInput] = useState('');
  const [muteKwInput, setMuteKwInput] = useState('');
  const [alertRulesDraft, setAlertRulesDraft] = useState<AlertRulesPreferences>(company.alertRules);
  const [savingAlertRules, setSavingAlertRules] = useState(false);

  useEffect(() => {
    setAlertRulesDraft(company.alertRules);
  }, [company.alertRules]);

  useEffect(() => {
    if (!ruleDeptId || !departments.some((d) => d.deptId === ruleDeptId)) {
      setRuleDeptId(departments[0]?.deptId || '');
    }
  }, [departments, ruleDeptId]);

  const deptMap = new Map(departments.map((d) => [d.deptId, d.name]));

  const handleAddDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptName.trim() || deptBusy) return;
    setDeptBusy(true);
    try {
      await onCreateDepartment({ name: deptName.trim(), description: deptDesc.trim(), isDefault: deptIsDefault });
      setDeptName('');
      setDeptDesc('');
      setDeptIsDefault(false);
    } finally {
      setDeptBusy(false);
    }
  };

  const resetRuleForm = () => {
    setEditingRuleId(null);
    setEditingRuleActive(true);
    setRuleName('');
    setRuleOrder('10');
    setRuleSenders('');
    setRuleDomains('');
    setRuleKeywords('');
    setRulePriorities([]);
  };

  const startEditRule = (rule: CompanyRoutingRule) => {
    setEditingRuleId(rule.ruleId);
    setEditingRuleActive(rule.active);
    setRuleName(rule.name);
    setRuleDeptId(rule.departmentId);
    setRuleOrder(String(rule.priorityOrder));
    setRuleSenders(rule.matchSenderEmails.join(', '));
    setRuleDomains(rule.matchDomains.join(', '));
    setRuleKeywords(rule.matchKeywords.join(', '));
    setRulePriorities([...rule.matchPriorities]);
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetDeptId = ruleDeptId || departments[0]?.deptId || '';
    if (!ruleName.trim() || !targetDeptId || ruleBusy) return;
    setRuleBusy(true);
    try {
      await onSaveRule({
        ...(editingRuleId ? { ruleId: editingRuleId } : {}),
        name: ruleName.trim(),
        departmentId: targetDeptId,
        priorityOrder: Math.max(1, Math.min(1000, Number(ruleOrder) || 100)),
        matchSenderEmails: splitCsv(ruleSenders),
        matchDomains: splitCsv(ruleDomains),
        matchKeywords: splitCsv(ruleKeywords),
        matchPriorities: rulePriorities,
        active: editingRuleId ? editingRuleActive : true,
      });
      resetRuleForm();
    } finally {
      setRuleBusy(false);
    }
  };

  const toggleRulePriority = (p: 'CRITICAL' | 'IMPORTANT' | 'NORMAL') => {
    setRulePriorities((prev) => (prev.includes(p) ? prev.filter((item) => item !== p) : [...prev, p]));
  };

  const addAlertRuleItem = (
    kind: keyof AlertRulesPreferences,
    raw: string,
    normalizer: (val: string) => string | null,
    reset: () => void
  ) => {
    const normalized = normalizer(raw);
    if (!normalized) return;
    setAlertRulesDraft((prev) => {
      const exists = prev[kind].some((item) => item.toLowerCase() === normalized.toLowerCase());
      if (exists || prev[kind].length >= 25) return prev;
      return { ...prev, [kind]: [...prev[kind], normalized] };
    });
    reset();
  };

  const removeAlertRuleItem = (kind: keyof AlertRulesPreferences, val: string) => {
    setAlertRulesDraft((prev) => ({
      ...prev,
      [kind]: prev[kind].filter((item) => item !== val),
    }));
  };

  const handleSaveAlertRulesClick = async () => {
    if (!onSaveAlertRules) return;
    setSavingAlertRules(true);
    try {
      await onSaveAlertRules(alertRulesDraft);
    } finally {
      setSavingAlertRules(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Departments Section */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Building2 className="w-4 h-4 text-[#6D28D9]" />
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">Departments</h3>
            <p className="text-xs text-[#64748B]">
              Incoming emails match one winning department. Unmatched mail falls back to your default department.
            </p>
          </div>
        </div>

        <div className="divide-y divide-[#F1F5F9] border border-[#E4E1EE] rounded-lg overflow-hidden">
          {departments.length === 0 ? (
            <p className="p-4 text-xs text-[#64748B] text-center">No departments created yet.</p>
          ) : (
            departments.map((dept) => {
              const isDefault = dept.isDefault || company.defaultDepartmentId === dept.deptId;
              return (
                <div key={dept.deptId} className="p-3.5 flex flex-wrap items-center justify-between gap-3 bg-white">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[#0F172A]">{dept.name}</span>
                      {isDefault && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#EDE9FE] text-[#5B21B6]">
                          Default Fallback
                        </span>
                      )}
                      {!dept.active && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#64748B]">
                          Inactive
                        </span>
                      )}
                    </div>
                    {dept.description && <p className="text-xs text-[#64748B] mt-0.5">{dept.description}</p>}
                  </div>

                  {isCompanyAdmin && (
                    <div className="flex items-center gap-2">
                      {!isDefault && (
                        <button
                          type="button"
                          onClick={() => void onUpdateDepartment(dept.deptId, { isDefault: true })}
                          className="text-xs font-medium text-[#6D28D9] hover:underline whitespace-nowrap"
                        >
                          Set Default
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void onUpdateDepartment(dept.deptId, { active: !dept.active })}
                        className="px-2.5 py-1 rounded border border-[#E4E1EE] text-[11px] font-medium text-[#475569] hover:bg-[#F8F7FC] whitespace-nowrap"
                      >
                        {dept.active ? 'Disable' : 'Enable'}
                      </button>
                      {!isDefault && (
                        <button
                          type="button"
                          onClick={() => void onDeleteDepartment(dept.deptId)}
                          aria-label={`Delete ${dept.name}`}
                          className="p-1.5 rounded text-[#94A3B8] hover:text-[#DC2626] hover:bg-[#FEF2F2]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {isCompanyAdmin && (
          <form onSubmit={handleAddDepartment} className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-2">
            <input
              type="text"
              value={deptName}
              onChange={(e) => setDeptName(e.target.value)}
              placeholder="Department name (e.g. Finance)"
              required
              maxLength={80}
              className="md:col-span-4 px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
            />
            <input
              type="text"
              value={deptDesc}
              onChange={(e) => setDeptDesc(e.target.value)}
              placeholder="Short description"
              maxLength={240}
              className="md:col-span-4 px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
            />
            <label className="md:col-span-2 flex items-center gap-2 text-xs text-[#475569] px-1">
              <input
                type="checkbox"
                checked={deptIsDefault}
                onChange={(e) => setDeptIsDefault(e.target.checked)}
                className="accent-[#6D28D9]"
              />
              Default
            </label>
            <button
              type="submit"
              disabled={deptBusy}
              className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Dept
            </button>
          </form>
        )}
      </section>

      {/* Routing Rules Section */}
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <GitBranch className="w-4 h-4 text-[#6D28D9]" />
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">Department Routing Rules</h3>
            <p className="text-xs text-[#64748B]">
              Evaluated in ascending order (1 wins before 10). Only the first matching rule routes each email.
            </p>
          </div>
        </div>

        <div className="divide-y divide-[#F1F5F9] border border-[#E4E1EE] rounded-lg overflow-hidden">
          {rules.length === 0 ? (
            <p className="p-4 text-xs text-[#64748B] text-center">
              No custom routing rules yet. Emails go to the default department.
            </p>
          ) : (
            rules.map((rule) => (
              <div key={rule.ruleId} className="p-3.5 flex flex-wrap items-start justify-between gap-3 bg-white">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-bold tabular-nums px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#334155]">
                      #{rule.priorityOrder}
                    </span>
                    <span className="text-sm font-semibold text-[#0F172A]">{rule.name}</span>
                    <span className="text-xs font-medium text-[#5B21B6]">
                      → {deptMap.get(rule.departmentId) || 'Unknown Dept'}
                    </span>
                    {!rule.active && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#64748B]">
                        Paused
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#64748B] flex flex-wrap gap-x-3 gap-y-0.5">
                    {rule.matchSenderEmails.length > 0 && <span>Senders: {rule.matchSenderEmails.join(', ')}</span>}
                    {rule.matchDomains.length > 0 && <span>Domains: {rule.matchDomains.join(', ')}</span>}
                    {rule.matchKeywords.length > 0 && <span>Keywords: {rule.matchKeywords.join(', ')}</span>}
                    {rule.matchPriorities.length > 0 && <span>Priorities: {rule.matchPriorities.join(', ')}</span>}
                  </div>
                </div>

                {isCompanyAdmin && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => startEditRule(rule)}
                      aria-label={`Edit rule ${rule.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E4E1EE] text-[11px] font-medium text-[#5B21B6] hover:bg-[#F5F3FF] whitespace-nowrap"
                    >
                      <Pencil className="w-3 h-3" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void onSaveRule({
                          ruleId: rule.ruleId,
                          name: rule.name,
                          departmentId: rule.departmentId,
                          priorityOrder: rule.priorityOrder,
                          matchSenderEmails: rule.matchSenderEmails,
                          matchDomains: rule.matchDomains,
                          matchKeywords: rule.matchKeywords,
                          matchPriorities: rule.matchPriorities,
                          active: !rule.active,
                        })
                      }
                      className="px-2.5 py-1 rounded border border-[#E4E1EE] text-[11px] font-medium text-[#475569] hover:bg-[#F8F7FC] whitespace-nowrap"
                    >
                      {rule.active ? 'Pause' : 'Resume'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (editingRuleId === rule.ruleId) resetRuleForm();
                        void onDeleteRule(rule.ruleId);
                      }}
                      aria-label={`Delete rule ${rule.name}`}
                      className="p-1.5 rounded text-[#94A3B8] hover:text-[#DC2626] hover:bg-[#FEF2F2]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {isCompanyAdmin && departments.length > 0 && (
          <form onSubmit={handleAddRule} className="space-y-3 pt-2 border-t border-[#F1F5F9]">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#334155]">
                {editingRuleId ? 'Edit Routing Rule' : 'Create Routing Rule'}
              </p>
              {editingRuleId && (
                <button
                  type="button"
                  onClick={resetRuleForm}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#64748B] hover:text-[#0F172A]"
                >
                  <X className="w-3 h-3" />
                  Cancel edit
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <input
                type="text"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="Rule name (e.g. Invoices to Accounts)"
                required
                className="md:col-span-5 px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
              />
              <select
                value={ruleDeptId || departments[0]?.deptId || ''}
                onChange={(e) => setRuleDeptId(e.target.value)}
                className="md:col-span-4 px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs bg-white focus:outline-none focus:border-[#6D28D9]"
              >
                {departments.map((d) => (
                  <option key={d.deptId} value={d.deptId}>
                    {d.name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                max={1000}
                value={ruleOrder}
                onChange={(e) => setRuleOrder(e.target.value)}
                placeholder="Order"
                className="md:col-span-3 px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs tabular-nums focus:outline-none focus:border-[#6D28D9]"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={ruleSenders}
                onChange={(e) => setRuleSenders(e.target.value)}
                placeholder="Sender emails (comma separated)"
                className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
              />
              <input
                type="text"
                value={ruleDomains}
                onChange={(e) => setRuleDomains(e.target.value)}
                placeholder="Domains (e.g. stripe.com, vendor.io)"
                className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
              />
              <input
                type="text"
                value={ruleKeywords}
                onChange={(e) => setRuleKeywords(e.target.value)}
                placeholder="Keywords (e.g. invoice, payroll, outage)"
                className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-xs focus:outline-none focus:border-[#6D28D9]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs text-[#475569]">
                <span className="text-[#64748B]">Optional priority filter:</span>
                {(['CRITICAL', 'IMPORTANT', 'NORMAL'] as const).map((p) => (
                  <label key={p} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={rulePriorities.includes(p)}
                      onChange={() => toggleRulePriority(p)}
                      className="accent-[#6D28D9]"
                    />
                    {p}
                  </label>
                ))}
              </div>
              <button
                type="submit"
                disabled={ruleBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
              >
                {editingRuleId ? <Save className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                {editingRuleId ? 'Update Rule' : 'Save Rule'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Company-wide VIP Senders, Muted Domains & Keyword Alert Rules (omitted when embedded inside Settings) */}
      {showAlertRules && onSaveAlertRules && (
      <section className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Star className="w-4 h-4 text-[#6D28D9]" />
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A]">VIP, Muted Domains &amp; Keywords</h3>
              <p className="text-xs text-[#64748B]">
                Reuses your Inbox2WhatsApp alert rule engine before department routing runs.
              </p>
            </div>
          </div>
          {isCompanyAdmin && (
            <button
              type="button"
              onClick={() => void handleSaveAlertRulesClick()}
              disabled={savingAlertRules}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold hover:bg-[#5B21B6] disabled:opacity-60 whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              {savingAlertRules ? 'Saving…' : 'Save Alert Rules'}
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* VIP Senders */}
          <RuleListBox
            title="VIP Senders (boost alert)"
            icon={<Star className="w-3.5 h-3.5 text-[#6D28D9]" />}
            items={alertRulesDraft.vipSenders}
            placeholder="ceo@partner.com or @client.com"
            value={vipInput}
            onChange={setVipInput}
            readOnly={!isCompanyAdmin}
            onAdd={() => addAlertRuleItem('vipSenders', vipInput, normalizeVipSenderRule, () => setVipInput(''))}
            onRemove={(v) => removeAlertRuleItem('vipSenders', v)}
          />
          {/* Muted Domains */}
          <RuleListBox
            title="Muted Domains (suppress alerts)"
            icon={<ShieldOff className="w-3.5 h-3.5 text-[#B45309]" />}
            items={alertRulesDraft.mutedDomains}
            placeholder="newsletters.example.com"
            value={mutedInput}
            onChange={setMutedInput}
            readOnly={!isCompanyAdmin}
            onAdd={() => addAlertRuleItem('mutedDomains', mutedInput, normalizeMutedDomainRule, () => setMutedInput(''))}
            onRemove={(v) => removeAlertRuleItem('mutedDomains', v)}
          />
          {/* Priority Keywords */}
          <RuleListBox
            title="Priority Keywords (boost alert)"
            icon={<Star className="w-3.5 h-3.5 text-[#15803D]" />}
            items={alertRulesDraft.priorityKeywords}
            placeholder="escalation, outage, wire transfer"
            value={priorityKwInput}
            onChange={setPriorityKwInput}
            readOnly={!isCompanyAdmin}
            onAdd={() => addAlertRuleItem('priorityKeywords', priorityKwInput, normalizeKeywordRule, () => setPriorityKwInput(''))}
            onRemove={(v) => removeAlertRuleItem('priorityKeywords', v)}
          />
          {/* Mute Keywords */}
          <RuleListBox
            title="Mute Keywords (suppress alerts)"
            icon={<ShieldOff className="w-3.5 h-3.5 text-[#64748B]" />}
            items={alertRulesDraft.muteKeywords}
            placeholder="unsubscribe, digest, webinar"
            value={muteKwInput}
            onChange={setMuteKwInput}
            readOnly={!isCompanyAdmin}
            onAdd={() => addAlertRuleItem('muteKeywords', muteKwInput, normalizeKeywordRule, () => setMuteKwInput(''))}
            onRemove={(v) => removeAlertRuleItem('muteKeywords', v)}
          />
        </div>
      </section>
      )}
    </div>
  );
}

function RuleListBox({
  title,
  icon,
  items,
  placeholder,
  value,
  onChange,
  readOnly,
  onAdd,
  onRemove,
}: {
  title: string;
  icon: React.ReactNode;
  items: string[];
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  readOnly: boolean;
  onAdd: () => void;
  onRemove: (v: string) => void;
}) {
  return (
    <div className="border border-[#E4E1EE] rounded-lg p-3.5 space-y-2.5 bg-[#F8F7FC]/60">
      <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A]">
        {icon}
        {title}
      </div>
      {!readOnly && (
        <div className="flex gap-2">
          <input
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onAdd();
              }
            }}
            placeholder={placeholder}
            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs focus:outline-none focus:border-[#6D28D9]"
          />
          <button
            type="button"
            onClick={onAdd}
            className="px-2.5 py-1.5 rounded-lg border border-[#E4E1EE] bg-white text-xs font-medium text-[#5B21B6] hover:bg-[#EDE9FE]"
          >
            Add
          </button>
        </div>
      )}
      {items.length === 0 ? (
        <p className="text-[11px] text-[#64748B]">None configured.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#E4E1EE] text-[11px] text-[#334155]"
            >
              {item}
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => onRemove(item)}
                  aria-label={`Remove ${item}`}
                  className="text-[#94A3B8] hover:text-[#DC2626]"
                >
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
