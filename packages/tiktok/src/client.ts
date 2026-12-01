import { AdportError } from '@adport/core';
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

  async get<T>(path: string, params: Record<string, unknown> = {}, options: { jsonContentType?: boolean } = {}): Promise<T> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) continue;
      search.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    const query = search.size > 0 ? `?${search}` : '';
    return this.send<T>(`${path}${query}`, { method: 'GET', ...options });
  }

  async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.send<T>(path, { method: 'POST', body: JSON.stringify(body) });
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

  private async send<T>(pathWithQuery: string, init: { method: string; body?: string | FormData; jsonContentType?: boolean }): Promise<T> {
    // Trailing slash is mandatory before the query string.
    const [path, query] = pathWithQuery.split('?');
    const url = `${this.baseUrl}/${path!.replace(/^\/|\/$/g, '')}/${query ? `?${query}` : ''}`;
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
    const envelope = JSON.parse(raw) as { code: number; message: string; request_id?: string; data?: T };
    if (envelope.code !== 0) {
      const pixelPermission = ['pixel/list', 'pixel/event/stats'].includes(path?.replace(/^\/|\/$/g, '') ?? '') && envelope.code === 40001;
      const hint = pixelPermission
        ? 'Pixel access was denied. Check the developer app’s Pixel/measurement permission and this advertiser’s grant. After the app gains approval, reconnect TikTok in Adport Cloud under Ad platforms. Choose Reconnect on the TikTok Ads row or in its Manage menu, then select the same advertiser. For local Adport, run `adport connect tiktok`. Reconnecting alone cannot add an unapproved app permission.'
        : CODE_HINTS[envelope.code];
      throw new AdportError(
        'PROVIDER_ERROR',
        `TikTok API error ${envelope.code}: ${envelope.message}${hint ? `\n  ${hint}` : ''}` +
          (envelope.request_id ? ` [request_id: ${envelope.request_id}]` : ''),
        envelope,
      );
    }
    return (envelope.data ?? {}) as T;
  }
}
