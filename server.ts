import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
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

interface AuthenticatedRequest extends Request {
  accessToken?: string;
  googleUser?: {
    uid: string;
    email: string;
  };
}

const app = express();
const PORT = Number(process.env.PORT || 3000);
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
