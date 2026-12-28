import { AdportError, errorCode, googleQuotaExceeded, isRefusedStatus, noAnswer, renewGoogleAccess, statusCode, trackWriteRequest } from '@adport/core';

export interface GtmCredentials { clientId: string; clientSecret: string; refreshToken: string }
export type GtmResource = Record<string, unknown>;
export const GTM_API_BASE = 'https://tagmanager.googleapis.com/tagmanager/v2';
const resourcePaths = [
  /^accounts$/,
  /^accounts\/\d+\/containers$/,
  /^accounts\/\d+\/containers\/\d+(?::snippet)?$/,
  /^accounts\/\d+\/containers\/\d+\/workspaces$/,
  /^accounts\/\d+\/containers\/\d+\/workspaces\/\d+(?:\/status|:create_version)?$/,
  /^accounts\/\d+\/containers\/\d+\/workspaces\/\d+\/(?:tags|triggers|variables)(?:\/\d+)?$/,
  /^accounts\/\d+\/containers\/\d+\/version_headers$/,
  /^accounts\/\d+\/containers\/\d+\/versions:live$/,
  /^accounts\/\d+\/containers\/\d+\/versions\/\d+(?::publish)?$/,
];

/** Fixed-origin REST client. Paths are constructed from validated numeric IDs, never caller URLs. */
export class GtmClient {
  private accessToken?: { token: string; expiresAt: number };
  constructor(private readonly credentials: GtmCredentials, private readonly fetchImpl: typeof fetch = fetch) {}

  async request(path: string, method = 'GET', body?: unknown, query: Record<string, string> = {}): Promise<GtmResource> {
    if (!resourcePaths.some(pattern => pattern.test(path))) {
      throw new AdportError('INVALID_INPUT', 'Invalid Google Tag Manager resource path.');
    }
    if (!this.accessToken || this.accessToken.expiresAt <= Date.now()) {
      this.accessToken = await renewGoogleAccess('Google Tag Manager', this.credentials, this.fetchImpl);
    }
    const params = new URLSearchParams(query);
    const refuse = method === 'GET' ? undefined : trackWriteRequest();
    const response = await this.fetchImpl(`${GTM_API_BASE}/${path}${params.size ? `?${params}` : ''}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${this.accessToken.token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => undefined);
    const result = await response?.json().catch(() => undefined) as GtmResource | undefined;
    if (response && !response.ok) {
      const error = result?.error as { errors?: Array<{ reason?: unknown }> } | undefined;
      const reasons = Array.isArray(error?.errors) ? error.errors.flatMap(item => errorCode(item?.reason) ?? []) : [];
      if (error && typeof error === 'object' && isRefusedStatus(response.status)) refuse?.(reasons.length ? reasons : [statusCode(response.status)]);
      // Upstream response bodies may contain custom code or private configuration.
      throw new AdportError('PROVIDER_ERROR', failure(response.status, googleQuotaExceeded(response.status, result), method), { status: response.status });
    }
    if (!result) throw refuse ? new AdportError('PROVIDER_ERROR', 'Google Tag Manager did not send a complete answer (network error or timeout). The change may have been applied.') : noAnswer('Google Tag Manager');
    return result;
  }
}

/** Quota windows: https://developers.google.com/tag-platform/tag-manager/api/v2/limits-quotas. */
function failure(status: number, quotaExceeded: boolean, method: string): string {
  if (quotaExceeded) {
    return `The Google Tag Manager request quota is used up (HTTP ${status}). Wait two minutes before the next request. The daily quota starts again at midnight Pacific time.`;
  }
  if (status >= 500) return `Google Tag Manager is temporarily unavailable (HTTP ${status}).${method === 'GET' ? ' Try again later.' : ''}`;
  return `Google Tag Manager API request failed (HTTP ${status}). Check GTM permissions, API enablement and the requested resource.`;
}
