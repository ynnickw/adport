import { AdportError, asRecord, isRefusedStatus, REQUEST_TIMEOUT_MS, safeJson, trackWriteRequest, unansweredBy } from '@adport/core';

export type Row = Record<string, unknown>;

export interface MetaCredentials {
  /** Long-lived user token or (preferred) a system-user token. */
  accessToken: string;
  /** Optional app id and secret for token expiry checks via /debug_token. */
  appId?: string;
  appSecret?: string;
}

const GRAPH_BASE = 'https://graph.facebook.com';
// Latest published Graph/Marketing API version. Bump only after Meta publishes
// the matching reference and official Business SDK metadata.
export const DEFAULT_GRAPH_VERSION = 'v26.0';

/** Hosted requests end after five minutes, so an upload has to end before that. */
export const UPLOAD_TIMEOUT_MS = 180_000;

/** Ad account ids are numeric; Graph URL paths require the "act_" prefix. */
export function normalizeAccountId(id: string): string {
  const normalized = id.replace(/^act_/, '').trim();
  if (!/^\d+$/.test(normalized)) {
    throw new AdportError('INVALID_INPUT', `"${id}" is not a valid Meta ad account id (numeric, with or without act_).`);
  }
  return normalized;
}

/** Meta can also list objects that another ad account shares with this one. */
export function ownedElsewhere(row: Row, account: string): boolean {
  const owner = text(row.account_id).replace(/^act_/, '');
  return /^\d+$/.test(owner) && owner !== account;
}

/** Account status codes per the Ad Account reference. */
export const ACCOUNT_STATUS: Record<number, string> = {
  1: 'ACTIVE',
  2: 'DISABLED',
  3: 'UNSETTLED',
  7: 'PENDING_RISK_REVIEW',
  8: 'PENDING_SETTLEMENT',
  9: 'IN_GRACE_PERIOD',
  100: 'PENDING_CLOSURE',
  101: 'CLOSED',
};

/**
 * Minimal Graph API client for the Marketing API. Bearer-token auth; GET with
 * query params, POST as form-encoded fields (arrays/objects JSON-stringified,
 * matching the documented curl examples).
 */
export class MetaGraphClient {
  constructor(
    private readonly credentials: MetaCredentials,
    private readonly version: string = process.env.META_API_VERSION ?? DEFAULT_GRAPH_VERSION,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const search = new URLSearchParams(params);
    const query = search.size > 0 ? `?${search}` : '';
    return this.send<T>(`${path}${query}`, { method: 'GET' });
  }

  /** Keep continuations on the requested edge; never replay a next URL's token or filters. */
  async getPage<T>(path: string, params: Record<string, string>): Promise<{ rows: T[]; next_cursor?: string }> {
    const result = await this.get<{ data?: T[]; paging?: { next?: string; cursors?: { after?: string } } }>(path, params);
    if (!Array.isArray(result.data)) throw new AdportError('PROVIDER_ERROR', 'Meta returned an invalid data page.');
    if (!result.paging?.next) return { rows: result.data };
    let next: URL;
    try { next = new URL(result.paging.next); } catch { throw new AdportError('PROVIDER_ERROR', 'Meta returned an invalid pagination destination.'); }
    const after = next.searchParams.get('after');
    // Meta answers an outgoing version with a newer one and links to that one. Only the cursor is used.
    const [, served, edge] = /^\/v(\d+\.\d+)\/(.+)$/.exec(next.pathname) ?? [];
    if (next.origin !== GRAPH_BASE || next.username || next.password || next.hash || edge !== path || Number(served) < Number(this.version.slice(1)) || !after || after.length > 4096 || /[\u0000-\u001f\u007f]/.test(after) || (result.paging.cursors?.after !== undefined && result.paging.cursors.after !== after)) {
      throw new AdportError('PROVIDER_ERROR', 'Meta returned an invalid pagination destination or cursor.');
    }
    return { rows: result.data, next_cursor: after };
  }

  async post<T>(path: string, fields: Record<string, unknown>, timeout?: number): Promise<T> {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    return this.send<T>(path, { method: 'POST', body }, timeout);
  }

  async delete<T>(path: string, fields: Record<string, unknown> = {}): Promise<T> {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    return this.send<T>(path, { method: 'DELETE', ...(body.size > 0 ? { body } : {}) });
  }

  async postMultipart<T>(path: string, body: FormData): Promise<T> {
    return this.send<T>(path, { method: 'POST', body }, UPLOAD_TIMEOUT_MS);
  }

  private async send<T>(path: string | URL, init: { method: string; body?: URLSearchParams | FormData }, timeout = REQUEST_TIMEOUT_MS): Promise<T> {
    const dryRun = init.body instanceof URLSearchParams && (init.body.get('execution_options') ?? '').includes('validate_only');
    const refuse = init.method === 'GET' || dryRun ? undefined : trackWriteRequest(), unanswered = unansweredBy('Meta', refuse);
    const response = await this.fetchImpl(path instanceof URL ? path.href : `${GRAPH_BASE}/${this.version}/${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${this.credentials.accessToken}`,
        ...(init.body instanceof URLSearchParams ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: init.body,
      signal: AbortSignal.timeout(timeout),
    }).catch(unanswered);
    const raw = await response.text().catch(unanswered);
    if (!response.ok) {
      const code = metaErrorCode(raw);
      const error = new AdportError('PROVIDER_ERROR', formatMetaError(response.status, raw), safeJson(raw));
      if (code && isRefusedStatus(response.status)) { refuse?.([code]); refusals.set(error, code); }
      throw error;
    }
    if (!raw && refuse) return {} as T;
    try { return JSON.parse(raw) as T; } catch (error) { return unanswered(error); }
  }

  /** Paged GET over an edge, following paging.next up to maxItems. */
  async getPaged<T>(path: string, params: Record<string, string>, maxItems: number): Promise<T[]> {
    const items: T[] = [];
    let next: string | undefined;
    while (items.length < maxItems) {
      const url = next ? new URL(next) : undefined;
      if (url && (url.origin !== GRAPH_BASE || url.username || url.password)) throw new AdportError('PROVIDER_ERROR', 'Meta returned an invalid pagination destination.');
      const data: { data?: T[]; paging?: { next?: string } } = await (url ? this.send(url, { method: 'GET' }) : this.get(path, params));
      items.push(...(data.data ?? []));
      next = data.paging?.next;
      if (!next) break;
    }
    return items.slice(0, maxItems);
  }

  /** Token health via /debug_token; needs appId+appSecret (app access token). */
  async debugToken(): Promise<{ isValid: boolean; expiresAt?: number; scopes?: string[] } | undefined> {
    if (!this.credentials.appId || !this.credentials.appSecret) return undefined;
    const data = await this.get<{ data?: { is_valid?: boolean; expires_at?: number; scopes?: string[] } }>(
      'debug_token',
      {
        input_token: this.credentials.accessToken,
        access_token: `${this.credentials.appId}|${this.credentials.appSecret}`,
      },
    );
    return data.data
      ? { isValid: data.data.is_valid ?? false, expiresAt: data.data.expires_at, scopes: data.data.scopes }
      : undefined;
  }
}

/** Meta accepts one edit per object every 30 seconds and counts dry runs. Checked against the rate limiting guide and live on 2026-12-23. */
const EDIT_LIMIT_SUBCODE = 4841018;
const EDIT_LIMIT_WAIT_MS = 31_000;

export function isEditLimit(error: unknown): boolean {
  if (!(error instanceof AdportError)) return false;
  const details = error.details as { error?: { error_subcode?: number } } | undefined;
  return details?.error?.error_subcode === EDIT_LIMIT_SUBCODE;
}

/** Only for one edit of one object: Meta refused the first request as a whole, so sending it again cannot repeat a change. */
export async function withinEditLimit<T>(edit: () => Promise<T>): Promise<T> {
  try { return await edit(); } catch (error) {
    if (!isEditLimit(error)) throw error;
    await new Promise(resolve => setTimeout(resolve, EDIT_LIMIT_WAIT_MS));
    return edit();
  }
}

/** Errors after which it is certain that Meta changed nothing, with their code. */
const refusals = new WeakMap<AdportError, string>();
/** Whether the same request can get another answer later. Meta counts requests per hour, so a full quota counts too. */
export const canWorkLater = (error: unknown): boolean => [undefined, 'TOO_MANY_REQUESTS'].includes(refusals.get(error as AdportError));
export const LOOK_FIRST = 'Look for it in Ads Manager before trying again.';

/** Why one of several new objects is missing. Unless Meta refused the request, the object may exist anyway. */
export function creationFailure(error: unknown, label: string): string {
  if (!(error instanceof AdportError)) return `Meta did not confirm this ${label}. ${LOOK_FIRST}`;
  if (refusals.has(error) || error.code !== 'PROVIDER_ERROR' || error.message.endsWith(LOOK_FIRST)) return error.message;
  return `${error.message}\n  Meta may have created this ${label}. ${LOOK_FIRST}`;
}

export const isUnclear = ({ message }: Row): boolean => text(message).endsWith(LOOK_FIRST);

/**
 * Meta numbers its errors. Name the common ones. Undefined for a temporary or
 * unknown error (codes 1 and 2), after which Meta may still have made the change.
 */
function metaErrorCode(raw: string): string | undefined {
  const { error } = (safeJson(raw) ?? {}) as { error?: { code?: number; error_subcode?: number; is_transient?: boolean } };
  const code = error?.code, subcode = error?.error_subcode;
  if (subcode === EDIT_LIMIT_SUBCODE) return 'EDITED_LESS_THAN_30_SECONDS_AGO';
  if (typeof code !== 'number') return undefined;
  if ([4, 17, 32, 613].includes(code) || code >= 80000 && code <= 80014) return 'TOO_MANY_REQUESTS';
  if (code === 1 || code === 2 || error?.is_transient) return undefined;
  if (code === 190) return 'ACCESS_TOKEN_EXPIRED_OR_INVALID';
  if (code === 10 || code >= 200 && code < 300) return 'MISSING_PERMISSION';
  return `META_ERROR_${code}${typeof subcode === 'number' ? `_SUBCODE_${subcode}` : ''}`;
}

/** Graph error shape: error.{message,type,code,error_subcode,error_user_msg,fbtrace_id}. */
export function formatMetaError(status: number, raw: string): string {
  const parsed = safeJson(raw) as {
    error?: {
      message?: string;
      type?: string;
      code?: number;
      error_subcode?: number;
      error_user_title?: string;
      error_user_msg?: string;
      fbtrace_id?: string;
    };
  };
  const error = parsed?.error;
  if (!error) return `Meta Marketing API error (HTTP ${status})`;
  const parts = [`Meta Marketing API error (HTTP ${status}, code ${error.code ?? '?'}`];
  if (error.error_subcode) parts.push(`subcode ${error.error_subcode}`);
  let message = `${parts.join(', ')}): ${error.message ?? 'request failed'}`;
  if (error.error_user_msg) message += `\n  ${error.error_user_title ? `${error.error_user_title}: ` : ''}${error.error_user_msg}`;
  if (error.code === 190) message += '\n  The access token is invalid or expired. Run `adport connect meta`.';
  if (error.error_subcode === EDIT_LIMIT_SUBCODE) message += '\n  Meta accepts one edit per object every 30 seconds. This request changed nothing. Wait a minute before the next one.';
  if (error.fbtrace_id) message += ` [fbtrace_id: ${error.fbtrace_id}]`;
  return message;
}

/** JSON text with object IDs that are numbers too large for JavaScript. They become strings, text and decimals stay as they are. */
export function parseWithIds(json: string): Row {
  try { return asRecord(JSON.parse(json.replace(/"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/g, token => /^\d{16,}$/.test(token) ? `"${token}"` : token))); } catch { return {}; }
}

export const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
