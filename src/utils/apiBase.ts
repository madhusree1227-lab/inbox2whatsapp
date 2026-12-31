export function normalizeApiBaseUrl(rawBaseUrl: string | undefined): string {
  if (!rawBaseUrl || typeof rawBaseUrl !== 'string') return '';
  const trimmed = rawBaseUrl.trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (parsed.username || parsed.password) return '';
    const pathname = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${pathname}`;
  } catch {
    return '';
  }
}

export function resolveApiBaseUrl(envBaseUrl?: string): string {
  const configured =
    envBaseUrl !== undefined
      ? envBaseUrl
      : (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) || '';
  return normalizeApiBaseUrl(configured);
}

export function buildApiUrl(path: string, envBaseUrl?: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const base = resolveApiBaseUrl(envBaseUrl);
  return base ? `${base}${cleanPath}` : cleanPath;
}
