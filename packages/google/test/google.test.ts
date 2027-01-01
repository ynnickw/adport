import { describe, expect, it, vi } from 'vitest';
import { fakeFetch } from '../../core/test/fixtures/fake-fetch.js';
import { GoogleAdsRestClient, formatGoogleAdsError, normalizeCustomerId } from '../src/client.js';
import { googleTools } from '../src/tools.js';
import { GoogleAdsProvider } from '../src/provider.js';

const CREDS = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  refreshToken: 'refresh-token',
};

const tokenRoute = {
  match: (url: string) => url.includes('oauth2.googleapis.com/token'),
  reply: { access_token: 'access-token', expires_in: 3600 },
};

// Official v25 AdGroupAdOperation and ad_group_ad fields, checked 2026-11-03.
describe('ad activation', () => {
  const resourceName = 'customers/1234567890/adGroupAds/22~33';
  it('updates RSA copy through AdService with exact masks and preserves pinned assets', async () => {
    const { impl, calls } = fakeFetch([tokenRoute,
      { match: url => url.includes('googleAds:search'), reply: { results: [{ adGroupAd: { resourceName, ad: { id: '33', type: 'RESPONSIVE_SEARCH_AD', finalUrls: ['https://old.example'], responsiveSearchAd: { headlines: [{ text: 'Old', pinnedField: 'HEADLINE_1' }, { text: 'Two' }, { text: 'Three' }], descriptions: [{ text: 'Description one' }, { text: 'Description two' }] } } } }] } },
      { match: url => url.includes('/ads:mutate'), reply: { results: [{ resourceName: 'customers/1234567890/ads/33' }] } },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    await provider.previewWrite({ tool: 'google_update_responsive_search_ad', provider: 'google', accountId: '1234567890', kind: 'update', payload: { ad_group_id: '22', ad_id: '33', headlines: ['New', 'Two', 'Three'] } }, { forcePausedCreation: true });
    const body = JSON.parse(String(calls.at(-1)!.init.body));
    expect(body).toEqual({ validateOnly: true, partialFailure: false, operations: [{ update: { resourceName: 'customers/1234567890/ads/33', responsiveSearchAd: { headlines: [{ text: 'New', pinnedField: 'HEADLINE_1' }, { text: 'Two' }, { text: 'Three' }] } }, updateMask: 'responsive_search_ad.headlines' }] });
  });
  it('reads actual RSA content and emits a status action bound to the returned account and ad group', async () => {
    const { impl, calls } = fakeFetch([tokenRoute,
      { match: url => url.includes('googleAds:search'), reply: { results: [{ campaign: { id: '11' }, adGroup: { id: '22' }, adGroupAd: {
        status: 'PAUSED', ad: { id: '33', type: 'RESPONSIVE_SEARCH_AD', finalUrls: ['https://example.com'],
          responsiveSearchAd: { headlines: [{ text: 'Headline' }], descriptions: [{ text: 'Description' }] } },
      } }] } },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const result = await provider.listAds({ account_id: '1234567890', ad_group_id: '22', limit: 10 });
    expect(result.creatives[0]).toMatchObject({ id: '33', name: 'Headline', headlines: ['Headline'], descriptions: ['Description'],
      actions: expect.arrayContaining([expect.objectContaining({ tool: 'google_set_ad_status', arguments: { account_id: '1234567890', ad_group_id: '22', ad_id: '33' } })]),
    });
    expect(result.truncated).toBe(false);
    const query = JSON.parse(String(calls.at(-1)!.init.body)).query;
    expect(query).toContain('ad_group.id = 22');
    expect(calls.some(c => c.url.includes(':mutate'))).toBe(false);
  });
  it('validates an exact account/ad-group ad status update before applying it', async () => {
    const { impl, calls } = fakeFetch([tokenRoute,
      { match: url => url.includes('googleAds:search'), reply: { results: [{ adGroupAd: { resourceName, status: 'PAUSED' } }] } },
      { match: url => url.includes('adGroupAds:mutate'), reply: { results: [{ resourceName }] } },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const op = { tool: 'google_set_ad_status', provider: 'google', accountId: '1234567890', kind: 'update' as const,
      payload: { ad_group_id: '22', ad_id: '33', status: 'ENABLED' } };
    expect(await provider.previewWrite(op, { forcePausedCreation: true })).toMatchObject({ serverValidated: true, changes: ['~ ad 33 status PAUSED → ENABLED'] });
    let mutations = calls.filter(c => c.url.includes('adGroupAds:mutate'));
    expect(JSON.parse(String(mutations[0]!.init.body))).toEqual({ operations: [{ update: { resourceName, status: 'ENABLED' }, updateMask: 'status' }], validateOnly: true, partialFailure: false });
    expect(await provider.applyWrite(op, { forcePausedCreation: true })).toEqual({ applied: true, resourceIds: [resourceName] });
    mutations = calls.filter(c => c.url.includes('adGroupAds:mutate'));
    expect(JSON.parse(String(mutations[1]!.init.body)).validateOnly).toBe(false);
    expect(calls.filter(c => c.url.includes('googleAds:search'))).toHaveLength(2);
  });
  it('rejects a missing or differently scoped ad before mutation', async () => {
    const { impl, calls } = fakeFetch([tokenRoute,
      { match: url => url.includes('googleAds:search'), reply: { results: [{ adGroupAd: { resourceName: 'customers/1234567890/adGroupAds/99~33', status: 'PAUSED' } }] } },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    await expect(provider.previewWrite({ tool: 'google_set_ad_status', provider: 'google', accountId: '1234567890', kind: 'update', payload: { ad_group_id: '22', ad_id: '33', status: 'ENABLED' } }, { forcePausedCreation: true })).rejects.toThrow('selected account and ad group');
    expect(calls.some(c => c.url.includes(':mutate'))).toBe(false);
  });
});

describe('normalizeCustomerId', () => {
  it('strips dashes and prefixes', () => {
    expect(normalizeCustomerId('123-456-7890')).toBe('1234567890');
    expect(normalizeCustomerId('customers/1234567890')).toBe('1234567890');
  });
  it('rejects garbage', () => {
    expect(() => normalizeCustomerId('abc')).toThrow(/not a valid/);
  });
});

describe('GoogleAdsRestClient', () => {
  it('uses project access without sending a developer token', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.includes(':listAccessibleCustomers'),
        reply: { resourceNames: ['customers/1234567890', 'customers/9876543210'] },
      },
      { match: (url) => url.includes('googleAds:search'), reply: { results: [] } },
    ]);
    const client = new GoogleAdsRestClient({ ...CREDS, developerToken: 'legacy-token', loginCustomerId: '111-222-3333' }, 'v25', impl);
    expect(await client.listAccessibleCustomers()).toEqual(['1234567890', '9876543210']);
    await client.listAccessibleCustomers();
    await client.search('1234567890', 'SELECT customer.id FROM customer');

    const tokenCalls = calls.filter((c) => c.url.includes('oauth2'));
    expect(tokenCalls).toHaveLength(1); // cached
    expect(tokenCalls[0]!.init).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
    expect(Object.fromEntries(new URLSearchParams(String(tokenCalls[0]!.init.body)))).toEqual({ client_id: 'client-id', client_secret: 'client-secret', refresh_token: 'refresh-token', grant_type: 'refresh_token' });
    const apiCall = calls.find((c) => c.url.includes(':listAccessibleCustomers'));
    const headers = apiCall?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer access-token');
    expect(headers['developer-token']).toBeUndefined();
    expect(headers['login-customer-id']).toBeUndefined();
    const searchHeaders = calls.find((c) => c.url.includes('googleAds:search'))?.init.headers as Record<string, string>;
    expect(searchHeaders['login-customer-id']).toBe('1112223333');
    expect(searchHeaders['developer-token']).toBeUndefined();
  });

  it.each([
    { service: 'customerManagerLinks', operation: { update: { resourceName: 'customers/1234567890/customerManagerLinks/1~2', status: 'ACTIVE' }, updateMask: 'status' } },
    { service: 'customConversionGoals', operation: { remove: 'customers/1234567890/customConversionGoals/1' } },
    { service: 'campaignConversionGoals', operation: { update: { resourceName: 'customers/1234567890/campaignConversionGoals/11~PURCHASE~WEBSITE', biddable: true }, updateMask: 'biddable' } },
    { service: 'customerConversionGoals', operation: { update: { resourceName: 'customers/1234567890/customerConversionGoals/PURCHASE~WEBSITE', biddable: true }, updateMask: 'biddable' } },
    { service: 'conversionGoalCampaignConfigs', operation: { update: { resourceName: 'customers/1234567890/conversionGoalCampaignConfigs/11', goalConfigLevel: 'CUSTOMER' }, updateMask: 'goal_config_level' } },
  ])('omits the unsupported partialFailure field for $service', async ({ service, operation }) => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: url => url.endsWith(service + ':mutate'), reply: {} }]);
    await new GoogleAdsRestClient(CREDS, 'v25', impl).mutate('1234567890', service, [operation], { validateOnly: true });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ operations: [operation], validateOnly: true });
  });

  it('paginates search until maxRows', async () => {
    let page = 0;
    const { impl } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.includes('googleAds:search'),
        get reply() {
          page += 1;
          return page === 1
            ? { results: [{ campaign: { id: '1' } }], nextPageToken: 'next' }
            : { results: [{ campaign: { id: '2' } }] };
        },
      },
    ]);
    const client = new GoogleAdsRestClient(CREDS, 'v25', impl);
    const rows = await client.search('1234567890', 'SELECT campaign.id FROM campaign');
    expect(rows).toHaveLength(2);
  });

  it('selects the manager header per operating customer', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      { match: (url) => url.includes('googleAds:search'), reply: { results: [] } },
    ]);
    const client = new GoogleAdsRestClient({
      ...CREDS,
      loginCustomerIds: { '2222222222': '1111111111' },
    }, 'v25', impl);

    await client.search('2222222222', 'SELECT customer.id FROM customer');
    await client.search('3333333333', 'SELECT customer.id FROM customer');

    const searches = calls.filter((call) => call.url.includes('googleAds:search'));
    expect((searches[0]!.init.headers as Record<string, string>)['login-customer-id']).toBe('1111111111');
    expect((searches[1]!.init.headers as Record<string, string>)['login-customer-id']).toBeUndefined();
  });

  it('formats API errors with field paths and request id', () => {
    const message = formatGoogleAdsError(
      400,
      JSON.stringify({
        error: {
          message: 'Request contains an invalid argument.',
          details: [
            {
              requestId: 'req-123',
              errors: [
                {
                  message: 'Too short.',
                  location: { fieldPathElements: [{ fieldName: 'operations', index: 0 }, { fieldName: 'create' }] },
                },
              ],
            },
          ],
        },
      }),
    );
    expect(message).toContain('at operations[0].create: Too short.');
    expect(message).toContain('req-123');
  });
});

describe('GoogleAdsProvider writes', () => {
  const campaignLookupRoute = {
    match: (url: string, body: string) => url.includes('googleAds:search') && body.includes('FROM campaign WHERE campaign.id'),
    reply: {
      results: [
        {
          campaign: { name: 'Brand', status: 'ENABLED' },
          campaignBudget: {
            resourceName: 'customers/1234567890/campaignBudgets/42',
            amountMicros: '10000000',
            explicitlyShared: false,
          },
        },
      ],
    },
  };

  it('maps the recommendation pause action to the guarded status tool', () => {
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', vi.fn() as unknown as typeof fetch));
    expect(provider.standardActions().pauseCampaign?.('1234567890', '77')).toEqual({
      tool: 'google_set_campaign_status',
      input: { account_id: '1234567890', campaign_id: '77', status: 'PAUSED' },
    });
  });

  it.each([false, true, undefined])('links a validated budget only to a confirmed exclusive campaign (shared %s)', async explicitlyShared => {
    const lookup = structuredClone(campaignLookupRoute.reply);
    Object.assign(lookup.results[0]!.campaignBudget, { explicitlyShared });
    const { impl, calls } = fakeFetch([
      tokenRoute,
      { ...campaignLookupRoute, reply: lookup },
      { match: (url) => url.includes('campaignBudgets:mutate'), reply: { results: [] } },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite(
      {
        tool: 'google_set_budget',
        provider: 'google',
        accountId: '123-456-7890',
        kind: 'update',
        payload: { campaign_id: '77', daily_budget_micros: 12_000_000 },
      },
      { forcePausedCreation: true },
    );
    expect(preview.serverValidated).toBe(true);
    expect(preview.budgetDeltas[0]?.campaignId).toBe(explicitlyShared === false ? '77' : undefined);
    expect(preview.budgetDeltas[0]).toMatchObject({ fromMicros: 10_000_000, toMicros: 12_000_000 });

    const mutateCall = calls.find((c) => c.url.includes('campaignBudgets:mutate'));
    const body = JSON.parse(String(mutateCall?.init.body)) as {
      validateOnly: boolean;
      operations: Array<{ update: { amountMicros: string }; updateMask: string }>;
    };
    expect(body.validateOnly).toBe(true);
    expect(body.operations[0]?.updateMask).toBe('amount_micros');
    expect(body.operations[0]?.update.amountMicros).toBe('12000000');
  });

  it('applies with validateOnly=false', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      campaignLookupRoute,
      {
        match: (url) => url.includes('campaignBudgets:mutate'),
        reply: { results: [{ resourceName: 'customers/1234567890/campaignBudgets/42' }] },
      },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const result = await provider.applyWrite(
      {
        tool: 'google_set_budget',
        provider: 'google',
        accountId: '1234567890',
        kind: 'update',
        payload: { campaign_id: '77', daily_budget_micros: 12_000_000 },
      },
      { forcePausedCreation: true },
    );
    expect(result.resourceIds).toEqual(['customers/1234567890/campaignBudgets/42']);
    const body = JSON.parse(String(calls.find((c) => c.url.includes(':mutate'))?.init.body)) as { validateOnly: boolean };
    expect(body.validateOnly).toBe(false);
  });

  it('coerces created campaigns to PAUSED under the guard, atomically with the budget', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.includes('googleAds:mutate'),
        reply: { mutateOperationResponses: [] },
      },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite(
      {
        tool: 'google_create_campaign',
        provider: 'google',
        accountId: '1234567890',
        kind: 'create',
        payload: { name: 'New Campaign', daily_budget_micros: 5_000_000, status: 'ENABLED' },
      },
      { forcePausedCreation: true },
    );
    expect(preview.coercions).toHaveLength(1);
    const body = JSON.parse(String(calls.find((c) => c.url.includes('googleAds:mutate'))?.init.body)) as {
      mutateOperations: Array<Record<string, { create: Record<string, unknown> }>>;
    };
    expect(body.mutateOperations[0]?.campaignBudgetOperation?.create.explicitlyShared).toBe(false);
    expect(body.mutateOperations[1]?.campaignOperation?.create.status).toBe('PAUSED');
    expect(body.mutateOperations[1]?.campaignOperation?.create.containsEuPoliticalAdvertising).toBe(
      'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    );
  });

  it('atomically creates targeting with explicit Search networks and conversion bidding', async () => {
    // Google Ads Campaign / CampaignCriterion wire fields and temporary resource references.
    const { impl, calls } = fakeFetch([tokenRoute, { match: url => url.includes('googleAds:mutate'), reply: { mutateOperationResponses: [] } }]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite({
      tool: 'google_create_campaign', provider: 'google', accountId: '1234567890', kind: 'create',
      payload: { name: 'Targeted', daily_budget_micros: 3_000_000, bidding_strategy: 'MAXIMIZE_CONVERSIONS', location_ids: ['2840', '2826', '2276'] },
    }, { forcePausedCreation: true });
    const body = JSON.parse(String(calls.find(c => c.url.includes('googleAds:mutate'))?.init.body));
    expect(body.validateOnly).toBe(true);
    expect(body.mutateOperations).toHaveLength(5);
    expect(body.mutateOperations[1].campaignOperation.create).toMatchObject({
      resourceName: 'customers/1234567890/campaigns/-2', status: 'PAUSED', maximizeConversions: {},
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false },
      geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE' },
    });
    expect(body.mutateOperations[1].campaignOperation.create).not.toHaveProperty('manualCpc');
    expect(body.mutateOperations[2]).toEqual({ campaignCriterionOperation: { create: { campaign: 'customers/1234567890/campaigns/-2', location: { geoTargetConstant: 'geoTargetConstants/2840' } } } });
    expect(body.mutateOperations.some((value: any) => value.campaignCriterionOperation?.create?.language)).toBe(false);
    expect(preview.changes.join(' ')).toContain('presence only');
    expect(preview.budgetDeltas[0]?.toMicros).toBe(3_000_000);
  });

  it.each([
    ['30 and 90 characters', {}, true],
    ['31 character headline', { headlines: ['x'.repeat(31), 'Two', 'Three'] }, false],
    ['91 character description', { descriptions: ['x'.repeat(91), 'Two'] }, false],
    // Example of support.google.com/google-ads/answer/6167115: 31 characters with the code, 21 without it.
    ['keyword insertion with a short default', { headlines: ["{KeyWord:Awesome Women's Shoes}", '{LOCATION(City):New York} running shoes', '{CUSTOMIZER.Lowest price:from 9 euros} today'] }, true],
    ['keyword insertion with a long default', { headlines: [`{KeyWord:${'x'.repeat(31)}}`, 'Two', 'Three'] }, false],
    // support.google.com/google-ads/answer/6371157: the display path takes the code too, up to 15 characters.
    ['keyword insertion in the display path', { path1: '{KeyWord:Running Shoes}', path2: '' }, true],
    ['16 character display path', { path1: 'x'.repeat(16) }, false],
    ['two headlines', { headlines: ['One', 'Two'] }, false],
    ['one description', { descriptions: ['One'] }, false],
    ['no URL', { final_urls: [] }, false],
  ])('checks RSA copy before any API call: %s', (_case, change, accepted) => {
    const valid = { account_id: '1234567890', ad_group_id: '9', headlines: ['x'.repeat(30), 'Two', 'Three'], descriptions: ['x'.repeat(90), 'Two'], final_urls: ['https://example.com'] };
    for (const [name, more] of [['google_create_responsive_search_ad', {}], ['google_update_responsive_search_ad', { ad_id: '3' }]] as const) {
      expect(googleTools({} as GoogleAdsProvider).find(tool => tool.name === name)!.input.safeParse({ ...valid, ...more, ...change }).success).toBe(accepted);
    }
  });

  it.each(['campaigns', 'adGroups', 'adGroupAds', 'assetGroups'])('does not let the local generic %s creation bypass paused policy', async service => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: url => url.endsWith(`/${service}:mutate`), reply: {} }]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite({ tool: 'google_api_create', provider: 'google', accountId: '1234567890', kind: 'create', payload: { service, creates: [{ status: 'ENABLED' }] } }, { forcePausedCreation: true });
    const body = JSON.parse(String(calls.at(-1)!.init.body));
    expect(body.operations[0].create.status).toBe('PAUSED'); expect(preview.coercions).toHaveLength(1); expect(body.validateOnly).toBe(true);
    if (service === 'assetGroups') expect(body).not.toHaveProperty('partialFailure'); else expect(body.partialFailure).toBe(false);
  });

  it('policy-checks generic budget creates and rejects generic budget updates', async () => {
    const { impl } = fakeFetch([
      tokenRoute,
      { match: (url) => url.includes('campaignBudgets:mutate'), reply: { results: [] } },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite(
      {
        tool: 'google_api_create', provider: 'google', accountId: '1234567890', kind: 'create',
        payload: { service: 'campaignBudgets', creates: [{ name: 'Native budget', amountMicros: '7500000' }] },
      },
      { forcePausedCreation: true },
    );
    expect(preview.budgetDeltas).toEqual([{ target: 'new campaign budget "Native budget"', toMicros: 7_500_000 }]);
    await expect(provider.previewWrite(
      {
        tool: 'google_api_create', provider: 'google', accountId: '1234567890', kind: 'create',
        payload: { service: 'campaignBudgets', creates: [{ name: 'Two amounts', amountMicros: '1', amount_micros: '7500000' }] },
      },
      { forcePausedCreation: true },
    )).rejects.toThrow('no other amount');
    await expect(provider.previewWrite(
      {
        tool: 'google_api_update', provider: 'google', accountId: '1234567890', kind: 'update',
        payload: { service: 'campaignBudgets', updates: [{ update: { resourceName: 'customers/1234567890/campaignBudgets/42', amountMicros: '9' }, update_mask: 'amount_micros' }] },
      },
      { forcePausedCreation: true },
    )).rejects.toThrow('budget updates require google_set_budget');
  });

  it('rejects cross-customer resource references in generic mutations', async () => {
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', vi.fn() as unknown as typeof fetch));
    await expect(provider.previewWrite(
      {
        tool: 'google_api_remove', provider: 'google', accountId: '1234567890', kind: 'remove',
        payload: { service: 'assets', resource_names: ['customers/9999999999/assets/1'] },
      },
      { forcePausedCreation: true },
    )).rejects.toThrow('belongs to customer 9999999999');
  });
});

describe('GoogleAdsProvider bidding tools', () => {
  const biddingLookup = (strategyType: string, ceiling?: string) => ({
    match: (url: string, body: string) =>
      url.includes('googleAds:search') && body.includes('campaign.bidding_strategy_type'),
    reply: {
      results: [
        {
          campaign: {
            name: 'Search - Screenshots',
            biddingStrategyType: strategyType,
            ...(ceiling ? { targetSpend: { cpcBidCeilingMicros: ceiling } } : {}),
          },
        },
      ],
    },
  });

  it('sets a CPC ceiling on a TARGET_SPEND campaign with the right update mask', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      biddingLookup('TARGET_SPEND', '2000000'),
      { match: (url) => url.includes('campaigns:mutate'), reply: { results: [] } },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite(
      {
        tool: 'google_set_bid_ceiling',
        provider: 'google',
        accountId: '5511000001',
        kind: 'update',
        payload: { campaign_id: '24030163641', cpc_bid_ceiling_micros: 1_200_000 },
      },
      { forcePausedCreation: true },
    );
    expect(preview.summary).toContain('2000000 → 1200000');
    expect(preview.serverValidated).toBe(true);
    const body = JSON.parse(String(calls.find((c) => c.url.includes('campaigns:mutate'))?.init.body)) as {
      operations: Array<{ update: { targetSpend: { cpcBidCeilingMicros: string } }; updateMask: string }>;
      validateOnly: boolean;
    };
    expect(body.operations[0]?.updateMask).toBe('target_spend.cpc_bid_ceiling_micros');
    expect(body.operations[0]?.update.targetSpend.cpcBidCeilingMicros).toBe('1200000');
    expect(body.validateOnly).toBe(true);
  });

  it('refuses a ceiling on strategies that have none, with guidance', async () => {
    const { impl } = fakeFetch([tokenRoute, biddingLookup('MAXIMIZE_CONVERSIONS')]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    await expect(
      provider.previewWrite(
        {
          tool: 'google_set_bid_ceiling',
          provider: 'google',
          accountId: '5511000001',
          kind: 'update',
          payload: { campaign_id: '24030163641', cpc_bid_ceiling_micros: 1_200_000 },
        },
        { forcePausedCreation: true },
      ),
    ).rejects.toThrow(/google_set_bidding_strategy/);
  });

  it('switches to MAXIMIZE_CONVERSIONS with a target CPA', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      biddingLookup('TARGET_SPEND', '1200000'),
      { match: (url) => url.includes('campaigns:mutate'), reply: { results: [] } },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite(
      {
        tool: 'google_set_bidding_strategy',
        provider: 'google',
        accountId: '5511000001',
        kind: 'update',
        payload: { campaign_id: '24030163641', strategy: 'MAXIMIZE_CONVERSIONS', target_cpa_micros: 5_000_000 },
      },
      { forcePausedCreation: true },
    );
    expect(preview.summary).toContain('TARGET_SPEND → MAXIMIZE_CONVERSIONS');
    const body = JSON.parse(String(calls.find((c) => c.url.includes('campaigns:mutate'))?.init.body)) as {
      operations: Array<{ update: { maximizeConversions: { targetCpaMicros: string } }; updateMask: string }>;
    };
    expect(body.operations[0]?.updateMask).toBe('maximize_conversions.target_cpa_micros');
    expect(body.operations[0]?.update.maximizeConversions.targetCpaMicros).toBe('5000000');
  });

  // developers.google.com/google-ads/api/docs/client-libs/java/field-masks, read on 2026-12-28: a mask with only
  // "maximize_conversions" fails with FIELD_HAS_SUBFIELDS. The mask names a subfield, and the campaign leaves it out.
  it.each([
    ['MANUAL_CPC', 'manual_cpc.enhanced_cpc_enabled', 'TARGET_SPEND → MANUAL_CPC'],
    ['MAXIMIZE_CLICKS', 'target_spend.cpc_bid_ceiling_micros', 'TARGET_SPEND → MAXIMIZE_CLICKS (no ceiling)'],
    ['MAXIMIZE_CONVERSIONS', 'maximize_conversions.target_cpa_micros', 'TARGET_SPEND → MAXIMIZE_CONVERSIONS (no target CPA)'],
    ['MAXIMIZE_CONVERSION_VALUE', 'maximize_conversion_value.target_roas', 'TARGET_SPEND → MAXIMIZE_CONVERSION_VALUE (no target ROAS)'],
  ])('switches to %s without a target', async (strategy, updateMask, shown) => {
    const { impl, calls } = fakeFetch([tokenRoute, biddingLookup('TARGET_SPEND', '1200000'), { match: (url) => url.includes('campaigns:mutate'), reply: { results: [] } }]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite({ tool: 'google_set_bidding_strategy', provider: 'google', accountId: '5511000001', kind: 'update', payload: { campaign_id: '24030163641', strategy } }, { forcePausedCreation: true });
    expect(JSON.parse(String(calls.at(-1)!.init.body)).operations).toEqual([{ update: { resourceName: 'customers/5511000001/campaigns/24030163641' }, updateMask }]);
    expect([preview.summary, preview.changes[0]]).toEqual([expect.stringContaining(shown), expect.stringContaining(shown)]);
  });

  it('rejects mismatched strategy targets client-side', async () => {
    const { impl } = fakeFetch([tokenRoute]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    await expect(
      provider.previewWrite(
        {
          tool: 'google_set_bidding_strategy',
          provider: 'google',
          accountId: '5511000001',
          kind: 'update',
          payload: { campaign_id: '24030163641', strategy: 'MANUAL_CPC', target_cpa_micros: 5_000_000 },
        },
        { forcePausedCreation: true },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('GoogleAdsProvider report', () => {
  it('discovers manager client accounts and records their request context', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url) => url.includes(':listAccessibleCustomers'),
        reply: { resourceNames: ['customers/1111111111', 'customers/3333333333'] },
      },
      {
        match: (url, body) => url.includes('customers/1111111111/googleAds:search') && body.includes('FROM customer LIMIT 1'),
        reply: { results: [{ customer: { id: '1111111111', descriptiveName: 'Agency MCC', manager: true, status: 'ENABLED' } }] },
      },
      {
        match: (url, body) => url.includes('customers/3333333333/googleAds:search') && body.includes('FROM customer LIMIT 1'),
        reply: { results: [{ customer: { id: '3333333333', descriptiveName: 'Direct', currencyCode: 'EUR', manager: false, status: 'ENABLED' } }] },
      },
      {
        // Shape and level filter follow Google's v25 CustomerClient hierarchy example.
        match: (url, body) => url.includes('customers/1111111111/googleAds:search') && body.includes('FROM customer_client'),
        reply: { results: [
          { customerClient: { clientCustomer: 'customers/1111111111', level: '0', manager: true, descriptiveName: 'Agency MCC' } },
          { customerClient: { clientCustomer: 'customers/2222222222', level: '1', manager: false, descriptiveName: 'Client', currencyCode: 'EUR', status: 'ENABLED' } },
        ] },
      },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));

    await expect(provider.listAccounts()).resolves.toEqual([
      { provider: 'google', id: '3333333333', name: 'Direct', currency: 'EUR', status: 'ENABLED' },
      { provider: 'google', id: '2222222222', name: 'Client', currency: 'EUR', status: 'ENABLED' },
    ]);
    expect(provider.loginCustomerIds()).toEqual({ '2222222222': '1111111111' });
    const hierarchyCall = calls.find((call) => String(call.init.body).includes('FROM customer_client'))!;
    expect((hierarchyCall.init.headers as Record<string, string>)['login-customer-id']).toBe('1111111111');
  });

  const refused = { status: 403, reply: { error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } } };
  const managers = (clients: object[]) => [
    tokenRoute,
    { match: (url: string) => url.includes(':listAccessibleCustomers'), reply: { resourceNames: ['customers/1111111111'] } },
    { match: (url: string, body: string) => url.includes('customers/1111111111/') && body.includes('FROM customer LIMIT 1'), reply: { results: [{ customer: { id: '1111111111', manager: true, status: 'ENABLED' } }] } },
    { match: (url: string, body: string) => url.includes('customers/1111111111/') && body.includes('FROM customer_client'), reply: { results: clients.map((client) => ({ customerClient: { level: '1', ...client } })) } },
  ];

  it('lists the other accounts when a manager account below is cancelled or refused', async () => {
    const { impl, calls } = fakeFetch([
      ...managers([
        { clientCustomer: 'customers/4444444444', manager: true, status: 'CANCELED' },
        { clientCustomer: 'customers/5555555555', manager: true, status: 'ENABLED' },
        { clientCustomer: 'customers/2222222222', manager: false, descriptiveName: 'Shop', currencyCode: 'EUR', status: 'ENABLED' },
      ]),
      { match: url => url.includes('customers/5555555555/'), ...refused },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    expect((await provider.listAccounts()).map((account) => account.id)).toEqual(['2222222222']);
    expect(calls.some((call) => call.url.includes('4444444444'))).toBe(false);
  });

  it('reports the readable accounts and names the refused one', async () => {
    const row = { campaign: { id: '77', name: 'Brand', status: 'ENABLED' }, metrics: { costMicros: '5000000' } };
    const { impl, calls } = fakeFetch([
      ...managers([
        { clientCustomer: 'customers/2222222222', manager: false, status: 'ENABLED' },
        { clientCustomer: 'customers/3333333333', manager: false, status: 'ENABLED' },
        { clientCustomer: 'customers/4444444444', manager: false, status: 'CANCELED' },
      ]),
      { match: (url) => url.includes('customers/2222222222/'), reply: { results: [row] } },
      { match: (url) => url.includes('customers/3333333333/'), ...refused },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const query = { level: 'campaign' as const, metrics: ['spend' as const], dateRange: 'yesterday' as const };
    expect(await provider.report(query)).toMatchObject({ rows: [{ accountId: '2222222222', metrics: { spend: 5 } }], errors: [{ missing: expect.stringContaining('3333333333'), reason: expect.stringContaining('403') }] });
    expect(calls.some((call) => call.url.includes('4444444444'))).toBe(false);
    for (const accountIds of [['3333333333'], ['3333333333', '3333333333']]) await expect(provider.report({ ...query, accountIds })).rejects.toThrow('403');
  });

  it('says when there are more rows than the limit', async () => {
    const results = ['1', '2'].map((id) => ({ campaign: { id, name: id, status: 'ENABLED' }, metrics: {} }));
    const { impl } = fakeFetch([tokenRoute, { match: (url) => url.includes('googleAds:search'), reply: { results } }]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const query = { accountIds: ['1234567890'], level: 'campaign' as const, metrics: ['clicks' as const], dateRange: 'yesterday' as const };
    const cut = await provider.report({ ...query, limit: 1 }), whole = await provider.report({ ...query, limit: 2 });
    expect([cut.rows.length, cut.truncated, whole.rows.length, whole.truncated]).toEqual([1, true, 2, undefined]);
    const search = { customer_id: '1234567890', resource: 'campaign', fields: ['campaign.id'] };
    expect(await provider.gaqlSearch({ ...search, limit: 1 })).toEqual({ rows: [results[0]], truncated: true });
    expect(await provider.gaqlSearch({ ...search, limit: 2 })).toEqual({ rows: results });
  });

  it('builds GAQL with date range and maps camelCase metrics', async () => {
    const { impl, calls } = fakeFetch([
      tokenRoute,
      {
        match: (url, body) => url.includes('googleAds:search') && body.includes('FROM campaign'),
        reply: {
          results: [
            {
              campaign: { id: '77', name: 'Brand', status: 'ENABLED' },
              metrics: { costMicros: '5000000', clicks: '100', impressions: '2000' },
            },
          ],
        },
      },
    ]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const report = await provider.report({
      accountIds: ['123-456-7890'],
      level: 'campaign',
      metrics: ['spend', 'clicks', 'ctr'],
      dateRange: { start: '2026-07-01', end: '2026-07-31' },
    });
    expect(report.rows[0]).toMatchObject({ entity: { name: 'Brand', status: 'ENABLED' }, metrics: { spend: 5, clicks: 100, ctr: 5 } });
    // The currency is looked up under the ID that listAccounts returns.
    expect(report.rows[0]?.accountId).toBe('1234567890');
    const body = String(calls.find((c) => c.url.includes('googleAds:search'))?.init.body);
    expect(body).toContain("BETWEEN '2026-07-01' AND '2026-07-31'");
    expect(body).toContain('campaign.name');
  });
});

// v25 Campaign.start_date_time / end_date_time, checked with validateOnly on a live account 2026-12-23.
describe('campaign dates', () => {
  const campaign = (fields: Record<string, unknown>) => ({ match: (url: string) => url.includes('googleAds:search'), reply: { results: [{ campaign: { name: 'Holiday', status: 'ENABLED', ...fields }, customer: { timeZone: 'Europe/Berlin' } }] } });
  const mutateRoute = { match: (url: string) => url.includes('/campaigns:mutate'), reply: { results: [{ resourceName: 'customers/1234567890/campaigns/77' }] } };
  const op = (payload: Record<string, unknown>) => ({ tool: 'google_set_campaign_schedule', provider: 'google', accountId: '1234567890', kind: 'update' as const, payload: { campaign_id: '77', ...payload } });

  it('expands dates to whole days, validates on the server and warns about restarted spend', async () => {
    const { impl, calls } = fakeFetch([tokenRoute, campaign({ startDateTime: '2020-01-01 00:00:00', endDateTime: '2020-01-31 23:59:59' }), mutateRoute]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite(op({ end_time: '2099-01-31' }), { forcePausedCreation: true });
    expect(preview.changes[0]).toBe('~ campaign 77 end_time 2020-01-31 23:59:59 → 2099-01-31 23:59:59');
    expect(preview.changes[1]).toMatch(/^! .*restart delivery and spend/);
    expect(preview.summary).toContain('Europe/Berlin');
    const body = JSON.parse(String(calls.at(-1)!.init.body));
    expect(body).toMatchObject({ validateOnly: true, operations: [{ update: { resourceName: 'customers/1234567890/campaigns/77', endDateTime: '2099-01-31 23:59:59' }, updateMask: 'end_date_time' }] });
    expect(body.operations[0].update).not.toHaveProperty('status');
  });

  it('clears the end date through the update mask and rejects an end before the start', async () => {
    const { impl, calls } = fakeFetch([tokenRoute, campaign({ startDateTime: '2098-01-01 00:00:00', endDateTime: '2098-01-31 23:59:59' }), mutateRoute]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    await provider.applyWrite(op({ start_time: '2098-01-02', end_time: null }), { forcePausedCreation: true });
    expect(JSON.parse(String(calls.at(-1)!.init.body)).operations).toEqual([{ update: { resourceName: 'customers/1234567890/campaigns/77', startDateTime: '2098-01-02 00:00:00' }, updateMask: 'start_date_time,end_date_time' }]);
    await expect(provider.previewWrite(op({ end_time: '2097-12-31' }), { forcePausedCreation: true })).rejects.toThrow('must end after it starts');
  });

  it('creates a campaign with dates', async () => {
    const { impl, calls } = fakeFetch([tokenRoute, { match: url => url.includes('googleAds:mutate'), reply: { mutateOperationResponses: [] } }]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const create = { tool: 'google_create_campaign', provider: 'google', accountId: '1234567890', kind: 'create' as const, payload: { name: 'Holiday', daily_budget_micros: 1_000_000, start_time: '2098-01-01', end_time: '2098-01-31' } };
    const preview = await provider.previewWrite(create, { forcePausedCreation: true });
    expect(preview.changes).toContain('+ dates 2098-01-01 00:00:00 to 2098-01-31 23:59:59 (account time zone)');
    expect(JSON.parse(String(calls.at(-1)!.init.body)).mutateOperations[1].campaignOperation.create).toMatchObject({ startDateTime: '2098-01-01 00:00:00', endDateTime: '2098-01-31 23:59:59' });
    await expect(provider.previewWrite({ ...create, payload: { ...create.payload, end_time: '2097-01-31' } }, { forcePausedCreation: true })).rejects.toThrow('must end after it starts');
  });
});

// campaigns/adGroups/adGroupAds:mutate with a `remove` resource name; googleapis v25 protos read 2026-12-23.
describe('removing campaigns, ad groups and ads', () => {
  const guard = { forcePausedCreation: true };
  const op = (payload: Record<string, unknown>) => ({ tool: 'google_remove_entity', provider: 'google', accountId: '1234567890', kind: 'remove' as const, payload });
  const search = (row: Record<string, unknown> | undefined) => ({ match: (url: string) => url.includes('googleAds:search'), reply: { results: row ? [row] : [] } });
  const mutate = (service: string, resourceName: string) => ({ match: (url: string) => url.includes(`/${service}:mutate`), reply: { results: [{ resourceName }] } });
  const cid = 'customers/1234567890';
  it.each([
    [{ entity: 'campaign', resource_id: '77' }, 'campaigns', `${cid}/campaigns/77`, { campaign: { resourceName: `${cid}/campaigns/77`, name: 'Old', status: 'PAUSED', experimentType: 'BASE' }, campaignBudget: { explicitlyShared: false } }, '- campaign 77 "Old" (PAUSED)'],
    [{ entity: 'ad_group', resource_id: '88' }, 'adGroups', `${cid}/adGroups/88`, { adGroup: { resourceName: `${cid}/adGroups/88`, name: 'Old group', status: 'ENABLED' } }, '- ad group 88 "Old group" (ENABLED)'],
    [{ entity: 'ad', resource_id: '99', ad_group_id: '88' }, 'adGroupAds', `${cid}/adGroupAds/88~99`, { adGroupAd: { resourceName: `${cid}/adGroupAds/88~99`, status: 'PAUSED' } }, '- ad 99 (PAUSED)'],
  ])('validates on the server first, then removes $entity', async (payload, service, resourceName, row, change) => {
    const { impl, calls } = fakeFetch([tokenRoute, search(row), mutate(service, resourceName)]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl));
    const preview = await provider.previewWrite(op(payload), guard);
    expect(preview).toMatchObject({ serverValidated: true, changes: [change] });
    expect(preview.notes?.some(note => note.includes('budget'))).toBe(payload.entity === 'campaign');
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toMatchObject({ validateOnly: true, operations: [{ remove: resourceName }] });
    expect(await provider.applyWrite(op(payload), guard)).toEqual({ applied: true, resourceIds: [resourceName] });
    expect(JSON.parse(String(calls.at(-1)!.init.body)).validateOnly).not.toBe(true);
  });
  it('refuses missing, removed and experiment campaigns before any mutate call', async () => {
    const campaign = { resourceName: `${cid}/campaigns/77`, name: 'Old', status: 'PAUSED', experimentType: 'BASE' };
    for (const [row, message] of [
      [undefined, 'was not found'], [{ campaign: { ...campaign, status: 'REMOVED' } }, 'already been removed'],
      [{ campaign: { ...campaign, experimentType: 'EXPERIMENT' } }, 'google_end_experiment'],
    ] as const) {
      const { impl, calls } = fakeFetch([tokenRoute, search(row)]);
      await expect(new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl)).previewWrite(op({ entity: 'campaign', resource_id: '77' }), guard)).rejects.toThrow(message);
      expect(calls.some(call => call.url.includes(':mutate'))).toBe(false);
    }
  });
  it('needs the ad group for an ad, and only for an ad', () => {
    const { input } = googleTools({} as GoogleAdsProvider).find(tool => tool.name === 'google_remove_entity')!;
    expect(input.safeParse({ account_id: '1234567890', entity: 'ad', resource_id: '99' }).success).toBe(false);
    expect(input.safeParse({ account_id: '1234567890', entity: 'campaign', resource_id: '77', ad_group_id: '88' }).success).toBe(false);
    expect(input.safeParse({ account_id: '1234567890', entity: 'ad', resource_id: '99', ad_group_id: '88' }).success).toBe(true);
  });
});

// campaigns:mutate and adGroups:mutate with updateMask "name"; googleapis v25 protos read 2026-12-23.
describe('renaming campaigns and ad groups', () => {
  const guard = { forcePausedCreation: true }, cid = 'customers/1234567890';
  const op = (tool: string, payload: Record<string, unknown>) => ({ tool, provider: 'google', accountId: '1234567890', kind: 'update' as const, payload });
  const search = (...results: object[]) => ({ match: (url: string) => url.includes('googleAds:search'), reply: { results } });
  it.each([
    ['google_rename_campaign', { campaign_id: '77', name: 'New' }, 'campaigns', { campaign: { id: '77', name: 'Old' } }, '~ campaign 77 name: Old → New'],
    ['google_rename_ad_group', { ad_group_id: '88', name: 'New' }, 'adGroups', { adGroup: { id: '88', name: 'Old' } }, '~ ad group 88 name: Old → New'],
  ])('%s validates on the server first and sends only the name', async (tool, payload, service, row, change) => {
    const resourceName = `${cid}/${service}/${Object.values(payload)[0]}`;
    const { impl, calls } = fakeFetch([tokenRoute, search(row), { match: url => url.includes(`/${service}:mutate`), reply: { results: [{ resourceName }] } }]);
    const provider = new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl)), sent = () => JSON.parse(String(calls.at(-1)!.init.body));
    expect(await provider.previewWrite(op(tool, payload), guard)).toMatchObject({ serverValidated: true, changes: [change], fieldChanges: [{ field: 'Name', before: 'Old', after: 'New' }] });
    expect(sent()).toMatchObject({ validateOnly: true, operations: [{ update: { resourceName, name: 'New' }, updateMask: 'name' }] });
    expect(await provider.applyWrite(op(tool, payload), guard)).toEqual({ applied: true, resourceIds: [resourceName] });
    expect(sent().operations).toEqual([{ update: { resourceName, name: 'New' }, updateMask: 'name' }]);
    expect(sent().validateOnly).not.toBe(true);
  });
  it('refuses a missing campaign and an unchanged name before any mutate call', async () => {
    for (const [route, message] of [[search(), 'not found'], [search({ campaign: { id: '77', name: 'New' } }), 'already has this name']] as const) {
      const { impl, calls } = fakeFetch([tokenRoute, route]);
      await expect(new GoogleAdsProvider(new GoogleAdsRestClient(CREDS, 'v25', impl)).previewWrite(op('google_rename_campaign', { campaign_id: '77', name: 'New' }), guard)).rejects.toThrow(message);
      expect(calls.some(call => call.url.includes(':mutate'))).toBe(false);
    }
  });
});
