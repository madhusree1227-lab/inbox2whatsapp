import type { NextFunction, Request, Response } from 'express';

export const DEFAULT_ALLOWED_CORS_ORIGINS = [
  'https://inbox2whatsapp-production.up.railway.app',
  'https://ais-dev-xfmon2bsgd3iuhcoeabsas-511362436863.asia-southeast1.run.app',
  'https://ais-pre-xfmon2bsgd3iuhcoeabsas-511362436863.asia-southeast1.run.app',
] as const;

const ALLOWED_METHODS = 'GET, POST, PUT, DELETE, OPTIONS';
const ALLOWED_HEADERS = 'Authorization, Content-Type, Accept, X-Gmail-Access-Token';

export function normalizeCorsOrigin(raw: string | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!trimmed || trimmed === '*') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildAllowedCorsOrigins(options: {
  extraEnv?: string;
  appUrl?: string;
  defaults?: readonly string[];
} = {}): Set<string> {
  const allowed = new Set<string>();
  const baseList = options.defaults ?? DEFAULT_ALLOWED_CORS_ORIGINS;
  for (const item of baseList) {
    const normalized = normalizeCorsOrigin(item);
    if (normalized) allowed.add(normalized);
  }

  const appOrigin = normalizeCorsOrigin(options.appUrl ?? process.env.APP_URL);
  if (appOrigin) allowed.add(appOrigin);

  const rawExtra = options.extraEnv ?? process.env.ALLOWED_CORS_ORIGINS ?? '';
  for (const part of rawExtra.split(/[,;\n\r]+/)) {
    const normalized = normalizeCorsOrigin(part);
    if (normalized) allowed.add(normalized);
  }

  return allowed;
}

/**
 * Strict allowlist CORS middleware for authenticated /api routes.
 * Never emits wildcard Access-Control-Allow-Origin: *.
 */
export function createApiCorsMiddleware(allowedOrigins?: Set<string>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const rawOrigin = req.headers.origin;
    const origin = normalizeCorsOrigin(typeof rawOrigin === 'string' ? rawOrigin : undefined);
    const activeAllowlist = allowedOrigins ?? buildAllowedCorsOrigins();

    if (typeof rawOrigin === 'string' && rawOrigin.trim().length > 0) {
      res.setHeader('Vary', 'Origin');
    }

    if (origin && activeAllowlist.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', ALLOWED_METHODS);
      res.setHeader('Access-Control-Allow-Headers', ALLOWED_HEADERS);
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
      return;
    }

    if (req.method === 'OPTIONS') {
      if (typeof rawOrigin === 'string' && rawOrigin.trim().length > 0) {
        res.status(403).json({ error: 'Origin not allowed.' });
        return;
      }
      res.status(204).end();
      return;
    }

    next();
  };
}
