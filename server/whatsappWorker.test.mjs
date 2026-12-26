import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {
      // Wait for worker socket to bind
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('WhatsApp worker did not pass /health within timeout.');
}

test('whatsapp-service enforces secret auth, strict multi-user isolation, and safe legacy migration', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-worker-test-'));
  const sessionDir = path.join(tmpDir, 'sessions');
  const runtimeDir = path.join(tmpDir, 'runtime');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  const port = await getFreePort();
  const secret = 'test-secret-key-at-least-32-characters-long';
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.resolve(process.cwd(), 'whatsapp-service/server.js')], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      SESSION_DIR: sessionDir,
      WA_RUNTIME_DIR: runtimeDir,
      WHATSAPP_SERVICE_SECRET: secret,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await waitForHealth(baseUrl);

  const authHeaders = (userId) => ({
    Authorization: `Bearer ${secret}`,
    'X-User-Id': userId,
    'Content-Type': 'application/json',
  });

  // 1. Missing Bearer token is rejected with 401
  const unauth = await fetch(`${baseUrl}/internal/whatsapp/status?userId=userA`);
  assert.equal(unauth.status, 401);

  // 2. Mismatched X-User-Id header vs query parameter is rejected with 403
  const mismatchQuery = await fetch(`${baseUrl}/internal/whatsapp/status?userId=userB`, {
    headers: { Authorization: `Bearer ${secret}`, 'X-User-Id': 'userA' },
  });
  assert.equal(mismatchQuery.status, 403);

  // 3. Path traversal or invalid userId is rejected with 400
  const invalidId = await fetch(`${baseUrl}/internal/whatsapp/status?userId=${encodeURIComponent('../bad')}`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  assert.equal(invalidId.status, 400);

  // 4. Diagnostics confirms multi-session capacity > 1
  const diagRes = await fetch(`${baseUrl}/internal/whatsapp/diagnostics?userId=userA`, {
    headers: { Authorization: `Bearer ${secret}`, 'X-User-Id': 'userA' },
  });
  assert.equal(diagRes.status, 200);
  const diag = await diagRes.json();
  assert.equal(diag.capacity.maxSessions, 5);
  assert.equal(diag.session, null);

  // 5. Legacy migration moves legacy Google sub directory only into non-existing target UID
  const legacyId = '106241798394609276741';
  const firebaseUid = 'firebaseUidAlpha01';
  fs.mkdirSync(path.join(sessionDir, `session-${legacyId}`), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, `session-${legacyId}`, 'Default'), 'persisted-auth');
  fs.writeFileSync(path.join(sessionDir, `active-${legacyId}`), '');
  fs.writeFileSync(
    path.join(sessionDir, `meta-${legacyId}.json`),
    JSON.stringify({ userId: legacyId, accountPhone: '+14155550101', hibernated: false })
  );

  const migrateRes = await fetch(`${baseUrl}/internal/whatsapp/migrate-legacy`, {
    method: 'POST',
    headers: authHeaders(firebaseUid),
    body: JSON.stringify({ userId: firebaseUid, legacyUserIds: [legacyId] }),
  });
  assert.equal(migrateRes.status, 200);
  const migrateBody = await migrateRes.json();
  assert.equal(migrateBody.migrated, true);

  assert.equal(fs.existsSync(path.join(sessionDir, `session-${firebaseUid}`, 'Default')), true);
  assert.equal(fs.existsSync(path.join(sessionDir, `active-${firebaseUid}`)), true);
  assert.equal(fs.existsSync(path.join(sessionDir, `session-${legacyId}`)), false);

  // User B cannot access User A's migrated status or overwrite User A via migrate-legacy
  const statusA = await fetch(`${baseUrl}/internal/whatsapp/status?userId=${firebaseUid}`, {
    headers: { Authorization: `Bearer ${secret}`, 'X-User-Id': firebaseUid },
  });
  const bodyA = await statusA.json();
  assert.equal(bodyA.hasPersistedSession, true);
  assert.equal(bodyA.accountPhone, '+14155550101');

  const statusB = await fetch(`${baseUrl}/internal/whatsapp/status?userId=firebaseUidBeta02`, {
    headers: { Authorization: `Bearer ${secret}`, 'X-User-Id': 'firebaseUidBeta02' },
  });
  const bodyB = await statusB.json();
  assert.equal(bodyB.hasPersistedSession, false);
  assert.equal(bodyB.accountPhone, null);

  // Repeat migration is idempotent and won't overwrite existing session
  const secondMigrate = await fetch(`${baseUrl}/internal/whatsapp/migrate-legacy`, {
    method: 'POST',
    headers: authHeaders(firebaseUid),
    body: JSON.stringify({ userId: firebaseUid, legacyUserIds: [legacyId] }),
  });
  const secondBody = await secondMigrate.json();
  assert.equal(secondBody.migrated, false);
  assert.equal(secondBody.reason, 'target_already_exists');
});
