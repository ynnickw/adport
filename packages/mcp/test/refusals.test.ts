import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DEFAULT_POLICY, PolicyEngine, providerFailure, type AdProvider, type ToolProvider, type WriteOperation } from '@adport/core';
import { AnalyticsClient, Ga4Provider, SearchConsoleProvider } from '@adport/provider-analytics';
import { AppleAdsClient } from '@adport/provider-apple';
import { EbayClient } from '@adport/provider-ebay';
import { GoogleAdsRestClient } from '@adport/provider-google';
import { GravityClient } from '@adport/provider-gravity';
import { GtmClient } from '@adport/provider-gtm';
import { LinkedInAdsClient } from '@adport/provider-linkedin';
import { MatomoClient, MatomoProvider } from '@adport/provider-matomo';
import { MetaGraphClient } from '@adport/provider-meta';
import { MicrosoftAdsClient } from '@adport/provider-microsoft';
import { OpenAIAdsClient } from '@adport/provider-openai';
import { PinterestAdsClient } from '@adport/provider-pinterest';
import { PostHogClient, PostHogProvider } from '@adport/provider-posthog';
import { RedditAdsClient } from '@adport/provider-reddit';
import { SnapchatAdsClient } from '@adport/provider-snapchat';
import { SpotifyAdsClient } from '@adport/provider-spotify';
import { TikTokClient } from '@adport/provider-tiktok';
import { XAdsClient } from '@adport/provider-x';

// Every platform that can change something must tell a refused change from an unknown one. A new
// platform has to be added here, either with its own error format or as a read-only platform.

type Answer = () => Response;
interface Platform {
  /** Send one change with the platform's own client. */
  write: (fetcher: typeof fetch) => Promise<unknown>;
  /** The platform's own error, in its documented format, and the reason that the card shows. */
  refused: Array<[what: string, answer: Answer, reason: string]>;
  /** Answers of this platform after which the change may still have been made. */
  open?: Array<[what: string, answer: Answer]>;
  /** A POST request that reads, sent before a refused change. It must not count as a change that went through. */
  read?: (fetcher: typeof fetch) => Promise<unknown>;
}

const json = (body: unknown, status = 200): Answer => () => Response.json(body, { status });
const app = { clientId: 'a', clientSecret: 'b', refreshToken: 'c' }, any = z.unknown(), object = z.object({});
const appleKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const apple = (fetcher: typeof fetch) => new AppleAdsClient({ clientId: 'a', teamId: 'b', keyId: 'c', privateKeyPem: appleKey, refreshToken: 'd' }, fetcher);
const ebay = (fetcher: typeof fetch) => new EbayClient(app, fetcher);
const google = (fetcher: typeof fetch) => new GoogleAdsRestClient({ ...app, developerToken: 'd' }, 'v25', fetcher);
const microsoft = (fetcher: typeof fetch) => new MicrosoftAdsClient({ developerToken: 'd', clientId: 'a', refreshToken: 'c' }, undefined, fetcher);
const openai = (fetcher: typeof fetch) => new OpenAIAdsClient({ apiKey: 'a' }, fetcher);
const pinterest = (fetcher: typeof fetch) => new PinterestAdsClient(app, fetcher);
const reddit = (fetcher: typeof fetch) => new RedditAdsClient({ ...app, userAgent: 'desktop:adport:test (by /u/test)' }, fetcher);
const spotify = (fetcher: typeof fetch) => new SpotifyAdsClient(app, fetcher);
const x = (fetcher: typeof fetch) => new XAdsClient({ consumerKey: 'a', consumerSecret: 'b', accessToken: 'c', accessTokenSecret: 'd' }, fetcher);

const microsoftError = { Index: 0, Code: 1100, ErrorCode: 'CampaignServiceInvalidCampaignId', Message: 'private value' };
const ebayError = (errorId: number, category = 'BUSINESS') => ({ errors: [{ errorId, domain: 'API_MARKETING', category, message: 'private value' }] });

const READ_ONLY = {
  ga4: () => new Ga4Provider(new AnalyticsClient(app)),
  gsc: () => new SearchConsoleProvider(new AnalyticsClient(app)),
  matomo: () => new MatomoProvider(new MatomoClient({ url: 'https://example.matomo.cloud', tokenAuth: 'a' })),
  posthog: () => new PostHogProvider(new PostHogClient({ host: 'eu', personalApiKey: 'a', projectIds: ['1'] })),
} satisfies Partial<Record<ToolProvider, () => AdProvider>>;

const PLATFORMS: Record<Exclude<ToolProvider, keyof typeof READ_ONLY>, Platform> = {
  google: {
    write: fetcher => google(fetcher).mutate('1234567890', 'campaigns', [{ update: {} }], { validateOnly: false }),
    refused: [['an invalid change', json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'private value', details: [{ errors: [{ errorCode: { campaignBudgetError: 'MONEY_AMOUNT_TOO_SMALL' }, message: 'private value' }] }] } }, 400), 'Money amount too small']],
  },
  meta: {
    write: fetcher => new MetaGraphClient({ accessToken: 'a' }, 'v26.0', fetcher).post('10', { status: 'PAUSED' }),
    refused: [['a missing permission', json({ error: { code: 200, message: 'private value' } }, 403), 'Missing permission']],
  },
  apple: {
    write: fetcher => apple(fetcher).request('PUT', 'campaigns/1', { body: {} }),
    refused: [['a change that is too late', json({ error: { code: 'INVALID_REQUEST', message: 'private value', details: [{ code: 'END_TIME_CANNOT_BE_MODIFIED' }] } }, 400), 'End time cannot be modified']],
    read: fetcher => apple(fetcher).request('POST', 'campaigns/query', { body: {} }),
  },
  // Return codes: https://business-api.tiktok.com/portal/docs?id=1737172488964097 (2026-12-23)
  tiktok: {
    write: fetcher => new TikTokClient({ accessToken: 'a' }, fetcher).post('campaign/status/update', { campaign_ids: ['1'] }),
    refused: [
      ['an invalid parameter', json({ code: 40002, message: 'private value' }), 'Invalid request'],
      ['a missing permission', json({ code: 40001, message: 'private value' }), 'Missing permission'],
      ['a rate limit', json({ code: 40100, message: 'private value' }), 'Too many requests'],
      ['an expired token', json({ code: 40102, message: 'private value' }), 'Access token expired or invalid'],
      ['any other rejection', json({ code: 40502, message: 'private value' }), 'Error 40502'],
    ],
    open: [
      ['a partial success', json({ code: 20001, message: 'Partially successful' })],
      ['a repeated request', json({ code: 40050, message: 'Duplicated' })],
      ['a write conflict', json({ code: 40202, message: 'Conflict' })],
      ['a system error', json({ code: 50000, message: 'System error' })],
      ['maintenance', json({ code: 60001, message: 'Maintenance' })],
    ],
  },
  // https://learn.microsoft.com/advertising/campaign-management-service/batcherror (2026-12-23)
  microsoft: {
    write: fetcher => microsoft(fetcher).request('campaign', 'PUT', 'Campaigns', { AccountId: '1', Campaigns: [{ Id: '5' }] }),
    refused: [
      ['a rejected request', json({ OperationErrors: [{ Code: 106, ErrorCode: 'UserIsNotAuthorized', Message: 'private value' }], BatchErrors: [] }, 400), 'User is not authorized'],
      ['an update whose only item failed', json({ PartialErrors: [microsoftError] }), 'Invalid campaign id'],
      ['an item without a known name', json({ PartialErrors: [{ Index: 0, Code: 4024 }] }), 'Error 4024'],
      ['a failed criterion', json({ CampaignCriterionIds: [null], NestedPartialErrors: [{ Index: 0, Code: 1100, ErrorCode: 'InvalidTarget', BatchErrors: null }] }), 'Invalid target'],
    ],
    open: [
      ['an internal error', json({ OperationErrors: [{ Code: 0, ErrorCode: 'InternalError' }] }, 400)],
      ['an internal error of the item', json({ PartialErrors: [{ Index: 0, Code: 0, ErrorCode: 'InternalError' }] })],
      ['an error without the item', json({ PartialErrors: [{ Code: 1100, ErrorCode: 'CampaignServiceInvalidCampaignId' }] })],
    ],
    read: fetcher => microsoft(fetcher).request('campaign', 'POST', 'Campaigns/QueryByIds', { CampaignIds: ['5'] }),
  },
  // https://ads-api.reddit.com/docs/v3, OpenAPI components errors_400 to errors_500
  reddit: {
    write: fetcher => reddit(fetcher).patch('campaigns/1', { data: {} }),
    refused: [
      ['an invalid change', json({ error: { code: 400, message: 'private value', fields: [{ field: 'name', message: 'private value' }] } }, 400), 'Invalid request'],
      ['a missing permission', json({ error: { code: 403, message: 'private value' } }, 403), 'Missing permission'],
      ['a removed campaign', json({ error: { code: 404, message: 'private value' } }, 404), 'Not found'],
    ],
    read: fetcher => reddit(fetcher).post('ad_accounts/1/reports', { data: {} }),
  },
  // https://developers.snap.com/api/marketing-api/Ads-API/api-patterns (2026-12-23)
  snapchat: {
    write: fetcher => new SnapchatAdsClient(app, fetcher).mutation('adaccounts/1/campaigns/2', 'PATCH', [], 'campaigns', 'campaign', any),
    refused: [
      ['a rejected patch', json({ request_status: 'ERROR', request_id: 'r', campaigns: [{ sub_request_status: 'ERROR', sub_request_error_reason: 'Error code: E2023, message: private value : [attribution_method cannot be changed once set]' }] }), 'Field cannot be changed'],
      ['a rejected patch with an error status', json({ request_status: 'ERROR', campaigns: [{ sub_request_status: 'ERROR', sub_request_error_reason: 'Error code: E38411, message: private value' }] }, 400), 'Error E38411'],
      ['a missing permission', json({ request_status: 'ERROR', error_code: 'E3003', display_message: 'private value' }, 403), 'Missing permission'],
      ['a rejected request without items', json({ request_status: 'ERROR', debug_message: 'private value' }, 400), 'Invalid request'],
    ],
    open: [
      ['items with different results', json({ request_status: 'ERROR', campaigns: [{ sub_request_status: 'SUCCESS', campaign: { id: '1' } }, { sub_request_status: 'ERROR' }] })],
      ['a partial result', json({ request_status: 'PARTIAL', campaigns: [{ sub_request_status: 'ERROR' }] })],
    ],
  },
  // ErrorResponse in https://developer.spotify.com/business/documentation/ads-api, OpenAPI v3
  spotify: {
    write: fetcher => spotify(fetcher).mutate('ad_accounts/1/campaigns/2', 'PATCH', { status: 'PAUSED' }, any),
    refused: [
      ['an invalid change', json({ sp_trace_id: '800c5a14-b8fd-4dc0-a4fa-38184111f67a', messages: ['private value'], error_codes: [{ code: 'INVALID.AD_SET.START_TIME_TOO_CLOSE', definition: 'private value' }] }, 400), 'Invalid ad set start time too close'],
      ['a missing permission', json({ messages: ['private value'] }, 403), 'Missing permission'],
    ],
    open: [['a conflict', json({ messages: ['private value'], error_codes: [{ code: 'IDEMPOTENCY_OUTCOME_INDETERMINATE' }] }, 409)]],
    read: fetcher => spotify(fetcher).mutate('ad_accounts/1/drafts/campaigns/2', 'POST', { action: 'VALIDATE' }, any),
  },
  // github.com/pinterest/api-description v5: AdBatchItem, ProductGroupPromotionResponseItem, Pinterest.Lib.Error
  pinterest: {
    write: fetcher => pinterest(fetcher).mutate('ad_accounts/1/campaigns', 'PATCH', [{ id: '2' }], any),
    refused: [
      ['an invalid change', json({ code: 2740, message: 'private value' }, 400), 'Error 2740'],
      ['a missing permission', json({ code: 29, message: 'private value' }, 403), 'Missing permission'],
      ['a failed item with a list of errors', json({ items: [{ data: null, exceptions: [{ code: 2, message: 'private value' }] }] }), 'Error 2'],
      ['a failed item with one error', json({ items: [{ exceptions: { code: 2, message: 'private value' } }] }), 'Error 2'],
      ['failed keywords', json({ keywords: [], errors: [{ data: {}, error_messages: ['private value'] }] }), 'Invalid request'],
    ],
    open: [
      ['items with different results', json({ items: [{ data: { id: '1' }, exceptions: [] }, { data: null, exceptions: [{ code: 2, message: 'x' }] }] })],
      ['an error next to a result', json({ items: [{ data: { id: '1' }, exceptions: [{ code: 2, message: 'x' }] }] })],
      ['some failed keywords', json({ keywords: [{ id: '1' }], errors: [{}] })],
    ],
    read: fetcher => pinterest(fetcher).mutate('ad_accounts/1/ad_groups/audience_sizing', 'POST', {}, any),
  },
  // https://learn.microsoft.com/linkedin/marketing/error-responses (2026-12-23)
  linkedin: {
    write: fetcher => new LinkedInAdsClient(app, fetcher).update('adAccounts/1/adCampaigns/2', { status: 'PAUSED' }),
    refused: [
      ['an invalid field', json({ status: 400, serviceErrorCode: 10007, code: 'MULTIPLE_VALIDATIONS_FAILED', message: 'private value', errorDetails: { inputErrors: [{ code: 'DATE_TOO_EARLY', description: 'private value' }] } }, 400), 'Date too early'],
      ['a missing permission', json({ status: 403, code: 'NO_PERMISSION_TO_UPDATE', message: 'private value' }, 403), 'No permission to update'],
      ['an error without a code', json({ status: 401, serviceErrorCode: 65601, message: 'private value' }, 401), 'Access token expired or invalid'],
    ],
    open: [['a write conflict', json({ status: 409, code: 'CONFLICT', message: 'Write Conflict' }, 409)]],
  },
  // https://docs.x.com/x-ads-api/fundamentals/error-codes-and-responses (2026-12-23)
  x: {
    write: fetcher => x(fetcher).request('POST', 'batch/accounts/a1/targeting_criteria', any, {}, []),
    refused: [
      ['an invalid parameter', json({ errors: [{ code: 'INVALID_PARAMETER', parameter: 'start_time', message: 'private value' }], request: { params: {} } }, 400), 'Invalid parameter'],
      ['a rate limit', json({ errors: [{ code: 'TOO_MANY_REQUESTS', message: 'private value' }] }, 429), 'Too many requests'],
      ['a batch with a failed item', json({ data: [], operation_errors: [[], [{ code: 'INVALID_TARGETING_TYPE', message: 'private value' }]] }), 'Invalid targeting type'],
      ['a rejected media upload', json({ title: 'Forbidden', type: 'about:blank', status: 403, detail: 'private value' }, 403), 'Missing permission'],
    ],
    open: [
      ['a lock timeout', json({ errors: [{ code: 'LOCK_ACQUISITION_TIMEOUT' }] }, 423)],
      ['a batch with a result', json({ data: [{ id: 'abc' }], operation_errors: [[], [{ code: 'INVALID_TARGETING_TYPE' }]] })],
      ['an error in a successful answer', json({ data: {}, errors: [{ code: 'INVALID_PARAMETER' }] })],
    ],
  },
  openai: {
    write: fetcher => openai(fetcher).post('campaigns/1/pause', object),
    refused: [
      ['an invalid change', json({ error: { message: 'private value', type: 'invalid_request_error', code: 'budget_too_low' } }, 400), 'Budget too low'],
      ['an error without a code', json({ error: { message: 'private value', code: null } }, 403), 'Missing permission'],
    ],
    open: [['a conflict', json({ error: { message: 'x' } }, 409)]],
    read: fetcher => openai(fetcher).post('conversions/insights', any, {}),
  },
  // https://docs.trygravity.com/api-reference/advertiser/overview.md (2026-12-23)
  gravity: {
    write: fetcher => new GravityClient({ apiKey: 'a' }, fetcher).patch('campaigns/1', object, {}),
    refused: [
      ['a missing conversion event', json({ detail: { code: 'capi_event_not_received', event_type: 'purchase', message: 'private value' } }, 409), 'Capi event not received'],
      ['a conflict without a code', json({ detail: 'private value' }, 409), 'Conflict with the current state'],
      ['missing billing', json({ detail: 'private value' }, 402), 'Payment required'],
      ['an invalid field', json({ detail: [{ loc: ['body', 'name'], msg: 'private value' }] }, 422), 'Invalid request'],
    ],
    open: [['an unavailable service', json({ detail: 'Try again' }, 503)]],
  },
  // Marketing API error IDs: https://developer.ebay.com/api-docs/sell/marketing/resources/campaign
  ebay: {
    write: fetcher => ebay(fetcher).post('marketing', 'ad_campaign/1/pause', any),
    refused: [
      ['a business rule', json(ebayError(36170), 409), 'Daily budget change limit reached'],
      ['any other error ID', json(ebayError(35045, 'REQUEST'), 400), 'Error 35045'],
      ['a missing permission', json(ebayError(1100, 'REQUEST'), 403), 'Missing permission'],
      ['a token that is refused twice', json(ebayError(1001, 'REQUEST'), 401), 'Access token expired or invalid'],
    ],
    open: [["eBay's own fault", json(ebayError(35001, 'APPLICATION'), 409)]],
    read: fetcher => ebay(fetcher).post('marketing', 'ad_report_task', any, {}),
  },
  // https://developers.google.com/tag-platform/tag-manager/api/v2/errors
  gtm: {
    write: fetcher => new GtmClient(app, fetcher).request('accounts/1/containers/2/workspaces/3/tags/4', 'PUT', {}),
    refused: [
      ['a missing permission', json({ error: { code: 403, message: 'private value', errors: [{ domain: 'global', reason: 'insufficientPermissions', message: 'private value' }] } }, 403), 'Insufficient permissions'],
      ['an error without a reason', json({ error: { code: 404, message: 'private value', status: 'NOT_FOUND' } }, 404), 'Not found'],
    ],
  },
};

const TOKEN_HOSTS = ['appleid.apple.com', 'oauth2.googleapis.com', 'login.microsoftonline.com', 'accounts.snapchat.com', 'accounts.spotify.com', 'www.reddit.com', 'www.linkedin.com'];
const isTokenRequest = (input: string | URL | Request) => { const url = new URL(String(input)); return TOKEN_HOSTS.includes(url.hostname) || url.pathname.endsWith('/oauth/token') || url.pathname.endsWith('/oauth2/token'); };
const signedIn = json({ access_token: 'token', expires_in: 3600, token_type: 'bearer', scope: '' });
/** Answer sign-in requests with a token, and everything else as given. */
const platformAnswers = (answer: Answer, signIn = signedIn) => (async (input: string | URL | Request, init?: RequestInit) => {
  if (!init?.signal) throw new Error('This request has no time limit');
  return isTokenRequest(input) ? signIn() : answer();
}) as typeof fetch;

let home: string;
beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'adport-refusals-')); process.env.ADPORT_HOME = home; });
afterEach(() => { delete process.env.ADPORT_HOME; rmSync(home, { recursive: true, force: true }); });

/** Approve a change that runs the given requests, and return what the card learns about it. */
async function apply(id: string, send: () => Promise<unknown>) {
  const op: WriteOperation = { tool: `${id}_set_campaign_status`, provider: id, accountId: '1', kind: 'update', payload: { campaign_id: '2', status: 'PAUSED' } };
  const provider: AdProvider = {
    id, capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [], report: async () => { throw new Error('not used'); },
    previewWrite: async () => ({ summary: 'Pause campaign', changes: ['~ status'], coercions: [], budgetDeltas: [], serverValidated: false }),
    // Some platforms report a failed item in a successful answer, which their services then turn into an error.
    applyWrite: async () => { await send(); throw new Error('The change failed'); },
  };
  const engine = new PolicyEngine(DEFAULT_POLICY), { pendingOperationId } = await engine.validate(provider, op);
  await expect(engine.apply(provider, op, pendingOperationId)).rejects.toThrow();
  return engine.approvalState(pendingOperationId);
}

const NO_ANSWER: Array<[string, Answer]> = [
  ['a lost connection', () => { throw new TypeError('fetch failed'); }],
  ['a request that took too long', () => { throw new DOMException('The operation timed out.', 'TimeoutError'); }],
  ['an answer that breaks off', () => new Response('{"data":{"id":')],
  ['a web page', () => new Response('<html>private value')],
];

describe.each(Object.entries(PLATFORMS))('%s', (id, { write, refused, open = [], read }) => {
  it.each(refused)('reports %s as not applied, with the reason', async (_what, answer, reason) => {
    const status = await apply(id, () => write(platformAnswers(answer)));
    expect(status).toEqual({ state: 'used', outcome: 'REFUSED', reason });
  });

  it.each<[string, Answer]>([
    ['a server error', () => Response.json(JSON.parse('{"error":{"code":500,"message":"x"},"detail":"x","message":"x","code":50000}'), { status: 500 })],
    ['a 4xx page that is not from the platform', () => new Response('<html>Bad request</html>', { status: 400 })],
    ['a timeout', json({ error: { code: 408, message: 'x' }, detail: 'x', message: 'x', code: 50000 }, 408)],
    ...NO_ANSWER,
    ['a change that went through', json({ code: 0, data: { id: '2' }, request_status: 'SUCCESS', campaigns: [{ sub_request_status: 'SUCCESS', campaign: { id: '2' } }], success: true, result: { id: '2' } })],
    ...open,
  ])('leaves %s unknown', async (_what, answer) => {
    expect(await apply(id, () => write(platformAnswers(answer)))).toEqual({ state: 'used' });
  });

  it.each(NO_ANSWER)('does not advise to repeat a change after %s', async (_what, answer) => {
    await write(platformAnswers(answer)).then(() => { throw new Error('The change was reported as done'); }, (error: Error) => expect(error.message).not.toMatch(/Try again|private/));
  });

  it('leaves a refusal after an accepted change unknown', async () => {
    let first = true;
    const fetcher = platformAnswers(() => { if (!first) return refused[0]![1](); first = false; return Response.json({ code: 0 }); });
    expect(await apply(id, async () => { await write(fetcher).catch(() => undefined); await write(fetcher); })).toEqual({ state: 'used' });
  });

  it.runIf(read)('does not count a read as a change', async () => {
    expect(await apply(id, async () => { await read!(platformAnswers(json({ code: 0, data: {} }))).catch(() => undefined); await write(platformAnswers(refused[0]![1])); })).toMatchObject({ outcome: 'REFUSED' });
  });

  it.runIf(read).each(NO_ANSWER)('says that a read with POST got no answer after %s', async (_what, answer) => {
    await expect(read!(platformAnswers(answer))).rejects.toThrow(/^[\w ]+ did not answer\./);
  });
});

// Meta, TikTok, Snapchat, Pinterest (videos), Spotify and LinkedIn check this next to their upload tools.
it.each<[string, (fetcher: typeof fetch) => Promise<unknown>]>([
  ['an image to Google', fetcher => google(fetcher).mutate('1234567890', 'assets', [{}], { validateOnly: false })],
  ['conversions to Google', fetcher => google(fetcher).uploadConversions('1234567890', 'uploadClickConversions', [], false)],
  ['an image to Microsoft', fetcher => microsoft(fetcher).request('campaign', 'POST', 'Media', {})],
  ['conversions to Microsoft', fetcher => microsoft(fetcher).request('campaign', 'POST', 'OfflineConversions/Apply', {})],
  ['a report from Microsoft', fetcher => microsoft(fetcher).download('https://example.com/report.zip')],
  ['an image to Pinterest', fetcher => pinterest(fetcher).mutate('pins', 'POST', {}, any)],
  ['a file to Apple', fetcher => apple(fetcher).request('POST', 'assets', { form: new FormData() })],
  ['a file to OpenAI', fetcher => openai(fetcher).postForm('files', any, new FormData())],
  ['a part of a video to X', fetcher => x(fetcher).mediaRequest('POST', 'media/upload/1/append', any)],
])('gives %s four minutes', async (_what, send) => {
  const limit = vi.spyOn(AbortSignal, 'timeout');
  await send(platformAnswers(json({ data: {} })));
  expect(limit).toHaveBeenLastCalledWith(240_000);
  limit.mockRestore();
});

// The other platforms have tokens that are not renewed.
describe.each(['google', 'apple', 'microsoft', 'reddit', 'snapchat', 'spotify', 'pinterest', 'linkedin', 'ebay', 'gtm'] as const)('the renewed sign-in of %s', id => {
  it.each<[string, Answer, RegExp, string]>([
    ['a revoked grant', json({ error: 'invalid_grant', error_description: 'private value' }, 400), /\(HTTP 400, invalid_grant\)\. The sign-in has expired or was revoked\. Connect [\w ]+ again\.$/i, 'authorization'],
    ['a wrong app secret', json({ error: 'invalid_client' }, 401), /\(HTTP 401, invalid_client\)\. Check the /, 'unknown'],
    ['a rate limit', json({ message: 'private value' }, 429), /\(HTTP 429\)\. Try again later\.$/, 'rate_limit'],
    ['an outage', () => new Response('<html>', { status: 503 }), /\(HTTP 503\)\. Try again later\.$/, 'temporary'],
    ['a lost connection', NO_ANSWER[0]![1], / did not answer\. .* Try again in a few minutes\.$/, 'temporary'],
    ['a web page', () => new Response('<html>'), / did not answer\. .* Try again in a few minutes\.$/, 'temporary'],
  ])('says what to do after %s', async (_what, signIn, message, kind) => {
    let sent = 0;
    const error = await PLATFORMS[id].write(platformAnswers(() => { sent++; return Response.json({}); }, signIn)).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringMatching(message) });
    expect(providerFailure(error)).toBe(kind);
    expect(sent).toBe(0);
  });
});

describe('Microsoft batches', () => {
  const send = (body: unknown, answer: unknown) => apply('microsoft', () => microsoft(platformAnswers(json(answer))).request('campaign', 'POST', 'Keywords', body));
  const two = { AdGroupId: '1', Keywords: [{}, {}] };
  it('are refused only if every item failed', async () => {
    expect(await send(two, { KeywordIds: [null, null], PartialErrors: [{ ...microsoftError, Index: 1 }, microsoftError] })).toMatchObject({ outcome: 'REFUSED' });
    expect(await send(two, { KeywordIds: ['7', null], PartialErrors: [{ ...microsoftError, Index: 1 }] })).toEqual({ state: 'used' });
  });
  it('look at every negative keyword of an entity', async () => {
    const body = { EntityNegativeKeywords: [{ EntityId: '1', NegativeKeywords: [{}, {}] }] }, error = (Index: number) => ({ Index, Code: 1, ErrorCode: 'InvalidKeyword' });
    expect(await send(body, { NestedPartialErrors: [{ Index: 0, BatchErrors: [error(0), error(1)] }] })).toEqual({ state: 'used', outcome: 'REFUSED', reason: 'Invalid keyword' });
    expect(await send(body, { NestedPartialErrors: [{ Index: 0, BatchErrors: [error(1)] }] })).toEqual({ state: 'used' });
  });
});

// These requests go to the Data Manager API, not to the Google Ads API.
describe('Google customer lists', () => {
  const refusal = json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'private value', details: [{ reason: 'SERVICE_DISABLED' }] } }, 403), accepted = json({ requestId: 'r' });
  const send = (validateOnly: boolean, ...answers: Answer[]) => {
    const client = google((async (input: string | URL | Request) => isTokenRequest(input)
      ? Response.json({ access_token: 'token', expires_in: 3600, scope: 'https://www.googleapis.com/auth/datamanager' }) : answers.shift()!()) as typeof fetch);
    return apply('google', async () => { while (answers.length) await client.audienceMembers('1234567890', '5', 'ingest', { audienceMembers: [] }, validateOnly); });
  };
  it('are refused only if Google refused every request that adds people', async () => {
    expect(await send(false, refusal)).toEqual({ state: 'used', outcome: 'REFUSED', reason: 'Service disabled' });
    expect(await send(false, accepted, refusal)).toEqual({ state: 'used' });
    expect(await send(true, refusal)).toEqual({ state: 'used' });
  });
});
