import { AdportError, errorCode, FILE_TIMEOUT_MS, isRefusedStatus, OAuthGrant, oauthTokenSchema, openReceipt, REQUEST_TIMEOUT_MS, requestOAuthToken, signReceipt, statusCode, trackWriteRequest, unansweredBy } from '@adport/core';
import { createHmac } from 'node:crypto';
import { z } from 'zod';

export const SPOTIFY_API_BASE = 'https://api-partner.spotify.com/ads/v3/';
export const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
export interface SpotifyCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  onRefreshToken?: (refreshToken: string) => Promise<void>;
}

export function buildSpotifyAuthUrl(clientId: string, redirectUri: string, state: string): string {
  // Ads API access is granted to the app, not through Web API music scopes.
  return `https://accounts.spotify.com/authorize/?${new URLSearchParams({
    client_id: clientId, response_type: 'code', redirect_uri: redirectUri, state,
  })}`;
}

export async function exchangeSpotifyCode(input: { clientId: string; clientSecret: string; code: string; redirectUri: string }, fetchImpl: typeof fetch = fetch): Promise<string> {
  const token = await requestOAuthToken('Spotify', SPOTIFY_TOKEN_URL, oauthTokenSchema, input, new URLSearchParams({ grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri }), fetchImpl);
  if (!token.refresh_token) throw new AdportError('PROVIDER_ERROR', 'spotify: OAuth exchange did not return a refresh token');
  return token.refresh_token;
}

export const httpStatus = (error: unknown): number | undefined => error instanceof AdportError ? (error.details as { http_status?: number } | undefined)?.http_status : undefined;
/** Spotify refused the request. For a conflict (409) it gives a reason too. */
export const isRefusal = (error: unknown): boolean => {
  const status = httpStatus(error);
  return status !== undefined && (status === 409 || isRefusedStatus(status));
};

export class SpotifyAdsClient {
  private readonly grant: OAuthGrant;
  constructor(private readonly credentials: SpotifyCredentials, private readonly fetchImpl: typeof fetch = fetch) {
    this.grant = new OAuthGrant(
      credentials.refreshToken,
      refreshToken => requestOAuthToken('Spotify', SPOTIFY_TOKEN_URL, oauthTokenSchema, credentials, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }), fetchImpl),
      credentials.onRefreshToken,
    );
  }

  measurementReceipt(value: Record<string, unknown>): string {
    return signReceipt(value, payload => this.measurementReceiptMac(payload));
  }
  verifyMeasurementReceipt(receipt: string): unknown {
    return openReceipt(receipt, payload => this.measurementReceiptMac(payload), 4096, 'spotify: invalid measurement resource receipt');
  }
  private measurementReceiptMac(payload: string): Buffer {
    // Stable across OAuth refresh rotation; every use also rechecks native account/business access.
    const key = createHmac('sha256', this.credentials.clientSecret).update(`adport:spotify:measurement:v1:${this.credentials.clientId}`).digest();
    return createHmac('sha256', key).update(payload).digest();
  }

  async get<T>(path: string, schema: z.ZodType<T>, params = new URLSearchParams()): Promise<T> {
    return this.request(path, 'GET', schema, undefined, params);
  }
  async mutate<T>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown, schema: z.ZodType<T>, params = new URLSearchParams()): Promise<T> {
    return this.request(path, method, schema, body, params);
  }
  async upload<T>(path: string, body: FormData, schema: z.ZodType<T>): Promise<T> {
    return this.request(path, 'POST', schema, body);
  }

  /** Conversions go to a host of their own with a key of their own. Spotify documents no answer, so only the status counts. */
  async events(key: string, connectionId: string, events: unknown[]): Promise<void> {
    const refuse = trackWriteRequest();
    const response = await this.fetchImpl('https://capi.spotify.com/capi-direct/events/', {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ conversion_events: { capi_connection_id: connectionId, events } }), redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (response.ok) return;
    if (isRefusedStatus(response.status)) refuse([statusCode(response.status)]);
    const reason = (await response.text().catch(() => '')).replaceAll(key, '[redacted]').replace(/\s+/g, ' ').slice(0, 500);
    const advice = response.status === 401 || response.status === 403 ? ' A new CAPI credential can need 20 minutes before Spotify accepts it.' : '';
    throw new AdportError('PROVIDER_ERROR', `spotify: HTTP ${response.status}.${advice}${reason ? ` ${reason}` : ''}`, { http_status: response.status });
  }

  private async request<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', schema: z.ZodType<T>, body?: unknown, params = new URLSearchParams(), retry = true): Promise<T> {
    // Resource paths are built from schema-checked IDs. Reject foreign URLs,
    // absolute paths, queries and dot segments before sending any credentials.
    if (!/^[a-z_]+(?:\/[a-zA-Z0-9_-]+)*$/.test(path)) throw new AdportError('INVALID_INPUT', 'spotify: invalid API resource path');
    const url = new URL(path, SPOTIFY_API_BASE);
    url.search = params.toString();
    const token = await this.grant.accessToken();
    // Estimates and the check of a draft are POST requests that change nothing.
    const reads = method === 'GET' || path.startsWith('estimates/') || (body as { action?: unknown } | undefined)?.action === 'VALIDATE';
    const refuse = reads ? undefined : trackWriteRequest(), unanswered = unansweredBy('Spotify', refuse);
    const response = await this.fetchImpl(url.href, {
      method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(body instanceof FormData ? FILE_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
    }).catch(unanswered);
    if (response.status === 401 && method === 'GET' && retry) {
      if (this.grant.token?.access_token === token) this.grant.token = undefined;
      return this.request(path, method, schema, body, params, false);
    }
    if (!response.ok) {
      const advice = response.status === 403 ? ' Check Ads API terms/allowlisting and ad-account permissions; reauthorization alone may not help.' : '';
      const details: Record<string, unknown> = { http_status: response.status };
      const errors = z.object({ messages: z.array(z.string().max(2000)).max(30).optional(), sp_trace_id: z.uuid().optional(), error_codes: z.array(z.object({ code: z.string().max(200), definition: z.string().max(2000).optional() })).max(30).optional() });
      const parsed = errors.safeParse(await response.json().catch(() => undefined));
      if (parsed.success && (parsed.data.messages || parsed.data.sp_trace_id || parsed.data.error_codes) && isRefusedStatus(response.status)) {
        const codes = parsed.data.error_codes?.flatMap(error => errorCode(error.code) ?? []) ?? [];
        refuse?.(codes.length ? codes : [statusCode(response.status)]);
      }
      if ([400, 404, 409, 422].includes(response.status)) {
        if (parsed.success) {
          const redact = (value: string) => [this.credentials.clientId, this.credentials.clientSecret, this.credentials.refreshToken, this.grant.refreshToken, token].reduce((text, secret) => secret ? text.replaceAll(secret, '[redacted]') : text, value);
          if (parsed.data.messages) details.messages = parsed.data.messages.map(redact);
          if (parsed.data.sp_trace_id) details.sp_trace_id = parsed.data.sp_trace_id;
          if (parsed.data.error_codes) details.error_codes = parsed.data.error_codes.map(error => ({ code: redact(error.code), ...(error.definition ? { definition: redact(error.definition) } : {}) }));
        }
      }
      const messages = Array.isArray(details.messages) ? ` ${details.messages.join('; ')}` : '';
      throw new AdportError('PROVIDER_ERROR', `spotify: HTTP ${response.status}.${advice}${messages}`, details);
    }
    const parsed = schema.safeParse(response.status === 204 ? undefined : await response.json().catch(unanswered));
    if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'spotify: malformed API response', { api_path: path, response_issues: parsed.error.issues.map(issue => ({ path: issue.path, code: issue.code })) });
    return parsed.data;
  }
}
