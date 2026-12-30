'use strict';

// Personal WhatsApp Web worker for inBox2Whatsapp (whatsapp-web.js + LocalAuth).
// Serves the /internal/whatsapp/* API that server/whatsappProxy.ts calls,
// with one WhatsApp session per app user.

const crypto = require('node:crypto');
const dns = require('node:dns');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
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
const rawMaxSessionsEnv = process.env.MAX_SESSIONS;
const parsedMaxSessions = Number(rawMaxSessionsEnv);
const MAX_SESSIONS =
  rawMaxSessionsEnv !== undefined && rawMaxSessionsEnv !== '' && Number.isFinite(parsedMaxSessions) && parsedMaxSessions >= 1
    ? Math.floor(parsedMaxSessions)
    : 5;
const rawMaxConcurrentLaunches = Number(process.env.MAX_CONCURRENT_LAUNCHES || 1);
const MAX_CONCURRENT_LAUNCHES = Math.max(
  1,
  Math.min(MAX_SESSIONS, Number.isFinite(rawMaxConcurrentLaunches) ? Math.floor(rawMaxConcurrentLaunches) : 1)
);
const SESSION_DIR = path.resolve(
  process.env.SESSION_DIR ||
    process.env.WHATSAPP_SESSION_DIR ||
    (process.env.RAILWAY_VOLUME_MOUNT_PATH
      ? path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'sessions')
      : path.join(__dirname, '.sessions')),
);
const RUNTIME_BASE_DIR = path.resolve(process.env.WA_RUNTIME_DIR || '/tmp/wa-runtime');
const QR_TTL_MS = 60 * 1000;
const QR_MAX_RETRIES = 6; // an unscanned browser is closed after a few minutes
const PAIRING_CODE_INTERVAL_MS = 180000; // WhatsApp default 3-minute interval passed to requestPairingCode
const PAIRING_CALL_TIMEOUT_MS = 30000;
const PAIRING_COOLDOWN_MS = 15 * 1000;
const PAIRING_RATE_WINDOW_MS = 10 * 60 * 1000;
const PAIRING_RATE_MAX = 5;
const rawMaxReconnects = Number(process.env.MAX_RECONNECTS || 5);
const MAX_RECONNECTS = Number.isFinite(rawMaxReconnects) && rawMaxReconnects >= 1 ? Math.min(Math.floor(rawMaxReconnects), 5) : 5;
const BASE_RECONNECT_DELAY_MS = 15 * 1000;
const MAX_RECONNECT_DELAY_MS = 5 * 60 * 1000;
const STABILITY_WINDOW_MS = 60 * 1000;
const MAX_STDERR_LINES = 20;
const MAX_DIAG_EVENTS = 10;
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
const DEFAULT_WHATSAPP_WEB_URL = 'https://web.whatsapp.com/';

for (const dir of [SESSION_DIR, RUNTIME_BASE_DIR]) {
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

/** @type {Map<string, any>} */
const sessions = new Map();
const locks = new Map();
let activeLaunches = 0;
const launchWaitQueue = [];
let shuttingDown = false;

function confinedSessionPath(fileName) {
  const resolved = path.resolve(SESSION_DIR, fileName);
  if (!resolved.startsWith(SESSION_DIR + path.sep)) {
    throw new Error('Resolved path escapes SESSION_DIR.');
  }
  return resolved;
}

const profileDir = (userId) => confinedSessionPath(`session-${userId}`);
// Present while a linked account should be reconnected after a restart.
const markerFile = (userId) => confinedSessionPath(`active-${userId}`);
const metaFile = (userId) => confinedSessionPath(`meta-${userId}.json`);
const userRuntimeDir = (userId) => {
  const resolved = path.resolve(RUNTIME_BASE_DIR, userId);
  if (!resolved.startsWith(RUNTIME_BASE_DIR + path.sep)) {
    throw new Error('Resolved runtime path escapes RUNTIME_BASE_DIR.');
  }
  return resolved;
};

function readUserMeta(userId) {
  try {
    const raw = fs.readFileSync(metaFile(userId), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.userId !== userId) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeUserMeta(userId, patch) {
  try {
    const current = readUserMeta(userId) || { userId };
    const next = { ...current, ...patch, userId };
    const target = metaFile(userId);
    const tmp = `${target}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch {
    // Non-fatal metadata persistence error
  }
}

const forget = (userId) => fs.rmSync(markerFile(userId), { force: true });
const runningCount = () => [...sessions.values()].filter((s) => s.client && !s.closed).length;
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

/** Bounds simultaneous Chromium launches so concurrent user connects do not spike CPU/RAM. */
async function withLaunchSlot(fn) {
  if (activeLaunches >= MAX_CONCURRENT_LAUNCHES) {
    await new Promise((resolve) => launchWaitQueue.push(resolve));
  }
  activeLaunches += 1;
  try {
    return await fn();
  } finally {
    activeLaunches -= 1;
    const next = launchWaitQueue.shift();
    if (next) next();
  }
}

function update(session, status, message, error = null) {
  Object.assign(session, {
    status,
    message,
    error,
    qrCodeDataUrl: null,
    qrExpiresAt: null,
    ...(status !== 'pairing_code_ready' ? { pairingCode: null, pairingCodeExpiresAt: null } : {}),
  });
  log(session.userId, `${status}${error ? `: ${error}` : ''}`);
}

function maskPhoneForLog(rawDigits) {
  const digits = String(rawDigits || '').replace(/\D/g, '');
  if (digits.length < 5) return '****';
  return `+${'*'.repeat(Math.max(3, digits.length - 4))}${digits.slice(-4)}`;
}

function normalizePairingPhone(rawPhone) {
  const trimmed = String(rawPhone || '').trim();
  if (!trimmed || /[^0-9+\-().\s]/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return digits;
}

function sanitizeDiagText(raw) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(secret|token|authorization|password|cookie|set-cookie|qr|pairing[_-]?code|wa\w*key)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .replace(/\b(session|active)-[a-zA-Z0-9_-]+/g, '$1-[redacted]')
    .replace(/\+\d[\d\s-]{6,}/g, '[redacted-phone]')
    .replace(/\b\d{10,}\b/g, '[redacted-id]')
    .trim()
    .slice(0, 220);
}

function sanitizeDiagUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return `${parsed.origin}${parsed.pathname}`.slice(0, 160);
  } catch {
    return 'unknown-url';
  }
}

function hashUserTag(userId) {
  return crypto.createHash('sha256').update(String(userId || '')).digest('hex').slice(0, 8);
}

function resolveDiagTargetUrl() {
  if (process.env.NODE_ENV === 'test' && process.env.WA_DIAG_PROBE_URL) {
    try {
      const parsed = new URL(process.env.WA_DIAG_PROBE_URL);
      const host = parsed.hostname.toLowerCase();
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        (host === '127.0.0.1' || host === 'localhost' || host === '::1')
      ) {
        return parsed.toString();
      }
    } catch {
      // Ignore invalid test override and fall through to production URL
    }
  }
  return DEFAULT_WHATSAPP_WEB_URL;
}

function resolvePuppeteerModule() {
  try {
    const wwebDir = path.dirname(require.resolve('whatsapp-web.js'));
    const puppeteerEntry = require.resolve('puppeteer', { paths: [__dirname, wwebDir] });
    return require(puppeteerEntry);
  } catch {
    return null;
  }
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

function assessCapacity(cg, configuredMax = MAX_SESSIONS, activeCount = runningCount()) {
  const limitMb = cg && typeof cg.maxMb === 'number' ? cg.maxMb : null;
  let recommendedMaxSessions = null;
  let recommendationReason = 'No fixed cgroup memory limit detected.';

  if (limitMb !== null) {
    if (limitMb < 1400) {
      recommendedMaxSessions = 1;
      recommendationReason = `Container memory limit (~${limitMb} MB) supports at most 1 active Chromium session cleanly (observed ~450-900 MB RSS each). Set MAX_SESSIONS=1 so idle accounts hibernate on disk with LocalAuth preserved, or upgrade RAM to >=2048 MB for 2 concurrent sessions.`;
    } else if (limitMb < 2500) {
      recommendedMaxSessions = 2;
      recommendationReason = `Container memory limit (~${limitMb} MB) supports up to 2 concurrent Chromium sessions.`;
    } else if (limitMb < 4000) {
      recommendedMaxSessions = 3;
      recommendationReason = `Container memory limit (~${limitMb} MB) supports up to 3 concurrent Chromium sessions.`;
    } else {
      recommendedMaxSessions = 5;
      recommendationReason = `Container memory limit (~${limitMb} MB) supports up to 5 concurrent Chromium sessions.`;
    }
  }

  const overcommitted = recommendedMaxSessions !== null && configuredMax > recommendedMaxSessions;
  return {
    maxSessions: configuredMax,
    activeSessions: activeCount,
    maxConcurrentLaunches: MAX_CONCURRENT_LAUNCHES,
    activeLaunches,
    launchQueueLength: launchWaitQueue.length,
    recommendedMaxSessions,
    overcommitted,
    recommendationReason,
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

function pushDiagItem(arr, item) {
  if (!Array.isArray(arr) || arr.length >= MAX_DIAG_EVENTS) return;
  arr.push(item);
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

async function probeWhatsAppNetworkConnectivity(targetUrl = resolveDiagTargetUrl()) {
  const parsed = new URL(targetUrl);
  const hostname = parsed.hostname;
  const dnsStartedAt = Date.now();
  const dnsResult = {
    hostname,
    ok: false,
    durationMs: 0,
    addressCount: 0,
    families: [],
    ipv4Count: null,
    ipv6Count: null,
    errorCode: null,
    errorMessage: null,
  };

  try {
    const records = await dns.promises.lookup(hostname, { all: true });
    dnsResult.ok = records.length > 0;
    dnsResult.addressCount = records.length;
    dnsResult.families = Array.from(new Set(records.map((r) => r.family)));
  } catch (err) {
    dnsResult.errorCode = err?.code || null;
    dnsResult.errorMessage = sanitizeDiagText(err?.message || err);
  } finally {
    dnsResult.durationMs = Date.now() - dnsStartedAt;
  }

  if (hostname === 'web.whatsapp.com') {
    const [v4, v6] = await Promise.allSettled([
      dns.promises.resolve4(hostname),
      dns.promises.resolve6(hostname),
    ]);
    dnsResult.ipv4Count = v4.status === 'fulfilled' ? v4.value.length : 0;
    dnsResult.ipv6Count = v6.status === 'fulfilled' ? v6.value.length : 0;
  }

  const httpStartedAt = Date.now();
  const httpResult = await new Promise((resolve) => {
    const clientMod = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    let dnsMs = null;
    let connectMs = null;
    let tlsMs = null;
    let ttfbMs = null;
    let tlsProtocol = null;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve({
        url: sanitizeDiagUrl(targetUrl),
        ok: false,
        statusCode: null,
        httpVersion: null,
        tlsProtocol,
        contentType: null,
        serverHeader: null,
        redirectLocation: null,
        titleSnippet: null,
        challengeOrBlockDetected: false,
        timingsMs: {
          dnsMs,
          connectMs,
          tlsMs,
          ttfbMs,
          totalMs: Date.now() - httpStartedAt,
        },
        errorCode: null,
        errorMessage: null,
        ...payload,
      });
    };

    const req = clientMod.request(
      targetUrl,
      {
        method: 'GET',
        timeout: 10000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      (res) => {
        ttfbMs = Date.now() - httpStartedAt;
        const statusCode = res.statusCode || 0;
        const contentType = String(res.headers['content-type'] || '').split(';')[0].trim() || null;
        const serverHeader = res.headers.server ? sanitizeDiagText(String(res.headers.server)) : null;
        const redirectLocation = res.headers.location ? sanitizeDiagUrl(res.headers.location) : null;
        let snippet = '';

        res.on('data', (chunk) => {
          if (snippet.length < 4096) {
            snippet += chunk.toString('utf8', 0, Math.min(chunk.length, 4096 - snippet.length));
          } else {
            res.destroy();
          }
        });

        const finalizeRes = () => {
          const titleMatch = snippet.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          const titleSnippet = titleMatch?.[1] ? sanitizeDiagText(titleMatch[1].replace(/<[^>]+>/g, ' ')) : null;
          const blocked =
            statusCode === 403 ||
            statusCode === 429 ||
            /just a moment|access denied|attention required|blocked|captcha/i.test(titleSnippet || '');
          finish({
            ok: statusCode >= 200 && statusCode < 400 && !blocked,
            statusCode,
            httpVersion: res.httpVersion || null,
            contentType,
            serverHeader,
            redirectLocation,
            titleSnippet,
            challengeOrBlockDetected: blocked,
          });
        };

        res.once('end', finalizeRes);
        res.once('close', finalizeRes);
        res.once('error', (err) => {
          finish({
            statusCode,
            errorCode: err?.code || null,
            errorMessage: sanitizeDiagText(err?.message || err),
          });
        });
      }
    );

    req.on('socket', (socket) => {
      socket.once('lookup', () => {
        dnsMs = Date.now() - httpStartedAt;
      });
      socket.once('connect', () => {
        connectMs = Date.now() - httpStartedAt;
      });
      socket.once('secureConnect', () => {
        tlsMs = Date.now() - httpStartedAt;
        tlsProtocol = typeof socket.getProtocol === 'function' ? socket.getProtocol() : null;
      });
    });

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('HTTPS connectivity check timed out after 10s'), { code: 'ETIMEDOUT' }));
    });

    req.on('error', (err) => {
      finish({
        errorCode: err?.code || null,
        errorMessage: sanitizeDiagText(err?.message || err),
      });
    });

    req.end();
  });

  console.log(
    `[admin_net_diag] host=${dnsResult.hostname} dnsOk=${dnsResult.ok} dnsMs=${dnsResult.durationMs} ipv4=${dnsResult.ipv4Count ?? 'n/a'} ipv6=${dnsResult.ipv6Count ?? 'n/a'} httpOk=${httpResult.ok} status=${httpResult.statusCode ?? 'err'} ttfbMs=${httpResult.timingsMs.ttfbMs ?? 'n/a'} totalMs=${httpResult.timingsMs.totalMs} tls=${httpResult.tlsProtocol ?? 'none'}`
  );

  return {
    checkedAt: new Date().toISOString(),
    targetUrl: sanitizeDiagUrl(targetUrl),
    dns: dnsResult,
    https: httpResult,
  };
}

async function probeChromiumWhatsAppNavigation(targetUrl = resolveDiagTargetUrl()) {
  const cg = readCgroupMemory();
  const chrome = readChromiumProcessSummary();
  const activeCount = runningCount();
  const limitMb = cg && typeof cg.maxMb === 'number' ? cg.maxMb : null;
  const usedRatio = limitMb && limitMb > 0 ? cg.currentMb / limitMb : null;
  const forceProbe = process.env.NODE_ENV === 'test' && process.env.WA_DIAG_ALLOW_PROBE === 'true';

  if (
    !forceProbe &&
    ((limitMb !== null && limitMb <= 1200 && (activeCount > 0 || activeLaunches > 0)) ||
      (usedRatio !== null && usedRatio >= 0.72))
  ) {
    return {
      ok: false,
      skipped: true,
      reason: 'insufficient_memory_headroom',
      message: `Skipped isolated Chromium probe to protect active sessions from OOM exhaustion (cgUsed=${cg.currentMb}/${limitMb} MB, activeSessions=${activeCount}).`,
      checkedAt: new Date().toISOString(),
      memoryAtCheck: { cgroup: cg, chromium: chrome, activeSessions: activeCount },
    };
  }

  const puppeteer = resolvePuppeteerModule();
  if (!puppeteer) {
    return {
      ok: false,
      skipped: true,
      reason: 'puppeteer_unavailable',
      message: 'Puppeteer module could not be resolved for standalone navigation probe.',
      checkedAt: new Date().toISOString(),
    };
  }

  const isLowMemContainer = Boolean(limitMb !== null && limitMb <= 1200);
  const probeRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-admin-probe-'));
  const probeProfileDir = path.join(probeRootDir, 'profile');
  const probeCacheDir = path.join(probeRootDir, 'cache');
  const probeConfigDir = path.join(probeRootDir, 'config');
  for (const dir of [probeProfileDir, probeCacheDir, probeConfigDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  return withLaunchSlot(async () => {
    const startedAt = Date.now();
    let browser = null;
    let proc = null;
    const requestFailures = [];
    const httpErrors = [];
    let consoleErrorCount = 0;
    let pageErrorCount = 0;
    let lastPageError = null;
    let launchMs = null;
    let domContentLoadedMs = null;
    let loadMs = null;
    let pageState = null;

    try {
      browser = await puppeteer.launch({
        headless: true,
        dumpio: false,
        userDataDir: probeProfileDir,
        defaultViewport: { width: 800, height: 600, deviceScaleFactor: 1 },
        executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
        protocolTimeout: 45000,
        env: {
          ...process.env,
          XDG_CACHE_HOME: probeCacheDir,
          XDG_CONFIG_HOME: probeConfigDir,
        },
        args: buildChromiumArgs(isLowMemContainer),
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      });
      proc = browser.process?.() || null;
      launchMs = Date.now() - startedAt;

      const page = (await browser.pages())[0] || (await browser.newPage());
      await page.setUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
      );

      page.once('domcontentloaded', () => {
        domContentLoadedMs = Date.now() - startedAt;
      });
      page.once('load', () => {
        loadMs = Date.now() - startedAt;
      });
      page.on('requestfailed', (req) => {
        pushDiagItem(requestFailures, {
          resourceType: req.resourceType?.() || 'other',
          url: sanitizeDiagUrl(req.url()),
          errorText: sanitizeDiagText(req.failure?.()?.errorText || 'failed'),
        });
      });
      page.on('response', (res) => {
        if (res.status() >= 400) {
          pushDiagItem(httpErrors, {
            resourceType: res.request?.()?.resourceType?.() || 'other',
            status: res.status(),
            url: sanitizeDiagUrl(res.url()),
          });
        }
      });
      page.on('console', (msg) => {
        if (msg.type?.() === 'error') consoleErrorCount += 1;
      });
      page.on('pageerror', (err) => {
        pageErrorCount += 1;
        lastPageError = sanitizeDiagText(err?.message || err);
      });

      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });

      const appWaitStarted = Date.now();
      const deadline = appWaitStarted + 15000;
      while (Date.now() < deadline) {
        pageState = await page
          .evaluate(() => {
            let waSocketState = null;
            try {
              waSocketState = window.require?.('WAWebSocketModel')?.Socket?.state || null;
            } catch {
              waSocketState = null;
            }
            return {
              finalOrigin: window.location?.origin || null,
              title: (document.title || '').slice(0, 80),
              documentReadyState: document.readyState || null,
              hasDebugVersion: Boolean(window.Debug?.VERSION),
              waSocketState: typeof waSocketState === 'string' ? waSocketState : null,
            };
          })
          .catch(() => null);

        if (
          pageState?.waSocketState &&
          !['OPENING', 'UNLAUNCHED', 'PAIRING'].includes(pageState.waSocketState)
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 400));
      }

      const totalMs = Date.now() - startedAt;
      const reachedWhatsAppSocketState = Boolean(
        pageState?.waSocketState && !['OPENING', 'UNLAUNCHED', 'PAIRING'].includes(pageState.waSocketState)
      );
      const result = {
        ok: reachedWhatsAppSocketState || (targetUrl !== DEFAULT_WHATSAPP_WEB_URL && domContentLoadedMs !== null),
        skipped: false,
        checkedAt: new Date().toISOString(),
        targetUrl: sanitizeDiagUrl(targetUrl),
        timingsMs: {
          launchMs,
          domContentLoadedMs,
          loadMs,
          totalMs,
        },
        pageSummary: pageState,
        requestFailures,
        httpErrors,
        consoleErrorCount,
        pageErrorCount,
        lastPageError,
        memoryAfterProbe: {
          cgroup: readCgroupMemory(),
          chromium: readChromiumProcessSummary(),
          node: getNodeDiag(),
        },
      };
      console.log(
        `[admin_browser_diag] ok=${result.ok} launchMs=${launchMs} domMs=${domContentLoadedMs ?? 'n/a'} loadMs=${loadMs ?? 'n/a'} totalMs=${totalMs} waState=${pageState?.waSocketState ?? 'none'} reqFails=${requestFailures.length} httpErrs=${httpErrors.length}`
      );
      return result;
    } catch (err) {
      const msg = sanitizeDiagText(err?.message || err);
      console.warn(`[admin_browser_diag] failed elapsedMs=${Date.now() - startedAt}: ${msg}`);
      return {
        ok: false,
        skipped: false,
        checkedAt: new Date().toISOString(),
        targetUrl: sanitizeDiagUrl(targetUrl),
        timingsMs: {
          launchMs,
          domContentLoadedMs,
          loadMs,
          totalMs: Date.now() - startedAt,
        },
        pageSummary: pageState,
        requestFailures,
        httpErrors,
        consoleErrorCount,
        pageErrorCount,
        lastPageError,
        error: msg,
        memoryAfterProbe: {
          cgroup: readCgroupMemory(),
          chromium: readChromiumProcessSummary(),
          node: getNodeDiag(),
        },
      };
    } finally {
      const childPids = typeof proc?.pid === 'number' ? collectDescendantPids(proc.pid) : [];
      if (browser) {
        await Promise.race([
          browser.close().catch(() => {}),
          new Promise((r) => setTimeout(r, 4000).unref()),
        ]);
      }
      if (proc && proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore exit race
        }
      }
      for (const childPid of childPids) {
        if (isPidAlive(childPid)) {
          try {
            process.kill(childPid, 'SIGKILL');
          } catch {
            // Ignore exit race
          }
        }
      }
      fs.rmSync(probeRootDir, { recursive: true, force: true });
    }
  });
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
    try {
      fs.rmSync(userRuntimeDir(session.userId), { recursive: true, force: true });
    } catch {
      // Ignore runtime cleanup failure
    }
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

function attachPageDiagnostics(session, client) {
  if (session.pageDiagAttached) return;
  const page = client.pupPage;
  if (!page) return;
  session.pageDiagAttached = true;
  session.timings.pageAttachedMs = Date.now() - session.launchStartedAt;

  page.once('domcontentloaded', () => {
    if (session.closed) return;
    session.timings.domContentLoadedMs = Date.now() - session.launchStartedAt;
    log(session.userId, `page_domcontentloaded elapsedMs=${session.timings.domContentLoadedMs}`);
  });
  page.once('load', () => {
    if (session.closed) return;
    session.timings.loadMs = Date.now() - session.launchStartedAt;
    log(session.userId, `page_load elapsedMs=${session.timings.loadMs}`);
  });
  page.on('requestfailed', (req) => {
    if (session.closed) return;
    pushDiagItem(session.failedRequests, {
      resourceType: req.resourceType?.() || 'other',
      url: sanitizeDiagUrl(req.url()),
      errorText: sanitizeDiagText(req.failure?.()?.errorText || 'failed'),
    });
  });
  page.on('response', (res) => {
    if (session.closed || res.status() < 400) return;
    pushDiagItem(session.httpErrorResponses, {
      resourceType: res.request?.()?.resourceType?.() || 'other',
      status: res.status(),
      url: sanitizeDiagUrl(res.url()),
    });
  });
}

function attachProcessDiagnostics(session, client) {
  attachPageDiagnostics(session, client);
  if (session.processDiagAttached) return;
  const proc = client.pupBrowser?.process?.();
  if (!proc) return;
  session.processDiagAttached = true;
  session.timings.browserAttachedMs = Date.now() - session.launchStartedAt;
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
  log(
    session.userId,
    `browser_launched_diag pid=${proc.pid} browserAttachMs=${session.timings.browserAttachedMs} ${getRuntimeDiag()}`
  );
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

function start(userId, attempts = 0, options = {}) {
  const authMode = options?.authMode === 'pairing_code' ? 'pairing_code' : 'qr';
  const launchCg = readCgroupMemory();
  const isLowMemContainer = Boolean(
    launchCg && typeof launchCg.maxMb === 'number' && launchCg.maxMb <= 1200
  );
  const existingProcs = readChromiumProcessSummary();
  const launchStartedAt = Date.now();
  const session = {
    userId,
    attempts,
    authMode,
    closed: false,
    stable: false,
    teardownExpected: false,
    processDiagAttached: false,
    pageDiagAttached: false,
    launchOomKill: launchCg?.oomKill ?? null,
    launchStartedAt,
    restarting: false,
    restartingSince: null,
    closingPromise: null,
    retryTimer: null,
    stabilityTimer: null,
    stderrWatcher: null,
    stderrTail: [],
    failedRequests: [],
    httpErrorResponses: [],
    timings: {
      launchSlotWaitMs: null,
      browserAttachedMs: null,
      pageAttachedMs: null,
      domContentLoadedMs: null,
      loadMs: null,
      firstQrMs: null,
      firstPairingCodeMs: null,
      readyMs: null,
    },
    lastDiagSummary: null,
    lastCrashReason: null,
    client: null,
    pairingCode: null,
    pairingCodeExpiresAt: null,
    pairingPhoneMasked: null,
    pairingInFlight: false,
    pairingRequestTimestamps: [],
    lastPairingRequestAt: 0,
    accountName: null,
    accountPhone: null,
    connectedAt: null,
    lastActiveAt: new Date().toISOString(),
    waState: null,
    resolvedNumberCache: new Map(),
    sendInFlight: false,
    sendInFlightStartedAt: null,
    consecutiveSendTimeouts: 0,
    pageErrorCount: 0,
  };
  sessions.set(userId, session);
  writeUserMeta(userId, { hibernated: false });
  update(
    session,
    'connecting',
    authMode === 'pairing_code'
      ? 'Initializing WhatsApp Web browser page for phone pairing code...'
      : 'Initializing WhatsApp Web browser session...'
  );
  log(
    userId,
    `launch_started attempt=${attempts}/${MAX_RECONNECTS} lowMemMode=${isLowMemContainer} authTimeoutMs=${AUTH_TIMEOUT_MS} protocolTimeoutMs=${PUPPETEER_PROTOCOL_TIMEOUT_MS} chromeOldSpaceMb=${isLowMemContainer ? CHROME_MAX_OLD_SPACE_MB : 'default'} existingChromeProcs=${existingProcs?.count ?? 'unknown'} ${getRuntimeDiag()}`
  );

  // Chromium lock files left on the volume by a killed container block startup.
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    fs.rmSync(path.join(profileDir(userId), name), { force: true });
  }

  // Isolate XDG cache/config per user so concurrent Chromium processes never share temp dirs.
  const rtBase = userRuntimeDir(userId);
  const userCacheDir = path.join(rtBase, 'cache');
  const userConfigDir = path.join(rtBase, 'config');
  for (const dir of [userCacheDir, userConfigDir]) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch {
      // Non-fatal
    }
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
        XDG_CACHE_HOME: userCacheDir,
        XDG_CONFIG_HOME: userConfigDir,
      },
      args: buildChromiumArgs(isLowMemContainer),
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    },
  });
  session.client = client;

  // Watch briefly for pupBrowser/pupPage so stderr, page timings, and early errors are captured during initialize().
  const watchStart = Date.now();
  session.stderrWatcher = setInterval(() => {
    const done = session.processDiagAttached && session.pageDiagAttached;
    if (session.closed || done || Date.now() - watchStart > 45000) {
      clearInterval(session.stderrWatcher);
      session.stderrWatcher = null;
      return;
    }
    attachProcessDiagnostics(session, client);
  }, 300);
  session.stderrWatcher.unref?.();

  client.on('qr', async (value) => {
    // Never generate or store QR codes while the session is using Phone Number Pairing Code mode.
    if (session.authMode === 'pairing_code') {
      return;
    }
    try {
      const qrCodeDataUrl = await QRCode.toDataURL(value, { width: 280, margin: 2 });
      if (session.closed || session.authMode === 'pairing_code' || !['connecting', 'qr_ready'].includes(session.status)) return;
      if (session.timings.firstQrMs === null) {
        session.timings.firstQrMs = Date.now() - session.launchStartedAt;
      }
      Object.assign(session, {
        status: 'qr_ready',
        qrCodeDataUrl,
        qrExpiresAt: new Date(Date.now() + QR_TTL_MS).toISOString(),
        pairingCode: null,
        pairingCodeExpiresAt: null,
        message: 'Scan this QR code with WhatsApp → Linked Devices → Link a Device.',
        error: null,
      });
      log(userId, `qr_ready elapsedMs=${session.timings.firstQrMs}`);
    } catch (err) {
      end(session, 'error', 'Failed to generate WhatsApp QR code image.', err?.message || String(err));
    }
  });

  client.on('code', (rawCode) => {
    if (session.closed || session.authMode !== 'pairing_code') return;
    if (['connected', 'disconnected'].includes(session.status)) return;
    const cleanCode = String(rawCode || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (!/^[A-Z0-9]{8}$/.test(cleanCode)) return;
    const isFirst = session.timings.firstPairingCodeMs === null;
    if (isFirst) {
      session.timings.firstPairingCodeMs = Date.now() - session.launchStartedAt;
    }
    Object.assign(session, {
      status: 'pairing_code_ready',
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      pairingCode: cleanCode,
      pairingCodeExpiresAt: new Date(Date.now() + PAIRING_CODE_INTERVAL_MS).toISOString(),
      message:
        'Enter this pairing code in WhatsApp Mobile → Linked Devices → Link a device → Link with phone number instead.',
      error: null,
    });
    // Never log the pairing code value.
    log(userId, `${isFirst ? 'pairing_code_ready' : 'pairing_code_refreshed'} elapsedMs=${Date.now() - session.launchStartedAt}`);
  });

  client.on('authenticated', () => {
    if (!session.closed) {
      session.pairingCode = null;
      session.pairingCodeExpiresAt = null;
      update(session, 'connecting', 'Authenticated. Syncing WhatsApp Web session...');
    }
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
    session.timings.readyMs = Date.now() - session.launchStartedAt;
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
    writeUserMeta(userId, {
      accountName: session.accountName,
      accountPhone: session.accountPhone,
      connectedAt: session.connectedAt,
      lastActiveAt: session.lastActiveAt,
      hibernated: false,
    });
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
    const hint =
      session.authMode === 'pairing_code'
        ? 'Authentication failed. Request a new pairing code and try again.'
        : 'Authentication failed. Please reconnect and scan a new QR code.';
    end(session, 'error', hint, String(reason));
  });

  client.on('disconnected', (reason) => {
    session.waState = null;
    session.pairingCode = null;
    session.pairingCodeExpiresAt = null;
    if (['LOGOUT', 'UNPAIRED', 'Max qrcode retries reached'].includes(reason)) forget(userId);
    end(session, 'disconnected', `Disconnected (${reason || 'closed'}). Click Connect to try again.`);
  });

  const probeTimedOutPageState = async () => {
    const page = client.pupPage;
    if (!page || page.isClosed?.()) return null;
    try {
      return await Promise.race([
        page.evaluate(() => {
          let waSocketState = null;
          try {
            waSocketState = window.require?.('WAWebSocketModel')?.Socket?.state || null;
          } catch {
            waSocketState = null;
          }
          return {
            origin: window.location?.origin || null,
            readyState: document.readyState || null,
            hasDebugVersion: Boolean(window.Debug?.VERSION),
            waSocketState: typeof waSocketState === 'string' ? waSocketState : null,
          };
        }),
        new Promise((r) => setTimeout(() => r(null), 1500).unref()),
      ]);
    } catch {
      return null;
    }
  };

  const formatSessionError = (err, likelyCause = null) => {
    const raw = err?.message || String(err || 'Unknown WhatsApp Web initialization error');
    const namePrefix = err?.name && !raw.includes(err.name) ? `${err.name}: ` : '';
    const detail = `${namePrefix}${raw}`;
    const memHint =
      likelyCause === 'memory_pressure'
        ? ' Worker container memory appears saturated; set MAX_SESSIONS=1 on 1 GB containers or upgrade worker RAM.'
        : likelyCause === 'network_or_websocket_stall'
          ? ' WhatsApp Web failed to complete WebSocket/network startup from the worker; run admin network diagnostics.'
          : ' Check worker memory/CPU or run admin diagnostics for web.whatsapp.com.';
    if (raw === 'auth timeout') {
      return `WhatsApp Web did not finish loading within ${Math.round(AUTH_TIMEOUT_MS / 1000)}s (auth timeout).${memHint}`;
    }
    if (raw === 'ready timeout') {
      return 'WhatsApp Web authenticated, but the page bridge timed out after 30s (ready timeout). Click Reconnect Session to retry.';
    }
    if (/waiting failed:\s*\d+ms exceeded/i.test(raw)) {
      return `WhatsApp Web timed out waiting for browser socket/QR state (${detail}; authTimeoutMs=${AUTH_TIMEOUT_MS}).${memHint}`;
    }
    return detail;
  };

  const failed = async (err) => {
    if (session.closed) return;
    attachProcessDiagnostics(session, client);
    const pageState = await probeTimedOutPageState();
    const cg = readCgroupMemory();
    const chrome = readChromiumProcessSummary();
    const usedRatio = cg && typeof cg.maxMb === 'number' && cg.maxMb > 0 ? cg.currentMb / cg.maxMb : 0;
    const likelyCause =
      (isLowMemContainer && (usedRatio >= 0.78 || (chrome?.count ?? 0) > 1 || (chrome?.totalRssMb ?? 0) > 650))
        ? 'memory_pressure'
        : session.failedRequests.length > 0 || session.httpErrorResponses.length > 0 || pageState?.waSocketState === 'OPENING'
          ? 'network_or_websocket_stall'
          : 'unknown_initialization_timeout';
    session.lastDiagSummary = {
      at: new Date().toISOString(),
      elapsedMs: Date.now() - session.launchStartedAt,
      likelyCause,
      timings: { ...session.timings },
      pageState,
      failedRequestsCount: session.failedRequests.length,
      httpErrorsCount: session.httpErrorResponses.length,
    };
    log(
      session.userId,
      `init_failed_diag elapsedMs=${session.lastDiagSummary.elapsedMs} likelyCause=${likelyCause} waitQueueMs=${session.timings.launchSlotWaitMs ?? 'n/a'} browserMs=${session.timings.browserAttachedMs ?? 'n/a'} domMs=${session.timings.domContentLoadedMs ?? 'n/a'} loadMs=${session.timings.loadMs ?? 'n/a'} docState=${pageState?.readyState ?? 'n/a'} hasDebug=${pageState?.hasDebugVersion ?? 'n/a'} waState=${pageState?.waSocketState ?? 'none'} reqFails=${session.failedRequests.length} httpErrs=${session.httpErrorResponses.length} ${getRuntimeDiag()}`
    );
    dumpStderrTail(session, `init_or_runtime_error`);
    end(session, 'error', 'Could not run the WhatsApp Web session.', formatSessionError(err, likelyCause));
  };

  session.initialized = withLaunchSlot(() => {
    if (session.closed) return Promise.resolve();
    session.timings.launchSlotWaitMs = Date.now() - session.launchStartedAt;
    return client.initialize();
  }).then(
    () => {
      if (session.closed) return;
      attachProcessDiagnostics(session, client);
      log(userId, `post_init_diag elapsedMs=${Date.now() - session.launchStartedAt} ${getRuntimeDiag()}`);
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

function view(session, userId) {
  if (!session) {
    const persistedProfile = userId ? fs.existsSync(profileDir(userId)) && fs.existsSync(markerFile(userId)) : false;
    const meta = userId ? readUserMeta(userId) : null;
    const hibernated = Boolean(persistedProfile && meta?.hibernated);
    return {
      status: 'disconnected',
      authMode: 'qr',
      hibernated,
      hasPersistedSession: persistedProfile,
      restarting: false,
      stable: false,
      restartAttempt: 0,
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      pairingCode: null,
      pairingCodeExpiresAt: null,
      pairingPhoneMasked: null,
      accountName: persistedProfile ? meta?.accountName || null : null,
      accountPhone: persistedProfile ? meta?.accountPhone || null : null,
      connectedAt: persistedProfile ? meta?.connectedAt || null : null,
      lastActiveAt: meta?.lastActiveAt || null,
      message: hibernated
        ? 'Your WhatsApp session is paused to save worker memory and will auto-resume when sending alerts, or click Resume WhatsApp Session now.'
        : persistedProfile
        ? 'Saved WhatsApp session found on disk and will auto-resume on send, or click Resume WhatsApp Session now.'
        : 'WhatsApp Web is not connected.',
      error: null,
    };
  }
  clearStaleRestartFlag(session);
  const effectiveStatus = session.restarting ? 'connecting' : session.status;
  const connected = effectiveStatus === 'connected';
  const isPairingMode = session.authMode === 'pairing_code';
  const showPairingCode = isPairingMode && effectiveStatus === 'pairing_code_ready' && Boolean(session.pairingCode);
  const restartElapsedSec = session.restartingSince
    ? Math.max(0, Math.round((Date.now() - session.restartingSince) / 1000))
    : 0;
  return {
    status: effectiveStatus,
    authMode: isPairingMode ? 'pairing_code' : 'qr',
    hibernated: false,
    hasPersistedSession: fs.existsSync(profileDir(session.userId)),
    restarting: Boolean(session.restarting),
    stable: Boolean(session.stable && connected),
    restartAttempt: session.attempts || 0,
    qrCodeDataUrl: isPairingMode ? null : session.qrCodeDataUrl,
    qrExpiresAt: isPairingMode ? null : session.qrExpiresAt,
    pairingCode: showPairingCode ? session.pairingCode : null,
    pairingCodeExpiresAt: showPairingCode ? session.pairingCodeExpiresAt : null,
    pairingPhoneMasked: isPairingMode ? session.pairingPhoneMasked || null : null,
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

/**
 * Selects and hibernates the least-recently-active idle session when MAX_SESSIONS is reached,
 * closing Chromium while preserving LocalAuth files and the active marker for quick resume.
 */
async function hibernateIdleSessionIfNeeded(requestingUserId) {
  if (runningCount() < MAX_SESSIONS) return true;

  const now = Date.now();
  const candidates = [...sessions.values()]
    .filter((s) => {
      if (s.userId === requestingUserId) return false;
      if (!s.client || s.closed || s.closingPromise) return false;
      if (s.sendInFlight || s.pairingInFlight) return false;
      if (s.status === 'qr_ready' || s.status === 'pairing_code_ready') return false;
      if (s.status === 'connecting' && now - (s.launchStartedAt || now) < 90000) return false;
      return true;
    })
    .sort((a, b) => {
      const ta = new Date(a.lastActiveAt || a.connectedAt || 0).getTime();
      const tb = new Date(b.lastActiveAt || b.connectedAt || 0).getTime();
      return ta - tb;
    });

  for (const victim of candidates) {
    if (runningCount() < MAX_SESSIONS) return true;
    await withLock(victim.userId, async () => {
      if (sessions.get(victim.userId) !== victim || victim.closed || victim.sendInFlight) return;
      log(victim.userId, 'hibernating_idle_session_for_capacity');
      writeUserMeta(victim.userId, {
        accountName: victim.accountName,
        accountPhone: victim.accountPhone,
        connectedAt: victim.connectedAt,
        lastActiveAt: victim.lastActiveAt,
        hibernated: true,
      });
      await close(victim);
      sessions.delete(victim.userId);
    });
  }

  return runningCount() < MAX_SESSIONS;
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

function buildAdminDiagnosticsSnapshot() {
  const cg = readCgroupMemory();
  const capacity = assessCapacity(cg);
  const chrome = readChromiumProcessSummary();
  const persistedUsers = fs.existsSync(SESSION_DIR)
    ? fs.readdirSync(SESSION_DIR).filter((name) => name.startsWith('session-')).length
    : 0;
  const activeMarkers = fs.existsSync(SESSION_DIR)
    ? fs.readdirSync(SESSION_DIR).filter((name) => name.startsWith('active-')).length
    : 0;

  return {
    timestamp: new Date().toISOString(),
    versions: {
      node: process.version,
      wwebjs: readPackageVersion('whatsapp-web.js'),
      puppeteer: readPackageVersion('puppeteer'),
    },
    timeouts: {
      authTimeoutMs: AUTH_TIMEOUT_MS,
      protocolTimeoutMs: PUPPETEER_PROTOCOL_TIMEOUT_MS,
      sendMessageTimeoutMs: SEND_MESSAGE_TIMEOUT_MS,
    },
    capacity,
    node: getNodeDiag(),
    cgroup: cg,
    chromium: chrome,
    filesystems: {
      devShm: readFsStats('/dev/shm'),
      tmp: readFsStats('/tmp'),
      sessionDir: readFsStats(SESSION_DIR),
    },
    storage: {
      persistedProfileCount: persistedUsers,
      activeMarkerCount: activeMarkers,
    },
    sessionsSummary: [...sessions.values()].map((s) => ({
      accountTag: hashUserTag(s.userId),
      status: s.restarting ? 'connecting' : s.status,
      restarting: Boolean(s.restarting),
      stable: Boolean(s.stable),
      attempts: s.attempts,
      waState: s.waState,
      timings: s.timings,
      failedRequestsCount: s.failedRequests?.length || 0,
      httpErrorsCount: s.httpErrorResponses?.length || 0,
      lastDiagSummary: s.lastDiagSummary || null,
      lastCrashReason: s.lastCrashReason,
    })),
  };
}

app.get('/internal/admin/whatsapp/diagnostics', async (req, res) => {
  if (req.get('x-admin-request') !== 'true') {
    return res.status(403).json({ error: 'Administrator diagnostic header required.' });
  }
  const runNetworkProbe = req.query?.probeNetwork !== 'false';
  const runBrowserProbe = req.query?.probeBrowser === 'true';

  const snapshot = buildAdminDiagnosticsSnapshot();
  const [networkDiagnostic, browserDiagnostic] = await Promise.all([
    runNetworkProbe ? probeWhatsAppNetworkConnectivity() : Promise.resolve(null),
    runBrowserProbe ? probeChromiumWhatsAppNavigation() : Promise.resolve(null),
  ]);

  res.json({
    ...snapshot,
    networkDiagnostic,
    browserDiagnostic,
  });
});

app.post('/internal/admin/whatsapp/diagnostics', async (req, res) => {
  if (req.get('x-admin-request') !== 'true') {
    return res.status(403).json({ error: 'Administrator diagnostic header required.' });
  }
  const runNetworkProbe = req.body?.runNetworkProbe !== false;
  const runBrowserProbe = req.body?.runBrowserProbe === true;

  const snapshot = buildAdminDiagnosticsSnapshot();
  const networkDiagnostic = runNetworkProbe ? await probeWhatsAppNetworkConnectivity() : null;
  const browserDiagnostic = runBrowserProbe ? await probeChromiumWhatsAppNavigation() : null;

  res.json({
    ...snapshot,
    networkDiagnostic,
    browserDiagnostic,
  });
});

// The main app derives userId from a verified Firebase Auth UID before calling.
// Enforce strict identity agreement across header, query, and body to prevent cross-user leaks.
app.use('/internal/whatsapp', (req, res, next) => {
  const headerId = typeof req.get('x-user-id') === 'string' ? req.get('x-user-id').trim() : '';
  const bodyId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
  const queryId = typeof req.query?.userId === 'string' ? req.query.userId.trim() : '';

  const provided = [headerId, bodyId, queryId].filter(Boolean);
  if (provided.length === 0) {
    console.warn(`[http 400] ${req.method} ${req.originalUrl}: missing userId`);
    return res.status(400).json({ error: 'Missing userId.' });
  }

  for (const id of provided) {
    if (!USER_ID.test(id)) {
      console.warn(`[http 400] ${req.method} ${req.originalUrl}: invalid userId format`);
      return res.status(400).json({ error: 'Invalid userId.' });
    }
  }

  const canonical = provided[0];
  if (provided.some((id) => id !== canonical)) {
    console.warn(`[http 403] ${req.method} ${req.originalUrl}: mismatched userId across header/query/body`);
    return res.status(403).json({ error: 'User identity mismatch.' });
  }

  req.userId = canonical;
  next();
});

app.get('/internal/whatsapp/status', (req, res) => {
  res.json(view(sessions.get(req.userId), req.userId));
});

app.get('/internal/whatsapp/diagnostics', (req, res) => {
  const session = sessions.get(req.userId);
  const cg = readCgroupMemory();
  res.json({
    versions: {
      node: process.version,
      wwebjs: readPackageVersion('whatsapp-web.js'),
      puppeteer: readPackageVersion('puppeteer'),
    },
    capacity: assessCapacity(cg),
    node: getNodeDiag(),
    cgroup: cg,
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
          timings: session.timings,
          failedRequests: session.failedRequests,
          httpErrorResponses: session.httpErrorResponses,
          lastDiagSummary: session.lastDiagSummary,
          lastCrashReason: session.lastCrashReason,
          stderrTail: session.stderrTail,
        }
      : null,
  });
});

const pairingRateState = new Map();

function checkPairingRateLimit(userId) {
  const now = Date.now();
  const entry = pairingRateState.get(userId) || { timestamps: [], lastAt: 0 };
  const recent = entry.timestamps.filter((ts) => now - ts < PAIRING_RATE_WINDOW_MS);
  if (entry.lastAt > 0 && now - entry.lastAt < PAIRING_COOLDOWN_MS) {
    const waitSec = Math.ceil((PAIRING_COOLDOWN_MS - (now - entry.lastAt)) / 1000);
    return { allowed: false, waitSec, reason: `Please wait ${waitSec}s before requesting another pairing code.` };
  }
  if (recent.length >= PAIRING_RATE_MAX) {
    const oldest = recent[0];
    const waitSec = Math.max(1, Math.ceil((PAIRING_RATE_WINDOW_MS - (now - oldest)) / 1000));
    return {
      allowed: false,
      waitSec,
      reason: `Pairing code rate limit reached (${PAIRING_RATE_MAX} per 10 minutes). Try again in ${waitSec}s.`,
    };
  }
  recent.push(now);
  pairingRateState.set(userId, { timestamps: recent, lastAt: now });
  return { allowed: true };
}

/**
 * Waits until the existing singleton Puppeteer browser page is initialized and WhatsApp Web
 * reaches a pairing-ready state (UNPAIRED or UNPAIRED_IDLE) without waiting exclusively for a QR event.
 */
async function waitForPageReadyForPairing(session, timeoutMs = AUTH_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !shuttingDown) {
    if (session.closed || session.status === 'error') {
      const detail = session.error || 'WhatsApp Web browser initialization failed before pairing could start.';
      const isSocketTimeout = /timeout|socket|waiting failed/i.test(detail);
      return {
        ok: false,
        status: isSocketTimeout ? 504 : 503,
        error: isSocketTimeout
          ? `${detail} Note: Phone number pairing uses the same Puppeteer browser and socket startup as QR mode and does not fix browser startup timeouts.`
          : detail,
      };
    }
    if (session.status === 'connected') {
      return { ok: false, status: 409, error: 'WhatsApp is already connected.' };
    }

    const client = session.client;
    const page = client?.pupPage;
    if (page && !page.isClosed?.()) {
      const pageState = await Promise.race([
        page
          .evaluate(() => {
            let waSocketState = null;
            let hasAltLinkingApi = false;
            try {
              waSocketState = window.require?.('WAWebSocketModel')?.Socket?.state || null;
            } catch {
              waSocketState = null;
            }
            try {
              hasAltLinkingApi = typeof window.require?.('WAWebAltDeviceLinkingApi')?.startAltLinkingFlow === 'function';
            } catch {
              hasAltLinkingApi = false;
            }
            return {
              hasDebugVersion: Boolean(window.Debug?.VERSION),
              waSocketState: typeof waSocketState === 'string' ? waSocketState : null,
              hasAltLinkingApi,
            };
          })
          .catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 2000).unref()),
      ]);

      if (pageState?.waSocketState === 'CONNECTED' || pageState?.waSocketState === 'SYNCING') {
        return { ok: false, status: 409, error: 'WhatsApp session is already authenticated and syncing.' };
      }

      if (
        pageState?.hasDebugVersion &&
        pageState?.hasAltLinkingApi &&
        (pageState.waSocketState === 'UNPAIRED' || pageState.waSocketState === 'UNPAIRED_IDLE')
      ) {
        // Give Client.js inject() a brief moment to finish attaching listeners so we never race inject().
        if (session.initialized) {
          await Promise.race([
            session.initialized.catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 4000).unref()),
          ]);
        }
        return { ok: true, pageState };
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  return {
    ok: false,
    status: 504,
    error: `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for Puppeteer browser page and WhatsApp Web socket to be ready for pairing. Pairing-code authentication relies on the same browser startup as QR mode and does not fix Puppeteer browser socket timeouts.`,
  };
}

app.post('/internal/whatsapp/connect', async (req, res) => {
  const session = await withLock(req.userId, async () => {
    const existing = sessions.get(req.userId);
    if (existing?.client && !existing.closed) {
      if (existing.authMode === 'pairing_code' && existing.status !== 'connected') {
        existing.authMode = 'qr';
        existing.pairingCode = null;
        existing.pairingCodeExpiresAt = null;
        existing.pairingPhoneMasked = null;
        if (existing.client.pupPage && !existing.client.pupPage.isClosed?.()) {
          await existing.client.cancelPairingCode?.().catch(() => {});
        }
      }
      return existing;
    }
    if (existing) await close(existing);

    const hasCapacity = await hibernateIdleSessionIfNeeded(req.userId);
    if (!hasCapacity) return null;

    return start(req.userId, 0, { authMode: 'qr' });
  });
  if (!session) {
    return res.status(429).json({
      error: `All ${MAX_SESSIONS} active WhatsApp worker slots are currently busy sending or scanning QR codes. Please try again in a minute.`,
    });
  }
  res.json(view(session, req.userId));
});

app.post('/internal/whatsapp/pairing-code', async (req, res) => {
  const normalizedPhone = normalizePairingPhone(req.body?.phoneNumber);
  if (!normalizedPhone) {
    return res.status(400).json({
      error: 'Enter a valid primary WhatsApp number including country code (7–15 digits).',
    });
  }

  const rateCheck = checkPairingRateLimit(req.userId);
  if (!rateCheck.allowed) {
    return res.status(429).json({ error: rateCheck.reason });
  }

  const prep = await withLock(req.userId, async () => {
    const existing = sessions.get(req.userId);
    if (existing?.pairingInFlight) {
      return { conflict: 'A pairing code request is already in progress. Please wait.' };
    }
    if (existing?.status === 'connected' && existing.client && !existing.closed) {
      return { conflict: 'WhatsApp is already connected. Disconnect or log out first to re-pair.' };
    }

    let session = existing;
    if (session?.client && !session.closed) {
      // Reuse the existing singleton WhatsApp client — never launch a duplicate browser.
      session.authMode = 'pairing_code';
      session.qrCodeDataUrl = null;
      session.qrExpiresAt = null;
      session.pairingCode = null;
      session.pairingCodeExpiresAt = null;
      session.error = null;
    } else {
      if (session) await close(session);
      const hasCapacity = await hibernateIdleSessionIfNeeded(req.userId);
      if (!hasCapacity) {
        return {
          capacityError: `All ${MAX_SESSIONS} active WhatsApp worker slots are currently busy. Please try again in a minute.`,
        };
      }
      session = start(req.userId, 0, { authMode: 'pairing_code' });
    }

    session.pairingInFlight = true;
    session.pairingPhoneMasked = maskPhoneForLog(normalizedPhone);
    return { session };
  });

  if (prep.conflict) {
    return res.status(409).json({ error: prep.conflict });
  }
  if (prep.capacityError) {
    return res.status(429).json({ error: prep.capacityError });
  }

  const { session } = prep;
  const startedAt = Date.now();
  try {
    log(req.userId, `pairing_code_requested phone=${session.pairingPhoneMasked}`);
    const ready = await waitForPageReadyForPairing(session, AUTH_TIMEOUT_MS);
    if (!ready.ok) {
      return res.status(ready.status || 503).json({
        ...view(session, req.userId),
        error: ready.error,
      });
    }

    if (session.closed || !session.client) {
      return res.status(409).json({
        error: 'WhatsApp session closed before pairing code could be requested. Please retry.',
      });
    }

    const rawCode = await withTimeout(
      session.client.requestPairingCode(normalizedPhone, true, PAIRING_CODE_INTERVAL_MS),
      PAIRING_CALL_TIMEOUT_MS,
      'WhatsApp pairing code request'
    );
    const cleanCode = String(rawCode || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');

    if (!/^[A-Z0-9]{8}$/.test(cleanCode)) {
      log(req.userId, `pairing_code_invalid_response elapsedMs=${Date.now() - startedAt}`);
      return res.status(502).json({
        ...view(session, req.userId),
        error: 'WhatsApp Web returned an unexpected pairing code format. Please retry.',
      });
    }

    Object.assign(session, {
      status: 'pairing_code_ready',
      authMode: 'pairing_code',
      qrCodeDataUrl: null,
      qrExpiresAt: null,
      pairingCode: cleanCode,
      pairingCodeExpiresAt: new Date(Date.now() + PAIRING_CODE_INTERVAL_MS).toISOString(),
      message:
        'Enter this pairing code in WhatsApp Mobile → Linked Devices → Link a device → Link with phone number instead.',
      error: null,
    });
    if (session.timings.firstPairingCodeMs === null) {
      session.timings.firstPairingCodeMs = Date.now() - session.launchStartedAt;
    }
    // Never log the pairing code value itself.
    log(req.userId, `pairing_code_issued elapsedMs=${Date.now() - startedAt} phone=${session.pairingPhoneMasked}`);
    return res.json(view(session, req.userId));
  } catch (err) {
    const msg = sanitizeDiagText(err?.message || err || 'Failed to request pairing code.');
    const isTimeout = err?.code === 'ETIMEDOUT' || /timed out/i.test(msg);
    log(req.userId, `pairing_code_failed elapsedMs=${Date.now() - startedAt} timeout=${isTimeout}: ${msg}`);
    return res.status(isTimeout ? 504 : 502).json({
      ...view(session, req.userId),
      error: isTimeout
        ? `Timed out requesting pairing code from WhatsApp Web (${msg}). Please try again.`
        : `Could not generate pairing code: ${msg}`,
    });
  } finally {
    session.pairingInFlight = false;
  }
});

// Safely migrates a legacy Google-sub-keyed LocalAuth directory to the verified Firebase UID.
app.post('/internal/whatsapp/migrate-legacy', async (req, res) => {
  const rawLegacy = Array.isArray(req.body?.legacyUserIds) ? req.body.legacyUserIds : [];
  const legacyIds = rawLegacy
    .filter((id) => typeof id === 'string')
    .map((id) => id.trim())
    .filter((id) => USER_ID.test(id) && id !== req.userId)
    .slice(0, 5);

  if (legacyIds.length === 0) {
    return res.json({ migrated: false });
  }

  const outcome = await withLock(req.userId, async () => {
    if (sessions.has(req.userId) || fs.existsSync(profileDir(req.userId)) || fs.existsSync(markerFile(req.userId))) {
      return { migrated: false, reason: 'target_already_exists' };
    }

    for (const legacyId of legacyIds) {
      if (!fs.existsSync(profileDir(legacyId)) && !fs.existsSync(markerFile(legacyId))) {
        continue;
      }

      const migratedNow = await withLock(legacyId, async () => {
        const legacySession = sessions.get(legacyId);
        const wasRunning = Boolean(legacySession?.client && !legacySession.closed);
        const legacyMeta = readUserMeta(legacyId);
        if (legacySession) {
          await close(legacySession);
          sessions.delete(legacyId);
        }

        if (fs.existsSync(profileDir(legacyId)) && !fs.existsSync(profileDir(req.userId))) {
          fs.renameSync(profileDir(legacyId), profileDir(req.userId));
        }
        if (fs.existsSync(markerFile(legacyId)) && !fs.existsSync(markerFile(req.userId))) {
          fs.renameSync(markerFile(legacyId), markerFile(req.userId));
        }
        if (fs.existsSync(metaFile(legacyId))) {
          fs.rmSync(metaFile(legacyId), { force: true });
        }
        writeUserMeta(req.userId, {
          accountName: legacySession?.accountName || legacyMeta?.accountName || null,
          accountPhone: legacySession?.accountPhone || legacyMeta?.accountPhone || null,
          connectedAt: legacySession?.connectedAt || legacyMeta?.connectedAt || null,
          lastActiveAt: new Date().toISOString(),
          hibernated: false,
          migratedFromLegacy: true,
        });
        log(req.userId, 'migrated_legacy_whatsapp_session');
        if (wasRunning && (await hibernateIdleSessionIfNeeded(req.userId))) {
          start(req.userId);
        }
        return true;
      });

      if (migratedNow) {
        return { migrated: true };
      }
    }

    return { migrated: false };
  });

  res.json(outcome);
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
    writeUserMeta(req.userId, { hibernated: false });
    if (logout) {
      fs.rmSync(profileDir(req.userId), { recursive: true, force: true, maxRetries: 4 });
      fs.rmSync(metaFile(req.userId), { force: true });
      fs.rmSync(userRuntimeDir(req.userId), { recursive: true, force: true });
    }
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
// Worker auto-resume (<=35s) + lookup (10s) + send (45s) = 90s <= Proxy (100s) < Client (110s) < Puppeteer protocolTimeout (120s).
const AUTO_RESUME_WAIT_MS = Math.max(2000, Math.min(45000, Number(process.env.WA_AUTO_RESUME_WAIT_MS) || 35000));
const LOCAL_LOOKUP_TIMEOUT_MS = 3000;
const NUMBER_LOOKUP_TIMEOUT_MS = 10000;
const SEND_MESSAGE_TIMEOUT_MS = 45000;
const MAX_CONSECUTIVE_SEND_TIMEOUTS = 2;

function hasPersistedSession(userId) {
  return Boolean(userId && fs.existsSync(profileDir(userId)) && fs.existsSync(markerFile(userId)));
}

async function ensureSessionReadyForSend(userId) {
  const initial = sessions.get(userId);
  clearStaleRestartFlag(initial);
  if (initial?.status === 'connected' && initial.client && !initial.closed && !initial.restarting) {
    return { ok: true, session: initial, resumed: false };
  }
  if (initial?.status === 'qr_ready' || initial?.status === 'pairing_code_ready') {
    return {
      ok: false,
      code: 409,
      status: 'failed',
      error:
        initial.status === 'pairing_code_ready'
          ? 'Personal WhatsApp session is waiting for pairing code entry. Message was not sent.'
          : 'Personal WhatsApp session requires QR re-linking. Message was not sent.',
    };
  }
  if (!hasPersistedSession(userId)) {
    return {
      ok: false,
      code: 409,
      status: 'failed',
      error: initial?.restarting
        ? 'WhatsApp Web session is restarting. Message was not sent — wait a moment and try again.'
        : 'Personal WhatsApp is not connected. Message was not sent.',
    };
  }

  const startResult = await withLock(userId, async () => {
    let cur = sessions.get(userId);
    clearStaleRestartFlag(cur);
    if (cur?.status === 'connected' && cur.client && !cur.closed && !cur.restarting) {
      return { ready: true, session: cur };
    }
    if (cur?.status === 'qr_ready' || cur?.status === 'pairing_code_ready') {
      return {
        errorCode: 409,
        error:
          cur.status === 'pairing_code_ready'
            ? 'Personal WhatsApp session is waiting for pairing code entry. Message was not sent.'
            : 'Personal WhatsApp session requires QR re-linking. Message was not sent.',
      };
    }
    if (!cur || (cur.closed && !cur.restarting) || cur.status === 'disconnected' || cur.status === 'error') {
      if (cur) await close(cur);
      const hasCapacity = await hibernateIdleSessionIfNeeded(userId);
      if (!hasCapacity) {
        return {
          errorCode: 429,
          error: `All ${MAX_SESSIONS} active WhatsApp worker slots are currently busy sending or scanning QR codes. Message was not sent — try again shortly.`,
        };
      }
      cur = start(userId);
      log(userId, 'auto_resume_started_on_send');
    }
    return { ready: false, session: cur };
  });

  if (startResult.ready) {
    return { ok: true, session: startResult.session, resumed: false };
  }
  if (startResult.error) {
    return { ok: false, code: startResult.errorCode || 409, status: 'failed', error: startResult.error };
  }

  const deadline = Date.now() + AUTO_RESUME_WAIT_MS;
  while (Date.now() < deadline && !shuttingDown) {
    const latest = sessions.get(userId);
    clearStaleRestartFlag(latest);
    if (latest?.status === 'connected' && latest.client && !latest.closed && !latest.restarting) {
      log(userId, 'auto_resume_ready_on_send');
      return { ok: true, session: latest, resumed: true };
    }
    if (latest?.status === 'qr_ready' || latest?.status === 'pairing_code_ready') {
      return {
        ok: false,
        code: 409,
        status: 'failed',
        error:
          latest.status === 'pairing_code_ready'
            ? 'Personal WhatsApp session is waiting for pairing code entry. Message was not sent.'
            : 'Personal WhatsApp session requires QR re-linking. Message was not sent.',
      };
    }
    if (latest && !latest.restarting && (latest.status === 'error' || latest.closed)) {
      return {
        ok: false,
        code: 409,
        status: 'failed',
        error: latest.error || 'Failed to resume saved WhatsApp session. Message was not sent.',
      };
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return {
    ok: false,
    code: 409,
    status: 'failed',
    resuming: true,
    error: 'Resuming saved WhatsApp session in the background. Message was not sent — please retry in 15–30 seconds.',
  };
}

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

  const readiness = await ensureSessionReadyForSend(req.userId);
  if (!readiness.ok || !readiness.session?.client) {
    return reject(readiness.code || 409, readiness.error || 'Personal WhatsApp is not connected. Message was not sent.', {
      status: readiness.status || 'failed',
      ...(readiness.resuming ? { resuming: true } : {}),
    });
  }
  const session = readiness.session;
  const autoResumed = Boolean(readiness.resumed);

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
      const ownPhone = String(session.client.info?.wid?.user || '').replace(/\D/g, '');
      const ownWid = session.client.info?.wid?._serialized || null;

      if (!phone || (ownPhone && phone === ownPhone)) {
        // Self-chat or own number entered as recipient: skip USync lookup completely.
        chatId = ownWid || (phone ? `${phone}@c.us` : null);
      } else if (session.resolvedNumberCache?.has(phone)) {
        chatId = session.resolvedNumberCache.get(phone);
      } else {
        // 1. Check local WhatsApp Web stores first (instant, no USync IQ round-trip).
        if (session.client.pupPage) {
          try {
            const localWid = await withTimeout(
              session.client.pupPage.evaluate((digits) => {
                try {
                  const widFactory = window.require('WAWebWidFactory');
                  const collections = window.require('WAWebCollections');
                  const wid = widFactory.createWid(`${digits}@c.us`);
                  const existingChat = collections?.Chat?.get?.(wid);
                  if (existingChat?.id?._serialized) return existingChat.id._serialized;
                  const existingContact = collections?.Contact?.get?.(wid);
                  if (existingContact?.isWAContact && existingContact?.id?._serialized) {
                    return existingContact.id._serialized;
                  }
                } catch {
                  // Ignore store lookup differences across WhatsApp Web builds
                }
                return null;
              }, phone),
              LOCAL_LOOKUP_TIMEOUT_MS,
              'Local WhatsApp store lookup'
            );
            if (localWid) {
              chatId = localWid;
              session.resolvedNumberCache?.set(phone, chatId);
            }
          } catch {
            // Fall through to network lookup
          }
        }

        // 2. Fallback to WhatsApp Web USync existence check, with direct @c.us fallback if USync hangs.
        if (!chatId) {
          try {
            const rawLookupPromise = session.client.getNumberId(phone);
            rawLookupPromise.catch(() => {});
            const numberId = await withTimeout(
              rawLookupPromise,
              NUMBER_LOOKUP_TIMEOUT_MS,
              'Recipient number lookup'
            );
            chatId = numberId?._serialized || null;
            if (chatId) {
              session.resolvedNumberCache?.set(phone, chatId);
            }
          } catch (lookupErr) {
            if (isBrowserDisconnectedError(lookupErr)) {
              throw lookupErr;
            }
            const isLookupTimeout = lookupErr?.code === 'ETIMEDOUT';
            const bAlive = session.client.pupBrowser?.isConnected?.() !== false;
            const pAlive = session.client.pupPage?.isClosed?.() !== true;
            if (isLookupTimeout && bAlive && pAlive) {
              // WAWebQueryExistsJob.queryWidExists often hangs after reconnects or USync throttling;
              // proceed with canonical <digits>@c.us so WWebJS.getChat/findOrCreateLatestChat can deliver.
              chatId = `${phone}@c.us`;
              log(
                req.userId,
                `recipient_resolve_fallback_direct target=${targetType} elapsedMs=${Date.now() - resolveStartedAt}`
              );
            } else {
              throw lookupErr;
            }
          }
        }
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
        resumed: autoResumed,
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
  const startupCap = assessCapacity(startupCg);
  const startupChrome = readChromiumProcessSummary();
  const shmStats = readFsStats('/dev/shm');
  const tmpStats = readFsStats('/tmp');
  const sessionStats = readFsStats(SESSION_DIR);
  console.log(
    `[diag_startup] node=${getNodeDiag().rssMb}Mb maxSessions=${MAX_SESSIONS} maxConcurrentLaunches=${MAX_CONCURRENT_LAUNCHES} recommendedMaxSessions=${startupCap.recommendedMaxSessions ?? 'n/a'} overcommitted=${startupCap.overcommitted} existingChromeProcs=${startupChrome?.count ?? 'unknown'} cg=${startupCg ? `${startupCg.version}:${startupCg.currentMb}/${startupCg.maxMb}Mb anon=${startupCg.anonMb ?? 'n/a'}Mb file=${startupCg.fileMb ?? 'n/a'}Mb oom=${startupCg.oom ?? 'n/a'} oomKill=${startupCg.oomKill ?? 'n/a'}` : 'n/a'} shm=${shmStats.freeMb ?? 'n/a'}/${shmStats.totalMb ?? 'n/a'}Mb(w=${shmStats.writable}) tmp=${tmpStats.freeMb ?? 'n/a'}/${tmpStats.totalMb ?? 'n/a'}Mb(w=${tmpStats.writable}) sessionDir=${sessionStats.freeMb ?? 'n/a'}/${sessionStats.totalMb ?? 'n/a'}Mb(w=${sessionStats.writable})`
  );
  if (startupCap.overcommitted) {
    console.warn(`[config] WARNING: ${startupCap.recommendationReason}`);
  }
  if (process.env.RAILWAY_ENVIRONMENT && !SESSION_DIR.startsWith('/data')) {
    console.warn(`[config] WARNING: SESSION_DIR (${SESSION_DIR}) is not under /data. Attach a Railway Volume at /data and set SESSION_DIR=/data/sessions for persistence.`);
  }
  // Reconnect the most recently active accounts up to MAX_SESSIONS; hibernate the rest for on-demand resume.
  const linked = fs.readdirSync(SESSION_DIR)
    .filter((name) => name.startsWith('active-'))
    .map((name) => name.slice('active-'.length))
    .filter((id) => USER_ID.test(id))
    .map((id) => {
      const meta = readUserMeta(id);
      let mtime = 0;
      try {
        mtime = fs.statSync(markerFile(id)).mtimeMs;
      } catch {
        mtime = 0;
      }
      const lastTs = meta?.lastActiveAt ? new Date(meta.lastActiveAt).getTime() : 0;
      return { id, score: Number.isFinite(lastTs) && lastTs > 0 ? lastTs : mtime };
    })
    .sort((a, b) => b.score - a.score)
    .map((item) => item.id);

  linked.slice(0, MAX_SESSIONS).forEach((userId) => start(userId));
  linked.slice(MAX_SESSIONS).forEach((userId) => writeUserMeta(userId, { hibernated: true }));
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
