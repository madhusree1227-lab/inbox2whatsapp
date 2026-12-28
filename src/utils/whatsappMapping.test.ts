import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDepartmentDeliveryStats,
  computeEmployeeVerificationKPIs,
  findDuplicateActiveNumbers,
  maskPhoneNumber,
  validateEmployeeWhatsAppPhone,
} from './whatsappMapping';

test('validateEmployeeWhatsAppPhone rejects blank and missing country code', () => {
  assert.equal(validateEmployeeWhatsAppPhone('').valid, false);
  assert.equal(validateEmployeeWhatsAppPhone('   ').valid, false);
  assert.equal(validateEmployeeWhatsAppPhone('9876543').valid, false);
  assert.equal(validateEmployeeWhatsAppPhone('abc123').valid, false);
});

test('validateEmployeeWhatsAppPhone normalizes valid international numbers', () => {
  const res = validateEmployeeWhatsAppPhone('+91 98765-43210');
  assert.equal(res.valid, true);
  assert.equal(res.normalized, '919876543210');
  assert.equal(res.e164, '+919876543210');
  assert.equal(res.masked, '+91••••3210');

  const us = validateEmployeeWhatsAppPhone('+1 (415) 555-2671');
  assert.equal(us.valid, true);
  assert.equal(us.normalized, '14155552671');
  assert.equal(us.masked, '+14••••2671');
});

test('maskPhoneNumber hides middle digits safely', () => {
  assert.equal(maskPhoneNumber(''), '');
  assert.equal(maskPhoneNumber('1234'), '••••');
  assert.equal(maskPhoneNumber('+919876543210'), '+91••••3210');
});

test('findDuplicateActiveNumbers detects only active conflicts excluding self', () => {
  const members = [
    { userId: 'u1', displayName: 'Alice', email: 'a@co.com', departmentIds: ['ops'], status: 'active' as const, whatsappPhone: '+91 98765 43210' },
    { userId: 'u2', displayName: 'Bob', email: 'b@co.com', departmentIds: ['fin'], status: 'inactive' as const, whatsappPhone: '+919876543210' },
    { userId: 'u3', displayName: 'Carol', email: 'c@co.com', departmentIds: ['ops'], status: 'active' as const, whatsappPhone: '919876543210' },
  ];

  const conflicts = findDuplicateActiveNumbers(members, '+919876543210', 'u1');
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].userId, 'u3');
  assert.equal(conflicts[0].maskedPhone, '+91••••3210');
});

test('computeEmployeeVerificationKPIs distinguishes registered vs verified active employees', () => {
  const members = [
    { userId: 'u1', status: 'active' as const, whatsappPhone: '+919876543210' },
    { userId: 'u2', status: 'active' as const, whatsappPhone: '+919876543211' },
    { userId: 'u3', status: 'inactive' as const, whatsappPhone: '+919876543212' },
    { userId: 'u4', status: 'active' as const, whatsappPhone: '' },
  ];
  const verified = new Set(['u1', 'u3']); // u3 is inactive so should not count as verified active

  const kpis = computeEmployeeVerificationKPIs(members, verified);
  assert.deepEqual(kpis, {
    totalEmployees: 4,
    activeEmployees: 3,
    inactiveEmployees: 1,
    registeredWhatsAppCount: 3,
    verifiedWhatsAppCount: 1,
    unverifiedWhatsAppCount: 3,
  });
});

test('computeDepartmentDeliveryStats aggregates status buckets per department', () => {
  const depts = [
    { deptId: 'ops', name: 'Operations' },
    { deptId: 'fin', name: 'Finance' },
  ];
  const stats = computeDepartmentDeliveryStats(depts, [
    { departmentId: 'ops', status: 'sent' },
    { departmentId: 'ops', status: 'delivered' },
    { departmentId: 'ops', status: 'read' },
    { departmentId: 'fin', status: 'failed' },
    { departmentId: 'fin', status: 'skipped' },
  ]);

  const ops = stats.find((s) => s.departmentId === 'ops')!;
  const fin = stats.find((s) => s.departmentId === 'fin')!;
  assert.equal(ops.sent, 1);
  assert.equal(ops.delivered, 1);
  assert.equal(ops.read, 1);
  assert.equal(fin.failed, 1);
  assert.equal(fin.skipped, 1);
});
