import { z } from 'zod';
import { AdportError } from '../errors.js';

/** PostHog Cloud API hosts. Ingestion hosts (us.i / eu.i) do not serve the private API. */
export const POSTHOG_CLOUD_HOSTS = { us: 'https://us.posthog.com', eu: 'https://eu.posthog.com' } as const;
export type PostHogRegion = keyof typeof POSTHOG_CLOUD_HOSTS;

const CLOUD_ALIASES: Record<string, string> = {
  'us.posthog.com': POSTHOG_CLOUD_HOSTS.us, 'app.posthog.com': POSTHOG_CLOUD_HOSTS.us, 'us.i.posthog.com': POSTHOG_CLOUD_HOSTS.us,
  'eu.posthog.com': POSTHOG_CLOUD_HOSTS.eu, 'eu.i.posthog.com': POSTHOG_CLOUD_HOSTS.eu,
};

/**
 * Normalized PostHog API base URL: `us`/`eu` select PostHog Cloud, otherwise an
 * https self-hosted origin plus optional sub-path, without a trailing slash.
 */
export function normalizePostHogHost(value: string): string {
  const raw = value.trim();
  const region = raw.toLowerCase();
  if (region === 'us' || region === 'eu') return POSTHOG_CLOUD_HOSTS[region];
  let url: URL;
  try { url = new URL(raw); } catch { throw new AdportError('INVALID_INPUT', 'POSTHOG_HOST must be us, eu or an absolute https URL, e.g. https://posthog.example.com.'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || raw.includes('?') || raw.includes('#')) {
    throw new AdportError('INVALID_INPUT', 'POSTHOG_HOST must be an https URL without credentials, query or fragment.');
  }
  const cloud = CLOUD_ALIASES[url.hostname.toLowerCase()];
  if (cloud) return cloud;
  if (url.hostname.toLowerCase().endsWith('.posthog.com')) throw new AdportError('INVALID_INPUT', 'Use us or eu for PostHog Cloud.');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

/** PostHog project IDs are positive integers. */
export function posthogProjectId(value: unknown): string {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^[1-9]\d{0,15}$/.test(String(value).trim()))
    throw new AdportError('INVALID_INPUT', 'PostHog requires a positive numeric project ID.');
  return String(value).trim();
}

export const posthogHost = z.string().min(1).max(2048).transform((value, ctx) => {
  try { return normalizePostHogHost(value); }
  catch (error) { ctx.addIssue({ code: 'custom', message: (error as Error).message }); return z.NEVER; }
});
