import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import path from 'path';
import { z } from 'zod';
import { classifyEmailWithGemini, isGeminiConfigured, summarizeEmailWithGemini } from './server/gemini';
import { fetchGmailMessagesBatch, fetchGmailProfile, fetchSingleGmailMessage, GmailAuthError } from './server/gmail';
import {
  connectWhatsApp,
  disconnectWhatsApp,
  getWhatsAppConfig,
  getWhatsAppQr,
  getWhatsAppStatus,
  sendWhatsAppMessage,
} from './server/whatsappProxy';
import {
  getPublicVapidConfig,
  isPushConfigured,
  registerUserSubscription,
  sendWebPushToUser,
  syncUserSubscriptions,
  unregisterUserSubscription,
  validatePushSubscriptionInput,
} from './server/pushService';
import { isValidPushEndpointUrl } from './src/utils/pushNotifications';

interface AuthenticatedRequest extends Request {
  accessToken?: string;
  googleUser?: {
    uid: string;
    email: string;
  };
}

const app = express();
const PORT = Number(process.env.PORT || process.env.APP_PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Trust reverse proxy headers in Cloud Run / AI Studio preview environments
app.set('trust proxy', 1);

app.use(express.json({ limit: '512kb' }));

// Minimal safe headers compatible with iframe preview
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' },
});

app.use('/api', apiLimiter);

// Cache verified Google token info briefly in memory to avoid hammering tokeninfo endpoint
const tokenInfoCache = new Map<string, { uid: string; email: string; expiresAt: number }>();

async function verifyGoogleAccessToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token. Please sign in with Google.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token.length < 20) {
    res.status(401).json({ error: 'Invalid access token.' });
    return;
  }

  const cached = tokenInfoCache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    req.accessToken = token;
    req.googleUser = { uid: cached.uid, email: cached.email };
    next();
    return;
  }

  try {
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!infoRes.ok) {
      res.status(401).json({ error: 'Google session expired or invalid. Please sign in again.' });
      return;
    }
    const info = (await infoRes.json()) as { sub?: string; email?: string };
    const uid = info.sub || '';
    const email = info.email || '';
    if (!uid || !email) {
      res.status(401).json({ error: 'Could not verify Google account identity.' });
      return;
    }
    // Bound cache size to avoid memory growth
    if (tokenInfoCache.size > 500) {
      tokenInfoCache.clear();
    }
    tokenInfoCache.set(token, { uid, email, expiresAt: Date.now() + 2 * 60 * 1000 });
    req.accessToken = token;
    req.googleUser = { uid, email };
    next();
  } catch {
    res.status(502).json({ error: 'Failed to verify Google authorization token.' });
  }
}

// Derive WhatsApp session key strictly from the verified Google account ID
function resolveWhatsAppUserId(req: AuthenticatedRequest): string {
  const raw = (req.googleUser?.uid || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return raw;
}

// --- Public Health Endpoint ---
app.get('/api/health', (_req: Request, res: Response) => {
  const wa = getWhatsAppConfig();
  res.json({
    ok: true,
    aiConfigured: isGeminiConfigured(),
    whatsappMode: wa.mode,
    whatsappConfigured: wa.configured,
    pushConfigured: isPushConfigured(),
    timestamp: new Date().toISOString(),
  });
});

// Deploy healthcheck: passes only when the web app and, if configured, the WhatsApp worker answer.
app.get('/health', async (_req: Request, res: Response) => {
  const { baseUrl } = getWhatsAppConfig();
  const ok = !baseUrl || (await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false));
  res.status(ok ? 200 : 503).json({ ok });
});

// --- Gmail APIs (require verified Google OAuth Bearer token) ---
app.get('/api/gmail/status', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const profile = await fetchGmailProfile(req.accessToken!);
    res.json({
      connected: true,
      emailAddress: profile.emailAddress,
      messagesTotal: profile.messagesTotal,
      threadsTotal: profile.threadsTotal,
      historyId: profile.historyId,
    });
  } catch (err) {
    if (err instanceof GmailAuthError) {
      res.status(err.status).json({ connected: false, error: err.message });
      return;
    }
    res.status(502).json({
      connected: false,
      error: err instanceof Error ? err.message : 'Unable to fetch Gmail profile.',
    });
  }
});

const syncSchema = z.object({
  historyId: z.string().max(128).optional(),
  maxResults: z.number().int().min(1).max(50).optional(),
  knownMessageIds: z.array(z.string().max(128)).max(200).optional(),
  forceFullSync: z.boolean().optional(),
});

app.post('/api/gmail/sync', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const parsedBody = syncSchema.safeParse(req.body || {});
  if (!parsedBody.success) {
    res.status(400).json({ error: 'Invalid sync request parameters.' });
    return;
  }

  try {
    const result = await fetchGmailMessagesBatch(req.accessToken!, parsedBody.data);
    res.json({
      emailAddress: result.profile.emailAddress,
      messagesTotal: result.profile.messagesTotal,
      historyId: result.historyId,
      syncMode: result.syncMode,
      candidateCount: result.candidateCount,
      fetchedCount: result.messages.length,
      skippedCount: result.skippedCount,
      failedCount: result.failedCount,
      apiErrors: result.apiErrors,
      syncedAt: new Date().toISOString(),
      messages: result.messages,
    });
  } catch (err) {
    if (err instanceof GmailAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to synchronize Gmail inbox.',
    });
  }
});

app.get('/api/gmail/emails', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const maxResults = Math.max(1, Math.min(50, Number(req.query.maxResults) || 20));
  try {
    const result = await fetchGmailMessagesBatch(req.accessToken!, { maxResults });
    res.json({
      emailAddress: result.profile.emailAddress,
      historyId: result.historyId,
      messages: result.messages,
    });
  } catch (err) {
    if (err instanceof GmailAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to read Gmail emails.' });
  }
});

app.get('/api/gmail/emails/:id', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const messageId = String(req.params.id || '');
    const message = await fetchSingleGmailMessage(req.accessToken!, messageId);
    res.json({ message });
  } catch (err) {
    if (err instanceof GmailAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to read Gmail message.' });
  }
});

// --- AI APIs (server-side Gemini via Interactions API) ---
const classifySchema = z.object({
  sender: z.string().max(200),
  senderEmail: z.string().max(254),
  subject: z.string().max(500),
  bodyText: z.string().max(20000),
  receivedAt: z.string().max(64),
  attachmentsMeta: z
    .array(
      z.object({
        filename: z.string().max(160),
        mimeType: z.string().max(100),
        size: z.number().min(0),
        risky: z.boolean(),
        riskReason: z.string().max(200).optional(),
      })
    )
    .max(20)
    .default([]),
  metadataSpamSignals: z.array(z.string().max(250)).max(15).default([]),
  metadataSpamScore: z.number().min(0).max(100).default(0),
  summaryLength: z.enum(['short', 'medium', 'detailed']).default('short'),
  spamDetectionEnabled: z.boolean().default(true),
  correctionHints: z.array(z.string().max(250)).max(30).optional(),
});

app.post('/api/ai/classify', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = classifySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid email payload for AI classification.' });
    return;
  }
  try {
    const result = await classifyEmailWithGemini(parsed.data);
    res.json({ result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini classification failed.';
    const status = message.includes('not configured') ? 503 : 502;
    res.status(status).json({ error: message });
  }
});

const summarizeSchema = z.object({
  sender: z.string().max(200),
  subject: z.string().max(500),
  bodyText: z.string().max(20000),
  length: z.enum(['short', 'medium', 'detailed']).default('short'),
});

app.post('/api/ai/summarize', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = summarizeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payload for AI summarization.' });
    return;
  }
  try {
    const summary = await summarizeEmailWithGemini(parsed.data);
    res.json({ summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini summarization failed.';
    const status = message.includes('not configured') ? 503 : 502;
    res.status(status).json({ error: message });
  }
});

// --- Personal WhatsApp Web APIs (proxied to persistent whatsapp-service/) ---
app.post('/api/whatsapp/connect', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Unable to determine authenticated Google user ID.' });
    return;
  }
  const state = await connectWhatsApp(userId);
  res.json(state);
});

app.get('/api/whatsapp/status', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Unable to determine authenticated Google user ID.' });
    return;
  }
  const state = await getWhatsAppStatus(userId);
  res.json(state);
});

app.get('/api/whatsapp/qr', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Unable to determine authenticated Google user ID.' });
    return;
  }
  const qr = await getWhatsAppQr(userId);
  res.json(qr);
});

app.post('/api/whatsapp/disconnect', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Unable to determine authenticated Google user ID.' });
    return;
  }
  const logout = Boolean((req.body as { logout?: boolean } | undefined)?.logout);
  const state = await disconnectWhatsApp(userId, logout);
  res.json(state);
});

const sendMessageSchema = z.object({
  recipientPhone: z.string().max(40).optional(),
  message: z.string().min(1).max(4000),
});

app.post('/api/whatsapp/send', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid WhatsApp message payload.' });
    return;
  }
  const result = await sendWhatsAppMessage(resolveWhatsAppUserId(req), parsed.data);
  const statusCode = result.confirmed ? 200 : result.status === 'unknown' ? 202 : 503;
  res.status(statusCode).json(result);
});

app.post('/api/whatsapp/test-message', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const recipientPhone =
    typeof (req.body as { recipientPhone?: unknown })?.recipientPhone === 'string'
      ? String((req.body as { recipientPhone?: string }).recipientPhone).slice(0, 40)
      : '';
  const result = await sendWhatsAppMessage(resolveWhatsAppUserId(req), {
    recipientPhone,
    message:
      'inBox2Whatsapp – Test Connection Alert\n\nYour personal WhatsApp Web session is connected and ready to receive important email notifications.\n\nTime: ' +
      new Date().toLocaleString('en-US'),
  });
  const statusCode = result.confirmed ? 200 : result.status === 'unknown' ? 202 : 503;
  res.status(statusCode).json(result);
});

// --- Web Push (VAPID) APIs (require verified Google OAuth Bearer token) ---
const pushSubSchema = z.object({
  endpoint: z.string().min(12).max(2048),
  keys: z.object({
    p256dh: z.string().min(20).max(256),
    auth: z.string().min(10).max(128),
  }),
  platform: z.string().max(64).optional(),
});

app.get('/api/push/public-key', verifyGoogleAccessToken, (_req: AuthenticatedRequest, res: Response) => {
  res.json(getPublicVapidConfig());
});

app.post('/api/push/subscribe', verifyGoogleAccessToken, (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Unable to determine authenticated Google user ID.' });
    return;
  }
  const parsed = pushSubSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid push subscription payload.' });
    return;
  }
  const validated = validatePushSubscriptionInput(parsed.data);
  if (!validated) {
    res.status(400).json({ error: 'Push subscription endpoint must be a valid HTTPS URL.' });
    return;
  }
  registerUserSubscription(userId, validated);
  res.json({ ok: true, registered: true });
});

app.post('/api/push/sync-subscriptions', verifyGoogleAccessToken, (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Unable to determine authenticated Google user ID.' });
    return;
  }
  const rawList = Array.isArray((req.body as { subscriptions?: unknown })?.subscriptions)
    ? ((req.body as { subscriptions: unknown[] }).subscriptions).slice(0, 10)
    : [];
  const valid = rawList
    .map((item) => validatePushSubscriptionInput(item))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  syncUserSubscriptions(userId, valid);
  res.json({ ok: true, syncedCount: valid.length });
});

app.post('/api/push/unsubscribe', verifyGoogleAccessToken, (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  const endpoint = typeof (req.body as { endpoint?: unknown })?.endpoint === 'string'
    ? String((req.body as { endpoint: string }).endpoint)
    : '';
  if (!userId || !isValidPushEndpointUrl(endpoint)) {
    res.status(400).json({ error: 'Invalid subscription endpoint.' });
    return;
  }
  const removed = unregisterUserSubscription(userId, endpoint);
  res.json({ ok: true, removed });
});

const pushDispatchSchema = z.object({
  emailId: z.string().min(1).max(128),
  gmailMessageId: z.string().min(1).max(128),
  sender: z.string().max(200),
  subject: z.string().max(500),
  preview: z.string().max(400).default(''),
  priority: z.enum(['CRITICAL', 'IMPORTANT', 'NORMAL']),
  receivedAt: z.string().max(64).default(''),
  subscriptions: z.array(pushSubSchema).max(10).optional(),
});

app.post('/api/push/dispatch', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Unable to determine authenticated Google user ID.' });
    return;
  }
  const parsed = pushDispatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid push notification payload.' });
    return;
  }
  const d = parsed.data;
  const receivedAt = d.receivedAt || new Date().toISOString();
  const timeLabel = Number.isNaN(new Date(receivedAt).getTime())
    ? 'Just now'
    : new Date(receivedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const prefix = d.priority === 'CRITICAL' ? 'CRITICAL' : d.priority === 'IMPORTANT' ? 'Important' : 'New Email';
  const validSubs = (d.subscriptions || [])
    .map((s) => validatePushSubscriptionInput(s))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  const result = await sendWebPushToUser(
    userId,
    {
      title: `${prefix}: ${d.subject}`.slice(0, 140),
      body: [`From: ${d.sender}`, d.preview, timeLabel].filter(Boolean).join('\n').slice(0, 280),
      priority: d.priority,
      sender: d.sender,
      subject: d.subject,
      preview: d.preview,
      receivedAt,
      emailId: d.emailId,
      gmailMessageId: d.gmailMessageId,
      tag: `inbox2wa-${d.gmailMessageId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)}`,
      url: `/?openEmail=${encodeURIComponent(d.emailId)}`,
    },
    { dedupKey: d.gmailMessageId, subscriptions: validSubs }
  );
  res.status(result.ok || result.status === 'skipped' ? 200 : result.status === 'unconfigured' ? 503 : 200).json(result);
});

app.post('/api/push/test', verifyGoogleAccessToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = resolveWhatsAppUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Unable to determine authenticated Google user ID.' });
    return;
  }
  const rawSubs = Array.isArray((req.body as { subscriptions?: unknown })?.subscriptions)
    ? ((req.body as { subscriptions: unknown[] }).subscriptions).slice(0, 10)
    : [];
  const validSubs = rawSubs
    .map((s) => validatePushSubscriptionInput(s))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  const now = new Date().toISOString();
  const result = await sendWebPushToUser(
    userId,
    {
      title: 'inBox2Whatsapp Test Alert',
      body: `From: inBox2Whatsapp\nPush notifications are active on this device.\n${new Date(now).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`,
      priority: 'IMPORTANT',
      sender: 'inBox2Whatsapp',
      subject: 'Test Push Notification',
      preview: 'Push notifications are active on this device.',
      receivedAt: now,
      emailId: '',
      gmailMessageId: `test-${Date.now()}`,
      tag: 'inbox2wa-test-alert',
      url: '/',
    },
    { subscriptions: validSubs, isTest: true }
  );
  res.status(result.status === 'unconfigured' ? 503 : 200).json(result);
});

// Unknown API routes return clean JSON 404
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

async function startServer() {
  if (!isProduction) {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    // Imported here so production never loads Vite.
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Prevent WebSocket reconnect errors in AI Studio iframe preview
        hmr: disableHmr ? false : undefined,
        watch: disableHmr ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`inBox2Whatsapp server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
