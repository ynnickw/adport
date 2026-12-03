import { z } from 'zod';
import { AdportError } from '../errors.js';

export const PLAUSIBLE_CLOUD_URL = 'https://plausible.io';

/** Normalized Plausible base URL: https origin plus optional sub-path, no trailing slash. Empty means Plausible Cloud. */
export function normalizePlausibleUrl(value: string | undefined): string {
  const raw = value?.trim() ?? '';
  if (!raw) return PLAUSIBLE_CLOUD_URL;
  let url: URL;
  try { url = new URL(raw); } catch { throw new AdportError('INVALID_INPUT', 'PLAUSIBLE_URL must be an absolute https URL, e.g. https://plausible.example.com.'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || raw.includes('?') || raw.includes('#')) {
    throw new AdportError('INVALID_INPUT', 'PLAUSIBLE_URL must be an https URL without credentials, query or fragment.');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
export const plausibleBaseUrl = z.string().max(2048).optional().transform((value, ctx) => {
  try { return normalizePlausibleUrl(value); }
  catch (error) { ctx.addIssue({ code: 'custom', message: (error as Error).message }); return z.NEVER; }
});
