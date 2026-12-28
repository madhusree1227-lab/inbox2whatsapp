import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompanyAlertId,
  canUserViewAckDetails,
  computeAcknowledgementSummary,
  computeCompanyDashboardKPIs,
  filterCompanyAlerts,
  routeCompanyEmail,
  selectDepartmentRecipients,
} from './companyRouting';
import type {
  CompanyDepartment,
  CompanyMailAlert,
  CompanyMember,
  CompanyRoutingRule,
} from '../types/company';

const DEPARTMENTS: CompanyDepartment[] = [
  { deptId: 'hr', companyId: 'co1', name: 'HR', description: '', leaderUserIds: ['u_lead_hr'], isDefault: false, active: true },
  { deptId: 'sales', companyId: 'co1', name: 'Sales', description: '', leaderUserIds: ['u_lead_sales'], isDefault: false, active: true },
  { deptId: 'support', companyId: 'co1', name: 'Support', description: '', leaderUserIds: [], isDefault: true, active: true },
];

const MEMBERS: CompanyMember[] = [
  {
    userId: 'u_admin',
    companyId: 'co1',
    email: 'admin@acme.com',
    displayName: 'Alice Admin',
    role: 'company_admin',
    departmentIds: ['hr', 'support'],
    status: 'active',
    whatsappPhone: '+15551110001',
    notifyInApp: true,
    notifyWhatsApp: true,
    notifyEmail: true,
  },
  {
    userId: 'u_lead_sales',
    companyId: 'co1',
    email: 'sam@acme.com',
    displayName: 'Sam SalesLead',
    role: 'team_leader',
    departmentIds: ['sales'],
    status: 'active',
    whatsappPhone: '+15551110002',
    notifyInApp: true,
    notifyWhatsApp: false,
    notifyEmail: true,
  },
  {
    userId: 'u_mem_sales',
    companyId: 'co1',
    email: 'mia@acme.com',
    displayName: 'Mia Sales',
    role: 'team_member',
    departmentIds: ['sales'],
    status: 'active',
    whatsappPhone: '+15551110003',
    notifyInApp: true,
    notifyWhatsApp: true,
    notifyEmail: false,
  },
  {
    userId: 'u_inactive',
    companyId: 'co1',
    email: 'old@acme.com',
    displayName: 'Former Employee',
    role: 'team_member',
    departmentIds: ['sales'],
    status: 'inactive',
    whatsappPhone: '+15551110004',
    notifyInApp: true,
    notifyWhatsApp: true,
    notifyEmail: true,
  },
];

const RULES: CompanyRoutingRule[] = [
  {
    ruleId: 'r_sales_kw',
    companyId: 'co1',
    name: 'Enterprise RFP',
    departmentId: 'sales',
    priorityOrder: 10,
    matchSenderEmails: [],
    matchDomains: ['bigclient.com'],
    matchKeywords: ['RFP', 'quote'],
    matchPriorities: [],
    active: true,
  },
  {
    ruleId: 'r_hr_kw',
    companyId: 'co1',
    name: 'Hiring & Payroll',
    departmentId: 'hr',
    priorityOrder: 20,
    matchSenderEmails: ['payroll@adp.com'],
    matchDomains: [],
    matchKeywords: ['RFP', 'offer letter'],
    matchPriorities: [],
    active: true,
  },
];

test('buildCompanyAlertId deduplicates deterministically by gmailMessageId', () => {
  assert.equal(buildCompanyAlertId('18f3a-bc_99'), buildCompanyAlertId('18f3a-bc_99'));
  assert.notEqual(buildCompanyAlertId('msg1'), buildCompanyAlertId('msg2'));
});

test('routeCompanyEmail assigns ONE winning department when multiple rules match and blocks spam/muted domains', () => {
  // Both r_sales_kw (10) and r_hr_kw (20) match "RFP"; Sales must win once with no duplicate
  const rfpDecision = routeCompanyEmail(
    {
      gmailMessageId: 'm1',
      sender: 'Buyer',
      senderEmail: 'buyer@other.com',
      subject: 'Urgent RFP request',
      classification: 'CRITICAL',
      isSpam: false,
    },
    DEPARTMENTS,
    RULES,
    MEMBERS,
    { defaultDepartmentId: 'support' }
  );
  assert.equal(rfpDecision.suppressed, false);
  assert.equal(rfpDecision.departmentId, 'sales');
  assert.equal(rfpDecision.matchedRuleId, 'r_sales_kw');
  // Inactive member must NOT be assigned
  assert.deepEqual(rfpDecision.assignedUserIds.sort(), ['u_lead_sales', 'u_mem_sales']);

  // Spam is blocked immediately
  const spamDecision = routeCompanyEmail(
    {
      gmailMessageId: 'm2',
      sender: 'Scammer',
      senderEmail: 'win@bigclient.com',
      subject: 'RFP prize',
      classification: 'SPAM',
      isSpam: true,
    },
    DEPARTMENTS,
    RULES,
    MEMBERS
  );
  assert.equal(spamDecision.suppressed, true);
  assert.equal(spamDecision.assignedUserIds.length, 0);

  // Muted domain suppresses even if routing rule matches
  const mutedDecision = routeCompanyEmail(
    {
      gmailMessageId: 'm3',
      sender: 'Digest',
      senderEmail: 'news@bigclient.com',
      subject: 'Quarterly quote',
      classification: 'IMPORTANT',
      isSpam: false,
    },
    DEPARTMENTS,
    RULES,
    MEMBERS,
    { alertRules: { mutedDomains: ['bigclient.com'], vipSenders: [], priorityKeywords: [], muteKeywords: [] } }
  );
  assert.equal(mutedDecision.suppressed, true);

  // Falls back to default department when no rule matches
  const defaultDecision = routeCompanyEmail(
    {
      gmailMessageId: 'm4',
      sender: 'Customer',
      senderEmail: 'user@home.net',
      subject: 'Cannot log in',
      classification: 'IMPORTANT',
      isSpam: false,
    },
    DEPARTMENTS,
    RULES,
    MEMBERS
  );
  assert.equal(defaultDecision.departmentId, 'support');
  assert.deepEqual(defaultDecision.assignedUserIds, ['u_admin']);
});

test('selectDepartmentRecipients honors member preferences and active status', () => {
  const alert = {
    assignedUserIds: ['u_lead_sales', 'u_mem_sales', 'u_inactive'],
    priority: 'CRITICAL' as const,
    isSpam: false,
    alertRuleOutcome: 'neutral' as const,
  };
  assert.deepEqual(
    selectDepartmentRecipients(alert, MEMBERS, 'whatsapp').map((m) => m.userId),
    ['u_mem_sales']
  );
  assert.deepEqual(
    selectDepartmentRecipients(alert, MEMBERS, 'email').map((m) => m.userId),
    ['u_lead_sales']
  );
  assert.deepEqual(
    selectDepartmentRecipients({ ...alert, isSpam: true }, MEMBERS, 'whatsapp'),
    []
  );
});

test('computeAcknowledgementSummary requires explicit ack records and ignores reads/WhatsApp delivery', () => {
  const membersByUid = new Map(MEMBERS.map((m) => [m.userId, m]));
  const summaryInitial = computeAcknowledgementSummary(['u_lead_sales', 'u_mem_sales'], [], membersByUid);
  assert.equal(summaryInitial.acknowledgedCount, 0);
  assert.equal(summaryInitial.pendingCount, 2);
  assert.equal(summaryInitial.isFullyAcknowledged, false);

  const summaryPartial = computeAcknowledgementSummary(
    ['u_lead_sales', 'u_mem_sales'],
    [{ userId: 'u_mem_sales', userName: 'Mia Sales', acknowledgedAt: '2026-12-28T10:00:00Z' }],
    membersByUid
  );
  assert.equal(summaryPartial.acknowledgedCount, 1);
  assert.equal(summaryPartial.pendingCount, 1);
  assert.equal(summaryPartial.acknowledgedUsers[0].userName, 'Mia Sales');
  assert.equal(summaryPartial.pendingUsers[0].userId, 'u_lead_sales');
});

test('KPIs and filters track unread, pending, acknowledged, urgent, and department permissions', () => {
  const nowIso = '2026-12-28T10:00:00.000Z';
  const alerts: CompanyMailAlert[] = [
    {
      alertId: 'msg_1',
      companyId: 'co1',
      gmailMessageId: '1',
      threadId: 't1',
      sender: 'Buyer',
      senderEmail: 'buyer@bigclient.com',
      subject: 'Urgent RFP',
      bodyPreview: 'Need pricing',
      bodyText: '',
      receivedAt: nowIso,
      priority: 'CRITICAL',
      importanceScore: 95,
      urgency: 'critical',
      aiSummary: '',
      actionRequired: '',
      deadline: '',
      isSpam: false,
      spamScore: 0,
      attachments: [],
      departmentId: 'sales',
      departmentName: 'Sales',
      matchedRuleId: 'r_sales_kw',
      matchedRuleName: 'Enterprise RFP',
      alertRuleOutcome: 'neutral',
      assignedUserIds: ['u_lead_sales', 'u_mem_sales'],
      readByUserIds: ['u_lead_sales'], // read but NOT acknowledged!
      acknowledgedUserIds: [],
      acknowledgedCount: 0,
      pendingCount: 2,
      whatsappDispatchStatus: 'sent', // WhatsApp sent must NOT count as acknowledged
      emailDispatchStatus: 'skipped',
    },
    {
      alertId: 'msg_2',
      companyId: 'co1',
      gmailMessageId: '2',
      threadId: 't2',
      sender: 'Client',
      senderEmail: 'c@acme.org',
      subject: 'Support ticket',
      bodyPreview: 'Resolved',
      bodyText: '',
      receivedAt: nowIso,
      priority: 'IMPORTANT',
      importanceScore: 70,
      urgency: 'medium',
      aiSummary: '',
      actionRequired: '',
      deadline: '',
      isSpam: false,
      spamScore: 0,
      attachments: [],
      departmentId: 'support',
      departmentName: 'Support',
      matchedRuleId: '',
      matchedRuleName: '',
      alertRuleOutcome: 'neutral',
      assignedUserIds: ['u_admin'],
      readByUserIds: ['u_admin'],
      acknowledgedUserIds: ['u_admin'],
      acknowledgedCount: 1,
      pendingCount: 0,
      whatsappDispatchStatus: 'sent',
      emailDispatchStatus: 'skipped',
    },
  ];

  const kpis = computeCompanyDashboardKPIs(alerts, DEPARTMENTS, 'u_lead_sales');
  assert.equal(kpis.totalEmails, 2);
  assert.equal(kpis.unreadEmails, 1);
  assert.equal(kpis.pendingAcknowledgements, 1);
  assert.equal(kpis.acknowledgedEmails, 1);
  assert.equal(kpis.urgentEmails, 1);

  const myPending = filterCompanyAlerts(
    alerts,
    { departmentId: 'ALL', priority: 'ALL', ackStatus: 'MY_PENDING', dateRange: 'ALL', searchQuery: '' },
    'u_lead_sales',
    new Date(nowIso).getTime()
  );
  assert.equal(myPending.length, 1);
  assert.equal(myPending[0].alertId, 'msg_1');

  // Role-based acknowledgement detail visibility
  assert.equal(canUserViewAckDetails({ departmentId: 'sales' }, MEMBERS[0], DEPARTMENTS), true); // company_admin
  assert.equal(canUserViewAckDetails({ departmentId: 'sales' }, MEMBERS[1], DEPARTMENTS), true); // sales leader
  assert.equal(canUserViewAckDetails({ departmentId: 'hr' }, MEMBERS[1], DEPARTMENTS), false); // sales leader cannot see HR
  assert.equal(canUserViewAckDetails({ departmentId: 'sales' }, MEMBERS[2], DEPARTMENTS), false); // regular member
});
