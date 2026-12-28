import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore, dailyBudgetChange } from '@adport/core';
import { fakeFetch } from '../../core/test/fixtures/fake-fetch.js';
import { AppleAdsClient, formatAppleError } from '../src/client.js';
import { resolveAppleCredentials } from '../src/index.js';
import { createClientSecret } from '../src/jwt.js';
import { AppleAdsProvider } from '../src/provider.js';
import { appleTools } from '../src/tools.js';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const CREDS = {
  clientId: 'SEARCHADS.11111111-2222-3333-4444-555555555555',
  teamId: 'SEARCHADS.11111111-2222-3333-4444-555555555555',
  keyId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  privateKeyPem: PEM,
};

// Doc-faithful token response (implementing-oauth doc, verified 2026-08-07).
const tokenRoute = {
  match: (url: string) => url.includes('appleid.apple.com/auth/oauth2/token'),
  reply: { access_token: 'eyJhbGci-test', token_type: 'Bearer', expires_in: 3600, scope: 'searchadsorg' },
};

// Official v1 adgroups, keywords and ads PUT endpoints, checked 2026-11-03.
describe('Apple child activation', () => {
  it.each([
    ['apple_set_campaign_status', 'campaign_id', 'campaigns'],
    ['apple_set_ad_group_status', 'ad_group_id', 'adgroups'],
    ['apple_set_keyword_status', 'keyword_id', 'keywords'],
    ['apple_set_ad_status', 'ad_id', 'ads'],
  ])('previews %s through a scoped read and applies only the status field', async (tool, field, collection) => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: url => url.endsWith(`/${collection}/2`), reply: { result: { id: 2, name: 'Paused test', status: 'PAUSED', adAccountId: 1 } } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = { tool, provider: 'apple', accountId: '1', kind: 'update' as const, payload: { [field]: '2', status: 'ENABLED' } };
    expect((await provider.previewWrite(op, { forcePausedCreation: true })).serverValidated).toBe(false);
    expect(calls.filter(c => c.url.includes(`/${collection}/`)).every(c => c.init.method === 'GET')).toBe(true);
    expect(await provider.applyWrite(op, { forcePausedCreation: true })).toEqual({ applied: true, resourceIds: ['2'] });
    const write = calls.find(c => c.init.method === 'PUT')!;
    expect(JSON.parse(String(write.init.body))).toEqual({ status: 'ENABLED' });
    expect((write.init.headers as Record<string, string>)['X-AP-Context']).toBe('adAccountId=1');
    expect(appleTools(provider).find(t => t.name === tool)?.annotations.readOnly).toBe(false);
  });
  it('refuses a response for a different account before writing', async () => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: () => true, reply: { result: { id: 2, status: 'PAUSED', adAccountId: 9 } } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    await expect(provider.previewWrite({ tool: 'apple_set_ad_status', provider: 'apple', accountId: '1', kind: 'update', payload: { ad_id: '2', status: 'ENABLED' } }, { forcePausedCreation: true })).rejects.toThrow('selected ad account');
    expect(calls.some(c => c.init.method === 'PUT')).toBe(false);
  });
});

// Wire shapes: developer.apple.com/documentation/apple-ads-platform-api,
// KeywordCreateBulkRequest, NegativeKeywordCreate, CampaignUpdate, CreativeCreate (2026-10-24).
describe('Apple campaign setup capabilities', () => {
  const guard = { forcePausedCreation: true };
  it('previews 16 keywords without writes and applies them in one atomic batch with bid policy deltas', async () => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: (url) => url.endsWith('/keywords/bulk-create'), reply: { result: [{ success: true, result: { id: 20 } }] } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = { tool: 'apple_create_keywords', provider: 'apple', accountId: '1', kind: 'create' as const, payload: {
      ad_group_id: '2', keywords: Array.from({ length: 16 }, (_, i) => ({ text: `keyword ${i}`, match_type: 'EXACT', bid: 0.5, currency: 'EUR', status: 'ENABLED' })),
    } };
    expect((await provider.previewWrite(op, guard)).budgetDeltas).toHaveLength(16);
    expect(calls).toHaveLength(0);
    expect(await provider.applyWrite(op, guard)).toEqual({ applied: true, resourceIds: ['20'] });
    const requests = calls.filter((c) => c.url.endsWith('/keywords/bulk-create'));
    expect(requests).toHaveLength(1);
    const body = JSON.parse(String(requests[0]!.init.body));
    expect(body.allowPartialSuccess).toBe(false);
    expect(body.items).toHaveLength(16);
    expect(body.items[0]).toEqual({ correlationId: 0, data: { adGroupId: 2, text: 'keyword 0', matchType: 'EXACT', status: 'PAUSED', bid: { amount: '0.5', currency: 'EUR' } } });
  });
  it.each(['campaign_id', 'ad_group_id'])('creates active exclusions at %s scope without enabling ads', async (scope) => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: (url) => url.endsWith('/negative-keywords/bulk-create'), reply: { result: [] } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    await provider.applyWrite({ tool: 'apple_create_negative_keywords', provider: 'apple', accountId: '1', kind: 'create', payload: { [scope]: '2', keywords: [{ text: 'irrelevant', match_type: 'EXACT' }] } }, guard);
    expect(JSON.parse(String(calls.at(-1)!.init.body)).items[0].data).toEqual({ [scope === 'campaign_id' ? 'campaignId' : 'adGroupId']: 2, text: 'irrelevant', matchType: 'EXACT', status: 'ENABLED' });
  });
  it('does not report bulk item failures as successful applies', async () => {
    const { impl } = fakeFetch([tokenRoute, { match: (url) => url.endsWith('/keywords/bulk-create'), reply: { result: [{ success: false, error: { message: 'Invalid bid' } }] } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    await expect(provider.applyWrite({ tool: 'apple_create_keywords', provider: 'apple', accountId: '1', kind: 'create', payload: { ad_group_id: '2', keywords: [{ text: 'test', match_type: 'EXACT' }] } }, guard)).rejects.toThrow('Apple refused 1 of 1 keywords');
  });
  // CampaignUpdate and AdGroupUpdate: startTime/endTime mutable, endTime nullable (docs and Node SDK 0ad7f1e8, 2026-12-23).
  // An ad group without endTime inherits the campaign end date.
  describe('schedules', () => {
    beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-10-05T00:00:00.000Z'), toFake: ['Date'] }); });
    afterEach(() => { vi.useRealTimers(); });
    const campaign = { id: 2, adAccountId: 1, name: 'Couples', status: 'PAUSED', startTime: '2026-10-01T00:00:00.000', endTime: '2026-10-10T00:00:00.000' };
    const group = { id: 5, adAccountId: 1, campaignId: 2, name: 'Exact', status: 'PAUSED', startTime: '2026-10-01T00:00:00.000', endTime: '2026-10-10T00:00:00.000' };
    const setup = (changes: { campaign?: object; group?: object } = {}) => {
      const { impl, calls } = fakeFetch([tokenRoute,
        { match: url => url.endsWith('/campaigns/2'), reply: { result: { ...campaign, ...changes.campaign } } },
        { match: url => url.endsWith('/adgroups/query'), reply: { result: [{ ...group, ...changes.group }, { id: 6, name: 'Follows campaign', endTime: null }, { id: 7, name: 'Removed', endTime: '2026-10-02T00:00:00.000', deleted: true }] } },
        { match: url => url.endsWith('/adgroups/5'), reply: { result: { ...group, ...changes.group } } },
      ]);
      const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
      const op = (tool: string, payload: Record<string, unknown>) => ({ tool, provider: 'apple', accountId: '1', kind: 'update' as const, payload });
      return { provider, op, puts: () => calls.filter(c => c.init.method === 'PUT').map(c => ({ path: c.url.split('/v1/')[1], body: JSON.parse(String(c.init.body)) })), calls };
    };

    it('edits only campaign dates and validates against the existing start', async () => {
      const { provider, op, puts, calls } = setup();
      const write = op('apple_set_campaign_schedule', { campaign_id: '2', end_time: '2026-11-01T00:00:00.000Z' });
      const preview = await provider.previewWrite(write, guard);
      expect(preview.changes[0]).toBe('~ campaign 2 endTime 2026-10-10T00:00:00.000 → 2026-11-01T00:00:00.000');
      expect(puts()).toEqual([]);
      expect(JSON.parse(String(calls.find(c => c.url.endsWith('/adgroups/query'))!.init.body)).filters).toEqual([{ field: 'campaignId', operator: 'EQUALS', value: ['2'] }]);
      await provider.applyWrite(write, guard);
      expect(puts()).toEqual([{ path: 'campaigns/2', body: { endTime: '2026-11-01T00:00:00.000' } }]);
      await expect(provider.previewWrite(op('apple_set_campaign_schedule', { campaign_id: '2', end_time: '2026-09-01T00:00:00.000Z' }), guard)).rejects.toThrow('after its start');
    });
    it('names ad groups that would keep an extended campaign stopped', async () => {
      const extend = { campaign_id: '2', end_time: '2026-11-01T00:00:00.000' };
      const { provider, op } = setup();
      const notices = (await provider.previewWrite(op('apple_set_campaign_schedule', extend), guard)).changes.filter(change => change.startsWith('!'));
      expect(notices).toEqual([expect.stringMatching(/^! 1 ad group\(s\) .*"Exact" \(5, ends 2026-10-10T00:00:00\.000\)\. .*apple_set_ad_group_schedule/)]);
      const aligned = setup({ group: { endTime: '2026-11-01T00:00:00.000' } });
      expect((await aligned.provider.previewWrite(op('apple_set_campaign_schedule', extend), guard)).changes).toHaveLength(1);
    });
    it('edits only ad-group dates and warns when the campaign ends first', async () => {
      const { provider, op, puts } = setup();
      const write = op('apple_set_ad_group_schedule', { ad_group_id: '5', end_time: '2026-11-01T00:00:00.000Z' });
      expect((await provider.previewWrite(write, guard)).changes).toEqual([
        '~ ad group 5 endTime 2026-10-10T00:00:00.000 → 2026-11-01T00:00:00.000',
        expect.stringMatching(/^! Campaign "Couples" \(2\) ends 2026-10-10T00:00:00\.000.*apple_set_campaign_schedule/),
      ]);
      expect(puts()).toEqual([]);
      expect(await provider.applyWrite(write, guard)).toEqual({ applied: true, resourceIds: ['5'] });
      expect(puts()).toEqual([{ path: 'adgroups/5', body: { endTime: '2026-11-01T00:00:00.000' } }]);
      await expect(provider.previewWrite(op('apple_set_ad_group_schedule', { ad_group_id: '5', start_time: '2026-10-11T00:00:00.000' }), guard)).rejects.toThrow('ad group end must be after its start');
    });
    it('clears an ad-group end date with null so it follows the campaign', async () => {
      const { provider, op, puts } = setup({ campaign: { endTime: null } });
      const write = op('apple_set_ad_group_schedule', { ad_group_id: '5', end_time: null });
      expect((await provider.previewWrite(write, guard)).changes).toEqual(['~ ad group 5 endTime 2026-10-10T00:00:00.000 → (campaign end date)']);
      await provider.applyWrite(write, guard);
      expect(puts()).toEqual([{ path: 'adgroups/5', body: { endTime: null } }]);
    });
    it('warns only when an ended, enabled entity would resume delivery', async () => {
      const ended = setup({ group: { status: 'ENABLED', endTime: '2020-01-02T00:00:00.000', startTime: '2020-01-01T00:00:00.000' }, campaign: { endTime: null } });
      const restart = expect.stringContaining('restart delivery and spend immediately');
      const preview = (payload: object) => ended.provider.previewWrite(ended.op('apple_set_ad_group_schedule', { ad_group_id: '5', ...payload }), guard);
      expect((await preview({ end_time: '2999-01-01T00:00:00.000' })).changes).toContainEqual(restart);
      expect((await preview({ start_time: '2998-01-01T00:00:00.000', end_time: '2999-01-01T00:00:00.000' })).changes).not.toContainEqual(restart);
      const paused = setup({ group: { endTime: '2020-01-02T00:00:00.000', startTime: '2020-01-01T00:00:00.000' }, campaign: { endTime: null } });
      expect((await paused.provider.previewWrite(ended.op('apple_set_ad_group_schedule', { ad_group_id: '5', end_time: '2999-01-01T00:00:00.000' }), guard)).changes).not.toContainEqual(restart);
    });
    // Live response 2026-12-23: HTTP 400 END_TIME_CANNOT_BE_MODIFIED "Cannot modify end time after campaign's end time has been reached."
    it.each(['2026-11-01T00:00:00.000', null])('refuses to preview end date %s for a campaign that has ended', async end_time => {
      const { provider, op, puts } = setup({ campaign: { status: 'ENABLED', endTime: '2026-10-04T00:00:00.000' } });
      await expect(provider.previewWrite(op('apple_set_campaign_schedule', { campaign_id: '2', end_time }), guard)).rejects.toThrow(/"Couples" ended 2026-10-04.*Create a new campaign/);
      expect(puts()).toEqual([]);
    });
    it('says an ad group cannot run once its campaign has ended, instead of promising a restart', async () => {
      const over = '2026-10-04T00:00:00.000';
      const { provider, op } = setup({ campaign: { endTime: over }, group: { status: 'ENABLED', endTime: over } });
      const { changes } = await provider.previewWrite(op('apple_set_ad_group_schedule', { ad_group_id: '5', end_time: '2026-11-01T00:00:00.000' }), guard);
      expect(changes.filter(change => change.startsWith('!'))).toEqual([expect.stringMatching(/^! Campaign "Couples" \(2\) ended .*will not run.*Create a new campaign/)]);
    });
    it.each(['apple_set_campaign_schedule', 'apple_set_ad_group_schedule'])('%s refuses another account and empty changes', async (tool) => {
      const { provider, op, puts } = setup({ campaign: { adAccountId: 9 }, group: { adAccountId: 9 } });
      const target = tool === 'apple_set_campaign_schedule' ? { campaign_id: '2' } : { ad_group_id: '5' };
      await expect(provider.applyWrite(op(tool, { ...target, end_time: '2026-11-01T00:00:00.000' }), guard)).rejects.toThrow('selected ad account');
      expect(puts()).toEqual([]);
      const input = appleTools(provider).find(t => t.name === tool)!.input;
      expect(input.safeParse({ account_id: '1', ...target }).success).toBe(false);
      expect(input.safeParse({ account_id: '1', ...target, end_time: null }).success).toBe(true);
      expect(input.safeParse({ account_id: '1', ...target, start_time: null }).success).toBe(false);
    });
  });
  it('creates a product page creative and links it to a paused ad', async () => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: () => true, reply: { result: { id: 3 } } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    await provider.applyWrite({ tool: 'apple_create_creative', provider: 'apple', accountId: '1', kind: 'create', payload: { name: 'CPP', adam_id: '123', product_page_id: '76659d7a-d146-43d3-b6b8-b7a12f74bf6b' } }, guard);
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toMatchObject({ creativeType: 'CUSTOM_PRODUCT_PAGE', destination: { destinationType: 'APP_STORE_PRODUCT_PAGE', parameters: { adamId: '123', productPageId: '76659d7a-d146-43d3-b6b8-b7a12f74bf6b' } } });
    await provider.applyWrite({ tool: 'apple_create_ad', provider: 'apple', accountId: '1', kind: 'create', payload: { name: 'Ad', ad_group_id: '2', creative_id: '3', status: 'ENABLED' } }, guard);
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ name: 'Ad', adGroupId: 2, creativeId: 3, status: 'PAUSED' });
  });
  it.each(['adgroups', 'keywords', 'negative_keywords', 'ads', 'creatives', 'product_pages'])('exposes paginated %s reads without dropping provider fields', async (resource) => {
    const result = [{ id: 3, status: 'PAUSED', bid: { amount: '0.5', currency: 'EUR' }, automatedKeywordsOptIn: true, targeting: { deviceClass: { include: ['IPHONE'] } }, matchType: 'EXACT' }];
    const { impl, calls } = fakeFetch([tokenRoute, { match: () => true, reply: { result, pagination: { totalCount: 101 } } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const tool = appleTools(provider).find((t) => t.name === `apple_${resource}`)!;
    const input = tool.input.parse({ account_id: '1', offset: 100, filters: [{ field: 'campaignId', value: ['2'] }] });
    expect(await tool.handler(input as never, {} as never)).toMatchObject({ result, pagination: { totalCount: 101 } });
    expect(JSON.parse(String(calls.at(-1)!.init.body)).pagination.offset).toBe(100);
  });
  // POST /v1/negative-keywords/query: adGroupId IS_NULL has no value and needs a campaignId (docs, 2026-12-24).
  it.each(['IS_NULL', 'IS_NOT_NULL'])('lists the exclusions of a campaign with adGroupId %s', async (operator) => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: (url) => url.endsWith('/negative-keywords/query'), reply: { result: [{ id: 3, campaignId: 2, text: 'free app' }] } }]);
    const tool = appleTools(new AppleAdsProvider(new AppleAdsClient(CREDS, impl))).find((t) => t.name === 'apple_negative_keywords')!;
    const input = tool.input.parse({ account_id: '1', filters: [{ field: 'campaignId', value: ['2'] }, { field: 'adGroupId', operator }] });
    await tool.handler(input as never, {} as never);
    expect(JSON.parse(String(calls.at(-1)!.init.body)).filters).toEqual([{ field: 'campaignId', operator: 'EQUALS', value: ['2'] }, { field: 'adGroupId', operator }]);
  });
  it('rejects filters whose value does not fit the operator', () => {
    const tool = appleTools(new AppleAdsProvider(new AppleAdsClient(CREDS, fakeFetch([]).impl))).find((t) => t.name === 'apple_negative_keywords')!;
    expect(tool.input.safeParse({ account_id: '1', filters: [{ field: 'adGroupId' }] }).success).toBe(false);
    expect(tool.input.safeParse({ account_id: '1', filters: [{ field: 'adGroupId', operator: 'IS_NULL', value: ['2'] }] }).success).toBe(false);
  });
});

describe('createClientSecret (ES256 JWT)', () => {
  it('produces a JWT with the documented header and claims', () => {
    const secret = createClientSecret(CREDS, new Date('2026-08-07T00:00:00Z'));
    const [headerB64, payloadB64, signature] = secret.split('.');
    const header = JSON.parse(Buffer.from(headerB64!, 'base64url').toString()) as Record<string, string>;
    const payload = JSON.parse(Buffer.from(payloadB64!, 'base64url').toString()) as Record<string, unknown>;
    expect(header).toEqual({ alg: 'ES256', kid: CREDS.keyId });
    expect(payload.iss).toBe(CREDS.teamId);
    expect(payload.sub).toBe(CREDS.clientId);
    expect(payload.aud).toBe('https://appleid.apple.com');
    expect((payload.exp as number) - (payload.iat as number)).toBe(3600);
    // ES256 raw r||s signature is 64 bytes.
    expect(Buffer.from(signature!, 'base64url')).toHaveLength(64);
  });
});

describe('credentials from environment variables', () => {
  it('reads a private key on one line and names a key that cannot be read', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'adport-apple-env-'));
    try {
      for (const [name, value] of Object.entries({ CLIENT_ID: CREDS.clientId, TEAM_ID: CREDS.teamId, KEY_ID: CREDS.keyId, PRIVATE_KEY: PEM.replaceAll('\n', '\\n') })) vi.stubEnv(`APPLE_ADS_${name}`, value);
      expect(await resolveAppleCredentials(new CredentialStore(directory))).toEqual(CREDS);
      expect(() => createClientSecret({ ...CREDS, privateKeyPem: PEM.slice(0, 80) })).toThrow('The Apple Ads private key could not be read');
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('AppleAdsClient', () => {
  it('requests tokens with client_credentials + searchadsorg and caches them', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      { match: (url) => url.includes('/v1/acls'), reply: { result: { acls: [] }, error: null } },
    ]);
    const client = new AppleAdsClient(CREDS, impl);
    await client.request('GET', 'acls');
    await client.request('GET', 'acls');
    const tokenCalls = calls.filter((c) => new URL(c.url).hostname === 'appleid.apple.com');
    expect(tokenCalls).toHaveLength(1);
    const body = new URLSearchParams(String(tokenCalls[0]!.init.body));
    expect(tokenCalls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(body.get('grant_type')).toBe('client_credentials');
    expect(body.get('scope')).toBe('searchadsorg');
    expect(body.get('client_secret')).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it('refreshes delegated service-provider access without requesting the organization scope', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      { match: (url) => url.includes('/v1/acls'), reply: { result: { acls: [] }, error: null } },
    ]);
    const client = new AppleAdsClient({ ...CREDS, refreshToken: 'tenant-refresh-token' }, impl);
    await client.request('GET', 'acls');
    const body = new URLSearchParams(String(calls[0]!.init.body));
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('tenant-refresh-token');
    expect(body.has('scope')).toBe(false);
  });

  it.each([
    [{ error: 'invalid_grant' }, 'Apple Ads OAuth client_credentials failed (HTTP 400, invalid_grant). Check the client identity, uploaded public key, and delegated account access.'],
    [{ error: 'secret value <b>' }, 'Apple Ads OAuth client_credentials failed (HTTP 400). Check the client identity'],
  ])('names the OAuth code when Apple refuses the sign-in: %j', async (reply, message) => {
    const { impl } = fakeFetch([{ ...tokenRoute, status: 400, reply }]);
    await expect(new AppleAdsClient(CREDS, impl).request('GET', 'acls')).rejects.toThrow(message);
  });

  it('asks for a new sign-in when Apple ended the stored grant', async () => {
    const { impl } = fakeFetch([{ ...tokenRoute, status: 400, reply: { error: 'invalid_grant' } }]);
    await expect(new AppleAdsClient({ ...CREDS, refreshToken: 'ended' }, impl).request('GET', 'acls'))
      .rejects.toThrow('Apple Ads OAuth refresh_token failed (HTTP 400, invalid_grant). The sign-in has expired or was revoked. Connect Apple Ads again.');
  });

  it('sends X-AP-Context adAccountId on account-scoped calls but not on /acls', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      { match: (url) => url.includes('/v1/'), reply: { result: [], pagination: null, error: null } },
    ]);
    const client = new AppleAdsClient(CREDS, impl);
    await client.request('GET', 'acls');
    await client.request('POST', 'campaigns/query', { adAccountId: '40669820', body: {} });
    const aclHeaders = calls[1]!.init.headers as Record<string, string>;
    const campaignHeaders = calls[2]!.init.headers as Record<string, string>;
    expect(aclHeaders['X-AP-Context']).toBeUndefined();
    expect(campaignHeaders['X-AP-Context']).toBe('adAccountId=40669820');
  });

  it('formats v1 errors with top-level and detailed codes', () => {
    const message = formatAppleError(
      400,
      JSON.stringify({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', details: [{ code: 'INVALID_BID', message: 'bidStrategy.bid is invalid' }] } }),
    );
    expect(message).toContain('INVALID_REQUEST: Invalid request');
    expect(message).toContain('INVALID_BID: bidStrategy.bid is invalid');
  });
});

describe('AppleAdsProvider', () => {
  it('maps the recommendation pause action to the guarded status tool', () => {
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, vi.fn() as unknown as typeof fetch));
    expect(provider.standardActions().pauseCampaign?.('40669820', '542370642')).toEqual({
      tool: 'apple_set_campaign_status',
      input: { account_id: '40669820', campaign_id: '542370642', status: 'PAUSED' },
    });
  });

  it('lists ad accounts from the v1 ACL response', async () => {
    const { impl } = fakeFetch([
      tokenRoute,
      { match: (url) => url.endsWith('/ad-accounts/40669820'), reply: { result: { currency: 'EUR', timezone: 'Europe/Berlin' } } },
      {
        match: (url) => url.includes('/acls'),
        reply: {
          result: { acls: [{ adAccount: { id: 40669820, name: 'Trip Trek', orgId: 27154130 }, roles: ['ADMIN'] }] },
          error: null,
        },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const accounts = await provider.listAccounts();
    expect(accounts).toEqual([{ provider: 'apple', id: '40669820', name: 'Trip Trek', status: 'ADMIN', currency: 'EUR', timezone: 'Europe/Berlin' }]);
  });

  it('keeps an ad account whose details are denied, but not one that could not be read', async () => {
    const routes = (status: number) => [
      tokenRoute,
      { match: (url: string) => url.endsWith('/ad-accounts/11'), status, reply: { error: { code: 'ERROR', message: 'No details' } } },
      { match: (url: string) => url.endsWith('/ad-accounts/12'), reply: { result: { currency: 'EUR', timezone: 'Europe/Berlin' } } },
      { match: (url: string) => url.includes('/acls'), reply: { result: { acls: [{ adAccount: { id: 11, name: 'Limited' } }, { adAccount: { id: 12, name: 'Open' } }] }, error: null } },
    ];
    const list = (status: number) => new AppleAdsProvider(new AppleAdsClient(CREDS, fakeFetch(routes(status)).impl)).listAccounts();
    expect(await list(403)).toEqual([
      { provider: 'apple', id: '11', name: 'Limited' },
      { provider: 'apple', id: '12', name: 'Open', currency: 'EUR', timezone: 'Europe/Berlin' },
    ]);
    await expect(list(429)).rejects.toThrow('HTTP 429');
  });

  it('maps campaign reports: taps→clicks, totalInstalls→conversions, localSpend string→spend', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/v1/campaigns/query'),
        reply: { result: [{ id: 542370642, promotedObjectType: 'APPSTORE_APP' }] },
      },
      {
        match: (url) => url.includes('/reports/apps/campaigns/query'),
        reply: {
          result: {
            rows: [
                {
                  totalMetrics: {
                    impressions: 4510,
                    taps: 132,
                    ttr: 0.0293,
                    totalInstalls: 41,
                    localSpend: { amount: '95.50', currency: 'USD' },
                    tapInstallCPI: { amount: '2.33', currency: 'USD' },
                    tapInstallRate: 0.31,
                  },
                  metadata: { id: 542370642, name: 'TripTrek example campaign', status: 'ENABLED' },
                },
              ],
          },
          pagination: { offset: 0, pageSize: 200, totalCount: 1 },
          error: null,
        },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const report = await provider.report({
      accountIds: ['40669820'],
      level: 'campaign',
      metrics: ['spend', 'clicks', 'conversions', 'cpa', 'ctr'],
      dateRange: { start: '2026-07-01', end: '2026-07-31' },
    });
    const row = report.rows[0]!;
    expect(row.entity).toEqual({ level: 'campaign', id: '542370642', name: 'TripTrek example campaign', status: 'ENABLED' });
    expect(row.metrics).toEqual({ spend: 95.5, clicks: 132, conversions: 41, cpa: 2.33, ctr: 2.93 });

    const body = JSON.parse(String(calls.find((c) => c.url.includes('/reports/apps/campaigns/query'))!.init.body)) as Record<string, unknown>;
    expect(body.timeRange).toEqual({ start: '2026-07-01', end: '2026-07-31', timeZone: 'ORTZ' });
    expect(body.pagination).toEqual({ offset: 0, pageSize: 200 });
    expect(body.options).toEqual({ includeRows: ['GRAND_TOTAL'] });
  });

  it('lists campaigns through POST /campaigns/query with v1 pagination', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/v1/campaigns/query'),
        reply: { result: [{ id: 42, name: 'Maps launch', status: 'PAUSED' }], pagination: { offset: 0, pageSize: 250, totalCount: 1 } },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    await expect(provider.listCampaigns('40669820', 250)).resolves.toEqual([
      { id: 42, name: 'Maps launch', status: 'PAUSED' },
    ]);
    const call = calls.find((item) => item.url.endsWith('/campaigns/query'))!;
    expect(call.init.method).toBe('POST');
    expect(JSON.parse(String(call.init.body))).toEqual({
      pagination: { offset: 0, pageSize: 250, fetchTotalCount: false },
    });
  });

  it('creates v1 campaigns with nested dailyBudget and targeting plus pause coercion', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/v1/campaigns'),
        reply: { result: { id: 886873328, name: 'Example', status: 'PAUSED' }, error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = {
      tool: 'apple_create_campaign',
      provider: 'apple',
      accountId: '40669820',
      kind: 'create' as const,
      payload: { name: 'Example', adam_id: 535500008, countries_or_regions: ['US', 'CA'], daily_budget: 16.1, currency: 'USD', status: 'ENABLED' },
    };
    const preview = await provider.previewWrite(op, { forcePausedCreation: true });
    expect(preview.serverValidated).toBe(false);
    expect(preview.coercions).toHaveLength(1);
    expect(preview.budgetDeltas[0]!.toMicros).toBe(16_100_000);

    const result = await provider.applyWrite(op, { forcePausedCreation: true });
    expect(result.resourceIds).toEqual(['886873328']);
    const body = JSON.parse(String(calls.find((c) => c.url.endsWith('/v1/campaigns'))!.init.body)) as Record<string, unknown>;
    expect(body.dailyBudget).toEqual({ value: { amount: '16.1', currency: 'USD' } });
    expect(body.status).toBe('PAUSED');
    expect(body.promotedObjectType).toBe('APPSTORE_APP');
    expect(body.promotedObjectId).toBe('535500008');
    expect(body.targeting).toEqual({
      supplySource: { include: ['APPSTORE'] },
      countryOrRegion: { include: ['US', 'CA'] },
      supplyPlacement: { include: ['APPSTORE_SEARCH_RESULTS'] },
    });
    expect(body.bidStrategy).toEqual({
      bidStrategyType: 'MANUAL_CPT',
      bidStrategyGoal: 'TAP',
    });
    expect(body).not.toHaveProperty('startTime');
    expect(body).not.toHaveProperty('endTime');
  });

  it('creates campaigns with a future UTC start and an end date', async () => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: (url) => url.endsWith('/v1/campaigns'), reply: { result: { id: 1 } } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = {
      tool: 'apple_create_campaign', provider: 'apple', accountId: '1', kind: 'create' as const,
      payload: { name: 'Holiday', adam_id: 1, countries_or_regions: ['US'], daily_budget: 3.5, currency: 'EUR', start_time: '2026-12-26T00:00:00.000Z', end_time: '2027-01-04T23:59:59.000' },
    };
    expect((await provider.previewWrite(op, { forcePausedCreation: true })).changes[0]).toContain('start=2026-12-26T00:00:00.000 end=2027-01-04T23:59:59.000');
    await provider.applyWrite(op, { forcePausedCreation: true });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toMatchObject({ startTime: '2026-12-26T00:00:00.000', endTime: '2027-01-04T23:59:59.000', status: 'PAUSED' });
    await expect(provider.previewWrite({ ...op, payload: { ...op.payload, end_time: '2026-12-25T00:00:00.000' } }, { forcePausedCreation: true })).rejects.toThrow('after its start');
  });

  it('updates budgets via a partial v1 PUT and reports the delta', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/campaigns/542370642'),
        reply: {
          result: { id: 542370642, name: 'TripTrek example campaign', status: 'ENABLED', dailyBudget: { value: { amount: '4.1', currency: 'USD' } } },
          error: null,
        },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = {
      tool: 'apple_set_budget',
      provider: 'apple',
      accountId: '40669820',
      kind: 'update' as const,
      payload: { campaign_id: '542370642', daily_budget: 8.2 },
    };
    const preview = await provider.previewWrite(op, { forcePausedCreation: true });
    expect(preview.budgetDeltas[0]).toMatchObject({ fromMicros: 4_100_000, toMicros: 8_200_000 });

    await provider.applyWrite(op, { forcePausedCreation: true });
    const putCall = calls.find((c) => c.url.includes('/campaigns/542370642') && c.init.method === 'PUT')!;
    expect(JSON.parse(String(putCall.init.body))).toEqual({
      dailyBudget: { value: { amount: '8.2', currency: 'USD' } },
    });
  });

  it('sets a missing daily budget in the currency of the ad account and never guesses one', async () => {
    const op = { tool: 'apple_set_budget', provider: 'apple', accountId: '1', kind: 'update' as const, payload: { campaign_id: '2', daily_budget: 5 } };
    const setup = (account: object) => {
      const { impl, calls } = fakeFetch([
        tokenRoute,
        { match: (url) => url.endsWith('/campaigns/2'), reply: { result: { id: 2, name: 'C', dailyBudget: null } } },
        { match: (url) => url.endsWith('/ad-accounts/1'), reply: { result: account } },
      ]);
      return { provider: new AppleAdsProvider(new AppleAdsClient(CREDS, impl)), calls };
    };
    const { provider, calls } = setup({ id: 1, currency: 'EUR' });
    expect((await provider.previewWrite(op, { forcePausedCreation: true })).summary).toBe('Change Apple campaign "C" daily budget (unset) → 5 EUR');
    await provider.applyWrite(op, { forcePausedCreation: true });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ dailyBudget: { value: { amount: '5', currency: 'EUR' } } });
    await expect(setup({ id: 1 }).provider.previewWrite(op, { forcePausedCreation: true })).rejects.toThrow('does not report the currency');
  });

  it('allows documented v1 query reads but rejects mutating POST paths', async () => {
    const { impl } = fakeFetch([
      tokenRoute,
      {
        match: (url, body) => url.includes('/campaigns/query') && body.includes('pagination'),
        reply: { result: [], pagination: null, error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    await expect(
      provider.apiRead({ account_id: '40669820', method: 'POST', path: 'campaigns/query', body: { pagination: {} } }),
    ).resolves.toMatchObject({ result: [] });
    await expect(
      provider.apiRead({ account_id: '40669820', method: 'POST', path: 'campaigns', body: {} }),
    ).rejects.toThrow('unsupported read path');
  });

  it('guards generic creates, coerces nested statuses, and reports Money budgets', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/v1/adgroups'),
        reply: { result: { id: 1234 }, pagination: null, error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = {
      tool: 'apple_api_create',
      provider: 'apple',
      accountId: '40669820',
      kind: 'create' as const,
      payload: {
        path: 'adgroups',
        body: {
          campaignId: 542370642,
          name: 'Exact',
          pricingModel: 'CPT',
          status: 'ENABLED',
          bidStrategy: {
            bidStrategyType: 'MANUAL_CPT',
            bidStrategyGoal: 'TAP',
            bid: { amount: '2.5', currency: 'USD' },
          },
        },
      },
    };
    const preview = await provider.previewWrite(op, { forcePausedCreation: true });
    expect(preview.coercions).toHaveLength(1);
    expect(preview.budgetDeltas).toEqual([{ target: 'body.bidStrategy.bid', toMicros: 2_500_000 }]);
    await provider.applyWrite(op, { forcePausedCreation: true });
    const body = JSON.parse(String(calls.find((call) => call.url.endsWith('/adgroups'))!.init.body));
    expect(body.status).toBe('PAUSED');
  });

  it('does not read the ID of a shared budget as money', async () => {
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, fakeFetch([]).impl));
    const body = { name: 'New', dailyBudget: { value: { amount: '50', currency: 'EUR' } }, sharedBudgets: [{ budgetId: 555666777 }] };
    const op = { tool: 'apple_api_create', provider: 'apple', accountId: '1', kind: 'create' as const, payload: { path: 'campaigns', body } };
    expect((await provider.previewWrite(op, { forcePausedCreation: true })).budgetDeltas).toEqual([{ target: 'body.dailyBudget.value', toMicros: 50_000_000 }]);
    await expect(provider.previewWrite({ ...op, tool: 'apple_api_update', kind: 'update', payload: { path: 'campaigns/2', body: { sharedBudgets: body.sharedBudgets } } }, { forcePausedCreation: true })).rejects.toThrow('monetary updates');
  });

  it('creates ad accounts without an account-scoped context header', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/v1/ad-accounts'),
        reply: { result: { id: 123456789 }, pagination: null, error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = {
      tool: 'apple_api_create',
      provider: 'apple',
      accountId: 'policy-scope',
      kind: 'create' as const,
      payload: {
        path: 'ad-accounts',
        body: {
          name: 'AwayFinder Ad Account',
          productFeatures: ['APPSTORE_APP_MANUAL'],
          delegations: [{ resourceId: '12345678', resourceType: 'CONTENT_PROVIDER' }],
        },
      },
    };
    await provider.applyWrite(op, { forcePausedCreation: true });
    const create = calls.find((call) => call.url.endsWith('/ad-accounts'))!;
    expect((create.init.headers as Record<string, string>)['X-AP-Context']).toBeUndefined();
  });

  it('uses typed v1 contracts for ad-group and keyword creation', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/v1/adgroups'),
        reply: { result: { id: 555666777 }, pagination: null, error: null },
      },
      {
        match: (url) => url.endsWith('/v1/keywords'),
        reply: { result: { id: 888999000 }, pagination: null, error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const adGroup = {
      tool: 'apple_create_ad_group', provider: 'apple', accountId: '40669820', kind: 'create' as const,
      payload: {
        campaign_id: '444555666', name: 'AwayFinder Brand', bid: 2.03, currency: 'USD',
        start_time: '2026-11-03T00:00:00.000Z',
        status: 'ENABLED' as const, device_classes: ['IPHONE' as const],
      },
    };
    expect((await provider.previewWrite(adGroup, { forcePausedCreation: true })).budgetDeltas).toEqual([{
      target: 'new ad group "AwayFinder Brand" bid', toMicros: 2_030_000,
    }]);
    await provider.applyWrite(adGroup, { forcePausedCreation: true });
    const adGroupBody = JSON.parse(String(calls.find((call) => call.url.endsWith('/adgroups'))!.init.body));
    expect(adGroupBody).toEqual({
      campaignId: 444555666,
      startTime: '2026-11-03T00:00:00.000',
      name: 'AwayFinder Brand',
      pricingModel: 'CPT',
      status: 'PAUSED',
      bidStrategy: {
        bidStrategyType: 'MANUAL_CPT',
        bidStrategyGoal: 'TAP',
        bid: { amount: '2.03', currency: 'USD' },
      },
      targeting: { deviceClass: { include: ['IPHONE'] } },
    });

    const keyword = {
      tool: 'apple_create_keyword', provider: 'apple', accountId: '40669820', kind: 'create' as const,
      payload: {
        ad_group_id: '555666777', text: 'photo editor', match_type: 'EXACT' as const,
        bid: 4.1, currency: 'USD', status: 'ENABLED' as const,
      },
    };
    expect((await provider.previewWrite(keyword, { forcePausedCreation: true })).budgetDeltas).toEqual([{
      target: 'new keyword "photo editor" bid', toMicros: 4_100_000,
    }]);
    await provider.applyWrite(keyword, { forcePausedCreation: true });
    const keywordBody = JSON.parse(String(calls.find((call) => call.url.endsWith('/keywords'))!.init.body));
    expect(keywordBody).toEqual({
      adGroupId: 555666777,
      text: 'photo editor',
      matchType: 'EXACT',
      status: 'PAUSED',
      bid: { amount: '4.1', currency: 'USD' },
    });
  });

  it('rejects monetary generic updates and permits guarded deletes', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/v1/negative-keywords/99'),
        reply: { result: null, pagination: null, error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    await expect(
      provider.previewWrite(
        {
          tool: 'apple_api_update', provider: 'apple', accountId: '40669820', kind: 'update',
          payload: { path: 'campaigns/542370642', body: { dailyBudget: { value: { amount: '999', currency: 'USD' } } } },
        },
        { forcePausedCreation: true },
      ),
    ).rejects.toThrow('monetary updates require a typed budget or bid tool');

    const remove = {
      tool: 'apple_api_delete', provider: 'apple', accountId: '40669820', kind: 'remove' as const,
      payload: { path: 'negative-keywords/99' },
    };
    const preview = await provider.previewWrite(remove, { forcePausedCreation: true });
    expect(preview.changes).toEqual(['- DELETE /negative-keywords/99']);
    await provider.applyWrite(remove, { forcePausedCreation: true });
    expect(calls.some((call) => call.init.method === 'DELETE')).toBe(true);
  });

  it('uses POST for guarded v1 bulk updates without bypassing monetary checks', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/v1/keywords/bulk-update'),
        reply: { result: [{ correlationId: 'a', operation: 'UPDATE', success: true, result: { id: 77 } }], error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = {
      tool: 'apple_api_update', provider: 'apple', accountId: '40669820', kind: 'update' as const,
      payload: { path: 'keywords/bulk-update', body: { items: [{ correlationId: 'a', data: { id: 77, status: 'PAUSED' } }] } },
    };
    expect((await provider.applyWrite(op, { forcePausedCreation: true })).resourceIds).toEqual(['77']);
    expect(calls.find((call) => call.url.endsWith('/keywords/bulk-update'))!.init.method).toBe('POST');
  });

  // Answer shape: POST /v1/keywords/bulk-update and "Bulk Operations Endpoints", read on 2026-12-28.
  it.each([
    ['a refused item', { result: [{ correlationId: 0, success: true, result: { id: 77 } }, { correlationId: 1, success: false, error: { code: 'INVALID_BID_AMOUNT' } }], error: null }, 'Apple refused 1 of 2 keywords', ['77']],
    ['an error in a successful answer', { result: null, error: { code: 'INVALID_REQUEST' } }, 'Apple refused this change', []],
  ])('does not report %s of a bulk update as applied', async (_name, reply, message, resourceIds) => {
    const { impl } = fakeFetch([tokenRoute, { match: (url) => url.endsWith('/v1/keywords/bulk-update'), reply }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const items = [77, 78].map((id, correlationId) => ({ correlationId, data: { id, status: 'PAUSED' } }));
    await expect(provider.applyWrite({
      tool: 'apple_api_update', provider: 'apple', accountId: '40669820', kind: 'update',
      payload: { path: 'keywords/bulk-update', body: { allowPartialSuccess: true, items } },
    }, { forcePausedCreation: true })).rejects.toMatchObject({ message: expect.stringContaining(message), details: { resourceIds } });
  });

  it('pauses native creates that name no status', async () => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: (url) => url.includes('/v1/'), reply: { result: { id: 1 }, error: null } }]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const create = (path: string, body: Record<string, unknown>) => ({ tool: 'apple_api_create', provider: 'apple', accountId: '40669820', kind: 'create' as const, payload: { path, body } });
    for (const path of ['campaigns', 'adgroups', 'ads', 'keywords']) {
      const op = create(path, { name: 'New' });
      expect((await provider.previewWrite(op, { forcePausedCreation: true })).coercions).toEqual(['body.status set to PAUSED by policy (paused_creation)']);
      await provider.applyWrite(op, { forcePausedCreation: true });
      expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ name: 'New', status: 'PAUSED' });
      expect((await provider.previewWrite(op, { forcePausedCreation: false })).coercions).toEqual([]);
    }
    const bulk = create('keywords/bulk-create', { items: [{ correlationId: 0, data: { text: 'a' } }, { correlationId: 1, data: { text: 'b', status: 'PAUSED' } }] });
    expect((await provider.previewWrite(bulk, { forcePausedCreation: true })).coercions).toEqual(['body.items[0].data.status set to PAUSED by policy (paused_creation)']);
    await provider.applyWrite(bulk, { forcePausedCreation: true });
    expect(JSON.parse(String(calls.at(-1)!.init.body)).items.map((item: { data: unknown }) => item.data)).toEqual([{ text: 'a', status: 'PAUSED' }, { text: 'b', status: 'PAUSED' }]);
    await expect(provider.previewWrite(create('keywords/bulk-create', { items: [{ text: 'a' }] }), { forcePausedCreation: true })).rejects.toThrow('items[0] needs a data object');
    expect((await provider.previewWrite(create('shared-budgets', { name: 'New', adAccountIds: [40669820] }), { forcePausedCreation: true })).coercions).toEqual([]);
  });

  it('re-queries and policy-reports recommendation Money before applying it', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/recommendations/daily-budgets/query'),
        reply: {
          result: [{
            id: 'rec-1', campaignId: 42, campaignName: 'Example bidding',
            dailyBudget: { amount: '50', currency: 'USD' },
            suggestedDailyBudgetAmount: { amount: '75', currency: 'USD' },
          }],
          error: null,
        },
      },
      {
        match: (url) => url.endsWith('/recommendations/daily-budgets/apply'),
        reply: { result: [{ id: 'rec-1' }], error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const op = {
      tool: 'apple_apply_recommendations', provider: 'apple', accountId: '40669820', kind: 'update' as const,
      payload: {
        category: 'daily_budget', promoted_object_id: '535500008', promoted_object_type: 'APPSTORE_APP',
        recommendations: [{ id: 'rec-1' }],
      },
    };
    const preview = await provider.previewWrite(op, { forcePausedCreation: true });
    expect(preview.budgetDeltas).toEqual([{
      target: 'daily_budget recommendation rec-1 ("Example bidding")',
      kind: 'daily',
      fromMicros: 50_000_000,
      toMicros: 75_000_000,
    }]);
    expect(dailyBudgetChange(preview.budgetDeltas)).toBe(25);
    await provider.applyWrite(op, { forcePausedCreation: true });
    const apply = calls.find((call) => call.url.endsWith('/recommendations/daily-budgets/apply'))!;
    expect(JSON.parse(String(apply.init.body))).toEqual([{
      id: 'rec-1', promotedObjectId: '535500008', promotedObjectType: 'APPSTORE_APP',
      appliedDailyBudget: { amount: '75', currency: 'USD' },
    }]);
  });

  it('finds recommendations on later pages and stops at the end of the list', async () => {
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, (async (url: string | URL, init: RequestInit = {}) => {
      if (new URL(url).hostname === 'appleid.apple.com') return Response.json(tokenRoute.reply);
      const { offset, pageSize } = JSON.parse(String(init.body)).pagination;
      const all = Array.from({ length: 1150 }, (_, index) => ({ id: `r${index}`, dailyBudget: { amount: '50', currency: 'EUR' }, suggestedDailyBudgetAmount: { amount: '75', currency: 'EUR' } }));
      return Response.json({ result: all.slice(offset, offset + pageSize) });
    }) as typeof fetch));
    const preview = (id: string) => provider.previewWrite({
      tool: 'apple_apply_recommendations', provider: 'apple', accountId: '1', kind: 'update',
      payload: { category: 'daily_budget', promoted_object_id: '123', promoted_object_type: 'APPSTORE_APP', recommendations: [{ id }] },
    }, { forcePausedCreation: true });
    expect((await preview('r1120')).budgetDeltas).toEqual([{ target: 'daily_budget recommendation r1120', kind: 'daily', fromMicros: 50_000_000, toMicros: 75_000_000 }]);
    await expect(preview('r9999')).rejects.toThrow('was not returned');
  });

  it('binds asset uploads to a SHA-256 and sends documented multipart fields', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'adport-apple-v1-'));
    const filePath = join(directory, 'creative.png');
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
    await writeFile(filePath, bytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    try {
      const { impl, calls } = fakeFetch([
        tokenRoute,
        { match: (url) => url.endsWith('/v1/assets/upload'), reply: { result: { id: 'asset-1' }, error: null } },
      ]);
      const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
      const op = {
        tool: 'apple_upload_asset', provider: 'apple', accountId: '40669820', kind: 'create' as const,
        payload: {
          file_path: filePath, expected_sha256: sha256,
          promoted_object_id: 'brand-1', promoted_object_type: 'BUSINESS_BRAND',
        },
      };
      await expect(provider.previewWrite(op, { forcePausedCreation: true })).resolves.toMatchObject({
        changes: [`+ asset sha256=${sha256} promotedObject=brand-1`],
      });
      await provider.applyWrite(op, { forcePausedCreation: true });
      const upload = calls.find((call) => call.url.endsWith('/assets/upload'))!;
      const form = upload.init.body as FormData;
      expect(form.get('promotedObjectId')).toBe('brand-1');
      expect(form.get('promotedObjectType')).toBe('BUSINESS_BRAND');
      expect((form.get('file') as File).name).toBe('creative.png');
      expect((upload.init.headers as Record<string, string>)['content-type']).toBeUndefined();

      await expect(provider.previewWrite({
        ...op,
        payload: { ...op.payload, expected_sha256: '0'.repeat(64) },
      }, { forcePausedCreation: true })).rejects.toThrow('SHA-256 mismatch');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('policy-checks typed keyword bids and shared-budget values', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.endsWith('/keywords/77'),
        reply: { result: { id: 77, bid: { amount: '2.01', currency: 'EUR' } }, error: null },
      },
      {
        match: (url) => url.endsWith('/shared-budgets/88'),
        reply: { result: { id: 88, name: 'Maps', value: { amount: '8.2', currency: 'EUR' }, adAccountIds: [40669820] }, error: null },
      },
    ]);
    const provider = new AppleAdsProvider(new AppleAdsClient(CREDS, impl));
    const bid = {
      tool: 'apple_set_bid', provider: 'apple', accountId: '40669820', kind: 'update' as const,
      payload: { resource_type: 'keyword', resource_id: '77', amount: 2.05 },
    };
    expect((await provider.previewWrite(bid, { forcePausedCreation: true })).budgetDeltas).toEqual([{
      target: 'keyword 77 bid', fromMicros: 2_010_000, toMicros: 2_050_000,
    }]);
    await provider.applyWrite(bid, { forcePausedCreation: true });
    const bidPut = calls.find((call) => call.url.endsWith('/keywords/77') && call.init.method === 'PUT')!;
    expect(JSON.parse(String(bidPut.init.body))).toEqual({ bid: { amount: '2.05', currency: 'EUR' } });

    const shared = {
      tool: 'apple_set_shared_budget', provider: 'apple', accountId: '40669820', kind: 'update' as const,
      payload: { shared_budget_id: '88', amount: 16.1 },
    };
    expect((await provider.previewWrite(shared, { forcePausedCreation: true })).budgetDeltas).toEqual([{
      target: 'shared budget 88', fromMicros: 8_200_000, toMicros: 16_100_000,
    }]);
    await provider.applyWrite(shared, { forcePausedCreation: true });
    const budgetPut = calls.find((call) => call.url.endsWith('/shared-budgets/88') && call.init.method === 'PUT')!;
    expect(JSON.parse(String(budgetPut.init.body))).toEqual({ value: { amount: '16.1', currency: 'EUR' } });

    await expect(provider.previewWrite({
      tool: 'apple_api_update', provider: 'apple', accountId: '40669820', kind: 'update',
      payload: { path: 'shared-budgets/88', body: { value: { amount: '999', currency: 'EUR' } } },
    }, { forcePausedCreation: true })).rejects.toThrow('monetary updates require a typed budget or bid tool');
  });
});

// "Budget Orders Endpoints" and SharedBudget of the v1 reference, read on 2026-12-28.
describe('shared budgets of the organization', () => {
  const guard = { forcePausedCreation: true };
  const op = (tool: string, payload: Record<string, unknown>) => ({ tool, provider: 'apple', accountId: '1', kind: 'update' as const, payload });
  const setup = (adAccountIds: number[]) => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: (url) => url.includes('/shared-budgets'), reply: { result: { id: 88, name: 'Maps', value: { amount: '500', currency: 'EUR' }, adAccountIds } } }]);
    return { provider: new AppleAdsProvider(new AppleAdsClient(CREDS, impl)), sent: () => calls.filter((call) => call.url.includes('/v1/')).map((call) => [call.init.method, (call.init.headers as Record<string, string>)['X-AP-Context']]) };
  };
  const writes = [
    ['apple_set_shared_budget', { shared_budget_id: '88', amount: 650 }, 'PUT'],
    ['apple_api_update', { path: 'shared-budgets/88', body: { name: 'New' } }, 'PUT'],
    ['apple_api_delete', { path: 'shared-budgets/88' }, 'DELETE'],
  ] as const;
  it.each(writes)('%s reads with the ad account and writes without it', async (tool, payload, method) => {
    const { provider, sent } = setup([1]);
    await provider.applyWrite(op(tool, payload), guard);
    expect(sent()).toEqual([['GET', 'adAccountId=1'], [method, undefined]]);
  });
  it.each(writes)('%s refuses a shared budget of other ad accounts', async (tool, payload) => {
    const { provider, sent } = setup([2]);
    await expect(provider.applyWrite(op(tool, payload), guard)).rejects.toThrow('must include the selected ad account');
    expect(sent().map(([method]) => method)).toEqual(['GET']);
  });
  it('creates one without the header, and only for the selected ad account', async () => {
    const { provider, sent } = setup([1]), create = (adAccountIds: number[]) => op('apple_api_create', { path: 'shared-budgets', body: { name: 'New', adAccountIds } });
    await provider.applyWrite(create([1]), guard);
    expect(sent()).toEqual([['POST', undefined]]);
    await expect(provider.previewWrite(create([2]), guard)).rejects.toThrow('must include the selected ad account');
  });
  it.each(writes)('%s names the other ad accounts that share the budget', async (tool, payload) => {
    expect(await setup([1, 2, 3]).provider.previewWrite(op(tool, payload), guard)).toMatchObject({ affectedAccountIds: ['2', '3'], notes: ['This shared budget also covers ad accounts 2, 3.'] });
  });
  it('names the ad accounts that a new or changed budget adds', async () => {
    const { provider } = setup([1, 2]);
    expect((await provider.previewWrite(op('apple_api_create', { path: 'shared-budgets', body: { name: 'New', adAccountIds: [1, 3] } }), guard)).affectedAccountIds).toEqual(['3']);
    expect((await provider.previewWrite(op('apple_api_update', { path: 'shared-budgets/88', body: { adAccountIds: [1, 3] } }), guard)).affectedAccountIds).toEqual(['2', '3']);
  });
});

// PUT campaigns/{id} and adgroups/{id} take a partial body; Apple Ads Platform API v1 reference read 2026-12-23.
describe('renaming campaigns and ad groups', () => {
  const guard = { forcePausedCreation: true };
  const op = (tool: string, payload: Record<string, unknown>) => ({ tool, provider: 'apple', accountId: '1', kind: 'update' as const, payload });
  const setup = (path: string, result: object | undefined) => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: url => url.endsWith(`/${path}`), reply: { result } }]);
    return { provider: new AppleAdsProvider(new AppleAdsClient(CREDS, impl)), puts: () => calls.filter(call => call.init.method === 'PUT') };
  };
  it.each([
    ['apple_rename_campaign', { campaign_id: '2', name: 'New' }, 'campaigns/2', { id: 2, adAccountId: 1, name: 'Old' }, '~ campaign 2 name: Old → New'],
    ['apple_rename_ad_group', { ad_group_id: '5', name: 'New' }, 'adgroups/5', { id: 5, adAccountId: 1, name: 'Old' }, '~ ad group 5 name: Old → New'],
  ])('%s previews and sends only the name', async (tool, payload, path, current, change) => {
    const { provider, puts } = setup(path, current);
    expect(await provider.previewWrite(op(tool, payload), guard)).toMatchObject({ changes: [change], fieldChanges: [{ field: 'Name', before: 'Old', after: 'New' }] });
    expect(puts()).toHaveLength(0);
    expect(await provider.applyWrite(op(tool, payload), guard)).toEqual({ applied: true, resourceIds: [String(current.id)] });
    expect(puts().map(call => [call.url.split('/v1/')[1], JSON.parse(String(call.init.body))])).toEqual([[path, { name: 'New' }]]);
  });
  it.each([
    ['apple_rename_campaign', { campaign_id: '2', name: 'New' }],
    ['apple_set_campaign_status', { campaign_id: '2', status: 'ENABLED' }],
    ['apple_update_targeting', { resource_type: 'campaign', resource_id: '2', targeting: {} }],
  ])('%s refuses deleted campaigns and campaigns of another account', async (tool, payload) => {
    for (const change of [{ deleted: true }, { systemStatus: 'DELETED' }, { adAccountId: 9 }, { id: 3 }]) {
      const { provider, puts } = setup('campaigns/2', { id: 2, adAccountId: 1, name: 'Old', ...change });
      await expect(provider.applyWrite(op(tool, payload), guard)).rejects.toThrow('was not found');
      expect(puts()).toHaveLength(0);
    }
    const { provider, puts } = setup('campaigns/2', { id: 2, adAccountId: null, name: 'Old' });
    await provider.applyWrite(op(tool, payload), guard);
    expect(puts()).toHaveLength(1);
  });
});
