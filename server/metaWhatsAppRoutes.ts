import express, { type Request, type RequestHandler, type Response, type Router } from 'express';
import { z } from 'zod';
import { isAdminUser, VALID_USER_ID_RE, type AuthenticatedRequest } from './auth';
import { retrieveCompanyGmailToken } from './companyTokenVault';
import {
  checkWabaTemplateSupport,
  getMetaWhatsAppConfigSummary,
  loadMetaWhatsAppConfig,
  parseMetaWebhookStatuses,
  sendAuthenticationOtpTemplate,
  sendDepartmentAlertTemplate,
  sendHelloWorldTestMessage,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
  type MetaClientOptions,
} from './metaWhatsAppClient';
import {
  defaultTempDevStateStore,
  PERSISTENCE_MODE,
  SINGLE_INSTANCE_NOTICE,
  type TempDevStateStore,
} from './tempDevStateStore';
import { defaultWhatsAppOtpVault, type WhatsAppOtpVault } from './whatsappOtpVault';
import { maskPhoneNumber, validateEmployeeWhatsAppPhone } from '../src/utils/whatsappMapping';

export interface RawBodyRequest extends AuthenticatedRequest {
  rawBody?: Buffer;
}

export interface MetaWhatsAppRouterDeps {
  verifyAuth: RequestHandler;
  rateLimiter: RequestHandler;
  otpVault?: WhatsAppOtpVault;
  tempStore?: TempDevStateStore;
  env?: () => NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  isOperatorAdmin?: (req: AuthenticatedRequest, companyId: string) => boolean;
}

const otpRequestSchema = z.object({
  phone: z.string().trim().min(5).max(32),
});

const otpVerifySchema = z.object({
  code: z.string().trim().min(1).max(16),
  phone: z.string().trim().max(32).optional(),
  challengeId: z.string().trim().max(64).optional(),
});

const testSendSchema = z.object({
  recipientPhone: z.string().trim().min(5).max(32),
  mode: z.enum(['hello_world', 'template_check']).optional().default('hello_world'),
});

const sendAlertRecipientSchema = z.object({
  userId: z.string().trim().regex(VALID_USER_ID_RE),
  phone: z.string().trim().max(32),
  departmentId: z.string().trim().max(128).optional().default(''),
  active: z.boolean(),
  notifyWhatsApp: z.boolean(),
});

const sendAlertSchema = z.object({
  alertId: z.string().trim().min(1).max(128),
  departmentId: z.string().trim().max(128).default(''),
  departmentName: z.string().trim().min(1).max(80),
  priority: z.enum(['CRITICAL', 'IMPORTANT', 'NORMAL', 'PROMOTIONS', 'SPAM']),
  isSpam: z.boolean().optional().default(false),
  muted: z.boolean().optional().default(false),
  sender: z.string().trim().min(1).max(200),
  subject: z.string().trim().min(1).max(500),
  summary: z.string().trim().max(600).default(''),
  approveDuplicate: z.boolean().optional().default(false),
  recipients: z.array(sendAlertRecipientSchema).min(1).max(50),
});

function defaultIsOperatorAdmin(req: AuthenticatedRequest, companyId: string): boolean {
  if (isAdminUser(req.authUser)) return true;
  const tokenEntry = retrieveCompanyGmailToken(companyId);
  return Boolean(
    req.authUser?.uid &&
    tokenEntry?.connectedByUid &&
    tokenEntry.connectedByUid === req.authUser.uid
  );
}

export function isMetaWhatsAppEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.META_WHATSAPP_ENABLED || '').trim().toLowerCase() === 'true';
}

export function isLegacyWhatsAppFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const provider = String(env.WHATSAPP_PROVIDER || 'whatsapp_web_js').trim().toLowerCase();
  const legacyFlag = String(env.WHATSAPP_LEGACY_FALLBACK_ENABLED || '').trim().toLowerCase() === 'true';
  return provider === 'whatsapp_web_js' || provider === 'legacy_wwebjs' || legacyFlag;
}

export function createMetaWhatsAppRouter(deps: MetaWhatsAppRouterDeps): Router {
  const router = express.Router();
  const otpVault = deps.otpVault || defaultWhatsAppOtpVault;
  const tempStore = deps.tempStore || defaultTempDevStateStore;
  const getEnv = deps.env || (() => process.env);
  const checkOperator = deps.isOperatorAdmin || defaultIsOperatorAdmin;

  const clientOpts = (): MetaClientOptions => ({
    env: getEnv(),
    fetchFn: deps.fetchFn,
    sleepFn: deps.sleepFn,
  });

  // 1. Public Meta webhook verification challenge (GET)
  router.get('/webhooks/meta-whatsapp', (req: Request, res: Response) => {
    const cfg = loadMetaWhatsAppConfig(getEnv());
    const result = verifyMetaWebhookChallenge(req.query as Record<string, unknown>, cfg.verifyToken);
    if (!result.ok) {
      res.status(403).type('text/plain').send('Webhook verification failed.');
      return;
    }
    res.status(200).type('text/plain').send(result.challenge);
  });

  // 2. Public Meta webhook delivery status ingestion (POST — HMAC-SHA256 verified against raw bytes)
  router.post('/webhooks/meta-whatsapp', (req: RawBodyRequest, res: Response) => {
    const cfg = loadMetaWhatsAppConfig(getEnv());
    const signatureHeader = String(req.headers['x-hub-signature-256'] || '');
    const validSignature = verifyMetaWebhookSignature(req.rawBody, signatureHeader, cfg.appSecret);
    if (!validSignature) {
      res.status(401).json({
        error: 'Invalid or missing Meta webhook signature.',
        code: 'WEBHOOK_SIGNATURE_INVALID',
      });
      return;
    }

    const events = parseMetaWebhookStatuses(req.body);
    let matchedCount = 0;
    for (const ev of events) {
      const outcome = tempStore.applyWebhookStatus(ev);
      if (outcome.matched) matchedCount += 1;
    }

    // Delivery/read statuses NEVER create or modify email acknowledgements.
    res.status(200).json({
      ok: true,
      received: events.length,
      matched: matchedCount,
      persistenceMode: PERSISTENCE_MODE,
      persistent: false,
    });
  });

  // 3. Authenticated Cloud API config status (secret-free)
  router.get(
    '/company/:companyId/whatsapp/config',
    deps.verifyAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const companyId = String(req.params.companyId || '').trim();
      if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
        res.status(400).json({ error: 'Invalid company identifier.' });
        return;
      }

      const env = getEnv();
      const summary = getMetaWhatsAppConfigSummary(env);
      const isOperator = checkOperator(req, companyId);
      const verifyTemplates = String(req.query.verifyTemplates || '').toLowerCase() === 'true';

      let templateChecks: {
        otp?: Awaited<ReturnType<typeof checkWabaTemplateSupport>>;
        alert?: Awaited<ReturnType<typeof checkWabaTemplateSupport>>;
      } | null = null;

      if (verifyTemplates && isOperator) {
        const [otp, alert] = await Promise.all([
          checkWabaTemplateSupport(summary.otpTemplateName, 'AUTHENTICATION', clientOpts()),
          checkWabaTemplateSupport(summary.alertTemplateName, 'UTILITY', clientOpts()),
        ]);
        templateChecks = { otp, alert };
      }

      res.json({
        ...summary,
        isOperatorAdmin: isOperator,
        legacyFallbackEnabled: isLegacyWhatsAppFallbackEnabled(env),
        persistenceMode: PERSISTENCE_MODE,
        persistent: false,
        singleInstanceOnly: true,
        resetsOnRestart: true,
        notice: SINGLE_INSTANCE_NOTICE,
        templateChecks,
      });
    }
  );

  // 4. Temporary single-instance development state snapshot (self vs Admin)
  router.get(
    '/company/:companyId/whatsapp/dev-state',
    deps.verifyAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const companyId = String(req.params.companyId || '').trim();
      if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
        res.status(400).json({ error: 'Invalid company identifier.' });
        return;
      }

      const includeAdminDetails = checkOperator(req, companyId);
      const snapshot = tempStore.getSnapshotForCompany(companyId, req.authUser!.uid, {
        includeAdminDetails,
      });
      res.json(snapshot);
    }
  );

  // 5. Admin-only connectivity test send (Meta hello_world) or live template check
  router.post(
    '/company/:companyId/whatsapp/test-send',
    deps.verifyAuth,
    deps.rateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      const companyId = String(req.params.companyId || '').trim();
      if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
        res.status(400).json({ error: 'Invalid company identifier.' });
        return;
      }
      if (!checkOperator(req, companyId)) {
        res.status(403).json({
          error: 'Administrator access is required to send Meta Cloud API test messages.',
          code: 'FORBIDDEN_ADMIN_ONLY',
        });
        return;
      }

      const parsed = testSendSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid WhatsApp recipient number with country code.' });
        return;
      }

      const phoneCheck = validateEmployeeWhatsAppPhone(parsed.data.recipientPhone);
      if (!phoneCheck.valid) {
        res.status(400).json({ error: phoneCheck.error || 'Invalid recipient phone format.' });
        return;
      }

      if (parsed.data.mode === 'template_check') {
        const cfg = loadMetaWhatsAppConfig(getEnv());
        const [otp, alert] = await Promise.all([
          checkWabaTemplateSupport(cfg.otpTemplateName, 'AUTHENTICATION', clientOpts()),
          checkWabaTemplateSupport(cfg.alertTemplateName, 'UTILITY', clientOpts()),
        ]);
        res.json({ ok: true, otp, alert, persistenceMode: PERSISTENCE_MODE });
        return;
      }

      const sendResult = await sendHelloWorldTestMessage(phoneCheck.e164, clientOpts());
      tempStore.logEvent({
        companyId,
        action: 'test_send',
        actorUid: req.authUser!.uid,
        targetUid: req.authUser!.uid,
        phone: phoneCheck.masked,
        deliveryMode: sendResult.deliveryMode,
        details: sendResult.ok
          ? `Meta hello_world test message accepted (${sendResult.providerMessageId}).`
          : `Meta hello_world test send failed: ${sendResult.error || sendResult.status}.`,
      });

      const statusCode = sendResult.ok
        ? 200
        : sendResult.status === 'unconfigured'
          ? 503
          : sendResult.status === 'blocked_allowlist'
            ? 403
            : 502;
      res.status(statusCode).json({
        ...sendResult,
        persistenceMode: PERSISTENCE_MODE,
        persistent: false,
      });
    }
  );

  // 6. Self-service OTP request (UID derived strictly from verified Firebase ID token)
  router.post(
    '/company/:companyId/whatsapp/otp/request',
    deps.verifyAuth,
    deps.rateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      const companyId = String(req.params.companyId || '').trim();
      if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
        res.status(400).json({ error: 'Invalid company identifier.' });
        return;
      }

      const parsed = otpRequestSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid WhatsApp number with country code.' });
        return;
      }

      const phoneCheck = validateEmployeeWhatsAppPhone(parsed.data.phone);
      if (!phoneCheck.valid) {
        res.status(400).json({ error: phoneCheck.error || 'Invalid WhatsApp number format.' });
        return;
      }

      const uid = req.authUser!.uid;
      const reset = tempStore.clearVerificationIfPhoneChanged(companyId, uid, phoneCheck.normalized);
      if (reset) {
        tempStore.logEvent({
          companyId,
          action: 'number_changed_reset',
          actorUid: uid,
          targetUid: uid,
          phone: phoneCheck.masked,
          details: 'Temporary verification cleared because the employee phone number changed.',
        });
      }

      const issued = otpVault.issueChallenge({
        companyId,
        userId: uid,
        rawPhone: phoneCheck.e164,
      });
      if (!issued.ok || !issued.otpCode || !issued.challengeId) {
        if (issued.code === 'RATE_LIMITED' && issued.retryAfterSeconds) {
          res.setHeader('Retry-After', String(issued.retryAfterSeconds));
          res.status(429).json({ error: issued.error, code: issued.code });
          return;
        }
        res.status(400).json({ error: issued.error || 'Unable to issue verification code.' });
        return;
      }

      const sendRes = await sendAuthenticationOtpTemplate(
        {
          toPhone: phoneCheck.e164,
          otpCode: issued.otpCode,
          ttlMinutes: issued.ttlMinutes || 10,
        },
        clientOpts()
      );

      otpVault.recordDispatchOutcome(companyId, uid, issued.challengeId, {
        deliveryMode: sendRes.deliveryMode,
        providerMessageId: sendRes.providerMessageId,
        sent: sendRes.ok,
      });

      tempStore.logEvent({
        companyId,
        action: sendRes.isMock ? 'otp_mock_issued' : 'otp_requested',
        actorUid: uid,
        targetUid: uid,
        phone: phoneCheck.masked,
        deliveryMode: sendRes.deliveryMode,
        details: sendRes.ok
          ? sendRes.isMock
            ? 'Mock OTP challenge created in test mode (no WhatsApp message sent; cannot authorize alert delivery).'
            : `OTP challenge dispatched via ${sendRes.deliveryMode}.`
          : `OTP dispatch failed: ${sendRes.error || sendRes.status}.`,
      });

      if (!sendRes.ok) {
        const httpStatus =
          sendRes.status === 'blocked_allowlist'
            ? 403
            : sendRes.status === 'unconfigured' || sendRes.status === 'template_unavailable'
              ? 503
              : 502;
        res.status(httpStatus).json({
          ok: false,
          status: sendRes.status,
          deliveryMode: sendRes.deliveryMode,
          maskedPhone: phoneCheck.masked,
          error: sendRes.error || 'Failed to deliver verification code.',
          persistenceMode: PERSISTENCE_MODE,
        });
        return;
      }

      // NEVER return the OTP code in the API response.
      res.status(200).json({
        ok: true,
        challengeId: issued.challengeId,
        maskedPhone: phoneCheck.masked,
        expiresAt: issued.expiresAt,
        ttlMinutes: issued.ttlMinutes,
        status: sendRes.status,
        deliveryMode: sendRes.deliveryMode,
        isMock: sendRes.isMock,
        providerMessageId: sendRes.providerMessageId,
        warning: sendRes.isMock ? sendRes.error : undefined,
        persistenceMode: PERSISTENCE_MODE,
        persistent: false,
        resetsOnRestart: true,
      });
    }
  );

  // 7. Self-service OTP verify (UID derived strictly from verified Firebase ID token)
  router.post(
    '/company/:companyId/whatsapp/otp/verify',
    deps.verifyAuth,
    deps.rateLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      const companyId = String(req.params.companyId || '').trim();
      if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
        res.status(400).json({ error: 'Invalid company identifier.' });
        return;
      }

      const parsed = otpVerifySchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter the 6-digit verification code.' });
        return;
      }

      const uid = req.authUser!.uid;
      const result = otpVault.verifyChallenge({
        companyId,
        userId: uid,
        code: parsed.data.code,
        rawPhone: parsed.data.phone || undefined,
        challengeId: parsed.data.challengeId || undefined,
      });

      if (!result.ok || !result.normalizedPhone || !result.deliveryMode) {
        tempStore.logEvent({
          companyId,
          action: 'otp_failed',
          actorUid: uid,
          targetUid: uid,
          phone: parsed.data.phone ? maskPhoneNumber(parsed.data.phone) : '',
          details: `OTP verification rejected (${result.status}).`,
        });
        const statusCode =
          result.status === 'expired'
            ? 410
            : result.status === 'max_attempts'
              ? 429
              : 400;
        res.status(statusCode).json({
          ok: false,
          status: result.status,
          remainingAttempts: result.remainingAttempts,
          error: result.error || 'Verification failed.',
          persistenceMode: PERSISTENCE_MODE,
        });
        return;
      }

      const binding = tempStore.setTemporaryVerification({
        companyId,
        userId: uid,
        normalizedPhone: result.normalizedPhone,
        deliveryMode: result.deliveryMode,
        verifiedAt: result.verifiedAt,
      });

      const isMock = binding.isMockVerification;
      tempStore.logEvent({
        companyId,
        action: 'otp_verified_temp',
        actorUid: uid,
        targetUid: uid,
        phone: binding.maskedPhone,
        deliveryMode: binding.deliveryMode,
        details: isMock
          ? 'Mock OTP confirmed in test mode (does NOT count as a verified number or authorize real alerts).'
          : 'Temporary OTP verification succeeded in backend memory (resets on restart).',
      });

      res.status(200).json({
        ok: true,
        status: isMock ? 'mock_verified_temp' : 'verified_temp',
        isMock,
        countsAsVerifiedForAlerts: !isMock,
        maskedPhone: binding.maskedPhone,
        verifiedAt: binding.verifiedAt,
        deliveryMode: binding.deliveryMode,
        persistenceMode: PERSISTENCE_MODE,
        persistent: false,
        resetsOnRestart: true,
        warning: isMock
          ? 'Mock OTP verification is for local workflow testing only. It does NOT verify your WhatsApp number or authorize alert delivery.'
          : undefined,
        notice: SINGLE_INSTANCE_NOTICE,
      });
    }
  );

  // 8. Admin-only department WhatsApp alert dispatch via Meta Cloud API
  router.post(
    '/company/:companyId/whatsapp/send-alert',
    deps.verifyAuth,
    deps.rateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      const companyId = String(req.params.companyId || '').trim();
      if (!VALID_USER_ID_RE.test(companyId) || companyId.length < 3) {
        res.status(400).json({ error: 'Invalid company identifier.' });
        return;
      }
      if (!checkOperator(req, companyId)) {
        res.status(403).json({
          error: 'Administrator access is required to dispatch department WhatsApp alerts.',
          code: 'FORBIDDEN_ADMIN_ONLY',
        });
        return;
      }

      const parsed = sendAlertSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid department alert dispatch payload.' });
        return;
      }

      const alert = parsed.data;
      if (alert.isSpam || alert.muted || alert.priority === 'SPAM' || alert.priority === 'PROMOTIONS') {
        res.status(200).json({
          ok: true,
          suppressed: true,
          reason: 'Alert is spam, promotional, or muted by alert rules.',
          results: [],
          persistenceMode: PERSISTENCE_MODE,
          persistent: false,
        });
        return;
      }

      const results: Array<{
        userId: string;
        maskedPhone: string;
        status: string;
        reason?: string;
        providerMessageId?: string;
        deliveryMode?: string;
        attempts: number;
      }> = [];

      const seenUserIds = new Set<string>();
      const claimedNormalizedPhones = new Set<string>();

      for (const recipient of alert.recipients) {
        if (seenUserIds.has(recipient.userId)) continue;
        seenUserIds.add(recipient.userId);

        if (!recipient.active) {
          results.push({
            userId: recipient.userId,
            maskedPhone: maskPhoneNumber(recipient.phone),
            status: 'skipped',
            reason: 'MEMBER_INACTIVE',
            attempts: 0,
          });
          continue;
        }

        if (!recipient.notifyWhatsApp) {
          results.push({
            userId: recipient.userId,
            maskedPhone: maskPhoneNumber(recipient.phone),
            status: 'skipped',
            reason: 'OPTED_OUT',
            attempts: 0,
          });
          continue;
        }

        if (alert.departmentId && recipient.departmentId && recipient.departmentId !== alert.departmentId) {
          results.push({
            userId: recipient.userId,
            maskedPhone: maskPhoneNumber(recipient.phone),
            status: 'skipped',
            reason: 'DEPARTMENT_MISMATCH',
            attempts: 0,
          });
          continue;
        }

        const phoneCheck = validateEmployeeWhatsAppPhone(recipient.phone);
        if (!phoneCheck.valid) {
          results.push({
            userId: recipient.userId,
            maskedPhone: '',
            status: 'skipped',
            reason: 'INVALID_PHONE',
            attempts: 0,
          });
          continue;
        }

        // Duplicate dispatch guard per alertId + employee UID
        if (tempStore.hasSuccessfulDispatch(companyId, alert.alertId, recipient.userId)) {
          results.push({
            userId: recipient.userId,
            maskedPhone: phoneCheck.masked,
            status: 'skipped',
            reason: 'DUPLICATE_PREVENTED',
            attempts: 0,
          });
          continue;
        }

        // Strict verification gate: test_mock OTP NEVER authorizes real alert delivery
        const binding = tempStore.getTemporaryVerification(companyId, recipient.userId);
        const realVerified = tempStore.isPhoneTemporarilyVerified(
          companyId,
          recipient.userId,
          phoneCheck.normalized,
          { allowMockVerification: false }
        );
        if (!realVerified) {
          const reason =
            binding?.isMockVerification && binding.normalizedPhone === phoneCheck.normalized
              ? 'MOCK_OTP_NOT_AUTHORIZED_FOR_ALERTS'
              : 'PHONE_NOT_VERIFIED_TEMP';
          tempStore.logEvent({
            companyId,
            action: 'alert_skipped',
            actorUid: req.authUser!.uid,
            targetUid: recipient.userId,
            departmentId: alert.departmentId,
            phone: phoneCheck.masked,
            details: `Alert ${alert.alertId} skipped (${reason}).`,
          });
          results.push({
            userId: recipient.userId,
            maskedPhone: phoneCheck.masked,
            status: 'skipped',
            reason,
            attempts: 0,
          });
          continue;
        }

        // Duplicate active phone check within this batch unless Admin explicitly approves
        if (claimedNormalizedPhones.has(phoneCheck.normalized) && !alert.approveDuplicate) {
          tempStore.logEvent({
            companyId,
            action: 'duplicate_blocked',
            actorUid: req.authUser!.uid,
            targetUid: recipient.userId,
            departmentId: alert.departmentId,
            phone: phoneCheck.masked,
            details: `Duplicate phone blocked for alert ${alert.alertId}.`,
          });
          results.push({
            userId: recipient.userId,
            maskedPhone: phoneCheck.masked,
            status: 'skipped',
            reason: 'DUPLICATE_PHONE_CONFLICT',
            attempts: 0,
          });
          continue;
        }
        claimedNormalizedPhones.add(phoneCheck.normalized);

        if (alert.approveDuplicate) {
          tempStore.logEvent({
            companyId,
            action: 'duplicate_approved_temp',
            actorUid: req.authUser!.uid,
            targetUid: recipient.userId,
            departmentId: alert.departmentId,
            phone: phoneCheck.masked,
            details: `Admin approved duplicate-number send override for alert ${alert.alertId} (temporary log).`,
          });
        }

        const sendRes = await sendDepartmentAlertTemplate(
          {
            toPhone: phoneCheck.e164,
            departmentName: alert.departmentName,
            priority: alert.priority,
            sender: alert.sender,
            subject: alert.subject,
            summary: alert.summary,
            alertId: alert.alertId,
          },
          clientOpts()
        );

        const mappedStatus =
          sendRes.status === 'sent'
            ? 'sent'
            : sendRes.status === 'unconfigured'
              ? 'unconfigured'
              : sendRes.status === 'blocked_allowlist'
                ? 'blocked_allowlist'
                : 'failed';

        tempStore.recordDispatch({
          companyId,
          alertId: alert.alertId,
          departmentId: alert.departmentId,
          userId: recipient.userId,
          phone: phoneCheck.normalized,
          providerMessageId: sendRes.providerMessageId,
          status: mappedStatus,
          deliveryMode: sendRes.deliveryMode,
          attempts: sendRes.attempts,
          errorCode: sendRes.errorCode,
          errorDetails: sendRes.error,
        });

        tempStore.logEvent({
          companyId,
          action: sendRes.ok ? 'alert_sent' : 'alert_failed',
          actorUid: req.authUser!.uid,
          targetUid: recipient.userId,
          departmentId: alert.departmentId,
          phone: phoneCheck.masked,
          deliveryMode: sendRes.deliveryMode,
          details: sendRes.ok
            ? `Alert ${alert.alertId} accepted by Meta (${sendRes.providerMessageId}).`
            : `Alert ${alert.alertId} failed: ${sendRes.error || sendRes.status}.`,
        });

        results.push({
          userId: recipient.userId,
          maskedPhone: phoneCheck.masked,
          status: mappedStatus,
          reason: sendRes.ok ? undefined : sendRes.error || sendRes.status,
          providerMessageId: sendRes.providerMessageId || undefined,
          deliveryMode: sendRes.deliveryMode,
          attempts: sendRes.attempts,
        });
      }

      res.status(200).json({
        ok: true,
        alertId: alert.alertId,
        sentCount: results.filter((r) => r.status === 'sent').length,
        failedCount: results.filter((r) => r.status === 'failed').length,
        skippedCount: results.filter((r) => r.status === 'skipped').length,
        results,
        persistenceMode: PERSISTENCE_MODE,
        persistent: false,
        resetsOnRestart: true,
      });
    }
  );

  return router;
}
