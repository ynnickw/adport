import { AdportError, googleQuotaExceeded, noAnswer, providerFailure, renewGoogleAccess } from '@adport/core';

export interface AnalyticsCredentials { clientId: string; clientSecret: string; refreshToken: string }
export type Resource = Record<string, unknown>;
const services = {
  admin: { name: 'Google Analytics', origin: 'https://analyticsadmin.googleapis.com/v1beta/', get: /^(?:accountSummaries|properties\/\d+\/keyEvents)$/, post: /^$/ },
  data: { name: 'Google Analytics', origin: 'https://analyticsdata.googleapis.com/v1beta/', get: /^$/, post: /^properties\/\d+:runReport$/ },
  search: { name: 'Google Search Console', origin: 'https://www.googleapis.com/webmasters/v3/', get: /^sites(?:\/[^/]+(?:\/sitemaps)?)?$/, post: /^sites\/[^/]+\/searchAnalytics\/query$/ },
  inspection: { name: 'Google Search Console', origin: 'https://searchconsole.googleapis.com/v1/', get: /^$/, post: /^urlInspection\/index:inspect$/ },
} as const;

/** Only documented read endpoints are reachable, including POST-based reporting queries. */
export class AnalyticsClient {
  private access?: { token: string; expiresAt: number };
  constructor(private readonly credentials: AnalyticsCredentials, private readonly fetchImpl: typeof fetch = fetch) {}
  async request(service: keyof typeof services, path: string, body?: unknown, query: Record<string, string> = {}): Promise<Resource> {
    const api = services[service];
    if (!(body === undefined ? api.get : api.post).test(path) || !path) throw new AdportError('INVALID_INPUT', 'Unsupported analytics read endpoint.');
    if (!this.access || this.access.expiresAt <= Date.now()) {
      this.access = await renewGoogleAccess(api.name, this.credentials, this.fetchImpl)
        .catch((error: AdportError) => { throw providerFailure(error) === 'authorization' ? new AdportError('NOT_CONNECTED', error.message, error.details) : error; });
    }
    const params = new URLSearchParams(query);
    const response = await this.fetchImpl(`${api.origin}${path}${params.size ? `?${params}` : ''}`, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${this.access.token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => undefined);
    const result = await response?.json().catch(() => undefined) as Resource | undefined;
    if (response?.status === 401) throw new AdportError('NOT_CONNECTED', 'Google analytics authorization is no longer valid. Reconnect this analytics source.');
    if (response && !response.ok) {
      const advice = googleQuotaExceeded(response.status, result) ? 'The request quota is used up. Try again later.'
        : response.status >= 500 ? 'Google is temporarily unavailable. Try again later.' : 'Check API enablement, property access and requested fields.';
      throw new AdportError('PROVIDER_ERROR', `Google analytics read failed (HTTP ${response.status}). ${advice}`, { status: response.status });
    }
    if (!result) throw noAnswer(api.name);
    return result;
  }
}
