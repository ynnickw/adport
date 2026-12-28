import { AdportError, asRecord as fields, errorCode, FILE_TIMEOUT_MS, isRefusedStatus, oauthAnswer, REQUEST_TIMEOUT_MS, safeJson, trackWriteRequest, unansweredBy } from '@adport/core';

export interface MicrosoftCredentials {
  developerToken: string;
  clientId: string;
  refreshToken: string;
  /** Only for confidential (web) apps; native/CLI public clients have no secret. */
  clientSecret?: string;
  sandbox?: boolean;
}

export const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
export const MSADS_SCOPE = 'https://ads.microsoft.com/msads.manage offline_access';
/** Published universal sandbox developer token (anyone may use it in sandbox). */
export const SANDBOX_DEVELOPER_TOKEN = 'BBD37VB98';

function hosts(sandbox: boolean) {
  const infix = sandbox ? '.sandbox' : '';
  return {
    campaign: `https://campaign.api${infix}.bingads.microsoft.com/CampaignManagement/v13`,
    customer: `https://clientcenter.api${infix}.bingads.microsoft.com/CustomerManagement/v13`,
    reporting: `https://reporting.api${infix}.bingads.microsoft.com/Reporting/v13`,
    adinsight: `https://adinsight.api${infix}.bingads.microsoft.com/AdInsight/v13`,
  };
}

export type MicrosoftService = 'campaign' | 'customer' | 'reporting' | 'adinsight';

export interface RequestScope {
  /** Manager account (customer) id header. */
  customerId?: string;
  /** Ad account id header. */
  customerAccountId?: string;
}

/**
 * Microsoft Advertising REST v13 client. Public-client refresh tokens rotate.
 * onRefreshTokenRotated lets the credential store persist the replacement.
 */
export class MicrosoftAdsClient {
  private accessToken?: { token: string; expiresAt: number };
  private refreshing?: Promise<string>;
  private refreshToken: string;
  readonly sandbox: boolean;

  constructor(
    private readonly credentials: MicrosoftCredentials,
    private readonly onRefreshTokenRotated?: (token: string) => Promise<void>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.refreshToken = credentials.refreshToken;
    this.sandbox = credentials.sandbox ?? false;
  }

  async getAccessToken(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > Date.now()) {
      return this.accessToken.token;
    }
    this.refreshing ??= this.refreshAccessToken().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refreshAccessToken(): Promise<string> {
    const data = await this.exchangeRefreshToken(this.refreshToken);
    if (data.refreshToken !== this.refreshToken) {
      await this.onRefreshTokenRotated?.(data.refreshToken);
      this.refreshToken = data.refreshToken;
    }
    this.accessToken = { token: data.accessToken, expiresAt: (data.expiresAt - 60) * 1000 };
    return data.accessToken;
  }

  async exchangeRefreshToken(refreshToken: string) {
    const body = new URLSearchParams({
      client_id: this.credentials.clientId,
      scope: 'https://ads.microsoft.com/msads.manage',
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    if (this.credentials.clientSecret) body.set('client_secret', this.credentials.clientSecret);
    const data = await oauthAnswer('Microsoft Advertising', 'refresh_token', this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(12_000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    })) as { access_token: string; expires_in: number; refresh_token?: string };
    if (!data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
      throw new AdportError('PROVIDER_ERROR', 'Invalid Microsoft OAuth token response.');
    }
    return { accessToken: data.access_token, refreshToken: data.refresh_token || refreshToken,
      expiresAt: Math.floor(Date.now() / 1000) + data.expires_in };
  }

  async request<T>(
    service: MicrosoftService,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    scope: RequestScope = {},
    options: { privatePayload?: boolean } = {},
  ): Promise<T> {
    const token = await this.getAccessToken();
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      DeveloperToken: this.sandbox ? SANDBOX_DEVELOPER_TOKEN : this.credentials.developerToken,
      'content-type': 'application/json',
    };
    if (scope.customerId) headers.CustomerId = scope.customerId;
    if (scope.customerAccountId) headers.CustomerAccountId = scope.customerAccountId;
    // Reads are also POST requests, to paths such as Campaigns/QueryByIds. Only Campaign Management changes something.
    const refuse = method === 'GET' || service !== 'campaign' || /\/Query[A-Za-z]*$/.test(path) ? undefined : trackWriteRequest(), unanswered = unansweredBy('Microsoft Advertising', refuse);
    const response = await this.fetchImpl(`${hosts(this.sandbox)[service]}/${path.replace(/^\//, '')}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      // Images, conversions and customer lists are uploaded as JSON.
      signal: AbortSignal.timeout(/^(?:Media|(?:OfflineConversion\w+|CustomerListUserData)\/Apply)$/.test(path) ? FILE_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
    }).catch(unanswered);
    const raw = await response.text().catch(unanswered);
    const refusal = refuse && microsoftRefusal(response.status, safeJson(raw), body);
    if (refusal) refuse(refusal);
    if (!response.ok || options.privatePayload && response.status !== 200) {
      if (options.privatePayload) throw new AdportError('PROVIDER_ERROR', `microsoft: private request failed (HTTP ${response.status}); native response values omitted`);
      throw new AdportError('PROVIDER_ERROR', formatMicrosoftError(response.status, raw), safeJson(raw));
    }
    if (options.privatePayload) {
      try {
        if (!raw.trim()) throw new Error('Empty receipt');
        return JSON.parse(raw) as T;
      } catch { throw new AdportError('PROVIDER_ERROR', 'microsoft: private request returned an unrecognized JSON receipt; native values omitted'); }
    }
    if (!raw && refuse) return {} as T;
    try { return JSON.parse(raw) as T; } catch (error) { return unanswered(error); }
  }

  /** Downloads a report from the URL that Microsoft returned. That URL is enough, so no credentials are sent. */
  async download(url: string): Promise<Uint8Array> {
    const unanswered = unansweredBy('Microsoft Advertising');
    const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS) }).catch(unanswered);
    if (!response.ok) {
      throw new AdportError('PROVIDER_ERROR', `Microsoft report download failed (HTTP ${response.status})`);
    }
    return new Uint8Array(await response.arrayBuffer().catch(unanswered));
  }
}

type Fields = Record<string, unknown>;
const present = (value: unknown): Fields[] => Array.isArray(value) ? value.filter(item => item !== null).map(fields) : [];
/** What a successful answer says was refused: whole items, or parts of one such as a single negative keyword. */
export const refusedItems = (result: Fields): Fields[] => [...present(result.PartialErrors), ...present(result.NestedPartialErrors).flatMap(error => present(error.BatchErrors).length ? present(error.BatchErrors) : [error])];

/**
 * The error codes if Microsoft carried out nothing. An error answer rejects the whole request. A successful one lists
 * the items that were not added, updated or deleted, by their index in the request, so every item must be on that list:
 * https://learn.microsoft.com/advertising/campaign-management-service/batcherror. Code 0 is an internal error.
 */
function microsoftRefusal(status: number, answer: unknown, body: unknown): unknown[] | undefined {
  const result = fields(answer);
  let errors: Fields[];
  if (status !== 200) {
    errors = ['OperationErrors', 'BatchErrors', 'Errors'].flatMap(key => present(result[key]));
    if (!isRefusedStatus(status)) return undefined;
  } else {
    const lists = Object.values(fields(body)).filter(Array.isArray), items = lists[0] ?? [];
    const partial = present(result.PartialErrors), nested = present(result.NestedPartialErrors);
    const failed = (index: number) => partial.some(error => error.Index === index) || nested.some(error => {
      if (error.Index !== index) return false;
      const parts = present(error.BatchErrors), children = fields(items[index]).NegativeKeywords;
      return !parts.length || !Array.isArray(children) || children.every((_child, child) => parts.some(part => part.Index === child));
    });
    if (lists.length !== 1 || !items.length || !items.every((_item, index) => failed(index))) return undefined;
    errors = refusedItems(result);
  }
  if (!errors.length || errors.some(error => error.Code === 0)) return undefined;
  return errors.map(error => errorCode(typeof error.ErrorCode === 'string' ? error.ErrorCode.replace(/^CampaignService(?=[A-Z])/, '') : undefined) ?? (typeof error.Code === 'number' ? `ERROR_${error.Code}` : undefined));
}

interface BatchErrorItem {
  Code?: number;
  ErrorCode?: string;
  Message?: string;
  FieldPath?: string;
  Index?: number;
  Details?: string;
  Detail?: string;
}

/**
 * REST errors are serialized fault objects: ApiFaultDetail
 * {OperationErrors, BatchErrors}, AdApiFaultDetail {Errors}, plus TrackingId.
 */
export function formatMicrosoftError(status: number, raw: string): string {
  const parsed = safeJson(raw) as {
    TrackingId?: string;
    Type?: string;
    OperationErrors?: BatchErrorItem[];
    BatchErrors?: BatchErrorItem[];
    Errors?: BatchErrorItem[];
  };
  if (!parsed || typeof parsed !== 'object' || (!parsed.OperationErrors && !parsed.Errors && !parsed.BatchErrors)) {
    return `Microsoft Advertising API error (HTTP ${status})`;
  }
  const items = [...(parsed.OperationErrors ?? []), ...(parsed.BatchErrors ?? []), ...(parsed.Errors ?? [])];
  const lines = items.map((e) => {
    const where = e.Index !== undefined ? ` [item ${e.Index}${e.FieldPath ? ` ${e.FieldPath}` : ''}]` : '';
    return `${e.Code ?? '?'} ${e.ErrorCode ?? ''}: ${e.Message ?? e.Details ?? e.Detail ?? ''}${where}`;
  });
  let message = `Microsoft Advertising API error (HTTP ${status}, ${parsed.Type ?? 'fault'}):\n  ${lines.join('\n  ')}`;
  if (items.some((e) => e.Code === 105)) {
    message += '\n  Code 105 InvalidCredentials: check the developer token matches the environment (sandbox vs production).';
  }
  if (items.some((e) => e.Code === 117)) {
    message += '\n  Code 117 CallRateExceeded: wait 60s before retrying.';
  }
  if (parsed.TrackingId) message += ` [TrackingId: ${parsed.TrackingId}]`;
  return message;
}

export function formatPartialErrors(partialErrors: Array<BatchErrorItem | null> | undefined): string | undefined {
  const errors = partialErrors?.filter((error): error is BatchErrorItem => error !== null) ?? [];
  if (errors.length === 0) return undefined;
  return errors
    .map((e) => `item ${e.Index ?? '?'}: ${e.Code ?? ''} ${e.ErrorCode ?? ''} ${e.Message ?? ''}${e.FieldPath ? ` (${e.FieldPath})` : ''}`)
    .join('; ');
}
