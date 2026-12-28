import { AdportError, providerFailure } from '@adport/core';
import { providerLabel } from './providers';

const PROVIDER_PATTERN = /\b(google|meta|facebook|tiktok|apple|microsoft|reddit|snapchat|spotify|pinterest|linkedin|x)\b/i;
const GOOGLE_ACCOUNT_ACCESS_PATTERN = /\b(user_permission_denied|caller does not have permission|user doesn't have permission|login-customer-id)\b/i;
const HTTP_PATTERN = /HTTP\s+(\d{3})|\((\d{3})\)/;

/**
 * Turn a provider failure into text that is safe to show in the browser: no
 * echoed tokens, no CLI instructions, no raw upstream bodies. The full error
 * is still available server-side for logging.
 */
export function describeProviderError(error: unknown, fallbackProvider?: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  const providerMatch = raw.match(PROVIDER_PATTERN)?.[1]?.toLowerCase();
  const provider = providerMatch === 'facebook' ? 'meta' : providerMatch ?? fallbackProvider;
  const label = provider ? providerLabel(provider) : 'The provider';
  const status = raw.match(HTTP_PATTERN);
  const code = status?.[1] ?? status?.[2];
  if (provider === 'google' && GOOGLE_ACCOUNT_ACCESS_PATTERN.test(raw)) {
    return `${label} account access failed${code ? ` (HTTP ${code})` : ''}. The selected customer is not reachable through its Google Ads manager account. Reconnect to refresh the account hierarchy.`;
  }
  const kind = providerFailure(raw);
  if (kind === 'permission') {
    return `${label} denied this request${code ? ` (HTTP ${code})` : ''}. Check API application approval, advertising permissions, and account access. Reauthorization alone may not resolve it.`;
  }
  if (kind === 'authorization') {
    return `${label} rejected the stored grant${code ? ` (HTTP ${code})` : ''}. It is invalid, expired, or revoked. Open Connections and re-authorize ${label}.`;
  }
  if (kind === 'rate_limit') return `${label} reached a request limit. Try again later.`;
  if (kind === 'temporary') return `${label} is temporarily unavailable. Retry in a moment.`;
  if (error instanceof AdportError && error.code === 'PROVIDER_ERROR') {
    return `${label} request failed${code ? ` (HTTP ${code})` : ''}. Retry in a moment; if it persists, re-authorize ${label} in Connections.`;
  }
  if (/No ad providers/i.test(raw)) return 'No ad platform is connected yet.';
  return `${label} read failed${code ? ` (HTTP ${code})` : ''}. Retry in a moment.`;
}
