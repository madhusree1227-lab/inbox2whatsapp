'use strict';

// Personal WhatsApp Web worker for inBox2Whatsapp (whatsapp-web.js + LocalAuth).
// Serves the /internal/whatsapp/* API that server/whatsappProxy.ts calls,
// with one WhatsApp session per app user.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const express = require('express');
const QRCode = require('qrcode');
const { Client, LocalAuth } = require('whatsapp-web.js');

const eventLoopMonitor = monitorEventLoopDelay({ resolution: 20 });
eventLoopMonitor.enable();

const SECRET = (process.env.WHATSAPP_SERVICE_SECRET || '').trim();
if (SECRET.length < 32) {
  console.error('WHATSAPP_SERVICE_SECRET must be set and at least 32 characters long.');
  process.exit(1);
}

const parsedPort = Number(process.env.PORT);
const PORT = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 8080;
// start.mjs binds the worker to WORKER_PORT when sharing a container with the web app.
const HOST = (process.env.HOST || '').trim() || '0.0.0.0';
const rawMaxSessions = Number(process.env.MAX_SESSIONS || 1);
const MAX_SESSIONS = Number.isFinite(rawMaxSessions) && rawMaxSessions >= 1 ? Math.floor(rawMaxSessions) : 1;
const SESSION_DIR = path.resolve(
  process.env.SESSION_DIR ||
    process.env.WHATSAPP_SESSION_DIR ||
    (process.env.RAILWAY_VOLUME_MOUNT_PATH
      ? path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'sessions')
      : path.join(__dirname, '.sessions')),
);
const QR_TTL_MS = 60 * 1000;
const QR_MAX_RETRIES = 6; // an unscanned browser is closed after a few minutes
const rawMaxReconnects = Number(process.env.MAX_RECONNECTS || 5);
const MAX_RECONNECTS = Number.isFinite(rawMaxReconnects) && rawMaxReconnects >= 1 ? Math.min(Math.floor(rawMaxReconnects), 5) : 5;
const BASE_RECONNECT_DELAY_MS = 15 * 1000;
const MAX_RECONNECT_DELAY_MS = 5 * 60 * 1000;
const STABILITY_WINDOW_MS = 60 * 1000;
const MAX_STDERR_LINES = 20;
const MAX_MESSAGE_LENGTH = 4096;
const USER_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const rawProtocolTimeout = Number(process.env.PUPPETEER_PROTOCOL_TIMEOUT_MS || 120000);
const PUPPETEER_PROTOCOL_TIMEOUT_MS =
  Number.isFinite(rawProtocolTimeout) && rawProtocolTimeout >= 30000 ? Math.floor(rawProtocolTimeout) : 120000;
const rawAuthTimeout = Number(process.env.WHATSAPP_AUTH_TIMEOUT_MS || 90000);
const AUTH_TIMEOUT_MS =
  Number.isFinite(rawAuthTimeout) && rawAuthTimeout >= 30000
    ? Math.min(300000, Math.floor(rawAuthTimeout))
    : 90000;
const rawChromeOldSpace = Number(process.env.CHROME_MAX_OLD_SPACE_MB || 448);
const CHROME_MAX_OLD_SPACE_MB =
  Number.isFinite(rawChromeOldSpace) && rawChromeOldSpace >= 256 ? Math.floor(rawChromeOldSpace) : 448;
const CACHE_DIR = process.env.XDG_CACHE_HOME || '/tmp/.cache';
const CONFIG_DIR = process.env.XDG_CONFIG_HOME || '/tmp/.config';
for (const dir of [CACHE_DIR, CONFIG_DIR]) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    // Non-fatal; filesystem diagnostics will report writability.
  }
}

function readPackageVersion(pkgName) {
  try {
    return require(`${pkgName}/package.json`).version || 'unknown';
  } catch {
    return 'unknown';
  }
}

fs.mkdirSync(SESSION_DIR, { recursive: true, mode: 0o700 });

/** @type {Map<string, any>} */
const sessions = new Map();
const locks = new Map();
let shuttingDown = false;

const profileDir = (userId) => path.join(SESSION_DIR, `session-${userId}`);
// Present while a linked account should be reconnected after a restart.
const markerFile = (userId) => path.join(SESSION_DIR, `active-${userId}`);
const forget = (userId) => fs.rmSync(markerFile(userId), { force: true });
const runningCount = () => [...sessions.values()].filter((s) => s.client).length;
const log = (userId, text) => {
  // A short hash keeps account ids out of the logs.
  const tag = crypto.createHash('sha256').update(userId).digest('hex').slice(0, 8);
  console.log(`[whatsapp ${tag}] ${text}`);
};

/** Runs connect/disconnect for one user strictly one at a time. */
function withLock(userId, task) {
  const run = (locks.get(userId) || Promise.resolve()).then(task, task);
  const tail = run.catch(() => {});
  locks.set(userId, tail);
  tail.then(() => locks.get(userId) === tail && locks.delete(userId));
  return run;
}

function update(session, status, message, error = null) {
  Object.assign(session, { status, message, error, qrCodeDataUrl: null, qrExpiresAt: null });
  log(session.userId, `${status}${error ? `: ${error}` : ''}`);
}

function sanitizeDiagText(raw) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(secret|token|authorization|password|cookie)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .replace(/\b(session|active)-[a-zA-Z0-9_-]+/g, '$1-[redacted]')
    .replace(/\+\d[\d\s-]{6,}/g, '[redacted-phone]')
    .replace(/\b\d{10,}\b/g, '[redacted-id]')
    .trim()
    .slice(0, 200);
}

function readTextFileSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return null;
  }
}

function parseByteLimit(raw) {
  if (!raw || raw === 'max') return 'unlimited';
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return 'unknown';
  // cgroup v1 reports ~2^63-1 when unlimited.
  if (num >= 1e15) return 'unlimited';
  return Math.round(num / 1024 / 1024);
}

function readCgroupMemory() {
  // Prefer cgroup v2 (used by modern Linux containers including Railway).
  const v2Current = readTextFileSafe('/sys/fs/cgroup/memory.current');
  if (v2Current !== null) {
    const eventsRaw = readTextFileSafe('/sys/fs/cgroup/memory.events') || '';
    const events = {};
    for (const line of eventsRaw.split('\n')) {
      const [key, val] = line.trim().split(/\s+/);
      if (key && val !== undefined) events[key] = Number(val);
    }
    const statRaw = readTextFileSafe('/sys/fs/cgroup/memory.stat') || '';
    const stats = {};
    for (const line of statRaw.split('\n')) {
      const [key, val] = line.trim().split(/\s+/);
      if (key && val !== undefined) stats[key] = Number(val);
    }
    return {
      version: 'v2',
      currentMb: Math.round(Number(v2Current) / 1024 / 1024),
      maxMb: parseByteLimit(readTextFileSafe('/sys/fs/cgroup/memory.max')),
      highMb: parseByteLimit(readTextFileSafe('/sys/fs/cgroup/memory.high')),
      anonMb: Number.isFinite(stats.anon) ? Math.round(stats.anon / 1024 / 1024) : null,
      fileMb: Number.isFinite(stats.file) ? Math.round(stats.file / 1024 / 1024) : null,
      oom: Number.isFinite(events.oom) ? events.oom : null,
      oomKill: Number.isFinite(events.oom_kill) ? events.oom_kill : null,
      highEvents: Number.isFinite(events.high) ? events.high : null,
    };
  }
  // Fallback to cgroup v1.
  const v1Usage = readTextFileSafe('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  if (v1Usage !== null) {
    const oomControl = readTextFileSafe('/sys/fs/cgroup/memory/memory.oom_control') || '';
    const match = oomControl.match(/oom_kill\s+(\d+)/);
    return {
      version: 'v1',
      currentMb: Math.round(Number(v1Usage) / 1024 / 1024),
      maxMb: parseByteLimit(readTextFileSafe('/sys/fs/cgroup/memory/memory.limit_in_bytes')),
      highMb: null,
      anonMb: null,
      fileMb: null,
      oom: null,
      oomKill: match ? Number(match[1]) : null,
      highEvents: null,
    };
  }
  return null;
}

function readChromiumProcessSummary() {
  try {
    const entries = fs.readdirSync('/proc');
    let count = 0;
    let totalRssKb = 0;
    let totalPssKb = 0;
    let hasPss = false;
    let maxRssKb = 0;
    let totalSwapKb = 0;
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      const status = readTextFileSafe(`/proc/${entry}/status`);
      if (!status) continue;
      const nameMatch = status.match(/^Name:\s*(.+)$/m);
      const name = (nameMatch?.[1] || '').toLowerCase();
      if (!name.includes('chrom') && !name.includes('headless_shell')) continue;
      const rssMatch = status.match(/^VmRSS:\s*(\d+)\s*kB$/m);
      const swapMatch = status.match(/^VmSwap:\s*(\d+)\s*kB$/m);
      const rssKb = rssMatch ? Number(rssMatch[1]) : 0;
      const swapKb = swapMatch ? Number(swapMatch[1]) : 0;
      // smaps_rollup Pss avoids double-counting shared library/binary pages across Chrome children.
      const smaps = readTextFileSafe(`/proc/${entry}/smaps_rollup`);
      const pssMatch = smaps ? smaps.match(/^Pss:\s*(\d+)\s*kB$/m) : null;
      if (pssMatch) {
        hasPss = true;
        totalPssKb += Number(pssMatch[1]);
      }
      count += 1;
      totalRssKb += rssKb;
      totalSwapKb += swapKb;
      if (rssKb > maxRssKb) maxRssKb = rssKb;
    }
    return {
      count,
      totalRssMb: Math.round(totalRssKb / 1024),
      totalPssMb: hasPss ? Math.round(totalPssKb / 1024) : null,
      maxRssMb: Math.round(maxRssKb / 1024),
      totalSwapMb: Math.round(totalSwapKb / 1024),
    };
  } catch {
    return null;
  }
}

function collectDescendantPids(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return [];
  const childrenByParent = new Map();
  try {
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      const status = readTextFileSafe(`/proc/${entry}/status`);
      if (!status) continue;
      const ppidMatch = status.match(/^PPid:\s*(\d+)$/m);
      if (!ppidMatch) continue;
      const ppid = Number(ppidMatch[1]);
      if (!childrenByParent.has(ppid)) childrenByParent.set(ppid, []);
      childrenByParent.get(ppid).push(pid);
    }
  } catch {
    return [];
  }
  const descendants = [];
  const stack = [...(childrenByParent.get(rootPid) || [])];
  const seen = new Set([rootPid]);
  while (stack.length > 0) {
    const pid = stack.pop();
    if (seen.has(pid)) continue;
    seen.add(pid);
    descendants.push(pid);
    const kids = childrenByParent.get(pid);
    if (kids) stack.push(...kids);
  }
  return descendants;
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readFsStats(dirPath) {
  let writable = false;
  try {
    fs.accessSync(dirPath, fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  try {
    if (typeof fs.statfsSync === 'function') {
      const s = fs.statfsSync(dirPath);
      const totalMb = Math.round((Number(s.blocks) * Number(s.bsize)) / 1024 / 1024);
      const freeMb = Math.round((Number(s.bavail) * Number(s.bsize)) / 1024 / 1024);
      return { totalMb, freeMb, writable };
    }
  } catch {
    // Fall through to writable-only summary.
  }
  return { totalMb: null, freeMb: null, writable };
}

function getNodeDiag() {
  const mem = process.memoryUsage();
  const elLagP99Ms = Number.isFinite(eventLoopMonitor.percentile(99))
    ? Math.round(eventLoopMonitor.percentile(99) / 1e6)
    : 0;
  return {
    rssMb: Math.round(mem.rss / 1024 / 1024),
    heapMb: Math.round(mem.heapUsed / 1024 / 1024),
    elLagP99Ms,
    uptimeSec: Math.round(process.uptime()),
  };
}

function getRuntimeDiag() {
  const node = getNodeDiag();
  const chrome = readChromiumProcessSummary();
  const cg = readCgroupMemory();
  const shm = readFsStats('/dev/shm');
  const parts = [
    `rssMb=${node.rssMb}`,
    `heapMb=${node.heapMb}`,
    `elLagP99Ms=${node.elLagP99Ms}`,
  ];
  if (chrome) {
    parts.push(`chromeProcs=${chrome.count}`, `chromeRssMb=${chrome.totalRssMb}`);
    if (chrome.totalPssMb !== null) parts.push(`chromePssMb=${chrome.totalPssMb}`);
    parts.push(`chromeMaxMb=${chrome.maxRssMb}`);
    if (chrome.totalSwapMb > 0) parts.push(`chromeSwapMb=${chrome.totalSwapMb}`);
  }
  if (cg) {
    parts.push(`cg=${cg.version}`, `cgUsedMb=${cg.currentMb}`, `cgMaxMb=${cg.maxMb}`);
    if (cg.anonMb !== null) parts.push(`cgAnonMb=${cg.anonMb}`);
    if (cg.fileMb !== null) parts.push(`cgFileMb=${cg.fileMb}`);
    if (cg.oomKill !== null) parts.push(`oomKill=${cg.oomKill}`);
    if (cg.oom !== null) parts.push(`oom=${cg.oom}`);
  }
  if (shm.freeMb !== null) {
    parts.push(`shmFreeMb=${shm.freeMb}`);
  }
  return parts.join(' ');
}

function pushStderrLine(session, rawLine) {
  const cleaned = sanitizeDiagText(rawLine);
  if (!cleaned) return;
  session.stderrTail.push(cleaned);
  if (session.stderrTail.length > MAX_STDERR_LINES) {
    session.stderrTail.splice(0, session.stderrTail.length - MAX_STDERR_LINES);
  }
}

function dumpStderrTail(session, reason) {
  if (!session.stderrTail || session.stderrTail.length === 0) {
    log(session.userId, `chromium_stderr reason=${reason} lines=0`);
    return;
  }
  log(
    session.userId,
    `chromium_stderr reason=${reason} lines=${session.stderrTail.length}: ${session.stderrTail.join(' | ')}`
  );
}

function waitForProcessExit(proc, timeoutMs) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.removeListener('exit', onExit);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    proc.once('exit', onExit);
  });
}

async function destroyClient(client, initialized, userId, session = null) {
  if (!client) return;
  if (session) session.teardownExpected = true;
  const destroyStartedAt = Date.now();
  // Destroying before Chromium has launched would leave an orphaned browser.
  if (!client.pupBrowser && initialized) {
    await Promise.race([initialized.catch(() => {}), new Promise((r) => setTimeout(r, 8000).unref())]);
  }
  const browser = client.pupBrowser;
  const proc = browser?.process?.() || null;
  const pid = proc?.pid ?? 'unknown';
  const childPids = typeof proc?.pid === 'number' ? collectDescendantPids(proc.pid) : [];
  let forcedKill = false;
  log(userId, `destroy_started pid=${pid} childProcs=${childPids.length}`);

  // Bound client.destroy() because browser.close() hangs on a frozen Chromium renderer.
  await Promise.race([
    client.destroy().catch((err) => log(userId, `destroy_error pid=${pid}: ${sanitizeDiagText(err?.message || err)}`)),
    new Promise((r) => setTimeout(r, 6000).unref()),
  ]);

  if (proc && proc.exitCode === null && proc.signalCode === null) {
    try {
      proc.kill('SIGTERM');
    } catch {
      // Process may have exited between check and kill
    }
    const exitedAfterTerm = await waitForProcessExit(proc, 3000);
    if (!exitedAfterTerm && proc.exitCode === null && proc.signalCode === null) {
      forcedKill = true;
      try {
        proc.kill('SIGKILL');
      } catch {
        // Already exited
      }
      await waitForProcessExit(proc, 2000);
    }
  }

  // Reap any surviving descendant Chromium processes so orphaned renderers cannot consume container RAM.
  let survivingChildrenKilled = 0;
  for (const childPid of childPids) {
    if (!isPidAlive(childPid)) continue;
    survivingChildrenKilled += 1;
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {
      // Already exited
    }
  }

  // Ensure authStrategy releases any file handles even if browser.close() timed out.
  await Promise.race([
    client.authStrategy?.destroy?.().catch?.(() => {}),
    new Promise((r) => setTimeout(r, 1000).unref()),
  ]);
  log(
    userId,
    `destroy_completed pid=${pid} forcedKill=${forcedKill} childrenKilled=${survivingChildrenKilled} elapsedMs=${Date.now() - destroyStartedAt} ${getRuntimeDiag()}`
  );
}

const STALE_RESTART_MS = 90 * 1000;

function clearStaleRestartFlag(session) {
  if (!session?.restarting) return;
  const ageMs = session.restartingSince ? Date.now() - session.restartingSince : 0;
  if (ageMs > STALE_RESTART_MS && !session.retryTimer && !session.closingPromise) {
    log(session.userId, `restart_flag_reset_stale ageMs=${ageMs}`);
    session.restarting = false;
    session.restartingSince = null;
  }
}

function clearSessionTimers(session) {
  clearTimeout(session.retryTimer);
  session.retryTimer = null;
  clearTimeout(session.stabilityTimer);
  session.stabilityTimer = null;
  clearInterval(session.stderrWatcher);
  session.stderrWatcher = null;
}

async function close(session, { keepRestarting = false } = {}) {
  if (!keepRestarting) {
    session.restarting = false;
    session.restartingSince = null;
  }
  if (session.closingPromise) return session.closingPromise;
  session.closed = true;
  session.stable = false;
  session.sendInFlight = false;
  session.sendInFlightStartedAt = null;
  clearSessionTimers(session);
  const { client } = session;
  session.closingPromise = destroyClient(client, session.initialized, session.userId, session).finally(() => {
    session.client = null;
    session.closingPromise = null;
  });
  return session.closingPromise;
}

/** Releases a session that ended by itself and reconnects it if it was linked. */
function end(session, status, message, error = null) {
  if (session.closed) return;
  if (error) session.lastCrashReason = sanitizeDiagText(error);
  clearTimeout(session.stabilityTimer);
  session.stabilityTimer = null;
  session.stable = false;
  const shouldAttemptReconnect =
    !shuttingDown && fs.existsSync(markerFile(session.userId)) && session.attempts < MAX_RECONNECTS;
  session.restarting = shouldAttemptReconnect;
  session.restartingSince = shouldAttemptReconnect ? Date.now() : null;
  update(session, status, message, error);
  withLock(session.userId, async () => {
    if (sessions.get(session.userId) !== session) {
      session.restarting = false;
      session.restartingSince = null;
      return;
    }
    await close(session, { keepRestarting: shouldAttemptReconnect });
    const attempts = session.attempts + 1;
    if (shuttingDown || !fs.existsSync(markerFile(session.userId)) || attempts > MAX_RECONNECTS) {
      session.restarting = false;
      session.restartingSince = null;
      if (attempts > MAX_RECONNECTS) {
        log(session.userId, `restart_aborted max_reconnects=${MAX_RECONNECTS} ${getRuntimeDiag()}`);
        update(
          session,
          'error',
          `WhatsApp Web stopped after ${MAX_RECONNECTS} consecutive crashes/restarts. Check Railway container memory (1–2 GB recommended) and logs, then click Reconnect Session.`,
          error
        );
      }
      return;
    }
    const delayMs = Math.min(MAX_RECONNECT_DELAY_MS, BASE_RECONNECT_DELAY_MS * Math.pow(2, attempts - 1));
    log(session.userId, `restart_scheduled attempt=${attempts}/${MAX_RECONNECTS} delayMs=${delayMs} ${getRuntimeDiag()}`);
    session.retryTimer = setTimeout(() => {
      session.retryTimer = null;
      withLock(session.userId, () => {
        if (shuttingDown || sessions.get(session.userId) !== session) {
          session.restarting = false;
          session.restartingSince = null;
          return;
        }
        if (runningCount() >= MAX_SESSIONS) {
          session.restarting = false;
          session.restartingSince = null;
          log(session.userId, `restart_aborted max_sessions=${MAX_SESSIONS}`);
          update(session, 'error', 'WhatsApp worker is at capacity. Click Connect to try again.');
          return;
        }
        log(session.userId, `restart_started attempt=${attempts}/${MAX_RECONNECTS}`);
        start(session.userId, attempts);
      });
    }, delayMs);
  });
}

function attachProcessDiagnostics(session, client) {
  if (session.processDiagAttached) return;
  const proc = client.pupBrowser?.process?.();
  if (!proc) return;
  session.processDiagAttached = true;
  clearInterval(session.stderrWatcher);
  session.stderrWatcher = null;
  if (proc.stderr) {
    let remainder = '';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      remainder += chunk;
      const lines = remainder.split(/\r?\n/);
      remainder = lines.pop() || '';
      for (const line of lines) pushStderrLine(session, line);
    });
    proc.stderr.once('end', () => {
      if (remainder.trim()) pushStderrLine(session, remainder);
    });
  }
  proc.once('exit', (code, signal) => {
    const expected = Boolean(session.teardownExpected);
    const cg = readCgroupMemory();
    const oomDelta =
      cg?.oomKill !== null && session.launchOomKill !== null ? cg.oomKill - session.launchOomKill : null;
    log(
      session.userId,
      `browser_process_exit pid=${proc.pid} code=${code} signal=${signal || 'none'} expectedTeardown=${expected}${oomDelta !== null && oomDelta > 0 ? ` oomKillDelta=${oomDelta}` : ''} ${getRuntimeDiag()}`
    );
    if (!expected || (code !== 0 && code !== null) || signal || (oomDelta !== null && oomDelta > 0)) {
      dumpStderrTail(session, `exit_code_${code ?? 'null'}_sig_${signal || 'none'}`);
    }
  });
  log(session.userId, `browser_launched_diag pid=${proc.pid} ${getRuntimeDiag()}`);
}

function buildChromiumArgs(isLowMemContainer) {
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--no-zygote',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-gpu-sandbox',
    '--disable-gpu-compositing',
    '--disable-software-rasterizer',
    '--disable-accelerated-2d-canvas',
    '--disable-3d-apis',
    '--disable-webgl',
    '--disable-breakpad',
    '--disable-crash-reporter',
    '--disable-component-update',
    '--disable-component-extensions-with-background-pages',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-translate',
    '--disable-domain-reliability',
    '--disable-client-side-phishing-detection',
    '--safebrowsing-disable-auto-update',
    '--disable-hang-monitor',
    '--disable-notifications',
    '--disable-popup-blocking',
    '--disable-prompt-on-repost',
    '--disable-session-crashed-bubble',
    '--disable-infobars',
    '--disable-ipc-flooding-protection',
    '--hide-scrollbars',
    '--mute-audio',
    '--metrics-recording-only',
    '--no-default-browser-check',
    '--no-pings',
    '--no-first-run',
    '--force-color-profile=srgb',
    '--force-prefers-reduced-motion',
    '--blink-settings=imagesEnabled=false',
    '--disk-cache-size=16777216',
    '--media-cache-size=1048576',
    '--renderer-process-limit=1',
    '--disable-features=AudioServiceOutOfProcess,IsolateOrigins,site-per-process,Translate,BackForwardCache,AcceptCHFrame,AvoidUnnecessaryBeforeUnloadCheckSync,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,AutofillServerCommunication,HeavyAdIntervention,CalculateNativeWinOcclusion',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-extensions',
    '--disable-default-apps',
  ];
  if (isLowMemContainer) {
    // Prompt V8 to garbage-collect earlier before hitting the container cgroup ceiling.
    args.push(`--js-flags=--max-old-space-size=${CHROME_MAX_OLD_SPACE_MB} --optimize-for-size`);
  }
  return args;
}

function start(userId, attempts = 0) {
  const launchCg = readCgroupMemory();
  const isLowMemContainer = Boolean(
    launchCg && typeof launchCg.maxMb === 'number' && launchCg.maxMb <= 1200
  );
  const existingProcs = readChromiumProcessSummary();
  const launchStartedAt = Date.now();
  const session = {
    userId,
    attempts,
    closed: false,
    stable: false,
    teardownExpected: false,
    processDiagAttached: false,
    launchOomKill: launchCg?.oomKill ?? null,
    restarting: false,
    restartingSince: null,
    closingPromise: null,
    retryTimer: null,
    stabilityTimer: null,
    stderrWatcher: null,
    stderrTail: [],
    lastCrashReason: null,
    client: null,
    accountName: null,
    accountPhone: null,
    connectedAt: null,
    lastActiveAt: null,
    waState: null,
    sendInFlight: false,
    sendInFlightStartedAt: null,
    consecutiveSendTimeouts: 0,
    pageErrorCount: 0,
  };
  sessions.set(userId, session);
  update(session, 'connecting', 'Initializing WhatsApp Web browser session...');
  log(
    userId,
    `launch_started attempt=${attempts}/${MAX_RECONNECTS} lowMemMode=${isLowMemContainer} authTimeoutMs=${AUTH_TIMEOUT_MS} protocolTimeoutMs=${PUPPETEER_PROTOCOL_TIMEOUT_MS} chromeOldSpaceMb=${isLowMemContainer ? CHROME_MAX_OLD_SPACE_MB : 'default'} existingChromeProcs=${existingProcs?.count ?? 'unknown'} ${getRuntimeDiag()}`
  );

  // Chromium lock files left on the volume by a killed container block startup.
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    fs.rmSync(path.join(profileDir(userId), name), { force: true });
  }

  const client = new Client({
    authStrategy: new LocalAuth({ clientId: userId, dataPath: SESSION_DIR }),
    authTimeoutMs: AUTH_TIMEOUT_MS,
    qrMaxRetries: QR_MAX_RETRIES,
    puppeteer: {
      headless: true,
      dumpio: false,
      defaultViewport: { width: 800, height: 600, deviceScaleFactor: 1 },
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
      protocolTimeout: PUPPETEER_PROTOCOL_TIMEOUT_MS,
      env: {
        ...process.env,
        XDG_CACHE_HOME: CACHE_DIR,
        XDG_CONFIG_HOME: CONFIG_DIR,
      },
      args: buildChromiumArgs(isLowMemContainer),
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    },
  });
  session.client = client;

  // Watch briefly for pupBrowser so stderr and early exit output are captured during initialize().
  const watchStart = Date.now();
  session.stderrWatcher = setInterval(() => {
    if (session.closed || session.processDiagAttached || Date.now() - watchStart > 30000) {
      clearInterval(session.stderrWatcher);
      session.stderrWatcher = null;
      return;
    }
    attachProcessDiagnostics(session, client);
  }, 500);
  session.stderrWatcher.unref?.();

  client.on('qr', async (value) => {
    try {
      const qrCodeDataUrl = await QRCode.toDataURL(value, { width: 280, margin: 2 });
      if (session.closed || !['connecting', 'qr_ready'].includes(session.status)) return;
      Object.assign(session, {
        status: 'qr_ready',
        qrCodeDataUrl,
        qrExpiresAt: new Date(Date.now() + QR_TTL_MS).toISOString(),
        message: 'Scan this QR code with WhatsApp → Linked Devices → Link a Device.',
        error: null,
      });
      log(userId, 'qr_ready');
    } catch (err) {
      end(session, 'error', 'Failed to generate WhatsApp QR code image.', err?.message || String(err));
    }
  });

  client.on('authenticated', () => {
    if (!session.closed) update(session, 'connecting', 'Authenticated. Syncing WhatsApp Web session...');
  });

  client.on('change_state', (state) => {
    if (session.closed) return;
    session.waState = state;
    log(userId, `wa_state=${state}`);
  });

  client.on('ready', () => {
    if (session.closed) return;
    const wasRestart = session.attempts > 0;
    const prevAttempts = session.attempts;
    session.waState = 'CONNECTED';
    session.restarting = false;
    session.restartingSince = null;
    session.stable = false;
    update(session, 'connected', 'Personal WhatsApp connected and ready.');
    // Only reset retry counters after remaining connected continuously for STABILITY_WINDOW_MS.
    // Resetting immediately caused infinite crash-restart loops when Chromium died 2-10s after ready.
    clearTimeout(session.stabilityTimer);
    session.stabilityTimer = setTimeout(() => {
      session.stabilityTimer = null;
      if (session.closed || session.status !== 'connected') return;
      session.attempts = 0;
      session.consecutiveSendTimeouts = 0;
      session.stable = true;
      session.lastCrashReason = null;
      log(userId, `session_stable windowMs=${STABILITY_WINDOW_MS} ${getRuntimeDiag()}`);
    }, STABILITY_WINDOW_MS);
    session.stabilityTimer.unref?.();
    session.accountName = client.info?.pushname || 'Personal WhatsApp';
    session.accountPhone = client.info?.wid?.user ? `+${client.info.wid.user}` : null;
    session.connectedAt = session.lastActiveAt = new Date().toISOString();
    const pid = client.pupBrowser?.process?.()?.pid ?? 'unknown';
    Promise.resolve(client.pupBrowser?.version?.())
      .catch(() => 'unknown')
      .then((browserVersion) => {
        if (!session.closed) {
          log(
            userId,
            `${wasRestart ? `restart_completed attempt=${prevAttempts} ` : ''}ready_diag browser=${browserVersion || 'unknown'} pid=${pid} stabilityWindowMs=${STABILITY_WINDOW_MS} ${getRuntimeDiag()}`
          );
        }
      });
    try {
      fs.writeFileSync(markerFile(userId), '', { mode: 0o600 });
    } catch (err) {
      console.error(`[sessions] failed to persist active marker in ${SESSION_DIR}: ${err.message}`);
    }
  });

  client.on('auth_failure', (reason) => {
    forget(userId);
    end(session, 'error', 'Authentication failed. Please reconnect and scan a new QR code.', String(reason));
  });

  client.on('disconnected', (reason) => {
    session.waState = null;
    if (['LOGOUT', 'UNPAIRED', 'Max qrcode retries reached'].includes(reason)) forget(userId);
    end(session, 'disconnected', `Disconnected (${reason || 'closed'}). Click Connect to try again.`);
  });

  const formatSessionError = (err) => {
    const raw = err?.message || String(err || 'Unknown WhatsApp Web initialization error');
    const namePrefix = err?.name && !raw.includes(err.name) ? `${err.name}: ` : '';
    const detail = `${namePrefix}${raw}`;
    if (raw === 'auth timeout') {
      return `WhatsApp Web did not finish loading within ${Math.round(AUTH_TIMEOUT_MS / 1000)}s (auth timeout). Check network access to web.whatsapp.com or worker CPU/memory and click Connect to retry.`;
    }
    if (raw === 'ready timeout') {
      return 'WhatsApp Web authenticated, but the page bridge timed out after 30s (ready timeout). Click Reconnect Session to retry.';
    }
    if (/waiting failed:\s*\d+ms exceeded/i.test(raw)) {
      return `WhatsApp Web timed out waiting for browser state (${detail}; authTimeoutMs=${AUTH_TIMEOUT_MS}). Check worker memory/CPU or network access to web.whatsapp.com and click Connect to retry.`;
    }
    return detail;
  };

  const failed = (err) => {
    dumpStderrTail(session, `init_or_runtime_error`);
    end(session, 'error', 'Could not run the WhatsApp Web session.', formatSessionError(err));
  };

  session.initialized = client.initialize().then(
    () => {
      attachProcessDiagnostics(session, client);
      log(userId, `post_init_diag elapsedMs=${Date.now() - launchStartedAt} ${getRuntimeDiag()}`);
      client.pupBrowser?.once('disconnected', () => {
        const expected = Boolean(session.teardownExpected);
        const cg = readCgroupMemory();
        const oomDelta =
          cg?.oomKill !== null && session.launchOomKill !== null ? cg.oomKill - session.launchOomKill : null;
        log(
          userId,
          `browser_disconnected expectedTeardown=${expected}${oomDelta !== null && oomDelta > 0 ? ` oomKillDelta=${oomDelta}` : ''} ${getRuntimeDiag()}`
        );
        if (!expected) {
          dumpStderrTail(session, 'browser_disconnected');
          failed(new Error(oomDelta && oomDelta > 0 ? `Browser killed by container OOM (delta=${oomDelta})` : 'Browser process exited'));
        }
      });
      client.pupPage?.once('error', (pageErr) => {
        const msg = sanitizeDiagText(pageErr?.message || pageErr);
        const cg = readCgroupMemory();
        const oomDelta =
          cg?.oomKill !== null && session.launchOomKill !== null ? cg.oomKill - session.launchOomKill : null;
        const oomTag = oomDelta !== null && oomDelta > 0 ? ` oomKillDelta=${oomDelta}` : '';
        session.lastCrashReason =
          oomDelta && oomDelta > 0
            ? `oom_kill (delta=${oomDelta}): ${msg}`
            : `page_crash: ${msg}`;
        log(userId, `page_crash${oomTag} ${getRuntimeDiag()}: ${msg}`);
        dumpStderrTail(session, oomDelta && oomDelta > 0 ? 'page_crash_oom_kill' : 'page_crash');
        failed(
          new Error(
            oomDelta && oomDelta > 0
              ? `Browser tab killed by container OOM limit (cg=${cg.currentMb}/${cg.maxMb} MB)`
              : `Browser tab crashed: ${msg}`
          )
        );
      });
      client.pupPage?.once('close', () => {
        if (!session.closed) {
          log(userId, `page_closed_unexpectedly ${getRuntimeDiag()}`);
          dumpStderrTail(session, 'page_closed');
          failed(new Error('Browser tab closed unexpectedly'));
        }
      });
      client.pupPage?.on('pageerror', (pageErr) => {
        if (session.pageErrorCount < 5) {
          session.pageErrorCount += 1;
          log(userId, `page_js_error count=${session.pageErrorCount}: ${sanitizeDiagText(pageErr?.message || pageErr)}`);
        }
      });
    },
    failed,
  );
  return session;
}

function view(session) {
  if (!session) {
    return {
      status: 'disconnected',
      restarting: false,
      stable: false,
      restartAttempt: 0,
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      accountName: null,
      accountPhone: null,
      connectedAt: null,
      lastActiveAt: null,
      message: 'WhatsApp Web is not connected.',
      error: null,
    };
  }
  clearStaleRestartFlag(session);
  const effectiveStatus = session.restarting ? 'connecting' : session.status;
  const connected = effectiveStatus === 'connected';
  const restartElapsedSec = session.restartingSince
    ? Math.max(0, Math.round((Date.now() - session.restartingSince) / 1000))
    : 0;
  return {
    status: effectiveStatus,
    restarting: Boolean(session.restarting),
    stable: Boolean(session.stable && connected),
    restartAttempt: session.attempts || 0,
    qrCodeDataUrl: session.qrCodeDataUrl,
    qrExpiresAt: session.qrExpiresAt,
    accountName: connected ? session.accountName : null,
    accountPhone: connected ? session.accountPhone : null,
    connectedAt: connected ? session.connectedAt : null,
    lastActiveAt: session.lastActiveAt,
    message: session.restarting
      ? `WhatsApp Web session is restarting automatically (attempt ${session.attempts + 1}/${MAX_RECONNECTS}, ${restartElapsedSec}s elapsed). Click Reconnect Session if it stays here.`
      : session.message,
    error: session.error,
  };
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  next();
});

app.get('/health', (req, res) => {
  res.status(shuttingDown ? 503 : 200).json({ ok: !shuttingDown });
});

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();
const secretHash = sha256(SECRET);

app.use((req, res, next) => {
  const [scheme, token] = (req.get('authorization') || '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token || !crypto.timingSafeEqual(sha256(token), secretHash)) {
    res.set('WWW-Authenticate', 'Bearer');
    return res.status(401).json({ error: 'Unauthorized worker call.' });
  }
  next();
});
app.use(express.json({ limit: '32kb' }));

// The main app derives userId from a verified Google account before calling.
app.use('/internal/whatsapp', (req, res, next) => {
  const userId = req.body?.userId || req.query?.userId || req.get('x-user-id');
  if (typeof userId !== 'string' || !USER_ID.test(userId)) {
    console.warn(`[http 400] ${req.method} ${req.originalUrl}: missing or invalid userId`);
    return res.status(400).json({ error: 'Missing or invalid userId.' });
  }
  req.userId = userId;
  next();
});

app.get('/internal/whatsapp/status', (req, res) => {
  res.json(view(sessions.get(req.userId)));
});

app.get('/internal/whatsapp/diagnostics', (req, res) => {
  const session = sessions.get(req.userId);
  res.json({
    versions: {
      node: process.version,
      wwebjs: readPackageVersion('whatsapp-web.js'),
      puppeteer: readPackageVersion('puppeteer'),
    },
    node: getNodeDiag(),
    cgroup: readCgroupMemory(),
    chromium: readChromiumProcessSummary(),
    filesystems: {
      devShm: readFsStats('/dev/shm'),
      tmp: readFsStats('/tmp'),
      sessionDir: readFsStats(SESSION_DIR),
    },
    session: session
      ? {
          status: session.restarting ? 'connecting' : session.status,
          restarting: Boolean(session.restarting),
          stable: Boolean(session.stable),
          attempts: session.attempts,
          maxReconnects: MAX_RECONNECTS,
          waState: session.waState,
          pageErrorCount: session.pageErrorCount,
          lastCrashReason: session.lastCrashReason,
          stderrTail: session.stderrTail,
        }
      : null,
  });
});

app.post('/internal/whatsapp/connect', async (req, res) => {
  const session = await withLock(req.userId, async () => {
    const existing = sessions.get(req.userId);
    if (existing?.client && !existing.closed) return existing;
    if (existing) await close(existing);
    if (runningCount() >= MAX_SESSIONS) return null;
    // Prevent launching a second browser while another session is in its restart backoff.
    const otherActive = [...sessions.values()].find(
      (s) => s.userId !== req.userId && (s.client || s.restarting || s.closingPromise)
    );
    if (otherActive && MAX_SESSIONS <= 1) return null;
    return start(req.userId);
  });
  if (!session) {
    return res.status(429).json({
      error: `The WhatsApp service is limited to ${MAX_SESSIONS} active session(s) to stay within container memory. Try again later.`,
    });
  }
  res.json(view(session));
});

// logout=false closes the browser and keeps the link for the next connect.
// logout=true unlinks the device and deletes the stored session.
app.post('/internal/whatsapp/disconnect', async (req, res) => {
  const logout = req.body?.logout === true;
  const result = await withLock(req.userId, async () => {
    const session = sessions.get(req.userId);
    let unlinked = false;
    if (logout && session?.client && session.status === 'connected') {
      session.closed = true; // ignore events emitted while logging out
      try {
        await session.client.logout();
        unlinked = true;
      } catch (err) {
        session.closed = false;
        log(req.userId, `logout failed: ${err.message}`);
        return { failed: true };
      }
    }
    if (session) await close(session);
    sessions.delete(req.userId);
    forget(req.userId);
    if (logout) fs.rmSync(profileDir(req.userId), { recursive: true, force: true, maxRetries: 4 });
    return { unlinked };
  });

  if (result.failed) {
    return res.status(502).json({ error: 'Logout failed; the device is still linked. Try again.' });
  }
  let message = 'WhatsApp session disconnected.';
  if (logout) {
    message = result.unlinked
      ? 'Logged out and unlinked the WhatsApp device.'
      : 'Stored session deleted. If the device is still listed on your phone, remove it under Linked Devices.';
  }
  res.json({ status: 'disconnected', message });
});

// Timeout hierarchy (must remain coordinated with server/whatsappProxy.ts and src/lib/apiClient.ts):
// Worker lookup (15s) + send (45s) = 60s <= Proxy (82s) < Client (90s) < Puppeteer protocolTimeout (120s).
const NUMBER_LOOKUP_TIMEOUT_MS = 15000;
const SEND_MESSAGE_TIMEOUT_MS = 45000;
const MAX_CONSECUTIVE_SEND_TIMEOUTS = 2;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`);
      err.code = 'ETIMEDOUT';
      reject(err);
    }, ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function isBrowserDisconnectedError(err) {
  const text = `${err?.name || ''} ${err?.message || ''}`.toLowerCase();
  return (
    text.includes('session closed') ||
    text.includes('target closed') ||
    text.includes('browser disconnected') ||
    text.includes('execution context was destroyed')
  );
}

app.post('/internal/whatsapp/send', async (req, res) => {
  const startedAt = Date.now();
  const reject = (code, error, extra = {}) =>
    res.status(code).json({ confirmed: false, error, ...extra });
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const phone = String(req.body?.recipientPhone || '').replace(/\D/g, '');
  const targetType = phone ? 'phone' : 'self';

  if (!message || message.length > MAX_MESSAGE_LENGTH) {
    return reject(400, 'Message is empty or too long.', { status: 'failed' });
  }
  if (req.body?.recipientPhone && (phone.length < 7 || phone.length > 15)) {
    return reject(400, 'Enter the phone number with its country code.', { status: 'failed' });
  }

  const session = sessions.get(req.userId);
  clearStaleRestartFlag(session);
  if (session?.restarting) {
    return reject(
      409,
      'WhatsApp Web session is restarting. Message was not sent — wait a moment and try again.',
      { status: 'failed' }
    );
  }
  if (session?.status !== 'connected' || !session.client) {
    return reject(409, 'Personal WhatsApp is not connected. Message was not sent.', { status: 'failed' });
  }

  // Prevent concurrent Runtime.callFunctionOn evaluations from overloading the single Chromium page.
  if (session.sendInFlight) {
    const runningMs = session.sendInFlightStartedAt ? Date.now() - session.sendInFlightStartedAt : 0;
    if (runningMs < PUPPETEER_PROTOCOL_TIMEOUT_MS + 15000) {
      log(req.userId, `send_rejected_busy runningMs=${runningMs} ${getRuntimeDiag()}`);
      return reject(
        409,
        'Another WhatsApp send is still finishing in the browser. Message was not sent — wait a moment before retrying.',
        { status: 'failed' }
      );
    }
    log(req.userId, `send_lock_reset_stale runningMs=${runningMs}`);
    session.sendInFlight = false;
    session.sendInFlightStartedAt = null;
  }

  session.sendInFlight = true;
  session.sendInFlightStartedAt = startedAt;
  let handoffToSendPromise = false;

  try {
    log(req.userId, `send_started target=${targetType} len=${message.length} protocolTimeoutMs=${PUPPETEER_PROTOCOL_TIMEOUT_MS}`);

    // Synchronous browser/page liveness check (cannot block on CDP).
    const browserConnected = session.client.pupBrowser?.isConnected?.();
    const pageClosed = session.client.pupPage?.isClosed?.();
    if (browserConnected === false || pageClosed === true) {
      log(req.userId, `liveness_check_failed browserConnected=${browserConnected} pageClosed=${pageClosed}`);
      end(session, 'disconnected', 'WhatsApp Web browser disconnected. Please reconnect.');
      return reject(409, 'WhatsApp Web browser disconnected. Please reconnect and try again.', { status: 'failed' });
    }
    // Event-driven state check (zero CDP call): avoids hanging on client.getState() when WhatsApp Web
    // changes internal socket models or is momentarily busy processing background sync.
    log(req.userId, `liveness_check_ok browserConnected=${browserConnected ?? 'unknown'} pageClosed=${pageClosed ?? 'unknown'} waState=${session.waState || 'unknown'}`);
    if (session.waState && !['CONNECTED'].includes(session.waState)) {
      return reject(
        409,
        `WhatsApp Web session is not ready (state: ${session.waState}). Message was not sent — wait a moment or reconnect.`,
        { status: 'failed' }
      );
    }

    const resolveStartedAt = Date.now();
    log(req.userId, `recipient_resolve_started target=${targetType}`);
    let chatId;
    try {
      // No recipient means "send to myself" (avoids getNumberId CDP lookup).
      if (phone) {
        const rawLookupPromise = session.client.getNumberId(phone);
        rawLookupPromise.catch(() => {});
        const numberId = await withTimeout(
          rawLookupPromise,
          NUMBER_LOOKUP_TIMEOUT_MS,
          'Recipient number lookup'
        );
        chatId = numberId?._serialized;
      } else {
        chatId = session.client.info?.wid?._serialized;
      }
      log(
        req.userId,
        `recipient_resolve_completed target=${targetType} found=${Boolean(chatId)} elapsedMs=${Date.now() - resolveStartedAt}`
      );
    } catch (err) {
      const isTimeout = err?.code === 'ETIMEDOUT';
      log(
        req.userId,
        `${isTimeout ? 'recipient_resolve_timeout' : 'recipient_resolve_failed'} target=${targetType} elapsedMs=${Date.now() - resolveStartedAt}: ${err.message}`
      );
      if (isBrowserDisconnectedError(err)) {
        end(session, 'disconnected', 'WhatsApp Web browser disconnected. Please reconnect.');
      }
      return reject(
        isTimeout ? 504 : 502,
        isTimeout
          ? 'Timed out checking the recipient number on WhatsApp. Message was not sent.'
          : 'Could not look up that number. Message was not sent.',
        { status: 'failed', timedOut: isTimeout }
      );
    }
    if (!chatId) {
      return reject(
        400,
        phone ? 'Number is not registered on WhatsApp.' : 'Could not resolve your own WhatsApp ID. Please reconnect.',
        { status: 'failed' }
      );
    }

    // Past this point a failure or timeout may still have delivered the message: report "unknown"
    // so callers do not automatically retry and create duplicates.
    const sendStartedAt = Date.now();
    log(req.userId, `send_message_started target=${targetType} sendSeen=false`);

    // sendSeen: false avoids the whatsapp-web.js 1.34.x hang on markSeen/markedUnread
    // (especially when sending self-chat messages on freshly synced accounts).
    const rawSendPromise = session.client.sendMessage(chatId, message, { sendSeen: false });
    handoffToSendPromise = true;
    // Always observe completion/rejection so a timed-out send neither triggers unhandledRejection
    // nor releases sendInFlight while Chromium is still executing the previous evaluation.
    rawSendPromise.then(
      () => {
        if (session.sendInFlightStartedAt === startedAt) {
          session.sendInFlight = false;
          session.sendInFlightStartedAt = null;
        }
      },
      (bgErr) => {
        if (session.sendInFlightStartedAt === startedAt) {
          session.sendInFlight = false;
          session.sendInFlightStartedAt = null;
        }
        const elapsedAfterStart = Date.now() - sendStartedAt;
        if (elapsedAfterStart > SEND_MESSAGE_TIMEOUT_MS) {
          log(req.userId, `send_message_late_error sendElapsedMs=${elapsedAfterStart}: ${bgErr?.message || bgErr}`);
        }
      }
    );

    try {
      const sent = await withTimeout(rawSendPromise, SEND_MESSAGE_TIMEOUT_MS, 'WhatsApp sendMessage');
      const totalElapsedMs = Date.now() - startedAt;
      const sendElapsedMs = Date.now() - sendStartedAt;
      if (!sent?.id?._serialized) {
        log(req.userId, `send_unconfirmed sendElapsedMs=${sendElapsedMs} totalElapsedMs=${totalElapsedMs}`);
        return reject(202, 'WhatsApp did not return a message confirmation ID. Delivery status is unknown.', {
          status: 'unknown',
        });
      }
      session.consecutiveSendTimeouts = 0;
      session.lastActiveAt = new Date().toISOString();
      log(
        req.userId,
        `send_message_completed messageId=${sent.id._serialized} sendElapsedMs=${sendElapsedMs} totalElapsedMs=${totalElapsedMs}`
      );
      return res.json({
        confirmed: true,
        status: 'sent',
        messageId: sent.id._serialized,
        recipient: chatId.split('@')[0],
        sentAt: session.lastActiveAt,
      });
    } catch (err) {
      const totalElapsedMs = Date.now() - startedAt;
      const sendElapsedMs = Date.now() - sendStartedAt;
      const isTimeout = err?.code === 'ETIMEDOUT' || /timed out/i.test(err?.message || '');
      const bConn = session.client?.pupBrowser?.isConnected?.() ?? 'unknown';
      const pClosed = session.client?.pupPage?.isClosed?.() ?? 'unknown';
      log(
        req.userId,
        `${isTimeout ? 'send_message_timeout' : 'send_message_failed'} sendElapsedMs=${sendElapsedMs} totalElapsedMs=${totalElapsedMs} ${getRuntimeDiag()} browserConnected=${bConn} pageClosed=${pClosed} errName=${err?.name || 'Error'}: ${err?.message || err}`
      );
      if (isBrowserDisconnectedError(err)) {
        end(session, 'disconnected', 'WhatsApp Web browser disconnected. Please reconnect.');
      } else if (isTimeout) {
        session.consecutiveSendTimeouts = (session.consecutiveSendTimeouts || 0) + 1;
        if (session.consecutiveSendTimeouts >= MAX_CONSECUTIVE_SEND_TIMEOUTS) {
          log(req.userId, `send_timeout_restarting_session consecutiveSendTimeouts=${session.consecutiveSendTimeouts} ${getRuntimeDiag()}`);
          end(session, 'disconnected', 'WhatsApp Web tab stopped responding during send. Restarting session automatically...');
        }
      }
      return reject(
        202,
        isTimeout
          ? `Timed out waiting for WhatsApp Web send confirmation after ${Math.round(SEND_MESSAGE_TIMEOUT_MS / 1000)}s. Delivery status is unknown — check your chat before retrying.`
          : 'Sending failed part way; check the chat before retrying.',
        { status: 'unknown', timedOut: isTimeout }
      );
    }
  } finally {
    if (!handoffToSendPromise && session.sendInFlightStartedAt === startedAt) {
      session.sendInFlight = false;
      session.sendInFlightStartedAt = null;
    }
  }
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  const detail =
    err.type === 'entity.parse.failed'
      ? 'Invalid JSON request body.'
      : status === 500
      ? 'Internal server error'
      : err.message || 'Invalid request';
  console.error(`[http ${status}] ${req.method} ${req.originalUrl}: ${err.message}`);
  res.status(status).json({ error: detail });
});

const server = app.listen(PORT, HOST, (err) => {
  if (err) {
    console.error(`[http] failed to listen: ${err.message}`);
    process.exit(1);
  }
  console.log(`[http] listening on ${HOST}:${PORT}`);
  console.log(
    `[config] service=inbox2whatsapp-worker sessionDir=${SESSION_DIR} maxSessions=${MAX_SESSIONS} maxReconnects=${MAX_RECONNECTS} stabilityWindowMs=${STABILITY_WINDOW_MS} authTimeoutMs=${AUTH_TIMEOUT_MS} protocolTimeoutMs=${PUPPETEER_PROTOCOL_TIMEOUT_MS} wwebjs=${readPackageVersion('whatsapp-web.js')} puppeteer=${readPackageVersion('puppeteer')} secretConfigured=true`
  );
  const startupCg = readCgroupMemory();
  const startupChrome = readChromiumProcessSummary();
  const shmStats = readFsStats('/dev/shm');
  const tmpStats = readFsStats('/tmp');
  const sessionStats = readFsStats(SESSION_DIR);
  console.log(
    `[diag_startup] node=${getNodeDiag().rssMb}Mb existingChromeProcs=${startupChrome?.count ?? 'unknown'} cg=${startupCg ? `${startupCg.version}:${startupCg.currentMb}/${startupCg.maxMb}Mb anon=${startupCg.anonMb ?? 'n/a'}Mb file=${startupCg.fileMb ?? 'n/a'}Mb oom=${startupCg.oom ?? 'n/a'} oomKill=${startupCg.oomKill ?? 'n/a'}` : 'n/a'} shm=${shmStats.freeMb ?? 'n/a'}/${shmStats.totalMb ?? 'n/a'}Mb(w=${shmStats.writable}) tmp=${tmpStats.freeMb ?? 'n/a'}/${tmpStats.totalMb ?? 'n/a'}Mb(w=${tmpStats.writable}) sessionDir=${sessionStats.freeMb ?? 'n/a'}/${sessionStats.totalMb ?? 'n/a'}Mb(w=${sessionStats.writable})`
  );
  if (startupCg && typeof startupCg.maxMb === 'number' && startupCg.maxMb <= 1200 && MAX_SESSIONS > 1) {
    console.warn(`[config] WARNING: MAX_SESSIONS=${MAX_SESSIONS} in a ${startupCg.maxMb} MB container risks OOM crashes. Set MAX_SESSIONS=1.`);
  }
  if (process.env.RAILWAY_ENVIRONMENT && !SESSION_DIR.startsWith('/data')) {
    console.warn(`[config] WARNING: SESSION_DIR (${SESSION_DIR}) is not under /data. Attach a Railway Volume at /data and set SESSION_DIR=/data/sessions for persistence.`);
  }
  // Reconnect the accounts that were linked before the restart.
  const linked = fs.readdirSync(SESSION_DIR)
    .filter((name) => name.startsWith('active-'))
    .map((name) => name.slice('active-'.length))
    .filter((id) => USER_ID.test(id));
  for (const userId of linked.slice(0, MAX_SESSIONS)) start(userId);
});

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] received ${signal}`);
  setTimeout(() => process.exit(1), 12000).unref();
  server.close();
  server.closeIdleConnections();
  // close (not logout) keeps every link for the next start
  await Promise.all([...sessions.values()].map(close));
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
// whatsapp-web.js has background handlers that can reject while a page closes.
process.on('unhandledRejection', (err) => {
  console.error(`[process] unhandled rejection: ${err?.message || err}`);
});
