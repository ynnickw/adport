import { AdportError, providerFailure } from '@adport/core';
import { providerLabel } from './providers';

const PROVIDER_PATTERN = /\b(google|meta|facebook|tiktok|apple|microsoft|reddit|snapchat|spotify|pinterest|linkedin|x)\b/i;
const GOOGLE_ACCOUNT_ACCESS_PATTERN = /\b(user_permission_denied|caller does not have permission|user doesn't have permission|login-customer-id)\b/i;
const HTTP_PATTERN = /HTTP\s+(\d{3})|\((\d{3})\)/;

export const PROVIDER_ERROR_REASONS = ['account_access', 'permission', 'authorization', 'rate_limit', 'temporary', 'request', 'not_connected', 'read'] as const;

export interface ProviderErrorSummary {
  provider?: string;
  reason: (typeof PROVIDER_ERROR_REASONS)[number];
  status?: string;
}

/** Reduce a provider failure to its reason, without any text from the provider. */
export function summarizeProviderError(error: unknown, fallbackProvider?: string): ProviderErrorSummary {
  const raw = error instanceof Error ? error.message : String(error);
  const providerMatch = raw.match(PROVIDER_PATTERN)?.[1]?.toLowerCase();
  const provider = providerMatch === 'facebook' ? 'meta' : providerMatch ?? fallbackProvider;
  const http = raw.match(HTTP_PATTERN);
  const status = http?.[1] ?? http?.[2];
  if (provider === 'google' && GOOGLE_ACCOUNT_ACCESS_PATTERN.test(raw)) return { provider, reason: 'account_access', status };
  const kind = providerFailure(raw);
  if (kind !== 'unknown') return { provider, reason: kind, status };
  if (error instanceof AdportError && error.code === 'PROVIDER_ERROR') return { provider, reason: 'request', status };
  if (/No ad providers/i.test(raw)) return { provider, reason: 'not_connected', status };
  return { provider, reason: 'read', status };
}

export function providerErrorText({ provider, reason, status }: ProviderErrorSummary): string {
  const label = provider ? providerLabel(provider) : 'The provider';
  const code = status ? ` (HTTP ${status})` : '';
  switch (reason) {
    case 'account_access': return `${label} account access failed${code}. The selected customer is not reachable through its Google Ads manager account. Reconnect to refresh the account hierarchy.`;
    case 'permission': return `${label} denied this request${code}. Check API application approval, advertising permissions, and account access. Reauthorization alone may not resolve it.`;
    case 'authorization': return `${label} rejected the stored grant${code}. It is invalid, expired, or revoked. Open Connections and re-authorize ${label}.`;
    case 'rate_limit': return `${label} reached a request limit. Try again later.`;
    case 'temporary': return `${label} is temporarily unavailable. Retry in a moment.`;
    case 'request': return `${label} request failed${code}. Retry in a moment; if it persists, re-authorize ${label} in Connections.`;
    case 'not_connected': return 'No ad platform is connected yet.';
    case 'read': return `${label} read failed${code}. Retry in a moment.`;
  }
}

/**
 * Turn a provider failure into text that is safe to show in the browser: no
 * echoed tokens, no CLI instructions, no raw upstream bodies. The full error
 * is still available server-side for logging.
 */
export function describeProviderError(error: unknown, fallbackProvider?: string): string {
  return providerErrorText(summarizeProviderError(error, fallbackProvider));
}
