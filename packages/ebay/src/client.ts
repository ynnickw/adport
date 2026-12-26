import { gunzipSync } from 'node:zlib';
import { AdportError, isRefusedStatus, statusCode, trackWriteRequest } from '@adport/core';
import { z } from 'zod';

// OAuth contract verified 2026-12 against
// https://developer.ebay.com/api-docs/static/oauth-consent-request.html,
// https://developer.ebay.com/api-docs/static/oauth-auth-code-grant-request.html and
// https://developer.ebay.com/api-docs/static/oauth-refresh-token-request.html.
// Scope URIs are identical in Sandbox and Production.
/** API scopes; refresh requests ask for these, a subset of the consent scopes, so older grants keep refreshing. */
export const EBAY_SCOPES = [
  'https://api.ebay.com/oauth/api_scope/sell.marketing',
  'https://api.ebay.com/oauth/api_scope/sell.marketing.readonly',
  'https://api.ebay.com/oauth/api_scope/sell.account.readonly',
] as const;
/** Lets the connector read the seller's immutable eBay user ID, which marketplace account deletion notices carry. */
export const EBAY_IDENTITY_SCOPE = 'https://api.ebay.com/oauth/api_scope/commerce.identity.readonly';
export const EBAY_CONSENT_SCOPES = [...EBAY_SCOPES, EBAY_IDENTITY_SCOPE] as const;
/** Client credentials (application token) scope for public resources such as notification public keys. */
export const EBAY_APPLICATION_SCOPE = 'https://api.ebay.com/oauth/api_scope';

export type EbayEnvironment = 'production' | 'sandbox';
// The Identity API is served from the apiz hosts (commerce_identity_v1_oas3.json).
export const EBAY_HOSTS = {
  production: { api: 'https://api.ebay.com', auth: 'https://auth.ebay.com', identity: 'https://apiz.ebay.com' },
  sandbox: { api: 'https://api.sandbox.ebay.com', auth: 'https://auth.sandbox.ebay.com', identity: 'https://apiz.sandbox.ebay.com' },
} as const satisfies Record<EbayEnvironment, { api: string; auth: string; identity: string }>;

const BASES = { marketing: '/sell/marketing/v1/', account: '/sell/account/v1/' } as const;
export type EbayApi = keyof typeof BASES;

export interface EbayApplication {
  clientId: string;
  clientSecret: string;
  environment?: EbayEnvironment;
}
export interface EbayCredentials extends EbayApplication {
  refreshToken: string;
}

export function ebayEnvironment(value: string | undefined): EbayEnvironment {
  const normalized = (value ?? 'production').trim().toLowerCase();
  if (normalized === 'production' || normalized === 'sandbox') return normalized;
  throw new AdportError('INVALID_INPUT', 'ebay: environment must be production or sandbox');
}

/** The consent redirect; `redirect_uri` is the application's RuName, not a URL. */
export function buildEbayAuthUrl(input: { clientId: string; ruName: string; state: string; environment?: EbayEnvironment; prompt?: 'login' }): string {
  const url = new URL('/oauth2/authorize', EBAY_HOSTS[input.environment ?? 'production'].auth);
  url.search = new URLSearchParams({
    client_id: input.clientId, redirect_uri: input.ruName, response_type: 'code', scope: EBAY_CONSENT_SCOPES.join(' '), state: input.state,
    ...(input.prompt ? { prompt: input.prompt } : {}),
  }).toString();
  return url.href;
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().positive().optional(),
  token_type: z.string().optional(),
});
const tokenErrorSchema = z.object({ error: z.string().max(100), error_description: z.string().max(500).optional() });

async function tokenRequest(app: EbayApplication, body: URLSearchParams, fetchImpl: typeof fetch) {
  const url = new URL('/identity/v1/oauth2/token', EBAY_HOSTS[app.environment ?? 'production'].api);
  let response: Response;
  try {
    response = await fetchImpl(url.href, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body, redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new AdportError('PROVIDER_ERROR', 'ebay: the OAuth token request failed before a response was received. Check connectivity and retry.');
  }
  const raw: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const failure = tokenErrorSchema.safeParse(raw);
    const code = failure.success ? failure.data.error : undefined;
    const advice = code === 'invalid_grant'
      ? ' The refresh token or authorization code is expired, revoked or belongs to another application. Reconnect with `adport connect ebay`.'
      : code === 'invalid_client' ? ' Check the eBay App ID (client ID), Cert ID (client secret) and environment.' : '';
    throw new AdportError('PROVIDER_ERROR', `ebay: OAuth ${body.get('grant_type')} failed (HTTP ${response.status}${code ? `, ${code}` : ''}).${advice}`, {
      http_status: response.status, ...(code ? { provider_code: code } : {}),
    });
  }
  const parsed = tokenSchema.safeParse(raw);
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'ebay: malformed OAuth token response');
  return parsed.data;
}

/**
 * Authorization code grant: returns the long-lived refresh token and its expiry, plus the
 * short-lived access token for immediate calls such as getEbayUserId. Never store the access token.
 */
export async function exchangeEbayCode(input: EbayApplication & { ruName: string; code: string }, fetchImpl: typeof fetch = fetch) {
  const token = await tokenRequest(input, new URLSearchParams({ grant_type: 'authorization_code', code: input.code, redirect_uri: input.ruName }), fetchImpl);
  if (!token.refresh_token) throw new AdportError('PROVIDER_ERROR', 'ebay: the authorization code grant did not return a refresh token');
  return {
    refreshToken: token.refresh_token,
    ...(token.refresh_token_expires_in ? { refreshTokenExpiresAt: Math.floor(Date.now() / 1000) + token.refresh_token_expires_in } : {}),
    accessToken: token.access_token,
  };
}

/** Client credentials grant: an application token for public resources (for example notification public keys). */
export async function requestEbayApplicationToken(app: EbayApplication, fetchImpl: typeof fetch = fetch): Promise<{ accessToken: string; expiresAt: number }> {
  const token = await tokenRequest(app, new URLSearchParams({ grant_type: 'client_credentials', scope: EBAY_APPLICATION_SCOPE }), fetchImpl);
  return { accessToken: token.access_token, expiresAt: Date.now() + token.expires_in * 1000 };
}

const userSchema = z.looseObject({ userId: z.string().min(1).max(256) });

/**
 * Commerce Identity getUser (GET /commerce/identity/v1/user/ on the apiz host) with a User access token that
 * carries commerce.identity.readonly. Returns the immutable eBay user ID; the username is mutable and ignored.
 */
export async function getEbayUserId(input: { accessToken: string; environment?: EbayEnvironment }, fetchImpl: typeof fetch = fetch): Promise<string> {
  const url = new URL('/commerce/identity/v1/user/', EBAY_HOSTS[input.environment ?? 'production'].identity);
  let response: Response;
  try {
    response = await fetchImpl(url.href, {
      headers: { authorization: `Bearer ${input.accessToken}`, accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new AdportError('PROVIDER_ERROR', 'ebay: the Identity API request failed before a response was received. Check connectivity and retry.');
  }
  if (!response.ok) {
    throw new AdportError('PROVIDER_ERROR', `ebay: Identity getUser failed (HTTP ${response.status}).${response.status === 401 || response.status === 403
      ? ' The grant lacks the commerce.identity.readonly scope; enable it for the keyset and reconnect.' : ''}`, { http_status: response.status });
  }
  const parsed = userSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'ebay: Identity getUser returned no user ID');
  return parsed.data.userId;
}

type Params = Record<string, string | undefined>;
export interface EbayRequest {
  params?: Params;
  body?: unknown;
  /** Sent only where eBay documents it (the Account API eligibility call). */
  marketplaceId?: string;
}
export interface EbayResponse<T> { status: number; data: T; location?: string }

const apiErrorSchema = z.looseObject({
  errorId: z.number().int().optional(),
  message: z.string().optional(),
  longMessage: z.string().optional(),
  category: z.string().optional(),
});
const apiErrorsSchema = z.looseObject({ errors: z.array(apiErrorSchema).optional() });

/** Error IDs from the Marketing and Account API contracts that need seller action rather than a retry. */
const ADVICE: Record<number, string> = {
  35077: 'The seller is not eligible for Promoted Listings on this marketplace. Run ebay_advertising_eligibility for the reason.',
  35078: 'The seller is not eligible for Promoted Listings on this marketplace. Run ebay_advertising_eligibility for the reason.',
  35089: 'Priority (cost-per-click) campaigns are invite-only for this seller.',
  35061: 'eBay is still syncing this campaign; retry in a few minutes.',
  35063: 'The campaign is ending; eBay allows no updates until it ends.',
  36168: 'eBay limits daily budget changes; retry tomorrow.',
  36170: 'eBay allows 15 daily budget changes per campaign per day; retry tomorrow.',
  36408: 'The seller must accept eBay\'s new Promoted Listings pricing policy in Seller Hub before this campaign can be updated.',
};

const REFUSALS: Record<number, string> = {
  35077: 'SELLER_NOT_ELIGIBLE', 35078: 'SELLER_NOT_ELIGIBLE', 35089: 'PRIORITY_CAMPAIGNS_ARE_INVITE_ONLY', 35061: 'CAMPAIGN_IS_STILL_SYNCING', 35063: 'CAMPAIGN_IS_ENDING',
  36168: 'DAILY_BUDGET_CHANGE_LIMIT_REACHED', 36170: 'DAILY_BUDGET_CHANGE_LIMIT_REACHED', 36408: 'NEW_PRICING_POLICY_NOT_ACCEPTED',
};

export class EbayClient {
  private token?: { value: string; expiresAt: number };
  private refreshing?: Promise<string>;
  readonly environment: EbayEnvironment;
  constructor(private readonly credentials: EbayCredentials, private readonly fetchImpl: typeof fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))) {
    if (!credentials.clientId.trim() || !credentials.clientSecret.trim() || !credentials.refreshToken.trim()) {
      throw new AdportError('INVALID_INPUT', 'ebay: client ID, client secret and refresh token are required');
    }
    this.environment = credentials.environment ?? 'production';
  }

  wait(ms: number): Promise<void> { return this.sleep(ms); }

  async get<T>(api: EbayApi, path: string, schema: z.ZodType<T>, request: EbayRequest = {}): Promise<T> {
    return (await this.send(api, 'GET', path, request, schema)).data;
  }

  async post<T>(api: EbayApi, path: string, schema: z.ZodType<T>, body?: unknown): Promise<EbayResponse<T>> {
    return this.send(api, 'POST', path, { body }, schema);
  }

  async put<T>(api: EbayApi, path: string, schema: z.ZodType<T>, body: unknown): Promise<EbayResponse<T>> {
    return this.send(api, 'PUT', path, { body }, schema);
  }

  async delete<T>(api: EbayApi, path: string, schema: z.ZodType<T>): Promise<EbayResponse<T>> {
    return this.send(api, 'DELETE', path, {}, schema);
  }

  /** Report files are gzip-compressed TSV (`.tsv.gz`); decompress when the transport has not already done so. */
  async download(path: string): Promise<string> {
    const response = await this.raw('marketing', 'GET', path, {}, 'text/tab-separated-values, application/octet-stream');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const data = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
    return new TextDecoder('utf-8').decode(data);
  }

  private url(api: EbayApi, path: string, params: Params = {}): URL {
    if (!/^[a-z_]+(?:\/[A-Za-z0-9_.-]+)*$/.test(path)) throw new AdportError('INVALID_INPUT', 'ebay: invalid API resource path');
    const url = new URL(BASES[api] + path, EBAY_HOSTS[this.environment].api);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
    return url;
  }

  private redact(value: string): string {
    const secrets = [this.credentials.clientSecret, this.credentials.refreshToken, this.token?.value].filter((secret): secret is string => Boolean(secret));
    return secrets.reduce((text, secret) => text.replaceAll(secret, '[redacted]'), value).slice(0, 1000);
  }

  private async send<T>(api: EbayApi, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, request: EbayRequest, schema: z.ZodType<T>): Promise<EbayResponse<T>> {
    const response = await this.raw(api, method, path, request, 'application/json');
    const text = await response.text();
    let raw: unknown;
    try { raw = text ? JSON.parse(text) : undefined; } catch { raw = undefined; }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new AdportError('PROVIDER_ERROR', `ebay: malformed API response for ${path}`, {
        http_status: response.status, response_issues: parsed.error.issues.slice(0, 20).map(issue => ({ path: issue.path, code: issue.code })),
      });
    }
    const location = response.headers.get('location') ?? undefined;
    return { status: response.status, data: parsed.data, ...(location ? { location } : {}) };
  }

  private async raw(api: EbayApi, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, request: EbayRequest, accept: string, retry = true): Promise<Response> {
    const url = this.url(api, path, request.params);
    const token = await this.accessToken();
    // Reports are requested with POST and change nothing.
    const refuse = method === 'GET' || path === 'ad_report_task' ? undefined : trackWriteRequest();
    let response: Response;
    try {
      response = await this.fetchImpl(url.href, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept,
          ...(request.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(request.marketplaceId ? { 'x-ebay-c-marketplace-id': request.marketplaceId } : {}),
        },
        ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
        redirect: 'error', signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new AdportError('PROVIDER_ERROR', `ebay: request failed before a response was received. Check connectivity${method !== 'GET' ? ' and reconcile the change in Seller Hub before retrying' : ''}.`);
    }
    // eBay rejects an expired User access token with 401 before acting, so one refresh and retry is safe.
    if (response.status === 401 && retry) {
      if (this.token?.value === token) this.token = undefined;
      refuse?.([statusCode(401)]);
      return this.raw(api, method, path, request, accept, false);
    }
    if (response.ok) return response;
    const body = apiErrorsSchema.safeParse(await response.json().catch(() => undefined));
    const errors = body.success ? body.data.errors ?? [] : [];
    const first = errors.find(error => error.errorId !== undefined) ?? errors[0];
    const message = first?.longMessage || first?.message;
    // eBay answers 409 when a business rule rejects a change. The category APPLICATION marks its own faults.
    if (errors.length && errors.every(error => error.category?.toUpperCase() !== 'APPLICATION') && (isRefusedStatus(response.status) || response.status === 409)) {
      refuse?.(errors.map(error => error.errorId === undefined ? statusCode(response.status) : REFUSALS[error.errorId] ?? ([400, 409].includes(response.status) ? `ERROR_${error.errorId}` : statusCode(response.status))));
    }
    const advice = (first?.errorId !== undefined ? ADVICE[first.errorId] : undefined)
      ?? (response.status === 401 ? 'Reconnect eBay; the grant was revoked or lacks the required scopes.'
        : response.status === 403 ? 'The grant lacks permission for this operation; reconnect with the sell.marketing and sell.account.readonly scopes.'
          : response.status === 429 ? 'eBay rate limit reached (Promoted Listings reports allow 200 report calls per hour per seller); retry later.' : '');
    throw new AdportError('PROVIDER_ERROR', `ebay: HTTP ${response.status}${first?.errorId !== undefined ? ` (error ${first.errorId})` : ''}.${message ? ` ${this.redact(message)}` : ''}${advice ? ` ${advice}` : ''}`, {
      http_status: response.status,
      ...(first?.errorId !== undefined ? { provider_code: String(first.errorId) } : {}),
    });
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    this.refreshing ??= this.refresh().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    // eBay does not rotate refresh tokens; the refresh response carries only the new access token.
    const token = await tokenRequest(this.credentials, new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: this.credentials.refreshToken, scope: EBAY_SCOPES.join(' '),
    }), this.fetchImpl);
    this.token = { value: token.access_token, expiresAt: Date.now() + token.expires_in * 1000 };
    return token.access_token;
  }
}
