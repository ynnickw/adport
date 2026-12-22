import { AdportError } from '@adport/core';
import { z } from 'zod';
import type { SpResource } from './entities.js';

/**
 * Amazon Ads API (service-specific, profile-scoped) transport.
 *
 * Endpoints verified 2026-12-22 against
 * https://advertising.amazon.com/API/docs/en-us/reference/api-overview (regional hosts),
 * https://advertising.amazon.com/API/docs/en-us/guides/account-management/authorization/authorization-grants
 * (consent and token hosts) and the official Postman collection
 * https://github.com/amzn/ads-advanced-tools-docs/tree/main/postman.
 *
 * Reporting v3 stops delivering data on 2027-06-30
 * (https://advertising.amazon.com/API/docs/en-us/release-notes/deprecations); its
 * replacement is POST /adsApi/v1/create/reports. Sponsored Products v3 has no announced
 * end date.
 *
 * Unified Amazon Ads API (v1) mapping, not implemented here: it is account-ID
 * scoped (`Amazon-Ads-AccountId` header instead of `Amazon-Advertising-API-Scope`)
 * and lives under `/adsApi/v1`: POST /sp/campaigns/list → /adsApi/v1/query/campaigns,
 * PUT /sp/campaigns → /adsApi/v1/update/campaigns, /sp/adGroups → .../adGroups,
 * /sp/productAds → .../ads, /sp/keywords → .../targets. The same LwA tokens work for both.
 */
export const AMAZON_REGIONS = ['na', 'eu', 'fe'] as const;
export type AmazonRegion = (typeof AMAZON_REGIONS)[number];
export const AMAZON_ENDPOINTS: Record<AmazonRegion, { api: string; consent: string; token: string }> = {
  na: { api: 'https://advertising-api.amazon.com', consent: 'https://www.amazon.com/ap/oa', token: 'https://api.amazon.com/auth/o2/token' },
  eu: { api: 'https://advertising-api-eu.amazon.com', consent: 'https://eu.account.amazon.com/ap/oa', token: 'https://api.amazon.co.uk/auth/o2/token' },
  fe: { api: 'https://advertising-api-fe.amazon.com', consent: 'https://apac.account.amazon.com/ap/oa', token: 'https://api.amazon.co.jp/auth/o2/token' },
};
export const AMAZON_SCOPE = 'advertising::campaign_management';

export function isAmazonRegion(value: unknown): value is AmazonRegion {
  return typeof value === 'string' && (AMAZON_REGIONS as readonly string[]).includes(value);
}

export function buildAmazonAuthUrl(input: { clientId: string; redirectUri: string; state: string; region?: AmazonRegion }): string {
  return `${AMAZON_ENDPOINTS[input.region ?? 'na'].consent}?${new URLSearchParams({
    client_id: input.clientId, scope: AMAZON_SCOPE, response_type: 'code', redirect_uri: input.redirectUri, state: input.state,
  })}`;
}

const tokenSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().positive(), refresh_token: z.string().min(1).optional() });
const lwaErrorSchema = z.object({ error: z.string().optional(), error_description: z.string().optional() });

/** Login with Amazon returns HTTP 400 `invalid_grant` for revoked, expired or reused grants. */
function tokenError(action: 'exchange' | 'refresh', status: number, raw: unknown): AdportError {
  const error = lwaErrorSchema.safeParse(raw).data?.error;
  const code = error && /^[a-z_]{1,64}$/.test(error) ? error : undefined;
  if (code === 'invalid_grant') {
    return new AdportError('PROVIDER_ERROR', action === 'refresh'
      ? 'amazon: Login with Amazon rejected the stored grant (invalid_grant). The advertiser revoked access, the 365-day grant expired, or the app credentials changed. Reconnect Amazon Ads to authorize again.'
      : 'amazon: the authorization code was rejected (invalid_grant). Codes expire after five minutes and work once; authorize again.', { http_status: status, provider_code: code, reauthorize: true });
  }
  return new AdportError('PROVIDER_ERROR', `amazon: OAuth ${action} failed (HTTP ${status}${code ? `, ${code}` : ''})`, { http_status: status, ...(code ? { provider_code: code } : {}) });
}

export async function exchangeAmazonCode(input: { clientId: string; clientSecret: string; code: string; redirectUri: string; region?: AmazonRegion }, fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(AMAZON_ENDPOINTS[input.region ?? 'na'].token, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, client_id: input.clientId, client_secret: input.clientSecret }),
    redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  const raw: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw tokenError('exchange', response.status, raw);
  const parsed = tokenSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.refresh_token) throw new AdportError('PROVIDER_ERROR', 'amazon: OAuth response did not include a valid refresh token');
  return parsed.data.refresh_token;
}

export interface AmazonCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** LwA host used to refresh tokens; tokens are valid globally across regions. */
  tokenRegion?: AmazonRegion;
  /** API regions searched for profiles; defaults to all three. */
  regions?: readonly AmazonRegion[];
  onRefreshToken?: (refreshToken: string) => Promise<void>;
}

/** A profile ID scopes every Sponsored Products and reporting call to one advertiser marketplace. */
export interface AmazonScope { region: AmazonRegion; profileId: string }

const MAX_PAGES = 500;
const MAX_REPORT_BYTES = 64 * 1024 * 1024;
const MAX_DECODED_REPORT_BYTES = 256 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_DELAY_MS = 20_000;
type Method = 'GET' | 'POST' | 'PUT';
interface SendOptions { contentType?: string; accept?: string; mutation?: boolean }

/** Entity and profile IDs are 64-bit integers in some responses; keep them exact as strings. */
export function parseAmazonJson(text: string): unknown {
  return JSON.parse(text.replace(/("[A-Za-z]*Id"\s*:\s*)(-?\d+)(?=\s*[,}\]])/g, '$1"$2"'));
}

export class AmazonAdsClient {
  private token?: { value: string; expiresAt: number };
  private refreshToken: string;
  private refreshing?: Promise<string>;

  constructor(private readonly credentials: AmazonCredentials, private readonly fetchImpl: typeof fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))) {
    if (!credentials.clientId.trim() || !credentials.clientSecret.trim() || !credentials.refreshToken.trim()) throw new AdportError('INVALID_INPUT', 'amazon: client ID, client secret and refresh token are required');
    this.refreshToken = credentials.refreshToken;
  }

  get regions(): readonly AmazonRegion[] {
    const regions = this.credentials.regions?.filter(isAmazonRegion) ?? [];
    return regions.length ? [...new Set(regions)] : AMAZON_REGIONS;
  }

  /** GET /v2/profiles needs no scope header and only returns profiles of the host's region. */
  async profiles<T>(region: AmazonRegion, schema: z.ZodType<T>): Promise<T> {
    return this.parse(await this.send(region, undefined, 'GET', '/v2/profiles'), schema, 'profiles');
  }

  /** POST /sp/{resource}/list, following `nextToken` until `limit` rows were read. */
  async list<T>(scope: AmazonScope, resource: SpResource<T>, body: Record<string, unknown>, limit: number): Promise<{ items: T[]; truncated: boolean }> {
    const items: T[] = [], seen = new Set<string>();
    let nextToken: string | undefined;
    // The specification marks the collection as optional; an absent one is an empty page.
    const page = z.object({ [resource.collection]: z.array(resource.schema).optional(), nextToken: z.string().optional().nullable(), totalResults: z.number().optional() });
    for (let pages = 0; ; pages++) {
      if (pages >= MAX_PAGES) throw new AdportError('PROVIDER_ERROR', 'amazon: pagination did not terminate; refusing incomplete results');
      const raw = await this.send(scope.region, scope.profileId, 'POST', `${resource.path}/list`, { ...body, ...(nextToken ? { nextToken } : {}) }, vendor(resource));
      const data = this.parse(raw, page, resource.collection) as Record<string, unknown> & { nextToken?: string | null; totalResults?: number };
      const rows = data[resource.collection] as T[] | undefined;
      if (!rows && data.totalResults) throw new AdportError('PROVIDER_ERROR', `amazon: malformed ${resource.collection} response: ${data.totalResults} results reported but none returned`);
      items.push(...rows ?? []);
      const next = data.nextToken || undefined;
      if (items.length > limit || (items.length === limit && next)) return { items: items.slice(0, limit), truncated: true };
      if (!next) return { items, truncated: false };
      if (seen.has(next)) throw new AdportError('PROVIDER_ERROR', 'amazon: pagination repeated a nextToken; refusing incomplete results');
      seen.add(next);
      nextToken = next;
    }
  }

  /**
   * POST (create), PUT (update) or POST /delete (archive). Multi-status (207) bodies are
   * returned raw for per-item settlement, and nothing is retried: a repeated create would
   * duplicate the entity.
   */
  async mutate(scope: AmazonScope, resource: SpResource, action: 'create' | 'update' | 'archive', body: unknown): Promise<unknown> {
    return this.send(scope.region, scope.profileId, action === 'update' ? 'PUT' : 'POST', `${resource.path}${action === 'archive' ? '/delete' : ''}`, body, { ...vendor(resource), mutation: true });
  }

  async createReport<T>(scope: AmazonScope, body: unknown, schema: z.ZodType<T>): Promise<T> {
    return this.parse(await this.send(scope.region, scope.profileId, 'POST', '/reporting/reports', body, {
      contentType: 'application/vnd.createasyncreportrequest.v3+json', accept: 'application/vnd.createasyncreportresponse.v3+json',
    }), schema, 'report');
  }

  async getReport<T>(scope: AmazonScope, reportId: string, schema: z.ZodType<T>): Promise<T> {
    if (!/^[A-Za-z0-9-]{1,128}$/.test(reportId)) throw new AdportError('INVALID_INPUT', 'amazon: invalid report ID');
    return this.parse(await this.send(scope.region, scope.profileId, 'GET', `/reporting/reports/${reportId}`, undefined, {
      accept: 'application/vnd.getasyncreportresponse.v3+json',
    }), schema, 'report');
  }

  /** Completed reports are pre-signed S3 URLs; never forward Amazon credentials there. */
  async download(url: string): Promise<unknown> {
    const target = URL.canParse(url) ? new URL(url) : undefined;
    if (!target || target.protocol !== 'https:' || !/(^|\.)amazonaws\.com$/.test(target.hostname) || target.username || target.password) {
      throw new AdportError('PROVIDER_ERROR', 'amazon: report download URL is not an HTTPS Amazon S3 location');
    }
    let response: Response;
    try {
      response = await this.fetchImpl(target.href, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(120_000) });
    } catch {
      throw new AdportError('PROVIDER_ERROR', 'amazon: report download failed before a response was received');
    }
    if (!response.ok) throw new AdportError('PROVIDER_ERROR', `amazon: report download failed (HTTP ${response.status}); the URL may have expired, request the report status again`, { http_status: response.status });
    const bytes = await readCapped(response.body, MAX_REPORT_BYTES);
    // GZIP_JSON files arrive compressed unless an intermediary already decoded them.
    const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
    const decoded = gzipped ? await readCapped(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')), MAX_DECODED_REPORT_BYTES) : bytes;
    try { return parseAmazonJson(new TextDecoder().decode(decoded)); }
    catch { throw new AdportError('PROVIDER_ERROR', 'amazon: report file is not valid JSON'); }
  }

  private parse<T>(raw: unknown, schema: z.ZodType<T>, label: string): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new AdportError('PROVIDER_ERROR', `amazon: malformed ${label} response`, { response_issues: parsed.error.issues.slice(0, 20).map(issue => ({ path: issue.path, code: issue.code })) });
    return parsed.data;
  }

  private redact(value: string): string {
    return [this.credentials.clientSecret, this.credentials.refreshToken, this.refreshToken, this.token?.value]
      .reduce<string>((text, secret) => secret ? text.replaceAll(secret, '[redacted]') : text, value)
      .replace(/Atz[ar]\|[^\s"']+/g, '[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 500);
  }

  /**
   * Amazon asks clients to back off on 429 and 5xx. Reads and report requests are safe to
   * repeat (an identical report request answers 425 with the original ID); mutations are not.
   */
  private async send(region: AmazonRegion, profileId: string | undefined, method: Method, path: string, body?: unknown, options: SendOptions = {}): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.request(region, profileId, method, path, body, options);
      } catch (error) {
        const details = error instanceof AdportError ? error.details as { http_status?: number; retry_after_seconds?: number } | undefined : undefined;
        const status = details?.http_status ?? 0;
        if (options.mutation || attempt >= MAX_ATTEMPTS || (status !== 429 && status < 500)) throw error;
        const delay = details?.retry_after_seconds !== undefined ? details.retry_after_seconds * 1000 : 1000 * 2 ** (attempt - 1) + Math.random() * 250;
        if (delay > MAX_RETRY_DELAY_MS) throw error;
        await this.sleep(delay);
      }
    }
  }

  private async request(region: AmazonRegion, profileId: string | undefined, method: Method, path: string, body: unknown, options: SendOptions, reauthorize = true): Promise<unknown> {
    if (!isAmazonRegion(region)) throw new AdportError('INVALID_INPUT', 'amazon: unknown API region');
    if (profileId !== undefined && !/^\d{1,20}$/.test(profileId)) throw new AdportError('INVALID_INPUT', 'amazon: account_id must be a numeric Amazon Ads profile ID');
    const url = new URL(path, AMAZON_ENDPOINTS[region].api);
    if (url.origin !== AMAZON_ENDPOINTS[region].api || url.username || url.password || url.hash) throw new AdportError('INVALID_INPUT', 'amazon: invalid API URL');
    const token = await this.accessToken();
    const unknownOutcome = options.mutation ? ' The change may have been applied; read the current state before trying again.' : '';
    let response: Response;
    try {
      response = await this.fetchImpl(url.href, {
        method,
        headers: {
          'Amazon-Advertising-API-ClientId': this.credentials.clientId,
          ...(profileId !== undefined ? { 'Amazon-Advertising-API-Scope': profileId } : {}),
          Authorization: `Bearer ${token}`,
          Accept: options.accept ?? options.contentType ?? 'application/json',
          ...(body !== undefined ? { 'Content-Type': options.contentType ?? 'application/json' } : {}),
          ...(options.mutation ? { Prefer: 'return=representation' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error', signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new AdportError('PROVIDER_ERROR', `amazon: request failed before a response was received.${unknownOutcome}`);
    }
    // A 401 is returned before any processing; refresh once in case the token was revoked early.
    if (response.status === 401 && reauthorize) {
      if (this.token?.value === token) this.token = undefined;
      return this.request(region, profileId, method, path, body, options, false);
    }
    const text = await response.text().catch(() => '');
    let raw: unknown;
    try { raw = text ? parseAmazonJson(text) : undefined; } catch { raw = undefined; }
    if (!response.ok || (response.status === 207 && !options.mutation)) {
      const message = errorMessage(raw);
      const code = errorCode(raw);
      const retryAfter = response.headers.get('retry-after');
      const advice = response.status === 401 ? ' The grant was rejected or the profile is not accessible on this regional host; reconnect if access was revoked.'
        : response.status === 403 ? ' The Amazon Ads user lacks permission for this advertiser account.'
        : response.status === 429 ? ` Rate limited; retry after ${retryAfter && /^\d+$/.test(retryAfter) ? `${retryAfter} s` : 'a short wait'}.`
        : response.status === 425 ? ' An identical report request is still processing.'
        : response.status >= 500 ? unknownOutcome : '';
      throw new AdportError('PROVIDER_ERROR', `amazon: HTTP ${response.status}.${advice}${message ? ` ${this.redact(message)}` : ''}`, {
        http_status: response.status, ...(code ? { provider_code: code } : {}),
        ...(retryAfter && /^\d+$/.test(retryAfter) ? { retry_after_seconds: Number(retryAfter) } : {}),
        ...(response.status === 425 && message ? { detail: this.redact(message) } : {}),
      });
    }
    return raw;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    this.refreshing ??= this.refresh().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    let response: Response;
    try {
      response = await this.fetchImpl(AMAZON_ENDPOINTS[this.credentials.tokenRegion ?? 'na'].token, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.refreshToken, client_id: this.credentials.clientId, client_secret: this.credentials.clientSecret }),
        redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new AdportError('PROVIDER_ERROR', 'amazon: OAuth refresh failed before a response was received');
    }
    const raw: unknown = await response.json().catch(() => undefined);
    if (!response.ok) throw tokenError('refresh', response.status, raw);
    const parsed = tokenSchema.safeParse(raw);
    if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'amazon: malformed OAuth response');
    if (parsed.data.refresh_token && parsed.data.refresh_token !== this.refreshToken) {
      this.refreshToken = parsed.data.refresh_token;
      await this.credentials.onRefreshToken?.(parsed.data.refresh_token);
    }
    this.token = { value: parsed.data.access_token, expiresAt: Date.now() + parsed.data.expires_in * 1000 };
    return parsed.data.access_token;
  }
}

function vendor(resource: SpResource<never> | SpResource) {
  const type = `application/vnd.${resource.media}.v3+json`;
  return { contentType: type, accept: type };
}

async function readCapped(stream: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for await (const chunk of stream ?? []) {
      size += chunk.byteLength;
      if (size > limit) break;
      chunks.push(new Uint8Array(chunk));
    }
  } catch {
    throw new AdportError('PROVIDER_ERROR', 'amazon: report file could not be read; request the report status again');
  }
  if (size > limit) throw new AdportError('PROVIDER_ERROR', 'amazon: report file is too large; narrow the date range');
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/** SP v3 errors carry `message`, reporting errors `detail`, profile errors `details`. */
function errorMessage(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  for (const key of ['message', 'detail', 'details']) if (typeof value[key] === 'string') return value[key] as string;
  return undefined;
}

function errorCode(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const code = (raw as Record<string, unknown>).code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : undefined;
}
