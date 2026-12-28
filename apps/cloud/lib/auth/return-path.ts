import type { CONFIRM_EMAIL_MESSAGE, LoginErrorCode } from './login-notices';

export const REQUEST_PATH_HEADER = 'x-adport-request-path';

export function safeDashboardReturnPath(value: FormDataEntryValue | null): string {
  const path = safeReturnPath(value);
  const pathname = new URL(path, 'https://adport.invalid').pathname;
  return pathname === '/dashboard' || pathname.startsWith('/dashboard/') ? path : '/dashboard';
}

// Page state that means the same in every project. Everything else names a record or a result of one project.
const SHARED_PAGE_STATE = new Set(['filter', 'range', 'from', 'to', 'show', 'view', 'billing', 'plan', 'agency']);

function sharedDashboardPath(value: string | null): string {
  const url = new URL(safeDashboardReturnPath(value), 'https://adport.invalid');
  for (const key of [...url.searchParams.keys()]) if (!SHARED_PAGE_STATE.has(key)) url.searchParams.delete(key);
  return url.pathname + url.search;
}

/** The current page for another project, without state that belongs to the project the user leaves. */
export function projectSwitchPath(value: string): string {
  const url = new URL(safeReturnPath(value), 'https://adport.invalid');
  if (url.pathname !== '/onboarding') return sharedDashboardPath(value);
  return '/onboarding?' + new URLSearchParams({ resume: '1', return_to: sharedDashboardPath(url.searchParams.get('return_to')) });
}

export function safeReturnPath(value: FormDataEntryValue | null): string {
  const path = typeof value === 'string' ? value : '';
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return '/dashboard';
  try {
    const parsed = new URL(path, 'https://adport.invalid');
    // Resolving dot segments can leave a leading "//", which a browser reads as another host.
    if (parsed.origin !== 'https://adport.invalid' || parsed.pathname.startsWith('//')) return '/dashboard';
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/dashboard';
  }
}

export function loginPath(returnTo: string, notice: { error: LoginErrorCode } | { message: typeof CONFIRM_EMAIL_MESSAGE }, mode?: 'signin' | 'signup'): string {
  const query = new URLSearchParams(notice);
  if (mode === 'signup') query.set('mode', 'signup');
  if (returnTo !== '/dashboard') query.set('return_to', returnTo);
  return `/login?${query}`;
}
