export const HOME_ROUTE = '/';
export const PRIVACY_ROUTE = '/privacy';

export function normalizePathname(rawPathname: string): string {
  const withoutQuery = rawPathname.split('?')[0].split('#')[0].trim();
  if (!withoutQuery || withoutQuery === '/') {
    return '/';
  }
  const collapsed = withoutQuery.replace(/\/+$/, '').toLowerCase();
  return collapsed || '/';
}

export function isPrivacyRoute(pathname: string): boolean {
  return normalizePathname(pathname) === PRIVACY_ROUTE;
}
