import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRecipientDashboardStats,
  filterEmployeeRecipients,
  findRecipientConflicts,
  selectRoutedWhatsAppTargets,
  validateEmployeeRecipientInput,
} from './employeeRecipients';
import type { EmployeeWhatsAppRecipient, CompanyMember } from '../types/company';

const SAMPLE_RECIPIENTS: EmployeeWhatsAppRecipient[] = [
  {
    recipientId: 'rec_1',
    companyId: 'co_1',
    employeeId: 'EMP-101',
    fullName: 'Asha Rao',
    whatsappPhone: '919876543210',
    position: 'Support Lead',
    departmentId: 'dept_support',
    departmentName: 'Support',
    role: 'team_leader',
    status: 'active',
    notifyWhatsApp: true,
    linkedUserId: '',
    createdByUid: 'admin_1',
  },
  {
    recipientId: 'rec_2',
    companyId: 'co_1',
    employeeId: 'EMP-102',
    fullName: 'Ravi Kumar',
    whatsappPhone: '919876543211',
    position: 'Billing Analyst',
    departmentId: 'dept_accounts',
    departmentName: 'Accounts',
    role: 'team_member',
    status: 'inactive',
    notifyWhatsApp: true,
    linkedUserId: '',
    createdByUid: 'admin_1',
  },
];

test('validateEmployeeRecipientInput validates required fields and country code', () => {
  const ok = validateEmployeeRecipientInput({
    employeeId: 'emp 200',
    fullName: 'Meera Nair',
    whatsappPhone: '+91 98765-43219',
    position: 'HR Manager',
    departmentId: 'dept_hr',
    departmentName: 'HR',
    role: 'team_leader',
    status: 'active',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedEmployeeId, 'EMP-200');
  assert.equal(ok.normalizedPhone, '919876543219');

  const badPhone = validateEmployeeRecipientInput({
    employeeId: 'EMP-201',
    fullName: 'Meera Nair',
    whatsappPhone: '98765',
    position: 'HR Manager',
    departmentId: 'dept_hr',
    departmentName: 'HR',
    role: 'team_member',
    status: 'active',
  });
  assert.equal(badPhone.valid, false);
});

test('findRecipientConflicts blocks duplicate Employee ID and duplicate active WhatsApp phone', () => {
  const conflict = findRecipientConflicts(SAMPLE_RECIPIENTS, {
    employeeId: 'emp-101',
    whatsappPhone: '+919876543210',
    status: 'active',
  });
  assert.equal(conflict.duplicateEmployeeId?.recipientId, 'rec_1');
  assert.equal(conflict.duplicatePhone?.recipientId, 'rec_1');

  // Reusing an INACTIVE employee's phone number is allowed
  const inactivePhone = findRecipientConflicts(SAMPLE_RECIPIENTS, {
    employeeId: 'EMP-300',
    whatsappPhone: '+919876543211',
    status: 'active',
  });
  assert.equal(inactivePhone.duplicatePhone, undefined);

  // Editing self does not conflict with self
  const selfEdit = findRecipientConflicts(
    SAMPLE_RECIPIENTS,
    { employeeId: 'EMP-101', whatsappPhone: '+919876543210', status: 'active' },
    'rec_1'
  );
  assert.equal(selfEdit.duplicateEmployeeId, undefined);
  assert.equal(selfEdit.duplicatePhone, undefined);
});

test('filterEmployeeRecipients searches by name, department, position, and status', () => {
  assert.equal(filterEmployeeRecipients(SAMPLE_RECIPIENTS, 'asha').length, 1);
  assert.equal(filterEmployeeRecipients(SAMPLE_RECIPIENTS, 'accounts').length, 1);
  assert.equal(filterEmployeeRecipients(SAMPLE_RECIPIENTS, 'analyst').length, 1);
  assert.equal(filterEmployeeRecipients(SAMPLE_RECIPIENTS, '', 'active').length, 1);
  assert.equal(filterEmployeeRecipients(SAMPLE_RECIPIENTS, '', 'inactive').length, 1);
});

test('selectRoutedWhatsAppTargets routes by department, skips inactive/spam, and deduplicates phone', () => {
  const members: CompanyMember[] = [
    {
      userId: 'u_asha',
      companyId: 'co_1',
      email: 'asha@co.com',
      displayName: 'Asha Rao',
      role: 'team_leader',
      departmentIds: ['dept_support'],
      status: 'active',
      whatsappPhone: '919876543210', // duplicate of rec_1
      notifyInApp: true,
      notifyWhatsApp: true,
      notifyEmail: false,
    },
    {
      userId: 'u_sam',
      companyId: 'co_1',
      email: 'sam@co.com',
      displayName: 'Sam Lee',
      role: 'team_member',
      departmentIds: ['dept_support'],
      status: 'active',
      whatsappPhone: '919876543299',
      notifyInApp: true,
      notifyWhatsApp: true,
      notifyEmail: false,
    },
  ];

  const targets = selectRoutedWhatsAppTargets(
    {
      departmentId: 'dept_support',
      assignedUserIds: ['u_asha', 'u_sam'],
      priority: 'CRITICAL',
      isSpam: false,
      alertRuleOutcome: 'neutral',
    },
    SAMPLE_RECIPIENTS,
    members
  );

  assert.equal(targets.length, 2);
  assert.equal(targets[0].recipientKey, 'rec_1');
  assert.equal(targets[1].recipientKey, 'u_sam');

  const spamTargets = selectRoutedWhatsAppTargets(
    {
      departmentId: 'dept_support',
      assignedUserIds: ['u_asha'],
      priority: 'SPAM',
      isSpam: true,
      alertRuleOutcome: 'spam_blocked',
    },
    SAMPLE_RECIPIENTS,
    members
  );
  assert.equal(spamTargets.length, 0);
});

test('computeRecipientDashboardStats summarizes employees, departments, and WhatsApp delivery', () => {
  const stats = computeRecipientDashboardStats(
    SAMPLE_RECIPIENTS,
    [
      { deptId: 'd1', companyId: 'co_1', name: 'Support', description: '', leaderUserIds: [], isDefault: true, active: true },
      { deptId: 'd2', companyId: 'co_1', name: 'Accounts', description: '', leaderUserIds: [], isDefault: false, active: true },
      { deptId: 'd3', companyId: 'co_1', name: 'Old Dept', description: '', leaderUserIds: [], isDefault: false, active: false },
    ],
    [
      { logId: 'l1', companyId: 'co_1', alertId: 'a1', gmailMessageId: 'g1', userId: 'rec_1', userName: 'Asha', channel: 'whatsapp', recipient: '919876543210', status: 'sent', attempts: 1, errorDetails: '', sentAt: '' },
      { logId: 'l2', companyId: 'co_1', alertId: 'a2', gmailMessageId: 'g2', userId: 'rec_1', userName: 'Asha', channel: 'whatsapp', recipient: '919876543210', status: 'failed', attempts: 1, errorDetails: 'offline', sentAt: '' },
      { logId: 'l3', companyId: 'co_1', alertId: 'a2', gmailMessageId: 'g2', userId: 'rec_1', userName: 'Asha', channel: 'email', recipient: 'a@b.com', status: 'sent', attempts: 1, errorDetails: '', sentAt: '' },
    ]
  );

  assert.deepEqual(stats, {
    totalEmployees: 2,
    activeRecipients: 1,
    inactiveRecipients: 1,
    totalDepartments: 2,
    whatsappSent: 1,
    whatsappFailed: 1,
    whatsappSkipped: 0,
    emailSent: 1,
    emailFailed: 0,
    emailSkipped: 0,
  });
});
