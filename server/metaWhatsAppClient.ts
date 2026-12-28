import crypto from 'node:crypto';
import { maskPhoneNumber, validateEmployeeWhatsAppPhone } from '../src/utils/whatsappMapping';
import { normalizeRecipientPhone } from '../src/utils/phone';

export type MetaWhatsAppMode = 'test' | 'production';
export type MetaDeliveryMode = 'meta_auth_template' | 'meta_utility_template' | 'meta_hello_world' | 'test_24h_text' | 'test_mock';
export type MetaWebhookDeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed';

export interface MetaWhatsAppConfig {
  mode: MetaWhatsAppMode;
  graphVersion: string;
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
  appSecret: string;
  verifyToken: string;
  otpTemplateName: string;
  alertTemplateName: string;
  templateLanguage: string;
  testAllowedRecipients: string[];
  allowTestText: boolean;
  otpMockFallbackEnabled: boolean;
  timeoutMs: number;
}

export interface MetaWhatsAppConfigSummary {
  provider: 'meta_cloud';
  mode: MetaWhatsAppMode;
  graphVersion: string;
  configured: boolean;
  credentialsPresent: {
    accessToken: boolean;
    phoneNumberId: boolean;
    businessAccountId: boolean;
    appSecret: boolean;
    verifyToken: boolean;
  };
  phoneNumberIdMasked: string;
  businessAccountIdMasked: string;
  otpTemplateName: string;
  alertTemplateName: string;
  templateLanguage: string;
  webhookConfigured: boolean;
  testAllowlistCount: number;
  allowTestText: boolean;
  otpMockFallbackEnabled: boolean;
}

export interface MetaTemplateCheckResult {
  supported: boolean;
  checkedLive: boolean;
  templateName: string;
  expectedCategory: 'AUTHENTICATION' | 'UTILITY';
  status: string;
  category: string;
  reason: string;
}

export interface MetaSendResult {
  ok: boolean;
  status: 'sent' | 'failed' | 'unconfigured' | 'blocked_allowlist' | 'template_unavailable' | 'mock_sent';
  deliveryMode: MetaDeliveryMode;
  providerMessageId: string;
  maskedRecipient: string;
  attempts: number;
  httpStatus?: number;
  errorCode?: string;
  error?: string;
  templateName?: string;
  isMock: boolean;
}

export interface ParsedMetaWebhookStatus {
  providerMessageId: string;
  status: MetaWebhookDeliveryStatus;
  recipientMasked: string;
  timestamp: string;
  errorCode: string;
  errorTitle: string;
}

export interface MetaClientOptions {
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  maxRetries?: number;
  baseDelayMs?: number;
}

const VALID_GRAPH_VERSION_RE = /^v\d{1,2}\.\d{1,2}$/;

function maskIdentifier(raw: string): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value.length <= 4) return '••••';
  return `••••${value.slice(-4)}`;
}

function parseAllowlist(raw: string | undefined): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((entry) => normalizeRecipientPhone(entry))
        .filter((digits) => digits.length >= 7 && digits.length <= 15)
    )
  );
}

/**
 * Strips secrets, bearer tokens, query tokens, and raw phone digits from error strings.
 */
export function sanitizeMetaErrorText(raw: string, secrets: string[] = []): string {
  let text = String(raw || '').slice(0, 400);
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  text = text.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  text = text.replace(/access_token=[^&\s]+/gi, 'access_token=[REDACTED]');
  text = text.replace(/\b\d{6}\b/g, '[CODE]');
  return text.trim().slice(0, 260);
}

export function loadMetaWhatsAppConfig(env: NodeJS.ProcessEnv = process.env): MetaWhatsAppConfig {
  const rawMode = String(env.META_WHATSAPP_MODE || 'test').trim().toLowerCase();
  const mode: MetaWhatsAppMode = rawMode === 'production' ? 'production' : 'test';
  const rawVersion = String(env.META_WHATSAPP_GRAPH_VERSION || 'v21.0').trim();
  const graphVersion = VALID_GRAPH_VERSION_RE.test(rawVersion) ? rawVersion : 'v21.0';
  const timeoutRaw = Number(env.META_WHATSAPP_TIMEOUT_MS || 15000);
  const timeoutMs = Number.isFinite(timeoutRaw) ? Math.max(2000, Math.min(60000, timeoutRaw)) : 15000;

  return {
    mode,
    graphVersion,
    accessToken: String(env.META_WHATSAPP_ACCESS_TOKEN || '').trim(),
    phoneNumberId: String(env.META_WHATSAPP_PHONE_NUMBER_ID || '').trim(),
    businessAccountId: String(env.META_WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim(),
    appSecret: String(env.META_WHATSAPP_APP_SECRET || '').trim(),
    verifyToken: String(env.META_WHATSAPP_VERIFY_TOKEN || '').trim(),
    otpTemplateName: String(env.META_WHATSAPP_OTP_TEMPLATE_NAME || '').trim(),
    alertTemplateName: String(env.META_WHATSAPP_ALERT_TEMPLATE_NAME || (mode === 'test' ? 'hello_world' : '')).trim(),
    templateLanguage: String(env.META_WHATSAPP_TEMPLATE_LANG || 'en_US').trim() || 'en_US',
    testAllowedRecipients: parseAllowlist(env.META_WHATSAPP_TEST_ALLOWED_RECIPIENTS),
    // Free-form 24h test text is strictly disallowed in production regardless of env flag
    allowTestText: mode === 'test' && String(env.META_WHATSAPP_ALLOW_TEST_TEXT || '').trim().toLowerCase() === 'true',
    // Explicitly labeled mock OTP mode is strictly disallowed in production
    otpMockFallbackEnabled:
      mode === 'test' && String(env.META_WHATSAPP_OTP_MOCK_FALLBACK || 'true').trim().toLowerCase() !== 'false',
    timeoutMs,
  };
}

export function isMetaWhatsAppConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const cfg = loadMetaWhatsAppConfig(env);
  return Boolean(cfg.accessToken && cfg.phoneNumberId);
}

export function getMetaWhatsAppConfigSummary(env: NodeJS.ProcessEnv = process.env): MetaWhatsAppConfigSummary {
  const cfg = loadMetaWhatsAppConfig(env);
  return {
    provider: 'meta_cloud',
    mode: cfg.mode,
    graphVersion: cfg.graphVersion,
    configured: Boolean(cfg.accessToken && cfg.phoneNumberId),
    credentialsPresent: {
      accessToken: Boolean(cfg.accessToken),
      phoneNumberId: Boolean(cfg.phoneNumberId),
      businessAccountId: Boolean(cfg.businessAccountId),
      appSecret: Boolean(cfg.appSecret),
      verifyToken: Boolean(cfg.verifyToken),
    },
    phoneNumberIdMasked: maskIdentifier(cfg.phoneNumberId),
    businessAccountIdMasked: maskIdentifier(cfg.businessAccountId),
    otpTemplateName: cfg.otpTemplateName,
    alertTemplateName: cfg.alertTemplateName,
    templateLanguage: cfg.templateLanguage,
    webhookConfigured: Boolean(cfg.appSecret && cfg.verifyToken),
    testAllowlistCount: cfg.testAllowedRecipients.length,
    allowTestText: cfg.allowTestText,
    otpMockFallbackEnabled: cfg.otpMockFallbackEnabled,
  };
}

export function isRecipientAllowedInTestMode(normalizedPhone: string, config: MetaWhatsAppConfig): boolean {
  if (config.mode === 'production') return true;
  if (config.testAllowedRecipients.length === 0) return true;
  return config.testAllowedRecipients.includes(normalizeRecipientPhone(normalizedPhone));
}

function shouldRetryStatus(httpStatus?: number): boolean {
  if (!httpStatus) return true; // transient network/timeout error
  return httpStatus === 429 || (httpStatus >= 500 && httpStatus <= 599);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractMetaError(payload: unknown): { code: string; message: string } {
  const errObj = (payload as { error?: { code?: number | string; message?: string; error_data?: { details?: string } } })?.error;
  if (!errObj) return { code: '', message: '' };
  const code = errObj.code !== undefined ? String(errObj.code) : '';
  const details = errObj.error_data?.details ? ` (${errObj.error_data.details})` : '';
  return { code, message: `${errObj.message || 'Meta Graph API error'}${details}` };
}

function extractWamid(payload: unknown): string {
  const messages = (payload as { messages?: Array<{ id?: unknown }> })?.messages;
  const firstId = messages?.[0]?.id;
  return typeof firstId === 'string' ? firstId.trim() : '';
}

async function postGraphMessage(
  config: MetaWhatsAppConfig,
  body: Record<string, unknown>,
  options: MetaClientOptions
): Promise<{
  ok: boolean;
  httpStatus?: number;
  providerMessageId: string;
  attempts: number;
  errorCode?: string;
  error?: string;
}> {
  const fetchFn = options.fetchFn || fetch;
  const sleepFn = options.sleepFn || defaultSleep;
  const maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 2));
  const baseDelayMs = Math.max(10, Math.min(5000, options.baseDelayMs ?? 300));
  const url = `https://graph.facebook.com/${config.graphVersion}/${encodeURIComponent(config.phoneNumberId)}/messages`;
  const secrets = [config.accessToken, config.appSecret, config.verifyToken];

  let lastStatus: number | undefined;
  let lastErrorCode = '';
  let lastError = 'Unable to reach Meta WhatsApp Cloud API.';

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.timeoutMs),
      });

      const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      lastStatus = response.status;

      if (response.ok) {
        const wamid = extractWamid(payload);
        if (!wamid) {
          return {
            ok: false,
            httpStatus: response.status,
            providerMessageId: '',
            attempts: attempt,
            error: 'Meta Graph API returned HTTP 200 without a message ID (wamid).',
          };
        }
        return {
          ok: true,
          httpStatus: response.status,
          providerMessageId: wamid,
          attempts: attempt,
        };
      }

      const metaErr = extractMetaError(payload);
      lastErrorCode = metaErr.code;
      lastError = sanitizeMetaErrorText(metaErr.message || `Meta Graph API error (${response.status}).`, secrets);

      if (!shouldRetryStatus(response.status) || attempt > maxRetries) {
        return {
          ok: false,
          httpStatus: response.status,
          providerMessageId: '',
          attempts: attempt,
          errorCode: lastErrorCode,
          error: lastError,
        };
      }
    } catch (err) {
      lastStatus = undefined;
      lastErrorCode = 'NETWORK_ERROR';
      lastError = sanitizeMetaErrorText(err instanceof Error ? err.message : 'Network error calling Meta Graph API.', secrets);
      if (attempt > maxRetries) {
        return {
          ok: false,
          providerMessageId: '',
          attempts: attempt,
          errorCode: lastErrorCode,
          error: lastError,
        };
      }
    }

    await sleepFn(baseDelayMs * Math.pow(2, attempt - 1));
  }

  return {
    ok: false,
    httpStatus: lastStatus,
    providerMessageId: '',
    attempts: maxRetries + 1,
    errorCode: lastErrorCode,
    error: lastError,
  };
}

/**
 * Checks whether the configured Meta WhatsApp Business Account (WABA) has an APPROVED
 * message template matching the expected category (AUTHENTICATION or UTILITY).
 */
export async function checkWabaTemplateSupport(
  templateName: string,
  expectedCategory: 'AUTHENTICATION' | 'UTILITY',
  options: MetaClientOptions = {}
): Promise<MetaTemplateCheckResult> {
  const cfg = loadMetaWhatsAppConfig(options.env);
  const cleanName = String(templateName || '').trim();
  if (!cleanName) {
    return {
      supported: false,
      checkedLive: false,
      templateName: '',
      expectedCategory,
      status: 'MISSING',
      category: '',
      reason: `No ${expectedCategory} template name is configured.`,
    };
  }
  if (!cfg.accessToken || !cfg.businessAccountId) {
    return {
      supported: false,
      checkedLive: false,
      templateName: cleanName,
      expectedCategory,
      status: 'UNCONFIGURED',
      category: '',
      reason: 'Meta access token or WABA ID is not configured on the backend; live template check skipped.',
    };
  }

  const fetchFn = options.fetchFn || fetch;
  const url =
    `https://graph.facebook.com/${cfg.graphVersion}/${encodeURIComponent(cfg.businessAccountId)}/message_templates` +
    `?name=${encodeURIComponent(cleanName)}&fields=name,status,category,language`;

  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      data?: Array<{ name?: string; status?: string; category?: string; language?: string }>;
    };
    if (!response.ok) {
      const metaErr = extractMetaError(payload);
      return {
        supported: false,
        checkedLive: true,
        templateName: cleanName,
        expectedCategory,
        status: `HTTP_${response.status}`,
        category: '',
        reason: sanitizeMetaErrorText(metaErr.message || 'Failed to inspect WABA message templates.', [cfg.accessToken]),
      };
    }

    const match = (payload.data || []).find(
      (tpl) => String(tpl.name || '').toLowerCase() === cleanName.toLowerCase()
    );
    if (!match) {
      return {
        supported: false,
        checkedLive: true,
        templateName: cleanName,
        expectedCategory,
        status: 'NOT_FOUND',
        category: '',
        reason: `Template "${cleanName}" was not found in the configured WABA.`,
      };
    }

    const status = String(match.status || '').toUpperCase();
    const category = String(match.category || '').toUpperCase();
    const ok = status === 'APPROVED' && category === expectedCategory;

    return {
      supported: ok,
      checkedLive: true,
      templateName: cleanName,
      expectedCategory,
      status,
      category,
      reason: ok
        ? `Template "${cleanName}" is APPROVED as ${category}.`
        : `Template "${cleanName}" has status=${status} category=${category}; expected APPROVED ${expectedCategory}.`,
    };
  } catch (err) {
    return {
      supported: false,
      checkedLive: true,
      templateName: cleanName,
      expectedCategory,
      status: 'NETWORK_ERROR',
      category: '',
      reason: sanitizeMetaErrorText(err instanceof Error ? err.message : 'Network error checking template.', [cfg.accessToken]),
    };
  }
}

function truncateParam(value: string, maxLen: number): string {
  return String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen) || '-';
}

/**
 * Sends Meta's pre-approved `hello_world` (en_US) template for initial test-number validation.
 */
export async function sendHelloWorldTestMessage(
  toPhone: string,
  options: MetaClientOptions = {}
): Promise<MetaSendResult> {
  const cfg = loadMetaWhatsAppConfig(options.env);
  const check = validateEmployeeWhatsAppPhone(toPhone);
  if (!check.valid) {
    return {
      ok: false,
      status: 'failed',
      deliveryMode: 'meta_hello_world',
      providerMessageId: '',
      maskedRecipient: '',
      attempts: 0,
      error: check.error || 'Invalid recipient phone number.',
      isMock: false,
    };
  }
  if (!cfg.accessToken || !cfg.phoneNumberId) {
    return {
      ok: false,
      status: 'unconfigured',
      deliveryMode: 'meta_hello_world',
      providerMessageId: '',
      maskedRecipient: check.masked,
      attempts: 0,
      error: 'Meta WhatsApp Cloud API credentials are not configured on the backend.',
      isMock: false,
    };
  }
  if (!isRecipientAllowedInTestMode(check.normalized, cfg)) {
    return {
      ok: false,
      status: 'blocked_allowlist',
      deliveryMode: 'meta_hello_world',
      providerMessageId: '',
      maskedRecipient: check.masked,
      attempts: 0,
      error: 'Recipient is not in META_WHATSAPP_TEST_ALLOWED_RECIPIENTS for test mode.',
      isMock: false,
    };
  }

  const res = await postGraphMessage(
    cfg,
    {
      messaging_product: 'whatsapp',
      to: check.normalized,
      type: 'template',
      template: {
        name: 'hello_world',
        language: { code: 'en_US' },
      },
    },
    options
  );

  return {
    ok: res.ok,
    status: res.ok ? 'sent' : 'failed',
    deliveryMode: 'meta_hello_world',
    providerMessageId: res.providerMessageId,
    maskedRecipient: check.masked,
    attempts: res.attempts,
    httpStatus: res.httpStatus,
    errorCode: res.errorCode,
    error: res.error,
    templateName: 'hello_world',
    isMock: false,
  };
}

/**
 * Sends a 6-digit OTP verification code using an approved Meta AUTHENTICATION template.
 * If Meta credentials or an approved AUTHENTICATION template are unavailable in test mode:
 * - Uses 24h free-form test text only when META_WHATSAPP_ALLOW_TEST_TEXT=true.
 * - Otherwise reports clearly labeled test_mock/template_unavailable so nothing falsely claims delivery.
 */
export async function sendAuthenticationOtpTemplate(
  input: { toPhone: string; otpCode: string; ttlMinutes: number },
  options: MetaClientOptions = {}
): Promise<MetaSendResult> {
  const cfg = loadMetaWhatsAppConfig(options.env);
  const check = validateEmployeeWhatsAppPhone(input.toPhone);
  if (!check.valid) {
    return {
      ok: false,
      status: 'failed',
      deliveryMode: 'meta_auth_template',
      providerMessageId: '',
      maskedRecipient: '',
      attempts: 0,
      error: check.error || 'Invalid recipient phone number.',
      isMock: false,
    };
  }

  if (!/^\d{6}$/.test(String(input.otpCode || ''))) {
    return {
      ok: false,
      status: 'failed',
      deliveryMode: 'meta_auth_template',
      providerMessageId: '',
      maskedRecipient: check.masked,
      attempts: 0,
      error: 'OTP code must be 6 digits.',
      isMock: false,
    };
  }

  if (!isRecipientAllowedInTestMode(check.normalized, cfg)) {
    return {
      ok: false,
      status: 'blocked_allowlist',
      deliveryMode: 'meta_auth_template',
      providerMessageId: '',
      maskedRecipient: check.masked,
      attempts: 0,
      error: 'Recipient is not in META_WHATSAPP_TEST_ALLOWED_RECIPIENTS for test mode.',
      isMock: false,
    };
  }

  const hasCredentials = Boolean(cfg.accessToken && cfg.phoneNumberId);
  const hasAuthTemplate = Boolean(cfg.otpTemplateName);

  // Path 1: Official Meta Authentication template
  if (hasCredentials && hasAuthTemplate) {
    const res = await postGraphMessage(
      cfg,
      {
        messaging_product: 'whatsapp',
        to: check.normalized,
        type: 'template',
        template: {
          name: cfg.otpTemplateName,
          language: { code: cfg.templateLanguage },
          components: [
            {
              type: 'body',
              parameters: [{ type: 'text', text: input.otpCode }],
            },
            {
              type: 'button',
              sub_type: 'url',
              index: '0',
              parameters: [{ type: 'text', text: input.otpCode }],
            },
          ],
        },
      },
      options
    );
    return {
      ok: res.ok,
      status: res.ok ? 'sent' : 'failed',
      deliveryMode: 'meta_auth_template',
      providerMessageId: res.providerMessageId,
      maskedRecipient: check.masked,
      attempts: res.attempts,
      httpStatus: res.httpStatus,
      errorCode: res.errorCode,
      error: res.error,
      templateName: cfg.otpTemplateName,
      isMock: false,
    };
  }

  // Path 2: Test-mode 24h customer-service window free-form text fallback (blocked in production)
  if (cfg.mode === 'test' && hasCredentials && cfg.allowTestText) {
    const res = await postGraphMessage(
      cfg,
      {
        messaging_product: 'whatsapp',
        to: check.normalized,
        type: 'text',
        text: {
          preview_url: false,
          body: `Inbox2WhatsApp (TEST MODE) verification code: ${input.otpCode}. Valid for ${input.ttlMinutes} minutes. Do not share this code.`,
        },
      },
      options
    );
    return {
      ok: res.ok,
      status: res.ok ? 'sent' : 'failed',
      deliveryMode: 'test_24h_text',
      providerMessageId: res.providerMessageId,
      maskedRecipient: check.masked,
      attempts: res.attempts,
      httpStatus: res.httpStatus,
      errorCode: res.errorCode,
      error: res.error,
      isMock: false,
    };
  }

  // Path 3: Clearly labeled test/mock delivery mode (never pretends Meta delivered it)
  if (cfg.mode === 'test' && cfg.otpMockFallbackEnabled) {
    return {
      ok: true,
      status: 'mock_sent',
      deliveryMode: 'test_mock',
      providerMessageId: `mock_otp_${crypto.randomBytes(8).toString('hex')}`,
      maskedRecipient: check.masked,
      attempts: 1,
      error: !hasCredentials
        ? 'MOCK TEST MODE: Meta Cloud API credentials are not configured. No WhatsApp message was sent.'
        : 'MOCK TEST MODE: META_WHATSAPP_OTP_TEMPLATE_NAME is not configured. No Authentication template message was sent.',
      isMock: true,
    };
  }

  return {
    ok: false,
    status: !hasCredentials ? 'unconfigured' : 'template_unavailable',
    deliveryMode: 'meta_auth_template',
    providerMessageId: '',
    maskedRecipient: check.masked,
    attempts: 0,
    error: !hasCredentials
      ? 'Meta WhatsApp Cloud API credentials are not configured.'
      : 'Approved META_WHATSAPP_OTP_TEMPLATE_NAME is required for OTP delivery.',
    isMock: false,
  };
}

/**
 * Sends a department email alert through Meta Cloud API using an approved Utility template.
 * In test mode, also supports `hello_world` or explicit `test_24h_text` (strictly blocked in production).
 */
export async function sendDepartmentAlertTemplate(
  input: {
    toPhone: string;
    departmentName: string;
    priority: string;
    sender: string;
    subject: string;
    summary: string;
    alertId: string;
  },
  options: MetaClientOptions = {}
): Promise<MetaSendResult> {
  const cfg = loadMetaWhatsAppConfig(options.env);
  const check = validateEmployeeWhatsAppPhone(input.toPhone);
  if (!check.valid) {
    return {
      ok: false,
      status: 'failed',
      deliveryMode: 'meta_utility_template',
      providerMessageId: '',
      maskedRecipient: '',
      attempts: 0,
      error: check.error || 'Invalid recipient phone number.',
      isMock: false,
    };
  }

  if (!cfg.accessToken || !cfg.phoneNumberId) {
    return {
      ok: false,
      status: 'unconfigured',
      deliveryMode: 'meta_utility_template',
      providerMessageId: '',
      maskedRecipient: check.masked,
      attempts: 0,
      error: 'Meta WhatsApp Cloud API credentials are not configured on the backend.',
      isMock: false,
    };
  }

  if (!isRecipientAllowedInTestMode(check.normalized, cfg)) {
    return {
      ok: false,
      status: 'blocked_allowlist',
      deliveryMode: 'meta_utility_template',
      providerMessageId: '',
      maskedRecipient: check.masked,
      attempts: 0,
      error: 'Recipient is not in META_WHATSAPP_TEST_ALLOWED_RECIPIENTS for test mode.',
      isMock: false,
    };
  }

  if (cfg.mode === 'test' && cfg.allowTestText && cfg.alertTemplateName === 'hello_world') {
    const bodyText = [
      `[Inbox2WhatsApp TEST ALERT]`,
      `Dept: ${truncateParam(input.departmentName, 60)}`,
      `Priority: ${truncateParam(input.priority, 24)}`,
      `From: ${truncateParam(input.sender, 80)}`,
      `Subject: ${truncateParam(input.subject, 120)}`,
      `Summary: ${truncateParam(input.summary, 280)}`,
      `Please open Inbox2WhatsApp to acknowledge.`,
    ].join('\n');

    const res = await postGraphMessage(
      cfg,
      {
        messaging_product: 'whatsapp',
        to: check.normalized,
        type: 'text',
        text: { preview_url: false, body: bodyText },
      },
      options
    );
    return {
      ok: res.ok,
      status: res.ok ? 'sent' : 'failed',
      deliveryMode: 'test_24h_text',
      providerMessageId: res.providerMessageId,
      maskedRecipient: check.masked,
      attempts: res.attempts,
      httpStatus: res.httpStatus,
      errorCode: res.errorCode,
      error: res.error,
      isMock: false,
    };
  }

  if (!cfg.alertTemplateName) {
    return {
      ok: false,
      status: 'template_unavailable',
      deliveryMode: 'meta_utility_template',
      providerMessageId: '',
      maskedRecipient: check.masked,
      attempts: 0,
      error: 'META_WHATSAPP_ALERT_TEMPLATE_NAME is not configured.',
      isMock: false,
    };
  }

  if (cfg.mode === 'test' && cfg.alertTemplateName === 'hello_world') {
    return sendHelloWorldTestMessage(check.normalized, options);
  }

  const res = await postGraphMessage(
    cfg,
    {
      messaging_product: 'whatsapp',
      to: check.normalized,
      type: 'template',
      template: {
        name: cfg.alertTemplateName,
        language: { code: cfg.templateLanguage },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: truncateParam(input.departmentName, 60) },
              { type: 'text', text: truncateParam(input.priority, 24) },
              { type: 'text', text: truncateParam(input.sender, 80) },
              { type: 'text', text: truncateParam(input.subject, 120) },
              { type: 'text', text: truncateParam(input.summary, 280) },
            ],
          },
        ],
      },
    },
    options
  );

  return {
    ok: res.ok,
    status: res.ok ? 'sent' : 'failed',
    deliveryMode: 'meta_utility_template',
    providerMessageId: res.providerMessageId,
    maskedRecipient: check.masked,
    attempts: res.attempts,
    httpStatus: res.httpStatus,
    errorCode: res.errorCode,
    error: res.error,
    templateName: cfg.alertTemplateName,
    isMock: false,
  };
}

/**
 * Verifies Meta webhook challenge GET requests using constant-time token comparison.
 */
export function verifyMetaWebhookChallenge(
  query: Record<string, unknown>,
  expectedVerifyToken: string
): { ok: boolean; challenge: string } {
  const mode = String(query['hub.mode'] || '').trim();
  const token = String(query['hub.verify_token'] || '').trim();
  const challenge = String(query['hub.challenge'] || '').trim();
  const expected = String(expectedVerifyToken || '').trim();

  if (mode !== 'subscribe' || !expected || !token || !challenge) {
    return { ok: false, challenge: '' };
  }

  const tokenBuf = Buffer.from(token, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (tokenBuf.length !== expectedBuf.length) {
    return { ok: false, challenge: '' };
  }
  const matches = crypto.timingSafeEqual(tokenBuf, expectedBuf);
  return { ok: matches, challenge: matches ? challenge : '' };
}

/**
 * Verifies Meta webhook POST payloads via HMAC-SHA256 `X-Hub-Signature-256` against raw body bytes.
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer | string | undefined,
  signatureHeader: string | undefined,
  appSecret: string | undefined
): boolean {
  const secret = String(appSecret || '').trim();
  const header = String(signatureHeader || '').trim();
  if (!secret || !header.startsWith('sha256=') || rawBody === undefined) {
    return false;
  }

  const receivedHex = header.slice('sha256='.length).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(receivedHex)) {
    return false;
  }

  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const expectedHex = crypto.createHmac('sha256', secret).update(bodyBuf).digest('hex');

  const receivedBuf = Buffer.from(receivedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (receivedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(receivedBuf, expectedBuf);
}

/**
 * Safely extracts WhatsApp delivery status events from a verified Meta webhook payload.
 * Never logs raw payloads, full phone numbers, or message text.
 */
export function parseMetaWebhookStatuses(payload: unknown): ParsedMetaWebhookStatus[] {
  const root = payload as {
    object?: unknown;
    entry?: Array<{
      changes?: Array<{
        field?: unknown;
        value?: {
          statuses?: Array<{
            id?: unknown;
            status?: unknown;
            timestamp?: unknown;
            recipient_id?: unknown;
            errors?: Array<{ code?: unknown; title?: unknown }>;
          }>;
        };
      }>;
    }>;
  };

  if (!root || root.object !== 'whatsapp_business_account' || !Array.isArray(root.entry)) {
    return [];
  }

  const allowedStatuses = new Set<MetaWebhookDeliveryStatus>(['sent', 'delivered', 'read', 'failed']);
  const results: ParsedMetaWebhookStatus[] = [];

  for (const entry of root.entry) {
    if (!Array.isArray(entry?.changes)) continue;
    for (const change of entry.changes) {
      if (change?.field !== 'messages') continue;
      const statuses = change.value?.statuses;
      if (!Array.isArray(statuses)) continue;
      for (const item of statuses) {
        const wamid = typeof item?.id === 'string' ? item.id.trim() : '';
        const statusRaw = typeof item?.status === 'string' ? item.status.trim().toLowerCase() : '';
        if (!wamid || !allowedStatuses.has(statusRaw as MetaWebhookDeliveryStatus)) continue;

        const tsNum = Number(item.timestamp);
        const timestamp =
          Number.isFinite(tsNum) && tsNum > 0
            ? new Date(tsNum * 1000).toISOString()
            : new Date().toISOString();
        const firstError = Array.isArray(item.errors) ? item.errors[0] : undefined;

        results.push({
          providerMessageId: wamid.slice(0, 160),
          status: statusRaw as MetaWebhookDeliveryStatus,
          recipientMasked: typeof item.recipient_id === 'string' ? maskPhoneNumber(item.recipient_id) : '',
          timestamp,
          errorCode: firstError?.code !== undefined ? String(firstError.code).slice(0, 32) : '',
          errorTitle: typeof firstError?.title === 'string' ? firstError.title.slice(0, 160) : '',
        });
      }
    }
  }

  return results;
}
