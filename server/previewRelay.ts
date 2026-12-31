import type { NextFunction, Request, Response } from 'express';
import { normalizeCorsOrigin } from './cors';

export const DEFAULT_RAILWAY_BACKEND_ORIGIN = 'https://inbox2whatsapp-production.up.railway.app';

interface RelayRouteSpec {
  method: 'GET' | 'POST';
  path: string;
  timeoutMs: number;
}

const ALLOWED_RELAY_ROUTES: readonly RelayRouteSpec[] = [
  { method: 'GET', path: '/api/admin/access', timeoutMs: 20_000 },
  { method: 'GET', path: '/api/admin/whatsapp/diagnostics', timeoutMs: 55_000 },
  { method: 'POST', path: '/api/admin/whatsapp/diagnostics', timeoutMs: 55_000 },
  { method: 'GET', path: '/api/whatsapp/status', timeoutMs: 20_000 },
  { method: 'GET', path: '/api/whatsapp/qr', timeoutMs: 20_000 },
  { method: 'POST', path: '/api/whatsapp/connect', timeoutMs: 35_000 },
  { method: 'POST', path: '/api/whatsapp/pairing-code', timeoutMs: 135_000 },
  { method: 'POST', path: '/api/whatsapp/disconnect', timeoutMs: 35_000 },
  { method: 'POST', path: '/api/whatsapp/send', timeoutMs: 110_000 },
  { method: 'POST', path: '/api/whatsapp/test-message', timeoutMs: 110_000 },
];

const PRIVATE_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|169\.254\.\d+\.\d+)$/i;

function isAiStudioPreviewAppUrl(appUrl: string | undefined): boolean {
  const origin = normalizeCorsOrigin(appUrl);
  if (!origin) return false;
  try {
    const hostname = new URL(origin).hostname.toLowerCase();
    return /^ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9.-]+\.run\.app$/.test(hostname);
  } catch {
    return false;
  }
}

export function resolvePreviewRelayTarget(options: {
  nodeEnv?: string;
  appUrl?: string;
  explicitTarget?: string;
  allowLocalTargetForTest?: boolean;
} = {}): string | null {
  const nodeEnv = (options.nodeEnv ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
  // Never activate the preview relay in production (Railway runs NODE_ENV=production).
  if (nodeEnv === 'production') {
    return null;
  }

  const appUrl = options.appUrl ?? process.env.APP_URL;
  const appOrigin = normalizeCorsOrigin(appUrl);
  const rawExplicit = (options.explicitTarget ?? process.env.PREVIEW_API_PROXY_TARGET ?? '').trim();

  let candidate: string | null = null;
  if (rawExplicit) {
    candidate = normalizeCorsOrigin(rawExplicit);
  } else if (isAiStudioPreviewAppUrl(appUrl)) {
    candidate = DEFAULT_RAILWAY_BACKEND_ORIGIN;
  }

  if (!candidate) return null;

  try {
    const parsed = new URL(candidate);
    if (!options.allowLocalTargetForTest) {
      if (parsed.protocol !== 'https:') return null;
      if (PRIVATE_HOST_RE.test(parsed.hostname)) return null;
    }
    // Self-loop guard: never proxy back to the same origin.
    if (appOrigin && parsed.origin === appOrigin) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function matchRelayRoute(method: string, fullPath: string): RelayRouteSpec | null {
  const cleanMethod = method.toUpperCase();
  const pathOnly = fullPath.split('?')[0];
  return ALLOWED_RELAY_ROUTES.find((r) => r.method === cleanMethod && r.path === pathOnly) || null;
}

function buildDiagnosticsQueryString(req: Request): string {
  const params = new URLSearchParams();
  if (req.query?.probeNetwork === 'false') params.set('probeNetwork', 'false');
  else if (req.query?.probeNetwork === 'true') params.set('probeNetwork', 'true');
  if (req.query?.probeBrowser === 'true') params.set('probeBrowser', 'true');
  else if (req.query?.probeBrowser === 'false') params.set('probeBrowser', 'false');
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Preview-only relay that forwards authenticated admin and WhatsApp pairing/status
 * requests to the existing deployed Railway backend while preserving the caller's
 * exact Firebase ID token (zero auth bypass, zero local credential exposure).
 */
export function createPreviewBackendRelay(options: {
  targetOrigin?: string | null;
  fetchImpl?: typeof fetch;
  allowLocalTargetForTest?: boolean;
} = {}) {
  const doFetch = options.fetchImpl ?? fetch;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const targetOrigin =
      options.targetOrigin !== undefined
        ? options.targetOrigin
        : resolvePreviewRelayTarget({ allowLocalTargetForTest: options.allowLocalTargetForTest });

    if (!targetOrigin) {
      next();
      return;
    }

    const requestPath = (req.originalUrl || req.url || '').split('?')[0];
    const spec = matchRelayRoute(req.method, requestPath);
    if (!spec) {
      next();
      return;
    }

    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
    if (!authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        error: 'Authentication required. Please sign in.',
        code: 'FIREBASE_AUTH_MISSING',
      });
      return;
    }

    const querySuffix = spec.path === '/api/admin/whatsapp/diagnostics' && spec.method === 'GET'
      ? buildDiagnosticsQueryString(req)
      : '';
    const upstreamUrl = `${targetOrigin}${spec.path}${querySuffix}`;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: authHeader,
    };
    let body: string | undefined;
    if (spec.method === 'POST') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(req.body && typeof req.body === 'object' ? req.body : {});
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), spec.timeoutMs);
    try {
      const upstream = await doFetch(upstreamUrl, {
        method: spec.method,
        headers,
        body,
        signal: controller.signal,
      });

      res.setHeader('Cache-Control', 'no-store');
      const rawText = await upstream.text();
      if (!rawText.trim()) {
        res.status(upstream.status).json({});
        return;
      }
      try {
        const parsed = JSON.parse(rawText) as unknown;
        res.status(upstream.status).json(parsed);
      } catch {
        res.status(502).json({
          error: 'Upstream Railway backend returned a non-JSON response.',
        });
      }
    } catch (err) {
      const isAbort = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
      res.status(isAbort ? 504 : 502).json({
        error: isAbort
          ? 'Timed out waiting for the Railway backend response.'
          : 'Unable to reach the deployed Railway backend from the preview server.',
      });
    } finally {
      clearTimeout(timer);
    }
  };
}
