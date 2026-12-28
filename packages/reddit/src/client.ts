import { AdportError, asRecord, isRefusedStatus, noAnswer, oauthAnswer, OAuthGrant, type OAuthToken, oauthTokenSchema, openReceipt, safeJson, signReceipt, statusCode, trackWriteRequest, unansweredBy } from '@adport/core';
import { createHmac } from 'node:crypto';
import { z } from 'zod';

export interface RedditCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** Reddit requires an honest, uniquely identifying User-Agent on every request. */
  userAgent: string;
  onRefreshToken?: (refreshToken: string) => Promise<void>;
}

export const REDDIT_API_VERSION = 'v3';
export const REDDIT_API_BASE = `https://ads-api.reddit.com/api/${REDDIT_API_VERSION}`;
export const REDDIT_TOKEN_URL = 'https://www.reddit.com/api/v1/access_token';

/** Reddit may leave out the lifetime. */
const tokenSchema = oauthTokenSchema.extend({ expires_in: z.number().positive().default(3600), refresh_token: oauthTokenSchema.shape.refresh_token.catch(undefined) });

export interface RedditEnvelope<T> {
  data: T;
  pagination?: { next_url?: string; previous_url?: string; page_index?: number; total_count?: number };
}

/** OAuth-refreshing Reddit Ads API v3 client with exact next_url pagination. */
export class RedditAdsClient {
  private readonly grant: OAuthGrant;

  constructor(
    private readonly credentials: RedditCredentials,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.grant = new OAuthGrant(credentials.refreshToken, refreshToken => this.refresh(refreshToken), credentials.onRefreshToken);
  }

  /** Bind account-less native async job IDs to their approved create request. */
  resourceReceipt(kind: 'post_job' | 'asset_upload', accountId: string, profileId: string, resourceId: string): string {
    for (const value of [accountId, profileId, resourceId]) if (!/^[A-Za-z0-9_-]{1,256}$/.test(value)) throw new AdportError('PROVIDER_ERROR', 'reddit: invalid resource ID in create receipt');
    return signReceipt({ kind, account_id: accountId, profile_id: profileId, resource_id: resourceId, expires_at: Math.floor(Date.now() / 1000) + 86_400 }, payload => this.receiptMac(payload));
  }

  verifyResourceReceipt(receipt: string, kind: 'post_job' | 'asset_upload', accountId: string, resourceId: string): { profile_id: string } {
    const message = 'reddit: invalid or expired resource receipt; use the receipt returned by the approved create operation';
    const value = openReceipt(receipt, payload => this.receiptMac(payload), 2048, message);
    const data = asRecord(value);
    if (data.kind !== kind || data.account_id !== accountId || data.resource_id !== resourceId || typeof data.profile_id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(data.profile_id) || typeof data.expires_at !== 'number' || !Number.isSafeInteger(data.expires_at) || data.expires_at <= Math.floor(Date.now() / 1000) || data.expires_at > Math.floor(Date.now() / 1000) + 86_400) throw new AdportError('INVALID_INPUT', message);
    return { profile_id: data.profile_id };
  }

  private receiptMac(payload: string): Buffer { return createHmac('sha256', this.credentials.clientSecret).update(`adport.reddit.resource.v1.${payload}`).digest(); }

  diagnostic(value: unknown): string | undefined { return typeof value === 'string' ? this.redact(value) : undefined; }

  async get<T>(pathOrUrl: string, params: Record<string, unknown> = {}): Promise<RedditEnvelope<T>> {
    const url = this.url(pathOrUrl, params);
    return this.send<T>(url, { method: 'GET' });
  }

  async post<T>(pathOrUrl: string, body: Record<string, unknown>): Promise<RedditEnvelope<T>> {
    return this.send<T>(this.url(pathOrUrl), { method: 'POST', body: JSON.stringify(body) });
  }

  async patch<T>(pathOrUrl: string, body: Record<string, unknown>): Promise<RedditEnvelope<T>> {
    return this.send<T>(this.url(pathOrUrl), { method: 'PATCH', body: JSON.stringify(body) });
  }

  async delete<T>(pathOrUrl: string): Promise<RedditEnvelope<T>> {
    return this.send<T>(this.url(pathOrUrl), { method: 'DELETE' });
  }

  async getPaged<T>(path: string, params: Record<string, unknown> = {}, limit = 1000): Promise<T[]> {
    return (await this.list<T>(path, params, limit)).rows;
  }

  /** `truncated` says that Reddit has more rows than `limit`. */
  async list<T>(path: string, params: Record<string, unknown>, limit: number): Promise<{ rows: T[]; truncated: boolean }> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new AdportError('INVALID_INPUT', 'reddit: list limit must be a positive safe integer');
    const rows: T[] = [];
    let url = this.url(path, params);
    const seen = new Set<string>();
    while (true) {
      if (seen.has(url) || seen.size >= 1000) throw new AdportError('PROVIDER_ERROR', 'reddit: pagination did not terminate');
      seen.add(url);
      const page = await this.get<T[]>(url);
      if (!Array.isArray(page.data)) throw new AdportError('PROVIDER_ERROR', 'reddit: expected a native list response');
      rows.push(...page.data);
      const next = page.pagination?.next_url;
      if (rows.length >= limit || !next) return { rows: rows.slice(0, limit), truncated: rows.length > limit || Boolean(next) };
      url = this.nextUrl(next, url);
    }
  }

  nextUrl(next: string, current: string): string {
    const target = this.url(next), previous = this.url(current);
    if (new URL(target).pathname !== new URL(previous).pathname) throw new AdportError('PROVIDER_ERROR', 'reddit: pagination changed resource scope');
    return target;
  }

  private url(pathOrUrl: string, params: Record<string, unknown> = {}): string {
    const normalized = pathOrUrl.trim();
    const url = normalized.startsWith('https://')
      ? new URL(normalized)
      : new URL(`${REDDIT_API_BASE}/${normalized.replace(/^\/+/, '')}`);
    if (url.origin !== 'https://ads-api.reddit.com' || !url.pathname.startsWith('/api/v3/') || url.username || url.password || url.hash) {
      throw new AdportError('INVALID_INPUT', 'reddit: pagination or API URL must stay within https://ads-api.reddit.com/api/v3/');
    }
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) continue;
      url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value));
    }
    return url.toString();
  }

  private async send<T>(url: string, init: { method: string; body?: string }): Promise<RedditEnvelope<T>> {
    const accessToken = await this.grant.accessToken();
    // Reports are read with POST.
    const refuse = init.method === 'GET' || /\/(?:reports|history|query|search)$/.test(new URL(url).pathname) ? undefined : trackWriteRequest(), unanswered = unansweredBy('Reddit', refuse);
    const response = await this.fetchImpl(url, {
      method: init.method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        'user-agent': this.credentials.userAgent,
        accept: 'application/json',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
      body: init.body,
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    }).catch(unanswered);
    const raw = await response.text().catch(unanswered);
    const parsed = raw ? safeJson(raw) : response.status === 204 ? { data: {} } : undefined;
    if (!response.ok) {
      const message = this.redact(redditErrorMessage(parsed));
      // Reddit's own errors are { error: { code, message } }, and the code only repeats the HTTP status.
      if (isRefusedStatus(response.status) && parsed && typeof parsed === 'object' && ('error' in parsed || 'message' in parsed)) refuse?.([statusCode(response.status)]);
      throw new AdportError(
        'PROVIDER_ERROR',
        `Reddit Ads API ${response.status} ${init.method} ${new URL(url).pathname}: ${message}`,
        { http_status: response.status, api_message: message },
      );
    }
    if (typeof parsed !== 'object' && !refuse) throw noAnswer('Reddit');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.hasOwn(parsed, 'data')) throw new AdportError('PROVIDER_ERROR', 'reddit: malformed API response');
    return parsed as RedditEnvelope<T>;
  }

  private redact(value: string): string {
    return [this.credentials.clientId, this.credentials.clientSecret, this.credentials.refreshToken, this.grant.refreshToken, this.grant.token?.access_token, Buffer.from(`${this.credentials.clientId}:${this.credentials.clientSecret}`).toString('base64')].reduce<string>((text, secret) => secret ? text.replaceAll(secret, '[redacted]') : text, value).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/\b[a-f0-9]{64}\b/gi, '[redacted hash]').replace(/([?&](?:token|sig|signature|access_token|x-amz-signature|x-goog-signature)=)[^&\s"'<>]+/gi, '$1[redacted]').slice(0, 2000);
  }

  private async refresh(refreshToken: string): Promise<OAuthToken> {
    const parsed = tokenSchema.safeParse(await oauthAnswer('Reddit', 'refresh_token', this.fetchImpl(REDDIT_TOKEN_URL, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${this.credentials.clientId}:${this.credentials.clientSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': this.credentials.userAgent,
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    })));
    if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'Reddit: malformed OAuth response');
    return parsed.data;
  }
}

function redditErrorMessage(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'provider returned an invalid error response';
  const record = value as Record<string, unknown>;
  for (const key of ['message', 'error', 'detail']) if (typeof record[key] === 'string') return record[key];
  const error = record.error;
  if (error && typeof error === 'object' && !Array.isArray(error) && typeof (error as Record<string, unknown>).message === 'string') return (error as Record<string, unknown>).message as string;
  return 'provider request failed';
}
