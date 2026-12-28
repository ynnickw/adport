import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAIAdsClient } from '../src/client.js';
import { OpenAIAdsProvider } from '../src/provider.js';

// Shapes follow https://developers.openai.com/ads/openapi.json, read on 2026-12-26. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = 'adacct_1', dirs: string[] = [], at = (time: string) => Date.parse(time) / 1000;
const germany = { id: '1000276', name: 'Germany', type: 'country', country_code: 'DE', region_code: null }, paris = { id: '1000056', name: 'Paris', type: 'city', country_code: 'FR', region_code: null };
const campaign: Row = {
  id: 'cmpn_1', name: 'Spring', status: 'active', created_at: 1, updated_at: 2, description: 'Shoes', mode: null, product_feed_id: null, agent_destination_id: null, business_agent_id: null, start_time: at('2026-11-01T00:00:00Z'), end_time: at('2027-03-01T00:00:00Z'),
  budget: { daily_spend_limit_micros: 50_000_000 }, bidding_type: 'clicks', objective: 'clicks', billing_event_type: 'click', conversion_event_setting_ids: [], enable_dynamic_creative: false, geographic_targeting_blocked: false, budget_edit_token: 'token', user_external_id: 'user', serving_issues: [{ code: 'x' }],
  targeting: { locations: { include: [germany, paris] }, custom_audiences: { ids: ['aud_1'] }, excluded_custom_audiences: { ids: [] }, platforms: { included: ['web'] } }, landing_page_configuration: { query_string_template: 'utm_source=openai' },
};
const group: Row = { id: 'adgrp_1', name: 'Runners', status: 'active', created_at: 1, updated_at: 2, description: null, context_hints: ['running shoes'], product_set: null, bidding_config: { billing_event_type: 'click', target_strategy: 'target_cpc', target_micros: 1_500_000, custom_audience_bid_multipliers: [] }, landing_page_configuration: null };
const card: Row = { type: 'chat_card', title: 'Run further', body: 'Light shoes.', target_url: 'https://example.com', file_id: 'file_1', image_url: 'https://img.example.com/signed' };
const ad: Row = { id: 'ad_1', name: 'Shoe ad', status: 'active', created_at: 1, updated_at: 2, review_status: 'approved', review: { status: 'approved' }, appeal: null, landing_page_configuration: null, creative: card };

async function setup({ campaigns = [campaign], groups = { cmpn_1: [group, { ...group, id: 'adgrp_old', status: 'archived' }] }, ads = { adgrp_1: [ad, { ...ad, id: 'ad_2', name: 'Paused ad', status: 'paused' }, { ...ad, id: 'ad_old', status: 'archived' }] }, saved = {} }: { campaigns?: Row[]; groups?: Record<string, Row[]>; ads?: Record<string, Row[]>; saved?: Row } = {}) {
  const writes: Array<{ path: string; body: Row; key: string | null }> = [];
  let next = 0;
  const all: Record<string, Row[]> = { campaigns, ad_groups: Object.values(groups).flat(), ads: Object.values(ads).flat() };
  const provider = new OpenAIAdsProvider(new OpenAIAdsClient({ apiKey: 'test' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), [, , kind = '', id] = url.pathname.split('/'), list = (data: Row[]) => Response.json({ data, has_more: false, last_id: null });
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Row; writes.push({ path: url.pathname, body, key: new Headers(init.headers).get('idempotency-key') });
      return Response.json({ ...body, id: `new_${++next}`, ...saved });
    }
    if (kind === 'ad_account') return Response.json({ id: ACCOUNT, name: 'Example', currency_code: 'EUR', timezone: 'Europe/Berlin', status: 'active' });
    if (kind === 'ads') expect(url.searchParams.getAll('include[]')).toEqual(['image_crops']);
    if (id) { const row = all[kind]!.find(item => item.id === id); return row ? Response.json(row) : Response.json({ error: { message: 'Not found' } }, { status: 404 }); }
    return list(kind === 'campaigns' ? campaigns : kind === 'ad_groups' ? url.searchParams.has('campaign_id') ? groups[url.searchParams.get('campaign_id')!] ?? [] : all.ad_groups! : ads[url.searchParams.get('ad_group_id')!] ?? []);
  }) as typeof fetch));
  const dir = await mkdtemp(path.join(tmpdir(), 'adport-openai-copies-')); dirs.push(dir);
  const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(dir, 'pending')), new AuditLog(path.join(dir, 'audit'))), providerModules: [{ provider, tools: [] }] });
  const call = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'openai', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { call, writes, run: async (tool: string, input: Row) => { const pending = await call(tool, input); expect(writes).toEqual([]); return { preview: pending.preview as Row, ...await call(tool, { ...input, pending_operation_id: pending.pending_operation_id }) } as Row; } };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(async () => { vi.useRealTimers(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

describe('OpenAI Ads copies', () => {
  it('copies a campaign with everything inside', async () => {
    const own = await setup(), done = await own.run('campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test' });
    const creative = { type: 'chat_card', title: 'Run further', body: 'Light shoes.', target_url: 'https://example.com', file_id: 'file_1' };
    expect(own.writes.map(({ path: to, body }) => ({ to, body }))).toEqual([
      { to: '/v1/campaigns', body: {
        name: 'Test', status: 'paused', description: 'Shoes', budget: { daily_spend_limit_micros: 50_000_000 }, bidding_type: 'clicks', objective: 'clicks', billing_event_type: 'click', end_time: at('2027-03-01T00:00:00Z'),
        targeting: { locations: { countries: ['DE'], include: [{ id: '1000056' }] }, custom_audiences: { ids: ['aud_1'] }, platforms: { included: ['web'] } }, landing_page_configuration: { query_string_template: 'utm_source=openai' },
      } },
      { to: '/v1/ad_groups', body: { campaign_id: 'new_1', name: 'Runners', status: 'active', context_hints: ['running shoes'], bidding_config: { billing_event_type: 'click', strategy: 'target_cpc', target_micros: 1_500_000 } } },
      { to: '/v1/ads', body: { ad_group_id: 'new_2', name: 'Shoe ad', status: 'active', creative } },
      { to: '/v1/ads', body: { ad_group_id: 'new_2', name: 'Paused ad', status: 'paused', creative } },
    ]);
    expect(new Set(own.writes.map(({ key }) => key)).size).toBe(4);
    expect(done.preview.budgetDeltas.map((item: Row) => [item.toMicros, item.currency])).toEqual([[50_000_000, 'EUR'], [1_500_000, 'EUR']]);
    expect(done.preview.review.notices.join(' ')).not.toContain('Not copied');
    expect(done.result.resourceIds).toEqual(['new_1', 'new_2', 'new_3', 'new_4']);
  });

  it('sends new dates and keeps a future start', async () => {
    const own = await setup({ campaigns: [{ ...campaign, start_time: at('2027-01-05T00:00:00Z') }] });
    await own.run('campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test', include: 'nothing', end_time: null });
    expect(own.writes[0]!.body).toMatchObject({ start_time: at('2027-01-05T00:00:00Z') });
    expect(own.writes[0]!.body).not.toHaveProperty('end_time');
  });

  it.each<[string, Row, string]>([
    ['campaign_duplicate', { campaign_id: 'cmpn_1', name: 'AB' }, 'needs a name of 3 to 1000 characters'], ['ad_group_duplicate', { ad_group_id: 'adgrp_1', name: 'AB' }, 'needs a name of 3 to 1000 characters'],
    ['campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test', end_time: '2100-01-02T00:00:00Z' }, 'no dates after January 1, 2100'],
    ['campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test', start_time: '2027-01-01T00:00:00.100Z', end_time: '2027-01-01T00:00:00.900Z' }, 'has to end after it starts'],
  ])('refuses in the preview what OpenAI would refuse: %s %j', async (tool, input, message) => {
    const own = await setup();
    await expect(own.call(tool, input)).rejects.toThrow(message);
    expect(own.writes).toEqual([]);
  });

  it('finds the campaign of an ad group and the ad group of an ad', async () => {
    const other = { ...campaign, id: 'cmpn_2', name: 'Other', status: 'paused' }, own = await setup({ campaigns: [other, campaign] });
    await own.run('ad_group_duplicate', { ad_group_id: 'adgrp_1', include: 'nothing' });
    expect(own.writes[0]!.body).toMatchObject({ campaign_id: 'cmpn_1', name: 'Runners - Copy', status: 'paused' });
    const into = await setup({ campaigns: [other, campaign], groups: { cmpn_1: [group], cmpn_2: [{ ...group, id: 'adgrp_2' }] } });
    await into.run('ad_group_duplicate', { ad_group_id: 'adgrp_1', to_campaign_id: 'cmpn_2', include: 'nothing' });
    expect(into.writes[0]!.body.campaign_id).toBe('cmpn_2');
    const single = await setup({ campaigns: [other, campaign], groups: { cmpn_1: [group], cmpn_2: [{ ...group, id: 'adgrp_2' }] } });
    await expect(single.call('ad_duplicate', { ad_id: 'ad_1', ad_group_id: 'adgrp_2' })).rejects.toThrow('ad ad_1 is not in ad group adgrp_2');
    await expect((await setup({ ads: { adgrp_1: [], other: [ad] } })).call('ad_duplicate', { ad_id: 'ad_1', ad_group_id: 'adgrp_1' })).rejects.toThrow('is not in ad group');
    const moved = await setup({ campaigns: [other, campaign], groups: { cmpn_1: [group], cmpn_2: [{ ...group, id: 'adgrp_2' }] } });
    await moved.run('ad_duplicate', { ad_id: 'ad_1', ad_group_id: 'adgrp_1', to_ad_group_id: 'adgrp_2' });
    expect(moved.writes).toMatchObject([{ path: '/v1/ads', body: { ad_group_id: 'adgrp_2', name: 'Shoe ad - Copy', status: 'paused' } }]);
  });

  it.each([
    ['several images', { ...card, file_id: null, images: ['a', 'b', 'c', 'd'].map(id => ({ item_id: id, file_id: `file_${id}`, image_url: null })) }, { type: 'chat_card', title: 'Run further', body: 'Light shoes.', target_url: 'https://example.com', file_ids: ['file_a', 'file_b', 'file_c', 'file_d'] }],
    ['a square crop', { ...card, image_crop: { x: 0, y: 0, width: 0.5, height: 0.5 }, image_crops: [{ x: 0, y: 0, width: 0.5, height: 0.5 }] }, { type: 'chat_card', title: 'Run further', body: 'Light shoes.', target_url: 'https://example.com', file_id: 'file_1', image_crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }],
    ['two crops', { ...card, image_crop: { x: 0, y: 0, width: 0.5, height: 0.5 }, image_crops: [{ x: 0, y: 0, width: 0.5, height: 0.5 }, { x: 0, y: 0.1, width: 1, height: 0.5 }] }, { type: 'chat_card', title: 'Run further', body: 'Light shoes.', target_url: 'https://example.com', file_id: 'file_1', image_layouts: { '1:1': { strategy: 'fixed', crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }, '16:9': { strategy: 'fixed', crop: { x: 0, y: 0.1, width: 1, height: 0.5 } } } }],
  ])('copies an ad with %s', async (_name, creative, expected) => {
    const own = await setup({ ads: { adgrp_1: [{ ...ad, creative }] } });
    await own.run('ad_duplicate', { ad_id: 'ad_1', ad_group_id: 'adgrp_1' });
    expect(own.writes[0]!.body.creative).toEqual(expected);
  });

  it('copies product campaigns, automatic bids and bids per impression', async () => {
    const template = { type: 'product_ad_template', title: '{{product.title}}', body: '{{product.body}}', price: '{{product.price}}', target_url: null }, filters = [{ field: 'brand', operator: 'in', values: ['Acme'] }];
    const own = await setup({ campaigns: [{ ...campaign, mode: 'product_feed', product_feed_id: 'fd_1' }], groups: { cmpn_1: [{ ...group, product_set: { product_feed_id: 'fd_1', filters }, bidding_config: { billing_event_type: 'click', strategy: 'automated_bid' } }] }, ads: { adgrp_1: [{ ...ad, creative: template }] } });
    await own.run('campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test' });
    expect(own.writes[0]!.body).toMatchObject({ mode: 'product_feed', product_feed_id: 'fd_1' });
    expect(own.writes[1]!.body).toMatchObject({ product_set: { product_feed_id: 'fd_1', filters }, bidding_config: { billing_event_type: 'click' } });
    expect(own.writes[1]!.body.bidding_config).toEqual({ billing_event_type: 'click' });
    expect(own.writes[2]!.body.creative).toEqual({ type: 'product_ad_template', title: '{{product.title}}', body: '{{product.body}}', price: '{{product.price}}' });
    await expect(own.call('ad_duplicate', { ad_id: 'ad_1' })).rejects.toThrow('already has a product ad');
    const reach = await setup({ campaigns: [{ ...campaign, bidding_type: 'impressions', objective: 'reach', billing_event_type: 'impression' }], groups: { cmpn_1: [{ ...group, bidding_config: { billing_event_type: 'impression', strategy: 'fixed_bid', max_bid_micros: 60_000 } }] } });
    const { preview } = await reach.run('ad_group_duplicate', { ad_group_id: 'adgrp_1', campaign_id: 'cmpn_1', include: 'nothing' });
    expect(preview.review.notices).toContain('The bid of ad group "Runners" is for one impression. Per 1,000 impressions it is 60 EUR.');
    expect(reach.writes[0]!.body.bidding_config).toEqual({ billing_event_type: 'impression', strategy: 'fixed_bid', max_bid_micros: 60_000 });
  });

  it('names a setting it does not know', async () => {
    const { preview } = await (await setup({ campaigns: [{ ...campaign, frequency_cap: { per_day: 3 } }] })).call('campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test', include: 'nothing' });
    expect(preview.review.notices).toContain('Not copied: frequency cap of campaign "Spring".');
  });

  it.each<[string, Row, string, Row, string]>([
    ['another account', {}, 'campaign_duplicate', { account_id: 'adacct_2', campaign_id: 'cmpn_1', name: 'Test' }, 'does not match the ad account'],
    ['an archived campaign', { campaigns: [{ ...campaign, status: 'archived' }] }, 'campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test' }, 'is archived'],
    ['an archived ad group', {}, 'ad_group_duplicate', { ad_group_id: 'adgrp_old' }, 'is archived'],
    ['an archived ad', {}, 'ad_duplicate', { ad_id: 'ad_old' }, 'is archived'],
    ['an agent campaign', { campaigns: [{ ...campaign, mode: 'business_agent', business_agent_id: 'agent_1' }] }, 'campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test' }, 'promotes an agent or collects leads'],
    ['a hotel campaign', { campaigns: [{ ...campaign, feed_selection: { feed_id: 'fd_1' } }] }, 'campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test' }, 'advertises hotels'],
    ['an ad without a landing page', { ads: { adgrp_1: [{ ...ad, creative: { ...card, target_url: null } }] } }, 'campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test' }, 'has no landing page'],
    ['an ad group in a campaign with another goal', { campaigns: [campaign, { ...campaign, id: 'cmpn_2', bidding_type: 'conversions' }] }, 'ad_group_duplicate', { ad_group_id: 'adgrp_1', to_campaign_id: 'cmpn_2' }, 'does not fit campaign'],
  ])('refuses %s before approval', async (_name, data, tool, input, message) => {
    const own = await setup(data); await expect(own.call(tool, input)).rejects.toThrow(message); expect(own.writes).toEqual([]);
  });

  it('reports a copy that OpenAI did not save as paused', async () => {
    await expect((await setup({ saved: { status: 'active' } })).run('campaign_duplicate', { campaign_id: 'cmpn_1', name: 'Test', include: 'nothing' })).rejects.toThrow('new campaign new_1 was not saved as requested');
  });
});
