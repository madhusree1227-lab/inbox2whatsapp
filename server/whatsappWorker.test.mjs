import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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

test('whatsapp-service admin diagnostics checks auth, DNS/HTTP target connectivity, redacts cookies/secrets, and preserves sessions', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-worker-admin-diag-'));
  const sessionDir = path.join(tmpDir, 'sessions');
  const runtimeDir = path.join(tmpDir, 'runtime');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  // Seed Account A's persisted LocalAuth directory so we can prove diagnostics never touch it.
  const accountAUid = 'accountA_uid_001';
  fs.mkdirSync(path.join(sessionDir, `session-${accountAUid}`), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, `session-${accountAUid}`, 'Default'), 'account-a-localauth-state');
  fs.writeFileSync(path.join(sessionDir, `active-${accountAUid}`), '');

  let targetMode = 'ok';
  const targetServer = http.createServer((_req, res) => {
    if (targetMode === 'blocked') {
      res.writeHead(403, {
        'Content-Type': 'text/html',
        Server: 'cloudflare',
        'Set-Cookie': 'session_cookie=super-secret-cookie-value; HttpOnly',
      });
      res.end('<html><head><title>Just a moment...</title></head><body>Blocked</body></html>');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      Server: 'proxygen',
      'Set-Cookie': 'wa_token=sensitive-cookie-value; HttpOnly',
    });
    res.end('<html><head><title>WhatsApp Web Mock</title></head><body>OK</body></html>');
  });
  await new Promise((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
  const targetPort = targetServer.address().port;

  const port = await getFreePort();
  const secret = 'admin-diag-secret-at-least-32-chars-long';
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.resolve(process.cwd(), 'whatsapp-service/server.js')], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      SESSION_DIR: sessionDir,
      WA_RUNTIME_DIR: runtimeDir,
      WHATSAPP_SERVICE_SECRET: secret,
      MAX_SESSIONS: '1',
      WA_DIAG_PROBE_URL: `http://127.0.0.1:${targetPort}/`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    await new Promise((resolve) => targetServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await waitForHealth(baseUrl);

  // 1. Admin diagnostic endpoint rejects unauthenticated callers (401)
  const unauthAdmin = await fetch(`${baseUrl}/internal/admin/whatsapp/diagnostics`);
  assert.equal(unauthAdmin.status, 401);

  // 2. Authenticated worker call without X-Admin-Request header is rejected (403)
  const noAdminHeader = await fetch(`${baseUrl}/internal/admin/whatsapp/diagnostics`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  assert.equal(noAdminHeader.status, 403);

  // 3. Valid admin diagnostic call probes DNS + HTTP and redacts cookies/secrets
  const okRes = await fetch(`${baseUrl}/internal/admin/whatsapp/diagnostics`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'X-Admin-Request': 'true',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ runNetworkProbe: true, runBrowserProbe: false }),
  });
  assert.equal(okRes.status, 200);
  const okRaw = await okRes.text();
  assert.equal(okRaw.includes('sensitive-cookie-value'), false);
  assert.equal(okRaw.includes(secret), false);
  const okBody = JSON.parse(okRaw);

  assert.equal(okBody.capacity.maxSessions, 1);
  assert.equal(okBody.capacity.maxConcurrentLaunches, 1);
  assert.equal(okBody.timeouts.authTimeoutMs, 90000);
  assert.equal(okBody.storage.persistedProfileCount, 1);
  assert.equal(okBody.networkDiagnostic.dns.ok, true);
  assert.equal(okBody.networkDiagnostic.dns.hostname, '127.0.0.1');
  assert.equal(okBody.networkDiagnostic.https.ok, true);
  assert.equal(okBody.networkDiagnostic.https.statusCode, 200);
  assert.equal(okBody.networkDiagnostic.https.titleSnippet, 'WhatsApp Web Mock');
  assert.equal(okBody.networkDiagnostic.https.challengeOrBlockDetected, false);
  assert.equal(okBody.browserDiagnostic, null);

  // 4. Detects HTTP 403 / challenge block cleanly without exposing Set-Cookie
  targetMode = 'blocked';
  const blockedRes = await fetch(`${baseUrl}/internal/admin/whatsapp/diagnostics`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'X-Admin-Request': 'true',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ runNetworkProbe: true, runBrowserProbe: false }),
  });
  assert.equal(blockedRes.status, 200);
  const blockedRaw = await blockedRes.text();
  assert.equal(blockedRaw.includes('super-secret-cookie-value'), false);
  const blockedBody = JSON.parse(blockedRaw);
  assert.equal(blockedBody.networkDiagnostic.https.ok, false);
  assert.equal(blockedBody.networkDiagnostic.https.statusCode, 403);
  assert.equal(blockedBody.networkDiagnostic.https.challengeOrBlockDetected, true);

  // 5. Account A's persisted LocalAuth directory and active marker remain completely untouched
  assert.equal(
    fs.readFileSync(path.join(sessionDir, `session-${accountAUid}`, 'Default'), 'utf8'),
    'account-a-localauth-state'
  );
  assert.equal(fs.existsSync(path.join(sessionDir, `active-${accountAUid}`)), true);
});

test('whatsapp-service /internal/whatsapp/send auto-resumes only when LocalAuth and active marker exist', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-worker-autoresume-'));
  const sessionDir = path.join(tmpDir, 'sessions');
  const runtimeDir = path.join(tmpDir, 'runtime');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  // User with profile folder ONLY (no active marker, e.g., never completed QR pairing) must NOT auto-resume
  const partialUid = 'partialUser01';
  fs.mkdirSync(path.join(sessionDir, `session-${partialUid}`), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, `session-${partialUid}`, 'Default'), 'partial');

  // Primary user with newer activity occupies the MAX_SESSIONS=1 startup slot
  const primaryUid = 'activePrimary01';
  fs.mkdirSync(path.join(sessionDir, `session-${primaryUid}`), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, `session-${primaryUid}`, 'Default'), 'primary-auth');
  fs.writeFileSync(path.join(sessionDir, `active-${primaryUid}`), '');
  fs.writeFileSync(
    path.join(sessionDir, `meta-${primaryUid}.json`),
    JSON.stringify({ userId: primaryUid, accountPhone: '+15550009999', lastActiveAt: '2026-12-28T01:00:00.000Z' })
  );

  // Linked hibernated user (older activity, both session directory and active marker present)
  const hibernatedUid = 'hibernatedUser02';
  fs.mkdirSync(path.join(sessionDir, `session-${hibernatedUid}`), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, `session-${hibernatedUid}`, 'Default'), 'hibernated-auth');
  fs.writeFileSync(path.join(sessionDir, `active-${hibernatedUid}`), '');
  fs.writeFileSync(
    path.join(sessionDir, `meta-${hibernatedUid}.json`),
    JSON.stringify({
      userId: hibernatedUid,
      accountPhone: '+15550001122',
      lastActiveAt: '2026-12-27T01:00:00.000Z',
      hibernated: true,
    })
  );

  // Use a non-existent Chromium executable so auto-resume fails fast without downloading/launching Chrome in unit tests,
  // while still verifying that auto-resume was triggered ONLY for hibernatedUid and never for partialUid/unlinkedUid.
  const port = await getFreePort();
  const secret = 'auto-resume-secret-at-least-32-chars-long';
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.resolve(process.cwd(), 'whatsapp-service/server.js')], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      SESSION_DIR: sessionDir,
      WA_RUNTIME_DIR: runtimeDir,
      WHATSAPP_SERVICE_SECRET: secret,
      MAX_SESSIONS: '1',
      MAX_RECONNECTS: '0',
      WA_AUTO_RESUME_WAIT_MS: '2000',
      PUPPETEER_EXECUTABLE_PATH: path.join(tmpDir, 'missing-chrome'),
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

  const sendHeaders = (uid) => ({
    Authorization: `Bearer ${secret}`,
    'X-User-Id': uid,
    'Content-Type': 'application/json',
  });

  // 1. Never-linked user fails immediately with 409 not connected
  const unlinkedRes = await fetch(`${baseUrl}/internal/whatsapp/send`, {
    method: 'POST',
    headers: sendHeaders('neverLinked00'),
    body: JSON.stringify({ userId: 'neverLinked00', message: 'Test alert' }),
  });
  assert.equal(unlinkedRes.status, 409);
  const unlinkedBody = await unlinkedRes.json();
  assert.equal(unlinkedBody.confirmed, false);
  assert.match(unlinkedBody.error, /not connected/i);

  // 2. Partial profile without active marker also fails immediately without booting browser
  const partialRes = await fetch(`${baseUrl}/internal/whatsapp/send`, {
    method: 'POST',
    headers: sendHeaders(partialUid),
    body: JSON.stringify({ userId: partialUid, message: 'Test alert' }),
  });
  assert.equal(partialRes.status, 409);
  const partialBody = await partialRes.json();
  assert.equal(partialBody.confirmed, false);
  assert.match(partialBody.error, /not connected/i);

  // 3. Status before send clearly notes auto-resume on send
  const preStatusRes = await fetch(`${baseUrl}/internal/whatsapp/status?userId=${hibernatedUid}`, {
    headers: { Authorization: `Bearer ${secret}`, 'X-User-Id': hibernatedUid },
  });
  const preStatus = await preStatusRes.json();
  assert.equal(preStatus.hasPersistedSession, true);
  assert.match(preStatus.message, /auto-resume/i);

  // 4. Hibernated user triggers auto-resume on send (and never falsely confirms delivery when browser launch cannot succeed)
  const resumeSendRes = await fetch(`${baseUrl}/internal/whatsapp/send`, {
    method: 'POST',
    headers: sendHeaders(hibernatedUid),
    body: JSON.stringify({ userId: hibernatedUid, message: 'Important alert' }),
  });
  assert.equal(resumeSendRes.status, 409);
  const resumeSendBody = await resumeSendRes.json();
  assert.equal(resumeSendBody.confirmed, false);
  assert.equal(resumeSendBody.status, 'failed');
  assert.notEqual(resumeSendBody.error, 'Personal WhatsApp is not connected. Message was not sent.');

  // 5. Persisted LocalAuth files and active marker remain intact
  assert.equal(fs.existsSync(path.join(sessionDir, `session-${hibernatedUid}`, 'Default')), true);
  assert.equal(fs.existsSync(path.join(sessionDir, `active-${hibernatedUid}`)), true);
});

test('whatsapp-service /internal/whatsapp/pairing-code enforces auth, validates phone, and preserves LocalAuth files', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-worker-pairing-'));
  const sessionDir = path.join(tmpDir, 'sessions');
  const runtimeDir = path.join(tmpDir, 'runtime');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  const adminUid = 'adminPairUid01';
  fs.mkdirSync(path.join(sessionDir, `session-${adminUid}`), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, `session-${adminUid}`, 'Default'), 'existing-localauth-data');

  const port = await getFreePort();
  const secret = 'pairing-test-secret-at-least-32-chars-long';
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.resolve(process.cwd(), 'whatsapp-service/server.js')], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      SESSION_DIR: sessionDir,
      WA_RUNTIME_DIR: runtimeDir,
      WHATSAPP_SERVICE_SECRET: secret,
      MAX_SESSIONS: '1',
      MAX_CONCURRENT_LAUNCHES: '1',
      PUPPETEER_EXECUTABLE_PATH: path.join(tmpDir, 'missing-chrome'),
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

  // 1. Missing Bearer token -> 401
  const unauthRes = await fetch(`${baseUrl}/internal/whatsapp/pairing-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: adminUid, phoneNumber: '14155552671' }),
  });
  assert.equal(unauthRes.status, 401);

  // 2. Mismatched X-User-Id header -> 403
  const mismatchRes = await fetch(`${baseUrl}/internal/whatsapp/pairing-code`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'X-User-Id': 'otherUser99',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ userId: adminUid, phoneNumber: '14155552671' }),
  });
  assert.equal(mismatchRes.status, 403);

  // 3. Invalid phone number -> 400 (never exposes QR or launches browser)
  const invalidPhoneRes = await fetch(`${baseUrl}/internal/whatsapp/pairing-code`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'X-User-Id': adminUid,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ userId: adminUid, phoneNumber: '123' }),
  });
  assert.equal(invalidPhoneRes.status, 400);
  const invalidPhoneBody = await invalidPhoneRes.json();
  assert.match(invalidPhoneBody.error || '', /country code|digits/i);

  // 4. Existing LocalAuth directory remains untouched
  assert.equal(
    fs.readFileSync(path.join(sessionDir, `session-${adminUid}`, 'Default'), 'utf8'),
    'existing-localauth-data'
  );
});

