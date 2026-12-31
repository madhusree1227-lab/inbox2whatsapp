import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  CompanyDepartment,
  CompanyMember,
  EmployeeWhatsAppRecipient,
} from '../types/company';
import {
  computeEmployeeGmailAdminStats,
  resolveEmployeeWhatsAppTarget,
} from './employeeGmailMonitoring';

const baseMember = (overrides: Partial<CompanyMember>): CompanyMember => ({
  userId: 'uid_alice',
  companyId: 'co_1',
  email: 'alice@company.com',
  displayName: 'Alice',
  role: 'team_member',
  departmentIds: ['dept_sales'],
  status: 'active',
  whatsappPhone: '+15551112222',
  notifyInApp: true,
  notifyWhatsApp: true,
  notifyEmail: false,
  ...overrides,
});

const baseRecipient = (overrides: Partial<EmployeeWhatsAppRecipient>): EmployeeWhatsAppRecipient => ({
  recipientId: 'rec_1',
  companyId: 'co_1',
  employeeId: 'EMP-01',
  fullName: 'Alice',
  whatsappPhone: '+15559990000',
  position: 'Sales Exec',
  departmentId: 'dept_sales',
  departmentName: 'Sales',
  role: 'team_member',
  status: 'active',
  notifyWhatsApp: true,
  linkedUserId: 'uid_alice',
  createdByUid: 'uid_admin',
  ...overrides,
});

test('routes alerts strictly to the matching employee WhatsApp number and never another employee', () => {
  const recipients = [
    baseRecipient({ recipientId: 'r_alice', linkedUserId: 'uid_alice', whatsappPhone: '+15551000001' }),
    baseRecipient({ recipientId: 'r_bob', linkedUserId: 'uid_bob', fullName: 'Bob', whatsappPhone: '+15551000002' }),
  ];

  // Alice gets Alice's linked Team Management WhatsApp number
  const aliceTarget = resolveEmployeeWhatsAppTarget({
    userId: 'uid_alice',
    member: baseMember({ userId: 'uid_alice', whatsappPhone: '+15550000000' }),
    recipients,
    settingsRecipientPhone: '+15558888888',
  });
  assert.equal(aliceTarget.phone, '+15551000001');
  assert.equal(aliceTarget.source, 'team_recipient');

  // Charlie (unlinked) must NEVER receive Alice's or Bob's number
  const charlieTarget = resolveEmployeeWhatsAppTarget({
    userId: 'uid_charlie',
    member: baseMember({ userId: 'uid_charlie', whatsappPhone: '' }),
    recipients,
    settingsRecipientPhone: '',
  });
  assert.equal(charlieTarget.phone, '');
  assert.equal(charlieTarget.source, 'none');

  // Falls back to own member whatsappPhone when no recipient directory row is linked
  const daveTarget = resolveEmployeeWhatsAppTarget({
    userId: 'uid_dave',
    member: baseMember({ userId: 'uid_dave', whatsappPhone: '+15557776666' }),
    recipients,
    settingsRecipientPhone: '',
  });
  assert.equal(daveTarget.phone, '+15557776666');
  assert.equal(daveTarget.source, 'company_member');
});

test('computes per-employee and department-wise Gmail monitoring stats with backend status overlay', () => {
  const departments: CompanyDepartment[] = [
    { deptId: 'dept_sales', companyId: 'co_1', name: 'Sales', description: '', leaderUserIds: [], isDefault: true, active: true },
    { deptId: 'dept_hr', companyId: 'co_1', name: 'HR', description: '', leaderUserIds: [], isDefault: false, active: true },
  ];
  const members: CompanyMember[] = [
    baseMember({ userId: 'uid_alice', displayName: 'Alice', departmentIds: ['dept_sales'], gmailConnected: false }),
    baseMember({ userId: 'uid_bob', displayName: 'Bob', email: 'bob@company.com', departmentIds: ['dept_sales'], gmailConnected: false }),
    baseMember({ userId: 'uid_carol', displayName: 'Carol', email: 'carol@company.com', departmentIds: ['dept_hr'], gmailConnected: true, gmailSyncStatus: 'connected', gmailAddress: 'carol@gmail.com' }),
    baseMember({ userId: 'uid_inactive', displayName: 'Inactive', status: 'inactive', departmentIds: ['dept_hr'] }),
  ];

  const stats = computeEmployeeGmailAdminStats({
    members,
    departments,
    backendStatuses: [
      {
        userId: 'uid_alice',
        connected: true,
        hasRefreshToken: true,
        syncState: 'connected',
        gmailAddress: 'alice@gmail.com',
        lastSyncTime: '2026-12-30T12:00:00.000Z',
        lastError: '',
      },
      {
        userId: 'uid_bob',
        connected: true,
        hasRefreshToken: true,
        syncState: 'failed',
        gmailAddress: 'bob@gmail.com',
        lastSyncTime: '2026-12-30T11:00:00.000Z',
        lastError: 'Rate limited',
      },
    ],
  });

  assert.equal(stats.totalEmployees, 3);
  assert.equal(stats.connectedCount, 3);
  assert.equal(stats.disconnectedCount, 0);
  assert.equal(stats.failedCount, 1);

  const sales = stats.byDepartment.find((d) => d.departmentId === 'dept_sales');
  assert.ok(sales);
  assert.equal(sales.totalEmployees, 2);
  assert.equal(sales.connectedCount, 2);
  assert.equal(sales.failedCount, 1);

  const hr = stats.byDepartment.find((d) => d.departmentId === 'dept_hr');
  assert.ok(hr);
  assert.equal(hr.totalEmployees, 1);
  assert.equal(hr.connectedCount, 1);
});
