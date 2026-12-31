import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import path from 'path';
import { z } from 'zod';
import {
  describeAdminAccessMismatch,
  isAdminUser,
  parseAdminEmails,
  requireAdmin,
  requireGmailAccessToken,
  VALID_USER_ID_RE,
  verifyFirebaseAuth,
  type AuthenticatedRequest,
} from './server/auth';
import { classifyEmailWithGemini, isGeminiConfigured, summarizeEmailWithGemini } from './server/gemini';
import { fetchGmailMessagesBatch, fetchGmailProfile, fetchSingleGmailMessage, GmailAuthError } from './server/gmail';
import {
  connectWhatsApp,
  disconnectWhatsApp,
  getWhatsAppAdminDiagnostics,
  getWhatsAppConfig,
  getWhatsAppQr,
  getWhatsAppStatus,
  migrateLegacyWhatsAppSession,
  requestWhatsAppPairingCode,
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
import { validatePairingPhone, validateRecipientPhone } from './src/utils/phone';
import { isValidPushEndpointUrl } from './src/utils/pushNotifications';
import {
  deleteCompanyGmailToken,
  exchangeGoogleOAuthCode,
  getCompanyGmailTokenStatus,
  refreshCompanyGmailAccessToken,
  retrieveCompanyGmailToken,
  setCompanyGmailLastError,
  storeCompanyGmailToken,
} from './server/companyTokenVault';
import {
  isCompanyEmailNotifierConfigured,
  sendCompanyEmailAlert,
} from './server/companyEmailNotifier';
import {
  createMetaWhatsAppRouter,
  isMetaWhatsAppEnabled,
  type RawBodyRequest,
} from './server/metaWhatsAppRoutes';
import { PERSISTENCE_MODE } from './server/tempDevStateStore';
import { createApiCorsMiddleware } from './server/cors';
import { createPreviewBackendRelay, resolvePreviewRelayTarget } from './server/previewRelay';
import { requireCompanyAccess } from './server/companyAuth';
import {
  buildEmployeeGoogleOAuthUrl,
  buildSafeEmployeeGmailReturnUrl,
  consumeEmployeeOAuthState,
  createEmployeeOAuthState,
  deleteEmployeeGmailToken,
  exchangeEmployeeGoogleOAuthCode,
  getEmployeeGmailStatus,
  isEmployeeOAuthRedirectConfigured,
  listEmployeeGmailStatusesByUids,
  markEmployeeGmailSynced,
  refreshEmployeeGmailAccessToken,
  resolveEmployeeGmailRedirectUri,
  retrieveEmployeeGmailToken,
  setEmployeeGmailLastError,
  storeEmployeeGmailToken,
} from './server/employeeGmailVault';

const app = express();
const PORT = Number(process.env.PORT || process.env.APP_PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Trust reverse proxy headers in Cloud Run / AI Studio preview / Railway environments
app.set('trust proxy', 1);

app.use(
  express.json({
    limit: '512kb',
    verify: (req: Request, _res: Response, buf: Buffer) => {
      // Preserve exact raw bytes only when optional Meta Cloud API webhooks are explicitly enabled.
      if (isMetaWhatsAppEnabled()) {
        const url = req.originalUrl || req.url || '';
        if (url.startsWith('/api/webhooks/meta-whatsapp')) {
          (req as RawBodyRequest).rawBody = Buffer.from(buf);
        }
      }
    },
  })
);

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

const perUserKey = (req: AuthenticatedRequest) =>
  req.authUser?.uid ? `uid:${req.authUser.uid}` : ipKeyGenerator(req.ip || '127.0.0.1');

const aiUserLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 45,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'AI rate limit reached for your account. Please wait a minute and retry.' },
});

const whatsappUserLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many WhatsApp requests for your account. Please wait a moment.' },
});

const whatsappPairingLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Pairing code rate limit reached (max 5 requests per 10 minutes). Please wait before retrying.' },
});

const inFlightPairingUsers = new Set<string>();

const pushUserLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many push notification requests. Please wait a moment.' },
});

// Strict origin allowlist CORS for /api routes (handles OPTIONS preflight before rate limit/404; never wildcard *)
app.use('/api', createApiCorsMiddleware());

app.use('/api', apiLimiter);

// In non-production AI Studio preview, relay authenticated admin & WhatsApp routes to the deployed Railway backend.
const previewRelayTarget = resolvePreviewRelayTarget();
if (previewRelayTarget) {
  console.log(`[PreviewRelay] Forwarding admin & WhatsApp API requests to ${previewRelayTarget}`);
  app.use(createPreviewBackendRelay({ targetOrigin: previewRelayTarget }));
}

// Track UIDs whose legacy Google sub WhatsApp sessions have already been checked in this server lifecycle
const checkedLegacyMigrations = new Set<string>();

async function maybeMigrateLegacyWhatsApp(req: AuthenticatedRequest): Promise<void> {
  const user = req.authUser;
  if (!user || !user.legacyGoogleSubIds.length || checkedLegacyMigrations.has(user.uid)) {
    return;
  }
  if (checkedLegacyMigrations.size > 1000) {
    checkedLegacyMigrations.clear();
  }
  checkedLegacyMigrations.add(user.uid);
  await migrateLegacyWhatsAppSession(user.uid, user.legacyGoogleSubIds);
}

// --- Public Health Endpoints ---
app.get('/api/health', (_req: Request, res: Response) => {
  const wa = getWhatsAppConfig();
  const metaEnabled = isMetaWhatsAppEnabled();
  res.json({
    ok: true,
    aiConfigured: isGeminiConfigured(),
    whatsappProvider: 'whatsapp_web_js',
    metaWhatsAppEnabled: metaEnabled,
    whatsappMode: wa.mode,
    whatsappConfigured: wa.configured,
    pushConfigured: isPushConfigured(),
    timestamp: new Date().toISOString(),
  });
});

// Meta Cloud API routes stay disabled by default; active delivery uses the existing QR-connected whatsapp-web.js worker.
if (isMetaWhatsAppEnabled()) {
  app.use(
    '/api',
    createMetaWhatsAppRouter({
      verifyAuth: verifyFirebaseAuth,
      rateLimiter: whatsappUserLimiter,
    })
  );
}

// Deploy healthcheck: passes only when the web app and, if configured, the WhatsApp worker answer.
app.get('/health', async (_req: Request, res: Response) => {
  const { baseUrl } = getWhatsAppConfig();
  const ok = !baseUrl || (await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false));
  res.status(ok ? 200 : 503).json({ ok });
});

// --- Gmail APIs (require verified Firebase user + user's Gmail OAuth access token) ---
app.get(
  '/api/gmail/status',
  verifyFirebaseAuth,
  requireGmailAccessToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const profile = await fetchGmailProfile(req.gmailAccessToken!);
      res.json({
        connected: true,
        emailAddress: profile.emailAddress,
        messagesTotal: profile.messagesTotal,
        threadsTotal: profile.threadsTotal,
        historyId: profile.historyId,
      });
    } catch (err) {
      if (err instanceof GmailAuthError) {
        res.status(401).json({
          connected: false,
          code: 'GMAIL_TOKEN_EXPIRED',
          error: err.message,
        });
        return;
      }
      res.status(502).json({
        connected: false,
        error: err instanceof Error ? err.message : 'Unable to fetch Gmail profile.',
      });
    }
  }
);

const syncSchema = z.object({
  historyId: z.string().max(128).optional(),
  maxResults: z.number().int().min(1).max(50).optional(),
  knownMessageIds: z.array(z.string().max(128)).max(200).optional(),
  forceFullSync: z.boolean().optional(),
});

app.post(
  '/api/gmail/sync',
  verifyFirebaseAuth,
  requireGmailAccessToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsedBody = syncSchema.safeParse(req.body || {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid sync request parameters.' });
      return;
    }

    try {
      const result = await fetchGmailMessagesBatch(req.gmailAccessToken!, parsedBody.data);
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
        res.status(401).json({
          code: 'GMAIL_TOKEN_EXPIRED',
          error: err.message,
        });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to synchronize Gmail inbox.',
      });
    }
  }
);

app.get(
  '/api/gmail/emails',
  verifyFirebaseAuth,
  requireGmailAccessToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const maxResults = Math.max(1, Math.min(50, Number(req.query.maxResults) || 20));
    try {
      const result = await fetchGmailMessagesBatch(req.gmailAccessToken!, { maxResults });
      res.json({
        emailAddress: result.profile.emailAddress,
        historyId: result.historyId,
        messages: result.messages,
      });
    } catch (err) {
      if (err instanceof GmailAuthError) {
        res.status(401).json({
          code: 'GMAIL_TOKEN_EXPIRED',
          error: err.message,
        });
        return;
      }
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to read Gmail emails.' });
    }
  }
);

app.get(
  '/api/gmail/emails/:id',
  verifyFirebaseAuth,
  requireGmailAccessToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const messageId = String(req.params.id || '').trim();
    if (!VALID_USER_ID_RE.test(messageId)) {
      res.status(400).json({ error: 'Invalid Gmail message ID.' });
      return;
    }
    try {
      const message = await fetchSingleGmailMessage(req.gmailAccessToken!, messageId);
      res.json({ message });
    } catch (err) {
      if (err instanceof GmailAuthError) {
        res.status(401).json({
          code: 'GMAIL_TOKEN_EXPIRED',
          error: err.message,
        });
        return;
      }
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to read Gmail message.' });
    }
  }
);

// --- AI APIs (server-side Gemini via Interactions API, scoped by authenticated user) ---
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

app.post(
  '/api/ai/classify',
  verifyFirebaseAuth,
  aiUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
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
  }
);

const summarizeSchema = z.object({
  sender: z.string().max(200),
  subject: z.string().max(500),
  bodyText: z.string().max(20000),
  length: z.enum(['short', 'medium', 'detailed']).default('short'),
});

app.post(
  '/api/ai/summarize',
  verifyFirebaseAuth,
  aiUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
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
  }
);

// --- Personal & Organization QR-based WhatsApp Web APIs (strictly scoped by req.authUser.uid) ---
app.post(
  '/api/whatsapp/connect',
  verifyFirebaseAuth,
  whatsappUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    await maybeMigrateLegacyWhatsApp(req);
    const state = await connectWhatsApp(req.authUser!.uid);
    res.json(state);
  }
);

const pairingCodeSchema = z.object({
  phoneNumber: z.string().trim().min(7).max(32),
});

app.post(
  '/api/whatsapp/pairing-code',
  verifyFirebaseAuth,
  requireAdmin,
  whatsappPairingLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = pairingCodeSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid primary WhatsApp number including country code.' });
      return;
    }
    const phoneCheck = validatePairingPhone(parsed.data.phoneNumber);
    if (!phoneCheck.valid) {
      res.status(400).json({ error: phoneCheck.error || 'Invalid phone number.' });
      return;
    }

    const uid = req.authUser!.uid;
    if (inFlightPairingUsers.has(uid)) {
      res.status(409).json({ error: 'A pairing code request is already in progress. Please wait.' });
      return;
    }

    inFlightPairingUsers.add(uid);
    try {
      await maybeMigrateLegacyWhatsApp(req);
      const state = await requestWhatsAppPairingCode(uid, phoneCheck.normalized);
      if (state.status === 'error') {
        const isTimeout = /timed out|timeout/i.test(state.error || '');
        const isConflict = /already connected|already in progress|already authenticated/i.test(state.error || '');
        const code = isConflict ? 409 : isTimeout ? 504 : state.mode === 'unconfigured' ? 503 : 502;
        res.status(code).json(state);
        return;
      }
      res.json(state);
    } finally {
      inFlightPairingUsers.delete(uid);
    }
  }
);

app.get(
  '/api/whatsapp/status',
  verifyFirebaseAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    await maybeMigrateLegacyWhatsApp(req);
    const state = await getWhatsAppStatus(req.authUser!.uid);
    if (state.pairingCode && !isAdminUser(req.authUser)) {
      res.json({
        ...state,
        pairingCode: null,
        pairingCodeExpiresAt: null,
      });
      return;
    }
    res.json(state);
  }
);

app.get(
  '/api/whatsapp/qr',
  verifyFirebaseAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    await maybeMigrateLegacyWhatsApp(req);
    const qr = await getWhatsAppQr(req.authUser!.uid);
    res.json(qr);
  }
);

app.post(
  '/api/whatsapp/disconnect',
  verifyFirebaseAuth,
  whatsappUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const logout = Boolean((req.body as { logout?: boolean } | undefined)?.logout);
    const state = await disconnectWhatsApp(req.authUser!.uid, logout);
    res.json(state);
  }
);

const sendMessageSchema = z.object({
  recipientPhone: z.string().max(40).optional(),
  message: z.string().trim().min(1).max(4000),
});

app.post(
  '/api/whatsapp/send',
  verifyFirebaseAuth,
  whatsappUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = sendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ confirmed: false, status: 'failed', error: 'Invalid WhatsApp message payload.' });
      return;
    }

    const phoneCheck = validateRecipientPhone(parsed.data.recipientPhone);
    if (!phoneCheck.valid) {
      res.status(400).json({ confirmed: false, status: 'failed', error: phoneCheck.error || 'Invalid phone number.' });
      return;
    }

    const result = await sendWhatsAppMessage(req.authUser!.uid, {
      recipientPhone: phoneCheck.normalized,
      message: parsed.data.message,
    });
    const statusCode = result.confirmed ? 200 : result.status === 'unknown' ? 202 : 503;
    res.status(statusCode).json(result);
  }
);

const testMessageSchema = z.object({
  recipientPhone: z.string().max(40).optional(),
});

app.post(
  '/api/whatsapp/test-message',
  verifyFirebaseAuth,
  whatsappUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = testMessageSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ confirmed: false, status: 'failed', error: 'Invalid recipient phone format.' });
      return;
    }

    const phoneCheck = validateRecipientPhone(parsed.data.recipientPhone);
    if (!phoneCheck.valid) {
      res.status(400).json({ confirmed: false, status: 'failed', error: phoneCheck.error || 'Invalid phone number.' });
      return;
    }

    const result = await sendWhatsAppMessage(req.authUser!.uid, {
      recipientPhone: phoneCheck.normalized,
      message:
        'inBox2Whatsapp – Test Connection Alert\n\nYour personal WhatsApp Web session is connected and ready to receive important email notifications.\n\nTime: ' +
        new Date().toLocaleString('en-US'),
    });
    const statusCode = result.confirmed ? 200 : result.status === 'unknown' ? 202 : 503;
    res.status(statusCode).json(result);
  }
);

// --- Admin-only WhatsApp Worker & Network Diagnostics ---
app.get('/api/admin/access', verifyFirebaseAuth, (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const isAdmin = isAdminUser(req.authUser);
  const configured = parseAdminEmails().length > 0 || req.authUser?.isAdminClaim === true;
  if (!isAdmin) {
    console.warn(
      configured
        ? '[AdminAccess] Access denied despite configured ADMIN_EMAILS:'
        : '[AdminAccess] Access denied (ADMIN_EMAILS not configured or invalid):',
      describeAdminAccessMismatch(req.authUser)
    );
  }
  res.json({ isAdmin, configured });
});

const adminDiagSchema = z.object({
  runNetworkProbe: z.boolean().default(true),
  runBrowserProbe: z.boolean().default(false),
});

app.get(
  '/api/admin/whatsapp/diagnostics',
  verifyFirebaseAuth,
  requireAdmin,
  whatsappUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const runNetworkProbe = req.query?.probeNetwork !== 'false';
    const runBrowserProbe = req.query?.probeBrowser === 'true';
    try {
      const diagnostics = await getWhatsAppAdminDiagnostics({ runNetworkProbe, runBrowserProbe });
      res.json(diagnostics);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to collect WhatsApp diagnostics.';
      const status = message.includes('SERVICE_UNCONFIGURED') ? 503 : 502;
      res.status(status).json({ error: message });
    }
  }
);

app.post(
  '/api/admin/whatsapp/diagnostics',
  verifyFirebaseAuth,
  requireAdmin,
  whatsappUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = adminDiagSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid diagnostic options.' });
      return;
    }
    try {
      const diagnostics = await getWhatsAppAdminDiagnostics(parsed.data);
      res.json(diagnostics);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to collect WhatsApp diagnostics.';
      const status = message.includes('SERVICE_UNCONFIGURED') ? 503 : 502;
      res.status(status).json({ error: message });
    }
  }
);

// --- Web Push (VAPID) APIs (strictly scoped by req.authUser.uid) ---
const pushSubSchema = z.object({
  endpoint: z.string().min(12).max(2048),
  keys: z.object({
    p256dh: z.string().min(20).max(256),
    auth: z.string().min(10).max(128),
  }),
  platform: z.string().max(64).optional(),
});

app.get('/api/push/public-key', verifyFirebaseAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json(getPublicVapidConfig());
});

app.post(
  '/api/push/subscribe',
  verifyFirebaseAuth,
  pushUserLimiter,
  (req: AuthenticatedRequest, res: Response) => {
    const userId = req.authUser!.uid;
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
  }
);

app.post(
  '/api/push/sync-subscriptions',
  verifyFirebaseAuth,
  pushUserLimiter,
  (req: AuthenticatedRequest, res: Response) => {
    const userId = req.authUser!.uid;
    const rawList = Array.isArray((req.body as { subscriptions?: unknown })?.subscriptions)
      ? (req.body as { subscriptions: unknown[] }).subscriptions.slice(0, 10)
      : [];
    const valid = rawList
      .map((item) => validatePushSubscriptionInput(item))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    syncUserSubscriptions(userId, valid);
    res.json({ ok: true, syncedCount: valid.length });
  }
);

app.post(
  '/api/push/unsubscribe',
  verifyFirebaseAuth,
  pushUserLimiter,
  (req: AuthenticatedRequest, res: Response) => {
    const userId = req.authUser!.uid;
    const endpoint =
      typeof (req.body as { endpoint?: unknown })?.endpoint === 'string'
        ? String((req.body as { endpoint: string }).endpoint)
        : '';
    if (!isValidPushEndpointUrl(endpoint)) {
      res.status(400).json({ error: 'Invalid subscription endpoint.' });
      return;
    }
    const removed = unregisterUserSubscription(userId, endpoint);
    res.json({ ok: true, removed });
  }
);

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

app.post(
  '/api/push/dispatch',
  verifyFirebaseAuth,
  pushUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.authUser!.uid;
    const parsed = pushDispatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid push notification payload.' });
      return;
    }
    const d = parsed.data;
    const receivedAt = d.receivedAt || new Date().toISOString();
    const timeLabel = Number.isNaN(new Date(receivedAt).getTime())
      ? 'Just now'
      : new Date(receivedAt).toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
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
    res.status(result.status === 'unconfigured' ? 503 : 200).json(result);
  }
);

app.post(
  '/api/push/test',
  verifyFirebaseAuth,
  pushUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.authUser!.uid;
    const rawSubs = Array.isArray((req.body as { subscriptions?: unknown })?.subscriptions)
      ? (req.body as { subscriptions: unknown[] }).subscriptions.slice(0, 10)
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
  }
);

// --- Shared Company Gmail & Alert Dispatch APIs (encrypted backend token vault) ---
const companyUserLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 45,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many organization alert requests. Please wait a moment and try again.' },
});

const syncingCompanyIds = new Set<string>();

const companyGmailConnectSchema = z.object({
  accessToken: z.string().min(20).max(4096),
  refreshToken: z.string().min(16).max(4096).optional(),
  expiresInSeconds: z.number().int().min(60).max(7200).optional(),
});

const companyGmailExchangeCodeSchema = z.object({
  authCode: z.string().min(8).max(2048),
  redirectUri: z.string().url().max(512),
});

const companyDepartmentCandidateSchema = z.object({
  deptId: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  description: z.string().max(240).optional(),
});

const companyGmailSyncSchema = z.object({
  historyId: z.string().max(128).optional(),
  maxResults: z.number().int().min(1).max(50).default(20),
  knownMessageIds: z.array(z.string().max(128)).max(500).default([]),
  forceFullSync: z.boolean().optional(),
  classifyEmails: z.boolean().default(true),
  spamDetectionEnabled: z.boolean().default(true),
  departments: z.array(companyDepartmentCandidateSchema).max(25).optional(),
});

const companyEmailNotifySchema = z.object({
  toEmail: z.string().email().max(254),
  companyName: z.string().min(1).max(120),
  departmentName: z.string().min(1).max(80),
  priority: z.string().min(1).max(24),
  sender: z.string().max(200),
  subject: z.string().max(300),
  preview: z.string().max(600).default(''),
});

app.get(
  '/api/company/:companyId/gmail/status',
  verifyFirebaseAuth,
  companyUserLimiter,
  requireCompanyAccess('member'),
  (req: AuthenticatedRequest, res: Response) => {
    const companyId = String(req.params.companyId || '').trim();
    if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
      res.status(400).json({ error: 'Invalid company identifier.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const status = getCompanyGmailTokenStatus(companyId, Date.now(), {
      isSyncing: syncingCompanyIds.has(companyId),
    });
    res.json({
      ...status,
      emailNotificationsConfigured: isCompanyEmailNotifierConfigured(),
    });
  }
);

app.post(
  '/api/company/:companyId/gmail/connect',
  verifyFirebaseAuth,
  companyUserLimiter,
  requireCompanyAccess('admin'),
  async (req: AuthenticatedRequest, res: Response) => {
    const companyId = String(req.params.companyId || '').trim();
    if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
      res.status(400).json({ error: 'Invalid company identifier.' });
      return;
    }
    const parsed = companyGmailConnectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'A valid Google Gmail OAuth access token is required.' });
      return;
    }

    const existing = retrieveCompanyGmailToken(companyId);
    if (
      existing &&
      existing.connectedByUid &&
      existing.connectedByUid !== req.authUser!.uid &&
      !isAdminUser(req.authUser)
    ) {
      res.status(403).json({
        error: 'Only the connecting Company Admin can replace the active shared Gmail session.',
      });
      return;
    }

    try {
      const profile = await fetchGmailProfile(parsed.data.accessToken);
      const saved = storeCompanyGmailToken(companyId, {
        accessToken: parsed.data.accessToken,
        refreshToken: parsed.data.refreshToken,
        gmailAddress: profile.emailAddress,
        connectedByUid: req.authUser!.uid,
        connectedByEmail: req.authUser!.email,
        ttlMs: parsed.data.expiresInSeconds ? parsed.data.expiresInSeconds * 1000 : undefined,
      });
      res.json({
        connected: true,
        companyId: saved.companyId,
        gmailAddress: saved.gmailAddress,
        historyId: profile.historyId || '',
        expiresAt: saved.expiresAt,
        hasRefreshToken: saved.hasRefreshToken,
        persistentVault: saved.persistentVault,
      });
    } catch (err) {
      if (err instanceof GmailAuthError) {
        res.status(401).json({ error: err.message, code: 'GMAIL_TOKEN_EXPIRED' });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message.slice(0, 220) : 'Failed to verify company Gmail account.',
      });
    }
  }
);

app.post(
  '/api/company/:companyId/gmail/exchange-code',
  verifyFirebaseAuth,
  companyUserLimiter,
  requireCompanyAccess('admin'),
  async (req: AuthenticatedRequest, res: Response) => {
    const companyId = String(req.params.companyId || '').trim();
    if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
      res.status(400).json({ error: 'Invalid company identifier.' });
      return;
    }
    const parsed = companyGmailExchangeCodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'A valid OAuth authorization code and redirect URI are required.' });
      return;
    }

    const existing = retrieveCompanyGmailToken(companyId);
    if (
      existing &&
      existing.connectedByUid &&
      existing.connectedByUid !== req.authUser!.uid &&
      !isAdminUser(req.authUser)
    ) {
      res.status(403).json({
        error: 'Only the connecting Company Admin can replace the active shared Gmail session.',
      });
      return;
    }

    try {
      const exchanged = await exchangeGoogleOAuthCode(parsed.data.authCode, parsed.data.redirectUri);
      const profile = await fetchGmailProfile(exchanged.accessToken);
      const saved = storeCompanyGmailToken(companyId, {
        accessToken: exchanged.accessToken,
        refreshToken: exchanged.refreshToken,
        gmailAddress: profile.emailAddress,
        connectedByUid: req.authUser!.uid,
        connectedByEmail: req.authUser!.email,
        ttlMs: exchanged.ttlMs,
      });
      res.json({
        connected: true,
        companyId: saved.companyId,
        gmailAddress: saved.gmailAddress,
        historyId: profile.historyId || '',
        expiresAt: saved.expiresAt,
        hasRefreshToken: saved.hasRefreshToken,
        persistentVault: saved.persistentVault,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message.slice(0, 220) : 'Failed to exchange Google OAuth code.',
      });
    }
  }
);

app.delete(
  '/api/company/:companyId/gmail/disconnect',
  verifyFirebaseAuth,
  companyUserLimiter,
  requireCompanyAccess('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const companyId = String(req.params.companyId || '').trim();
    if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
      res.status(400).json({ error: 'Invalid company identifier.' });
      return;
    }
    const existing = retrieveCompanyGmailToken(companyId);
    if (
      existing &&
      existing.connectedByUid &&
      existing.connectedByUid !== req.authUser!.uid &&
      !isAdminUser(req.authUser)
    ) {
      res.status(403).json({
        error: 'Only the connecting Company Admin can disconnect this shared Gmail session.',
      });
      return;
    }
    syncingCompanyIds.delete(companyId);
    const removed = deleteCompanyGmailToken(companyId);
    res.json({ ok: true, disconnected: removed });
  }
);

app.post(
  '/api/company/:companyId/gmail/sync',
  verifyFirebaseAuth,
  companyUserLimiter,
  aiUserLimiter,
  requireCompanyAccess('admin'),
  async (req: AuthenticatedRequest, res: Response) => {
    const companyId = String(req.params.companyId || '').trim();
    if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
      res.status(400).json({ error: 'Invalid company identifier.' });
      return;
    }
    const parsed = companyGmailSyncSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid company Gmail sync options.' });
      return;
    }

    const storedToken = retrieveCompanyGmailToken(companyId);
    if (!storedToken) {
      res.status(401).json({
        error: 'Shared company Gmail session is not connected or has expired. Please reconnect in Settings.',
        code: 'GMAIL_TOKEN_MISSING',
      });
      return;
    }
    if (
      storedToken.connectedByUid &&
      storedToken.connectedByUid !== req.authUser!.uid &&
      !isAdminUser(req.authUser)
    ) {
      res.status(403).json({
        error: 'Only the Admin who linked the shared Gmail session can run backend sync.',
      });
      return;
    }

    syncingCompanyIds.add(companyId);
    try {
      const freshToken = (await refreshCompanyGmailAccessToken(companyId)) || storedToken;

      let batch: Awaited<ReturnType<typeof fetchGmailMessagesBatch>>;
      try {
        batch = await fetchGmailMessagesBatch(freshToken.accessToken, {
          historyId: parsed.data.historyId,
          maxResults: parsed.data.maxResults,
          knownMessageIds: parsed.data.knownMessageIds,
          forceFullSync: parsed.data.forceFullSync,
        });
      } catch (firstErr) {
        if (firstErr instanceof GmailAuthError && storedToken.refreshToken) {
          const rotated = await refreshCompanyGmailAccessToken(companyId, { forceRefresh: true });
          if (!rotated) throw firstErr;
          batch = await fetchGmailMessagesBatch(rotated.accessToken, {
            historyId: parsed.data.historyId,
            maxResults: parsed.data.maxResults,
            knownMessageIds: parsed.data.knownMessageIds,
            forceFullSync: parsed.data.forceFullSync,
          });
        } else {
          throw firstErr;
        }
      }

      const classifiedMessages = [];
      for (const msg of batch.messages) {
        let classification: {
          classification: 'CRITICAL' | 'IMPORTANT' | 'NORMAL' | 'PROMOTIONS' | 'SPAM';
          importance_score: number;
          urgency: 'critical' | 'high' | 'medium' | 'low' | 'none';
          short_summary: string;
          reason: string;
          action_required: string;
          deadline: string;
          is_spam: boolean;
          spam_score: number;
          spam_indicators: string[];
          suggestedDepartmentId?: string;
          suggestedDepartmentReason?: string;
        } | null = null;

        const heuristicSpamScore = msg.spamHeuristicScore ?? 0;
        const heuristicIsSpam = heuristicSpamScore >= 60;

        if (parsed.data.classifyEmails && isGeminiConfigured()) {
          try {
            classification = await classifyEmailWithGemini({
              sender: msg.sender,
              senderEmail: msg.senderEmail,
              subject: msg.subject,
              bodyText: msg.bodyText || msg.bodyPreview,
              receivedAt: msg.receivedAt,
              attachmentsMeta: msg.attachments,
              metadataSpamSignals: msg.spamSignals,
              metadataSpamScore: heuristicSpamScore,
              summaryLength: 'short',
              spamDetectionEnabled: parsed.data.spamDetectionEnabled,
              departments: parsed.data.departments,
            });
          } catch {
            classification = null;
          }
        }

        classifiedMessages.push({
          ...msg,
          classification: classification?.classification || (heuristicIsSpam ? 'SPAM' : 'IMPORTANT'),
          importanceScore: classification?.importance_score ?? (heuristicIsSpam ? 5 : 65),
          urgency: classification?.urgency || (heuristicIsSpam ? 'none' : 'medium'),
          aiSummary: classification?.short_summary || msg.bodyPreview || '',
          actionRequired: classification?.action_required || '',
          deadline: classification?.deadline || '',
          isSpam: Boolean(classification?.is_spam ?? heuristicIsSpam),
          spamScore: classification?.spam_score ?? heuristicSpamScore,
          ...(classification?.suggestedDepartmentId
            ? {
                suggestedDepartmentId: classification.suggestedDepartmentId,
                suggestedDepartmentReason: classification.suggestedDepartmentReason || '',
              }
            : {}),
        });
      }

      setCompanyGmailLastError(companyId, '');
      res.json({
        emailAddress: batch.profile.emailAddress,
        historyId: batch.historyId,
        syncMode: batch.syncMode,
        candidateCount: batch.candidateCount,
        fetchedCount: batch.messages.length,
        skippedCount: batch.skippedCount,
        failedCount: batch.failedCount,
        apiErrors: batch.apiErrors,
        syncedAt: new Date().toISOString(),
        messages: classifiedMessages,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 220) : 'Company Gmail sync failed.';
      if (err instanceof GmailAuthError) {
        if (!storedToken.refreshToken) {
          deleteCompanyGmailToken(companyId);
        } else {
          setCompanyGmailLastError(companyId, msg);
        }
        res.status(401).json({ error: msg, code: 'GMAIL_TOKEN_EXPIRED' });
        return;
      }
      setCompanyGmailLastError(companyId, msg);
      res.status(502).json({ error: msg });
    } finally {
      syncingCompanyIds.delete(companyId);
    }
  }
);

app.post(
  '/api/company/:companyId/alerts/notify-email',
  verifyFirebaseAuth,
  companyUserLimiter,
  requireCompanyAccess('admin'),
  async (req: AuthenticatedRequest, res: Response) => {
    const companyId = String(req.params.companyId || '').trim();
    if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
      res.status(400).json({ error: 'Invalid company identifier.' });
      return;
    }
    const parsed = companyEmailNotifySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email notification payload.' });
      return;
    }
    const tokenEntry = retrieveCompanyGmailToken(companyId);
    const isAuthorizedOperator =
      isAdminUser(req.authUser) ||
      Boolean(tokenEntry?.connectedByUid && tokenEntry.connectedByUid === req.authUser!.uid);
    if (!isAuthorizedOperator) {
      res.status(403).json({
        error: 'Only an authorized Admin managing the shared Gmail inbox can send email alerts.',
      });
      return;
    }
    const result = await sendCompanyEmailAlert(parsed.data);
    res.status(result.status === 'unconfigured' ? 200 : result.status === 'sent' ? 200 : 502).json(result);
  }
);

// --- Individual Employee Gmail OAuth & Isolated Monitoring APIs (keyed strictly by req.authUser.uid) ---
const employeeGmailUserLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 45,
  keyGenerator: perUserKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many personal Gmail requests. Please wait a moment and try again.' },
});

const syncingEmployeeUids = new Set<string>();

const employeeGmailConnectSchema = z.object({
  accessToken: z.string().min(20).max(4096),
  refreshToken: z.string().min(16).max(4096).optional(),
  expiresInSeconds: z.number().int().min(60).max(7200).optional(),
});

const employeeGmailOAuthUrlSchema = z.object({
  returnOrigin: z.string().url().max(256).optional(),
});

const employeeGmailSyncSchema = z.object({
  historyId: z.string().max(128).optional(),
  maxResults: z.number().int().min(1).max(50).default(20),
  knownMessageIds: z.array(z.string().max(128)).max(500).default([]),
  forceFullSync: z.boolean().optional(),
  classifyEmails: z.boolean().default(true),
  summaryLength: z.enum(['short', 'medium', 'detailed']).default('short'),
  spamDetectionEnabled: z.boolean().default(true),
  correctionHints: z.array(z.string().max(250)).max(30).optional(),
});

const adminEmployeeStatusQuerySchema = z.object({
  userIds: z.array(z.string().min(4).max(128)).max(100),
});

function inferRequestOrigin(req: Request): string {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || '')
    .split(',')[0]
    .trim();
  if (!host) return '';
  return `${proto === 'http' ? 'http' : 'https'}://${host}`;
}

app.get(
  '/api/employee/gmail/status',
  verifyFirebaseAuth,
  employeeGmailUserLimiter,
  (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const uid = req.authUser!.uid;
    const status = getEmployeeGmailStatus(uid, Date.now(), {
      isSyncing: syncingEmployeeUids.has(uid),
    });
    res.json(status);
  }
);

app.post(
  '/api/employee/gmail/oauth-url',
  verifyFirebaseAuth,
  employeeGmailUserLimiter,
  (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = employeeGmailOAuthUrlSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid return origin for Gmail OAuth.' });
      return;
    }
    if (!isEmployeeOAuthRedirectConfigured()) {
      res.status(503).json({
        configured: false,
        error: 'Server-side Google OAuth client credentials are not configured yet.',
      });
      return;
    }
    const reqOrigin = inferRequestOrigin(req);
    const redirectUri = resolveEmployeeGmailRedirectUri(reqOrigin);
    if (!redirectUri) {
      res.status(503).json({
        configured: false,
        error: 'Unable to determine OAuth callback redirect URI.',
      });
      return;
    }
    const state = createEmployeeOAuthState(req.authUser!.uid, {
      returnOrigin: parsed.data.returnOrigin || reqOrigin,
    });
    const authUrl = buildEmployeeGoogleOAuthUrl({
      state,
      redirectUri,
      loginHint: req.authUser!.email || undefined,
    });
    res.json({
      configured: true,
      authUrl,
      redirectUri,
    });
  }
);

app.get('/api/employee/gmail/oauth/callback', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawState = typeof req.query.state === 'string' ? req.query.state : '';
  const state = consumeEmployeeOAuthState(rawState);
  if (!state) {
    res.redirect(302, buildSafeEmployeeGmailReturnUrl(undefined, 'error', 'invalid_state'));
    return;
  }

  const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
  if (oauthError) {
    setEmployeeGmailLastError(state.uid, 'Google Gmail authorization was cancelled or denied.');
    res.redirect(302, buildSafeEmployeeGmailReturnUrl(state.returnOrigin, 'error', oauthError));
    return;
  }

  const authCode = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  if (!authCode || authCode.length < 8) {
    res.redirect(302, buildSafeEmployeeGmailReturnUrl(state.returnOrigin, 'error', 'missing_code'));
    return;
  }

  try {
    const redirectUri = resolveEmployeeGmailRedirectUri(inferRequestOrigin(req));
    const exchanged = await exchangeEmployeeGoogleOAuthCode(authCode, redirectUri);
    const profile = await fetchGmailProfile(exchanged.accessToken);
    storeEmployeeGmailToken(state.uid, {
      accessToken: exchanged.accessToken,
      refreshToken: exchanged.refreshToken,
      gmailAddress: profile.emailAddress,
      historyId: profile.historyId || '',
      ttlMs: exchanged.ttlMs,
    });
    res.redirect(302, buildSafeEmployeeGmailReturnUrl(state.returnOrigin, 'connected'));
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 220) : 'OAuth exchange failed.';
    setEmployeeGmailLastError(state.uid, msg);
    res.redirect(302, buildSafeEmployeeGmailReturnUrl(state.returnOrigin, 'error', 'exchange_failed'));
  }
});

app.post(
  '/api/employee/gmail/connect',
  verifyFirebaseAuth,
  employeeGmailUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = employeeGmailConnectSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'A valid Google Gmail OAuth access token is required.' });
      return;
    }

    const uid = req.authUser!.uid;
    try {
      const profile = await fetchGmailProfile(parsed.data.accessToken);
      const saved = storeEmployeeGmailToken(uid, {
        accessToken: parsed.data.accessToken,
        refreshToken: parsed.data.refreshToken,
        gmailAddress: profile.emailAddress,
        historyId: profile.historyId || '',
        ttlMs: parsed.data.expiresInSeconds ? parsed.data.expiresInSeconds * 1000 : undefined,
      });
      res.json({
        connected: true,
        userId: saved.userId,
        gmailAddress: saved.gmailAddress,
        historyId: profile.historyId || '',
        connectedAt: saved.connectedAt,
        expiresAt: saved.expiresAt,
        hasRefreshToken: saved.hasRefreshToken,
        persistentVault: saved.persistentVault,
      });
    } catch (err) {
      if (err instanceof GmailAuthError) {
        res.status(401).json({ error: err.message, code: 'GMAIL_TOKEN_EXPIRED' });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message.slice(0, 220) : 'Failed to verify personal Gmail account.',
      });
    }
  }
);

app.post(
  '/api/employee/gmail/sync',
  verifyFirebaseAuth,
  employeeGmailUserLimiter,
  aiUserLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = employeeGmailSyncSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid personal Gmail sync options.' });
      return;
    }

    const uid = req.authUser!.uid;
    const storedToken = retrieveEmployeeGmailToken(uid);
    if (!storedToken) {
      res.status(401).json({
        error: 'Your personal Gmail account is not connected or authorization expired. Please reconnect.',
        code: 'GMAIL_TOKEN_MISSING',
      });
      return;
    }

    if (syncingEmployeeUids.has(uid)) {
      res.status(409).json({ error: 'Your Gmail sync is already in progress. Please wait a moment.' });
      return;
    }

    syncingEmployeeUids.add(uid);
    try {
      const freshToken = (await refreshEmployeeGmailAccessToken(uid)) || storedToken;
      const effectiveHistoryId = parsed.data.historyId || freshToken.historyId || undefined;

      let batch: Awaited<ReturnType<typeof fetchGmailMessagesBatch>>;
      try {
        batch = await fetchGmailMessagesBatch(freshToken.accessToken, {
          historyId: effectiveHistoryId,
          maxResults: parsed.data.maxResults,
          knownMessageIds: parsed.data.knownMessageIds,
          forceFullSync: parsed.data.forceFullSync,
        });
      } catch (firstErr) {
        if (firstErr instanceof GmailAuthError && storedToken.refreshToken) {
          const rotated = await refreshEmployeeGmailAccessToken(uid, { forceRefresh: true });
          if (!rotated) throw firstErr;
          batch = await fetchGmailMessagesBatch(rotated.accessToken, {
            historyId: effectiveHistoryId,
            maxResults: parsed.data.maxResults,
            knownMessageIds: parsed.data.knownMessageIds,
            forceFullSync: parsed.data.forceFullSync,
          });
        } else {
          throw firstErr;
        }
      }

      const classifiedMessages = [];
      for (const msg of batch.messages) {
        let classification: Awaited<ReturnType<typeof classifyEmailWithGemini>> | null = null;
        if (parsed.data.classifyEmails && isGeminiConfigured()) {
          try {
            classification = await classifyEmailWithGemini({
              sender: msg.sender,
              senderEmail: msg.senderEmail,
              subject: msg.subject,
              bodyText: msg.bodyText || msg.bodyPreview,
              receivedAt: msg.receivedAt,
              attachmentsMeta: msg.attachments,
              metadataSpamSignals: msg.spamSignals,
              metadataSpamScore: msg.spamHeuristicScore ?? 0,
              summaryLength: parsed.data.summaryLength,
              spamDetectionEnabled: parsed.data.spamDetectionEnabled,
              correctionHints: parsed.data.correctionHints,
            });
          } catch {
            classification = null;
          }
        }
        classifiedMessages.push({
          ...msg,
          aiClassification: classification,
        });
      }

      const syncedAt = new Date().toISOString();
      markEmployeeGmailSynced(uid, {
        historyId: batch.historyId,
        syncedAt,
        gmailAddress: batch.profile.emailAddress,
      });

      res.json({
        emailAddress: batch.profile.emailAddress,
        messagesTotal: batch.profile.messagesTotal,
        historyId: batch.historyId,
        syncMode: batch.syncMode,
        candidateCount: batch.candidateCount,
        fetchedCount: batch.messages.length,
        skippedCount: batch.skippedCount,
        failedCount: batch.failedCount,
        apiErrors: batch.apiErrors,
        syncedAt,
        messages: classifiedMessages,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 220) : 'Personal Gmail sync failed.';
      if (err instanceof GmailAuthError) {
        setEmployeeGmailLastError(uid, msg);
        res.status(401).json({ error: msg, code: 'GMAIL_TOKEN_EXPIRED' });
        return;
      }
      setEmployeeGmailLastError(uid, msg);
      res.status(502).json({ error: msg });
    } finally {
      syncingEmployeeUids.delete(uid);
    }
  }
);

app.delete(
  '/api/employee/gmail/disconnect',
  verifyFirebaseAuth,
  employeeGmailUserLimiter,
  (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const uid = req.authUser!.uid;
    syncingEmployeeUids.delete(uid);
    const removed = deleteEmployeeGmailToken(uid);
    res.json({ ok: true, disconnected: removed });
  }
);

// Admin-only non-content monitoring metadata (NEVER exposes tokens, messages, or inbox contents)
app.post(
  '/api/admin/employees/gmail-status',
  verifyFirebaseAuth,
  requireAdmin,
  employeeGmailUserLimiter,
  (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = adminEmployeeStatusQuerySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid employee userIds list.' });
      return;
    }
    const statuses = listEmployeeGmailStatusesByUids(parsed.data.userIds, syncingEmployeeUids);
    res.json({ statuses });
  }
);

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
