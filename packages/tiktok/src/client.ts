import { AdportError, trackWriteRequest } from '@adport/core';
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface TikTokCredentials {
  /** Long-term access token (does not expire; revoked by the advertiser). */
  accessToken: string;
  appId?: string;
  secret?: string;
  /** Use the sandbox environment (sandbox-ads.tiktok.com). */
  sandbox?: boolean;
}

export const TIKTOK_API_VERSION = 'v1.3';
const PROD_BASE = 'https://business-api.tiktok.com/open_api';
const SANDBOX_BASE = 'https://sandbox-ads.tiktok.com/open_api';

/** Business-error codes worth a targeted hint. */
const CODE_HINTS: Record<number, string> = {
  40105: 'The access token is invalid. Run `adport connect tiktok`.',
  40102: 'The access token expired or was revoked. Run `adport connect tiktok`.',
  40100: 'Rate limited (app level). Back off and retry.',
  40133: 'Rate limited (advertiser level). Back off and retry.',
};

/** What the refused endpoint is for, and which app permission covers it. Permission names as in TikTok's developer portal. */
const ACCESS_HINTS: Array<[endpoints: string[], hint: string]> = [
  [['pixel/list', 'pixel/event/stats'], 'Pixel access was denied. Check the developer app’s Pixel/measurement permission'],
  [['identity/get', 'identity/info'], 'Access to TikTok profiles (identities) was denied. Ads need one. Check the developer app’s permission to read identities'],
  [['file/video/suggestcover'], 'Access to suggested video covers was denied. To go on without them, pass your own cover in image_ids. Check the developer app’s permission “Generate thumbnails for videos”'],
  [['file/music/get'], 'Access to the music library was denied. Carousel ads need a music_id from it. Check the developer app’s permission “Read music library”'],
  [['creative/cta/recommend', 'creative/portfolio/create'], 'Access to calls to action that TikTok picks was denied. Upgraded Smart+ needs them for lead ads, ads from a TikTok profile and ads without call_to_action. Check the developer app’s permission “CTA recommendation”'],
  [['event/track', 'offline/get', 'offline/create', 'crm/list', 'crm/create'], 'Access to conversion events was denied. TikTok has to approve the measurement permissions for the developer app, such as “Report Conversion Event”. Check that approval, your TikTok user’s access to this account’s events'],
];

/** Code 40001 on a feature TikTok approves separately. The sign-in itself is fine. */
function accessHint(path = '') {
  const endpoint = path.replace(/^\/|\/$/g, '');
  const denied = ACCESS_HINTS.find(([endpoints]) => endpoints.includes(endpoint))?.[1] ?? 'Access was denied. Check the developer app’s permission for this feature';
  return `${denied} and this advertiser’s grant. After the app gains approval, reconnect TikTok in Adport Cloud under Ad platforms. Choose Reconnect on the TikTok Ads row or in its Manage menu, then select the same advertiser. For local Adport, run \`adport connect tiktok\`. Reconnecting alone cannot add an unapproved app permission.`;
}

/**
 * Codes from 40000 to 41999 reject a request, https://business-api.tiktok.com/portal/docs?id=1737172488964097.
 * Undefined for codes that leave the result open: a repeated request (40050), task states (40200, 40201), a write
 * conflict (40202) and internal validation (40700). 20001 is a partial success, and 5xxxx and 60001 are TikTok's own faults.
 */
function refusalCode(code: unknown): string | undefined {
  if (typeof code !== 'number' || code < 40000 || code > 41999 || [40050, 40200, 40201, 40202, 40700].includes(code)) return undefined;
  if ([40016, 40100, 40132, 40133].includes(code)) return 'TOO_MANY_REQUESTS';
  if ([40102, 40104, 40105, 40106].includes(code)) return 'ACCESS_TOKEN_EXPIRED_OR_INVALID';
  if ([40001, 40118, 40119, 40125].includes(code)) return 'MISSING_PERMISSION';
  if ([40000, 40002].includes(code)) return 'INVALID_REQUEST';
  return code === 40007 ? 'NOT_FOUND' : `ERROR_${code}`;
}

/** TikTok sends some IDs, such as page_id, as bare numbers beyond what JavaScript holds exactly. Those stay text. */
function withLongIds(raw: string): unknown {
  const keep = (_key: string, value: unknown, context?: { source?: string }) => typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) && /^\d+$/.test(context?.source ?? '') ? context!.source : value;
  return JSON.parse(raw, keep);
}

/**
 * TikTok Business API client. Peculiarities handled here:
 * - every endpoint needs a TRAILING SLASH (404 otherwise)
 * - business errors arrive as HTTP 200 with a non-zero envelope `code`
 * - array query params are JSON-encoded strings
 */
export class TikTokClient {
  readonly baseUrl: string;

  constructor(
    private readonly credentials: TikTokCredentials,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl = `${credentials.sandbox ? SANDBOX_BASE : PROD_BASE}/${TIKTOK_API_VERSION}`;
  }

  async get<T>(path: string, params: Record<string, unknown> = {}, options: { jsonContentType?: boolean; longIds?: boolean } = {}): Promise<T> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) continue;
      search.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    const query = search.size > 0 ? `?${search}` : '';
    return this.send<T>(`${path}${query}`, { method: 'GET', ...options });
  }

  /** `unchanged` tells from an accepted answer that nothing the user would notice was written. */
  async post<T>(path: string, body: Record<string, unknown>, unchanged?: (data: T) => boolean): Promise<T> {
    return this.send<T>(path, { method: 'POST', body: JSON.stringify(body) }, unchanged);
  }

  async postMultipart<T>(path: string, form: FormData): Promise<T> {
    return this.send<T>(path, { method: 'POST', body: form });
  }

  /** Account/file bindings are issued only after this credential accepts the native upload. */
  audienceFileReceipt(value: Record<string, unknown>): string {
    const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
    return payload + '.' + this.audienceReceiptMac(payload).toString('base64url');
  }
  verifyAudienceFileReceipt(receipt: string): unknown {
    const invalid = () => new AdportError('INVALID_INPUT', 'Invalid audience upload receipt; use the receipt from this credential’s approved upload.');
    if (receipt.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(receipt)) throw invalid();
    const [payload, signature] = receipt.split('.'), actual = Buffer.from(signature!, 'base64url'), expected = this.audienceReceiptMac(payload!);
    if (actual.toString('base64url') !== signature || actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalid();
    try { return JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')); } catch { throw invalid(); }
  }
  private audienceReceiptMac(payload: string): Buffer { return createHmac('sha256', this.credentials.accessToken).update('adport.tiktok.audience-file.v1.' + this.baseUrl + '.' + payload).digest(); }

  private async send<T>(pathWithQuery: string, init: { method: string; body?: string | FormData; jsonContentType?: boolean; longIds?: boolean }, unchanged?: (data: T) => boolean): Promise<T> {
    // Trailing slash is mandatory before the query string.
    const [path, query] = pathWithQuery.split('?');
    const url = `${this.baseUrl}/${path!.replace(/^\/|\/$/g, '')}/${query ? `?${query}` : ''}`;
    // The change log is ordered with POST, and changes nothing.
    const refuse = init.method === 'GET' || path === 'changelog/task/create' ? undefined : trackWriteRequest();
    const response = await this.fetchImpl(url, {
      method: init.method,
      headers: {
        'Access-Token': this.credentials.accessToken,
        ...(typeof init.body === 'string' || init.jsonContentType ? { 'content-type': 'application/json' } : {}),
      },
      body: init.body,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await response.text();
    if (!response.ok) {
      throw new AdportError('PROVIDER_ERROR', `TikTok API HTTP ${response.status} for ${path} (check method and trailing slash)`, raw);
    }
    const envelope = (init.longIds ? withLongIds(raw) : JSON.parse(raw)) as { code: number; message: string; request_id?: string; data?: T };
    if (envelope.code !== 0) {
      const refusal = refusalCode(envelope.code);
      if (refusal) refuse?.([refusal]);
      const hint = envelope.code === 40001 ? accessHint(path) : CODE_HINTS[envelope.code];
      throw new AdportError(
        'PROVIDER_ERROR',
        `TikTok API error ${envelope.code}: ${envelope.message}${hint ? `\n  ${hint}` : ''}` +
          (envelope.request_id ? ` [request_id: ${envelope.request_id}]` : ''),
        envelope,
      );
    }
    const data = (envelope.data ?? {}) as T;
    if (unchanged?.(data)) refuse?.([]);
    return data;
  }
}
