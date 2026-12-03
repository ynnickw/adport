import { AdportError, normalizePlausibleUrl } from '@adport/core';

export type PlausibleFetch = (url: string, init: {
  method: 'GET' | 'POST'; redirect: 'error'; signal: AbortSignal; headers: Record<string, string>; body?: string;
}) => Promise<Pick<Response, 'ok' | 'status' | 'text'>>;

export interface PlausibleCredentials {
  /** Team-scoped Stats API key. */
  apiKey: string;
  /** Instance base URL. Omit for Plausible Cloud (https://plausible.io). */
  url?: string;
  /** Site domains to use when the instance has no Sites API (Community Edition). */
  siteIds?: string[];
}

export type PlausibleFilter = [string, string, string[]];
export interface PlausibleQuery {
  site_id: string;
  metrics: string[];
  date_range: [string, string] | string;
  dimensions?: string[];
  filters?: PlausibleFilter[];
  order_by?: Array<[string, 'asc' | 'desc']>;
  pagination?: { limit: number; offset: number };
}
export interface PlausibleQueryResult {
  results: Array<{ dimensions: unknown[]; metrics: unknown[] }>;
  meta: Record<string, unknown>;
}

type Json = Record<string, unknown>;
const object = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const SITES_PAGE = 100, MAX_PAGES = 100;

/**
 * Read-only Plausible client. Only the documented read endpoints exist here:
 * Sites API listings (GET /api/v1/sites, /api/v1/sites/goals, /api/v1/sites/:site_id)
 * and Stats API v2 (POST /api/v2/query). The key travels only in the Authorization header.
 */
export class PlausibleClient {
  readonly baseUrl: string;
  constructor(private readonly credentials: PlausibleCredentials, private readonly fetchImpl: PlausibleFetch = fetch) {
    this.baseUrl = normalizePlausibleUrl(credentials.url);
    if (!credentials.apiKey.trim()) throw new AdportError('INVALID_INPUT', 'plausible: API key is empty');
  }

  get configuredSiteIds(): readonly string[] { return this.credentials.siteIds ?? []; }

  /** Follows the documented `meta.after` cursor until it is null. */
  async list(path: '/api/v1/sites' | '/api/v1/sites/goals', key: 'sites' | 'goals', params: Record<string, string> = {}): Promise<Json[]> {
    const items: Json[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ ...params, limit: String(SITES_PAGE), ...(after ? { after } : {}) });
      const body = await this.request('GET', `${path}?${query}`);
      const list = object(body) ? body[key] : undefined;
      if (!Array.isArray(list) || !list.every(object)) throw new AdportError('PROVIDER_ERROR', `Unexpected Plausible ${key} listing shape.`);
      items.push(...list);
      const next = object(body) && object(body.meta) ? body.meta.after : null;
      if (next == null || next === '') return items;
      if (typeof next !== 'string' || next === after) throw new AdportError('PROVIDER_ERROR', 'Plausible returned an invalid pagination cursor.');
      after = next;
    }
    throw new AdportError('PROVIDER_ERROR', `Plausible returned too many ${key} to list.`);
  }

  async site(siteId: string): Promise<Json> {
    const body = await this.request('GET', '/api/v1/sites/' + encodeURIComponent(siteId));
    if (!object(body)) throw new AdportError('PROVIDER_ERROR', 'Unexpected Plausible site shape.');
    return body;
  }

  async query(query: PlausibleQuery): Promise<PlausibleQueryResult> {
    const body = await this.request('POST', '/api/v2/query', JSON.stringify(query));
    if (!object(body) || !Array.isArray(body.results) || !body.results.every(r => object(r) && Array.isArray(r.dimensions) && Array.isArray(r.metrics)
      && r.dimensions.length === (query.dimensions?.length ?? 0) && r.metrics.length === query.metrics.length)) {
      throw new AdportError('PROVIDER_ERROR', 'Unexpected Plausible query response shape.');
    }
    return { results: body.results as PlausibleQueryResult['results'], meta: object(body.meta) ? body.meta : {} };
  }

  private async request(method: 'GET' | 'POST', path: string, body?: string): Promise<unknown> {
    const headers: Record<string, string> = { authorization: 'Bearer ' + this.credentials.apiKey.trim(), accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Awaited<ReturnType<PlausibleFetch>>;
    try {
      response = await this.fetchImpl(this.baseUrl + path, { method, redirect: 'error', signal: AbortSignal.timeout(30_000), headers, ...(body !== undefined ? { body } : {}) });
    } catch {
      throw new AdportError('PROVIDER_ERROR', 'Plausible could not be reached (network error, redirect or timeout). Check PLAUSIBLE_URL.');
    }
    const text = await response.text().catch(() => '');
    if (!response.ok) throw classify(response.status, text);
    try { return JSON.parse(text); }
    catch { throw new AdportError('PROVIDER_ERROR', 'Plausible returned a non-JSON response. Check that PLAUSIBLE_URL points to the Plausible instance.'); }
  }
}

function classify(status: number, text: string): AdportError {
  if (status === 401) return new AdportError('NOT_CONNECTED', 'Plausible rejected the API key, or the key’s team cannot access this site. Reconnect Plausible with a Stats API key.', { status, reason: 'auth' });
  if (status === 402) return new AdportError('PROVIDER_ERROR', 'The Plausible team that owns this key has no Stats API access. Plausible Cloud requires the Business plan.', { status, reason: 'plan' });
  if (status === 404) return new AdportError('PROVIDER_ERROR', 'Plausible has no such endpoint or site on this instance.', { status, reason: 'not_found' });
  if (status === 429) return new AdportError('PROVIDER_ERROR', 'Plausible’s API rate limit was reached (Business plans share 600 requests per hour per team). Retry later.', { status, reason: 'rate_limited' });
  if (status === 400) {
    let message = '';
    try { const data = JSON.parse(text) as unknown; if (object(data) && typeof data.error === 'string') message = data.error; } catch { /* not JSON */ }
    // Query validation messages name metrics, dimensions and goals; they never contain the key.
    const detail = message.replace(/\s+/g, ' ').trim().slice(0, 300);
    return new AdportError('PROVIDER_ERROR', 'Plausible rejected the query' + (detail ? `: ${detail}` : '.'), { status, reason: 'bad_request' });
  }
  return new AdportError('PROVIDER_ERROR', `Plausible read failed (HTTP ${status}).`, { status });
}
