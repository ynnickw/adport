import { AdportError } from '@adport/core';
import { z } from 'zod';

// Contracts verified 2026-12 against the official Unity references:
// - Advertiser Public API: https://docs.unity.com/en-us/oas-unified-platform-advertiser-public/1.0.0
// - Advertising Statistics API v2: https://docs.unity.com/en-us/oas-statistics/2.0.0
// Both accept the organization-scoped service account key as HTTP Basic credentials.
export const UNITY_API_ORIGIN = 'https://services.api.unity.com';
const ADVERTISER_PREFIX = '/ads/advertiser/public/v1/organizations/';
const STATS_PREFIX = '/advertise/stats/v2/organizations/';

export interface UnityCredentials {
  /** Service account Key ID (Settings → API management → Service accounts → Keys). */
  keyId: string;
  /** Secret key shown once when the key is created. */
  secretKey: string;
  /** Numeric "Organization core ID" from Settings → Organization. */
  organizationId: string;
}

export type UnityApi = 'advertiser' | 'stats';
type Params = Array<[string, string]>;

export const unityOrganizationId = z.string().regex(/^[0-9]{1,30}$/, 'Use the numeric Unity organization core ID');

export class UnityClient {
  readonly organizationId: string;
  private readonly authorization: string;

  constructor(private readonly credentials: UnityCredentials, private readonly fetchImpl: typeof fetch = fetch) {
    const keyId = credentials.keyId.trim(), secret = credentials.secretKey.trim();
    // RFC 7617: the user-id of Basic credentials cannot contain a colon.
    if (!keyId || !secret || keyId.includes(':') || /\s/.test(keyId + secret)) throw new AdportError('INVALID_INPUT', 'unity: service account Key ID and Secret key are required');
    const organization = unityOrganizationId.safeParse(credentials.organizationId.trim());
    if (!organization.success) throw new AdportError('INVALID_INPUT', 'unity: the organization ID must be the numeric Organization core ID');
    this.organizationId = organization.data;
    this.authorization = 'Basic ' + Buffer.from(`${keyId}:${secret}`, 'utf8').toString('base64');
  }

  /** Advertiser Public API call relative to `/organizations/{organizationId}/`. */
  async advertiser<T>(method: 'GET' | 'PATCH', path: string, schema: z.ZodType<T>, options: { params?: Params; body?: unknown } = {}): Promise<T> {
    if (!/^[A-Za-z0-9/_-]+$/.test(path) || path.includes('//') || path.startsWith('/')) throw new AdportError('INVALID_INPUT', 'unity: invalid API path');
    const url = new URL(`${ADVERTISER_PREFIX}${this.organizationId}/${path}`, UNITY_API_ORIGIN);
    for (const [key, value] of options.params ?? []) url.searchParams.append(key, value);
    const raw = await this.send('advertiser', url, method, options.body, 30_000);
    return parse(raw, schema);
  }

  /** Acquisitions report as JSON rows. A 204 means no data matches the filters. */
  async stats<T>(params: Params, schema: z.ZodType<T>): Promise<T | undefined> {
    const url = new URL(`${STATS_PREFIX}${this.organizationId}/reports/acquisitions`, UNITY_API_ORIGIN);
    for (const [key, value] of params) url.searchParams.append(key, value);
    url.searchParams.set('format', 'json');
    // Unity caps a statistics request at 10 minutes.
    const raw = await this.send('stats', url, 'GET', undefined, 600_000);
    return raw === undefined ? undefined : parse(raw, schema);
  }

  private redact(value: string): string {
    let text = value;
    for (const secret of [this.credentials.secretKey.trim(), this.credentials.keyId.trim(), this.authorization.slice(6)]) {
      if (secret) text = text.replaceAll(secret, '[redacted]');
    }
    return text.slice(0, 2000);
  }

  private async send(api: UnityApi, url: URL, method: 'GET' | 'PATCH', body: unknown, timeout: number): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(url.href, {
        method,
        headers: {
          authorization: this.authorization,
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error', signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new AdportError('PROVIDER_ERROR', 'unity: request failed before a response was received. Check connectivity and reconcile any pending write.');
    }
    if (response.status === 204) return undefined;
    const text = await response.text().catch(() => '');
    let raw: unknown;
    try { raw = text ? JSON.parse(text) : undefined; } catch { raw = undefined; }
    if (!response.ok) {
      const code = errorCode(raw);
      const message = errorMessage(raw);
      throw new AdportError('PROVIDER_ERROR', `unity: HTTP ${response.status}.${advice(api, response, code)}${message ? ` ${this.redact(message)}` : ''}`, {
        http_status: response.status, api, ...(code ? { provider_code: code } : {}),
      });
    }
    if (raw === undefined) throw new AdportError('PROVIDER_ERROR', 'unity: malformed API response (expected JSON)');
    return raw;
  }
}

function parse<T>(data: unknown, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'unity: malformed API response', { response_issues: parsed.error.issues.slice(0, 20).map(issue => ({ path: issue.path, code: issue.code })) });
  return parsed.data;
}

function advice(api: UnityApi, response: Response, code: string | undefined): string {
  if (response.status === 401) return ' Check the service account Key ID and Secret key.';
  if (response.status === 403 && code === 'ORGANIZATION_NOT_MIGRATED') return ' This organization is not on the Unity Ads unified platform yet, so the Advertiser Public API is unavailable.';
  if (response.status === 403) return api === 'stats'
    ? ' Assign the Advertise Stats API Viewer role to the service account.'
    : ' Assign the Advertise API role for this resource (for example Apps, Campaigns or Budgets) to the service account.';
  if (response.status === 429) {
    const retryAfter = response.headers.get('retry-after');
    const wait = retryAfter && /^\d+$/.test(retryAfter) ? `${retryAfter} s` : 'a short wait';
    return api === 'stats'
      ? ` Rate limited; the statistics API allows 1 request per second and 30 per 30 minutes per organization and IP. Retry after ${wait}.`
      : ` Rate limited; retry after ${wait}.`;
  }
  return '';
}

/** Unity Services problem+json (`title`/`detail`/`details[]`) or the advertiser gateway shape (`code`/`message`). */
function errorMessage(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ['detail', 'message', 'title'] as const) {
    const item = value[key];
    if (typeof item === 'string' && item.trim()) { parts.push(item.trim()); break; }
    if (Array.isArray(item)) { parts.push(item.filter(entry => typeof entry === 'string').slice(0, 5).join('; ')); break; }
  }
  if (Array.isArray(value.details)) {
    const details = value.details.map(entry => entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).message === 'string'
      ? (entry as Record<string, string>).message : '').filter(Boolean).slice(0, 5);
    if (details.length) parts.push(details.join('; '));
  }
  return parts.filter(Boolean).join(' ') || undefined;
}

function errorCode(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const code = (raw as Record<string, unknown>).code;
  if (typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code)) return code;
  if (typeof code === 'number' && Number.isSafeInteger(code)) return String(code);
  return undefined;
}
