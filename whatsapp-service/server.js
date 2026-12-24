'use strict';

// Personal WhatsApp Web worker for inBox2Whatsapp (whatsapp-web.js + LocalAuth).
// Serves the /internal/whatsapp/* API that server/whatsappProxy.ts calls,
// with one WhatsApp session per app user.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const { Client, LocalAuth } = require('whatsapp-web.js');

const SECRET = (process.env.WHATSAPP_SERVICE_SECRET || '').trim();
if (SECRET.length < 32) {
  console.error('WHATSAPP_SERVICE_SECRET must be set and at least 32 characters long.');
  process.exit(1);
}

const PORT = Number(process.env.PORT || 8080);
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS || 5);
const SESSION_DIR = path.resolve(
  process.env.SESSION_DIR ||
    process.env.WHATSAPP_SESSION_DIR ||
    (process.env.RAILWAY_VOLUME_MOUNT_PATH
      ? path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'sessions')
      : path.join(__dirname, '.sessions')),
);
const QR_TTL_MS = 60 * 1000;
const QR_MAX_RETRIES = 6; // an unscanned browser is closed after a few minutes
const MAX_RECONNECTS = 5;
const MAX_MESSAGE_LENGTH = 4096;
const USER_ID = /^[a-zA-Z0-9_-]{1,128}$/;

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

async function destroyClient(client, initialized) {
  if (!client) return;
  // Destroying before Chromium has launched would leave an orphaned browser.
  if (!client.pupBrowser) {
    await Promise.race([initialized, new Promise((r) => setTimeout(r, 8000).unref())]);
    initialized.finally(() => client.destroy().catch(() => {}));
  }
  await client.destroy().catch((err) => console.error(`[whatsapp] destroy failed: ${err.message}`));
}

async function close(session) {
  session.closed = true;
  clearTimeout(session.retryTimer);
  const { client } = session;
  await destroyClient(client, session.initialized);
  session.client = null;
}

/** Releases a session that ended by itself and reconnects it if it was linked. */
function end(session, status, message, error = null) {
  if (session.closed) return;
  update(session, status, message, error);
  withLock(session.userId, async () => {
    if (sessions.get(session.userId) !== session) return;
    await close(session);
    const attempts = session.attempts + 1;
    if (shuttingDown || !fs.existsSync(markerFile(session.userId)) || attempts > MAX_RECONNECTS) return;
    session.retryTimer = setTimeout(() => {
      withLock(session.userId, () => {
        if (!shuttingDown && sessions.get(session.userId) === session && runningCount() < MAX_SESSIONS) {
          start(session.userId, attempts);
        }
      });
    }, attempts * 10000);
  });
}

function start(userId, attempts = 0) {
  const session = {
    userId,
    attempts,
    closed: false,
    client: null,
    accountName: null,
    accountPhone: null,
    connectedAt: null,
    lastActiveAt: null,
  };
  sessions.set(userId, session);
  update(session, 'connecting', 'Initializing WhatsApp Web browser session...');

  // Chromium lock files left on the volume by a killed container block startup.
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    fs.rmSync(path.join(profileDir(userId), name), { force: true });
  }

  const client = new Client({
    authStrategy: new LocalAuth({ clientId: userId, dataPath: SESSION_DIR }),
    qrMaxRetries: QR_MAX_RETRIES,
    puppeteer: {
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run'],
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    },
  });
  session.client = client;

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

  client.on('ready', () => {
    if (session.closed) return;
    update(session, 'connected', 'Personal WhatsApp connected and ready.');
    session.attempts = 0;
    session.accountName = client.info?.pushname || 'Personal WhatsApp';
    session.accountPhone = client.info?.wid?.user ? `+${client.info.wid.user}` : null;
    session.connectedAt = session.lastActiveAt = new Date().toISOString();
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
    if (['LOGOUT', 'UNPAIRED', 'Max qrcode retries reached'].includes(reason)) forget(userId);
    end(session, 'disconnected', `Disconnected (${reason || 'closed'}). Click Connect to try again.`);
  });

  const failed = (err) =>
    end(session, 'error', 'Could not run the WhatsApp Web session.', err.message);

  session.initialized = client.initialize().then(
    () => client.pupBrowser?.once('disconnected', () => failed(new Error('Browser process exited'))),
    failed,
  );
  return session;
}

function view(session) {
  if (!session) {
    return {
      status: 'disconnected',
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
  const connected = session.status === 'connected';
  return {
    status: session.status,
    qrCodeDataUrl: session.qrCodeDataUrl,
    qrExpiresAt: session.qrExpiresAt,
    accountName: connected ? session.accountName : null,
    accountPhone: connected ? session.accountPhone : null,
    connectedAt: connected ? session.connectedAt : null,
    lastActiveAt: session.lastActiveAt,
    message: session.message,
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

app.post('/internal/whatsapp/connect', async (req, res) => {
  const session = await withLock(req.userId, async () => {
    const existing = sessions.get(req.userId);
    if (existing?.client && !existing.closed) return existing;
    if (existing) await close(existing);
    return runningCount() < MAX_SESSIONS ? start(req.userId) : null;
  });
  if (!session) {
    return res.status(429).json({ error: 'The WhatsApp service is at capacity. Try again later.' });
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

app.post('/internal/whatsapp/send', async (req, res) => {
  const reject = (code, error) => res.status(code).json({ confirmed: false, error });
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const phone = String(req.body?.recipientPhone || '').replace(/\D/g, '');

  if (!message || message.length > MAX_MESSAGE_LENGTH) return reject(400, 'Message is empty or too long.');
  if (req.body?.recipientPhone && (phone.length < 7 || phone.length > 15)) {
    return reject(400, 'Enter the phone number with its country code.');
  }
  const session = sessions.get(req.userId);
  if (session?.status !== 'connected' || !session.client) {
    return reject(409, 'Personal WhatsApp is not connected.');
  }

  let chatId;
  try {
    // No recipient means "send to myself".
    chatId = phone ? (await session.client.getNumberId(phone))?._serialized : session.client.info?.wid?._serialized;
  } catch (err) {
    log(req.userId, `number lookup failed: ${err.message}`);
    return reject(502, 'Could not look up that number.');
  }
  if (!chatId) return reject(400, 'Number is not registered on WhatsApp.');

  // Past this point a failure may still have sent the message: report "unknown".
  try {
    const sent = await session.client.sendMessage(chatId, message);
    if (!sent?.id) return reject(202, 'WhatsApp did not confirm the message.');
    session.lastActiveAt = new Date().toISOString();
    res.json({
      confirmed: true,
      messageId: sent.id._serialized,
      recipient: chatId.split('@')[0],
      sentAt: session.lastActiveAt,
    });
  } catch (err) {
    log(req.userId, `send failed: ${err.message}`);
    reject(202, 'Sending failed part way; check the chat before retrying.');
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

const server = app.listen(PORT, '0.0.0.0', (err) => {
  if (err) {
    console.error(`[http] failed to listen: ${err.message}`);
    process.exit(1);
  }
  console.log(`[http] listening on 0.0.0.0:${PORT}`);
  console.log(`[config] service=inbox2whatsapp-worker sessionDir=${SESSION_DIR} maxSessions=${MAX_SESSIONS} secretConfigured=true`);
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
