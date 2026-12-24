/**
 * Standalone Personal WhatsApp Web Worker for inBox2Whatsapp
 *
 * Uses whatsapp-web.js + LocalAuth persistent storage + real QR code generation.
 * NOTE: whatsapp-web.js is an unofficial third-party library and is not endorsed
 * by WhatsApp. Using automated messaging with personal accounts carries a risk
 * of account restriction. Do not use this service to bypass anti-abuse controls.
 */
require('dotenv/config');
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const { Client, LocalAuth } = require('whatsapp-web.js');

const app = express();
app.use(express.json({ limit: '128kb' }));

const PORT = Number(process.env.PORT || 4000);
const SHARED_SECRET = (process.env.WHATSAPP_SERVICE_SECRET || '').trim();
const DATA_DIR = path.resolve(process.env.WHATSAPP_SESSION_DIR || path.join(__dirname, '.wwebjs_auth'));
const QR_TTL_MS = 60 * 1000;

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireWorkerAuth(req, res, next) {
  if (!SHARED_SECRET) {
    return res.status(503).json({ error: 'WHATSAPP_SERVICE_SECRET must be configured on the worker.' });
  }
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized worker call.' });
  }
  const token = header.slice('Bearer '.length).trim();
  if (!timingSafeEquals(token, SHARED_SECRET)) {
    return res.status(403).json({ error: 'Invalid worker secret.' });
  }
  next();
}

app.use('/internal', requireWorkerAuth);

function sanitizeUserId(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
}

/** @type {Map<string, any>} */
const sessions = new Map();

function buildStateResponse(session) {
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
  const qrExpired = session.qrExpiresAt && Date.now() > new Date(session.qrExpiresAt).getTime();
  return {
    status: session.status,
    qrCodeDataUrl: session.status === 'qr_ready' && !qrExpired ? session.qrCodeDataUrl : null,
    qrExpiresAt: session.status === 'qr_ready' && !qrExpired ? session.qrExpiresAt : null,
    accountName: session.accountName,
    accountPhone: session.accountPhone,
    connectedAt: session.connectedAt,
    lastActiveAt: session.lastActiveAt,
    message: qrExpired && session.status === 'qr_ready' ? 'QR code expired. Click Reconnect to generate a fresh QR code.' : session.message,
    error: session.error,
  };
}

function initSession(userId) {
  const existing = sessions.get(userId);
  if (existing && (existing.status === 'connected' || existing.status === 'connecting' || existing.status === 'qr_ready')) {
    return existing;
  }

  const state = {
    userId,
    client: null,
    status: 'connecting',
    qrCodeDataUrl: null,
    qrExpiresAt: null,
    accountName: null,
    accountPhone: null,
    connectedAt: null,
    lastActiveAt: null,
    message: 'Initializing WhatsApp Web browser session...',
    error: null,
  };

  const client = new Client({
    authStrategy: new LocalAuth({
      clientId: userId,
      dataPath: DATA_DIR,
    }),
    puppeteer: {
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    },
  });

  state.client = client;
  sessions.set(userId, state);

  client.on('qr', async (qrString) => {
    try {
      const dataUrl = await QRCode.toDataURL(qrString, { width: 280, margin: 2 });
      state.status = 'qr_ready';
      state.qrCodeDataUrl = dataUrl;
      state.qrExpiresAt = new Date(Date.now() + QR_TTL_MS).toISOString();
      state.message = 'Scan this QR code with WhatsApp → Linked Devices → Link a Device.';
      state.error = null;
    } catch (err) {
      state.status = 'error';
      state.error = `QR encoding failed: ${err.message}`;
    }
  });

  client.on('authenticated', () => {
    state.status = 'connecting';
    state.qrCodeDataUrl = null;
    state.qrExpiresAt = null;
    state.message = 'Authenticated! Syncing WhatsApp Web session...';
    state.error = null;
  });

  client.on('auth_failure', (msg) => {
    state.status = 'error';
    state.qrCodeDataUrl = null;
    state.message = 'Authentication failed. Please reconnect and scan a new QR code.';
    state.error = String(msg || 'auth_failure');
  });

  client.on('ready', () => {
    const info = client.info || {};
    state.status = 'connected';
    state.qrCodeDataUrl = null;
    state.qrExpiresAt = null;
    state.accountName = info.pushname || 'Personal WhatsApp';
    state.accountPhone = info.wid?.user ? `+${info.wid.user}` : null;
    state.connectedAt = new Date().toISOString();
    state.lastActiveAt = new Date().toISOString();
    state.message = 'Personal WhatsApp connected and ready.';
    state.error = null;
  });

  client.on('disconnected', (reason) => {
    state.status = 'disconnected';
    state.qrCodeDataUrl = null;
    state.qrExpiresAt = null;
    state.message = `Disconnected (${String(reason || 'closed')}).`;
  });

  client.initialize().catch((err) => {
    state.status = 'error';
    state.error = err.message || 'Failed to launch WhatsApp Web Chromium session.';
    state.message = 'Could not start WhatsApp Web session.';
  });

  return state;
}

app.get('/health', (_req, res) => {
  res.json({ ok: true, activeSessions: sessions.size });
});

app.post('/internal/whatsapp/connect', (req, res) => {
  const userId = sanitizeUserId(req.body?.userId || req.headers['x-user-id']);
  if (!userId) return res.status(400).json({ error: 'Missing userId.' });
  const session = initSession(userId);
  res.json(buildStateResponse(session));
});

app.get('/internal/whatsapp/status', (req, res) => {
  const userId = sanitizeUserId(req.query.userId || req.headers['x-user-id']);
  if (!userId) return res.status(400).json({ error: 'Missing userId.' });
  res.json(buildStateResponse(sessions.get(userId)));
});

app.post('/internal/whatsapp/disconnect', async (req, res) => {
  const userId = sanitizeUserId(req.body?.userId || req.headers['x-user-id']);
  const logout = Boolean(req.body?.logout);
  if (!userId) return res.status(400).json({ error: 'Missing userId.' });

  const session = sessions.get(userId);
  if (session && session.client) {
    try {
      if (logout) {
        await session.client.logout();
      }
      await session.client.destroy();
    } catch {
      // ignore teardown errors
    }
  }
  sessions.delete(userId);
  res.json({
    status: 'disconnected',
    message: logout ? 'Logged out and disconnected WhatsApp session.' : 'WhatsApp session disconnected.',
  });
});

app.post('/internal/whatsapp/send', async (req, res) => {
  const userId = sanitizeUserId(req.body?.userId || req.headers['x-user-id']);
  const message = String(req.body?.message || '').trim();
  const recipientPhone = String(req.body?.recipientPhone || '').replace(/[^\d]/g, '');

  if (!userId || !message) {
    return res.status(400).json({ error: 'Missing userId or message.' });
  }

  const session = sessions.get(userId);
  if (!session || session.status !== 'connected' || !session.client) {
    return res.status(409).json({ confirmed: false, error: 'Personal WhatsApp is not connected.' });
  }

  try {
    const selfWid = session.client.info?.wid?._serialized;
    const chatId = recipientPhone ? `${recipientPhone}@c.us` : selfWid;
    if (!chatId) {
      return res.status(400).json({ confirmed: false, error: 'No recipient phone number available.' });
    }

    const isRegistered = await session.client.isRegisteredUser(chatId);
    if (!isRegistered) {
      return res.status(400).json({ confirmed: false, error: 'Number is not registered on WhatsApp.' });
    }

    const sent = await session.client.sendMessage(chatId, message);
    session.lastActiveAt = new Date().toISOString();
    res.json({
      confirmed: true,
      messageId: sent?.id?._serialized || '',
      recipient: chatId.replace('@c.us', ''),
      sentAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(502).json({
      confirmed: false,
      error: err.message || 'Failed to send WhatsApp message.',
    });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`inBox2Whatsapp WhatsApp Web worker listening on port ${PORT}`);
});
