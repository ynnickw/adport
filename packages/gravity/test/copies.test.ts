import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { GravityClient } from '../src/client.js';
import { GravityProvider } from '../src/provider.js';
import { gravityTools } from '../src/tools.js';

const dirs: string[] = [];
// Shapes from https://docs.trygravity.com/api-reference/advertiser/campaigns.md and reports.md, read on 2026-12-26.
type Row = Record<string, unknown>;
const campaign = {
  campaign_id: 'c1', user_id: 'adv', name: 'Summer', status: 'active', is_active: true, daily_budget: 100, budget_type: 'daily', landing_page: 'https://acme.com/s', campaign_objective: 'conversions', conversion_type: 'purchase',
  billing_model: 'cpm', bid_strategy: 'lowest_cost', max_cpc: 0, created_at: '2025-05-01T00:00:00', start_time: '2025-05-01T00:00:00', end_time: '2027-05-01T00:00:00', allowed_countries: ['US'], allowed_devices: ['web'], geo_targets: null,
  english_only: false, include_audience_ids: ['aud1'], exclude_audience_ids: [], demographics: null, utm_params: [{ key: 'utm_source', value: 'gravity' }], custom_favicon_url: 'https://acme.com/f.png', review_status: 'approved', delivery_status: 'eligible', impressions: 5, spend: 9,
};
const generative = { id: 'g1', campaign_id: 'c1', name: 'Gen', group_type: 'generative', status: 'active', context: 'Shoes', landing_page: null, daily_budget: null, auto_optimize_budget: true, max_cpc: null, allowed_countries: null, sort_order: 0, ads: [{ id: 'a0', ad_group_id: 'g1', status: 'active', source: 'generated' }], ads_total: 1 };
const ad = { id: 'a1', ad_group_id: 'g2', campaign_id: 'c1', name: null, headline: 'Grip', copy: 'Trail shoes.', cta: 'Shop', description: null, landing_page: 'https://acme.com/t', image_url: null, source: 'manual', status: 'paused', review_status: 'approved', review_reason: null };
const manual = { ...generative, id: 'g2', name: 'Own', group_type: 'manual', status: 'paused', brand_name: 'Acme', max_cpc: 1.5, ads: [ad, { ...ad, id: 'a2', status: 'archived' }], ads_total: 2 };

async function setup(change: { campaign?: Row; groups?: Row[]; ad?: Row; scopes?: string[] } = {}) {
  const writes: Array<[string, string, Row]> = [], groups = change.groups ?? [generative, manual];
  let next = 0;
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input)), route = url.pathname.replace('/advertiser-dashboard/', ''), body = init.body ? JSON.parse(String(init.body)) as Row : {};
    if (init.method !== 'GET') {
      writes.push([init.method!, route, body]);
      if (init.method === 'PATCH') return Response.json({ ...campaign, campaign_id: 'new', ...body });
      if (route === 'campaigns') return Response.json({ campaign_id: 'new', ...body, ad_groups: (body.ad_groups as Row[] | undefined)?.map(group => ({ id: 'newg0', campaign_id: 'new', ...group })) }, { status: 201 });
      if (route === 'ad-groups') return Response.json({ id: `newg${++next}`, ...body }, { status: 201 });
      return Response.json({ id: `newa${++next}`, ad_group_id: route.split('/')[1], source: 'manual', ...body }, { status: 201 });
    }
    if (route === 'info') return Response.json({ advertiser_id: 'adv', name: 'Acme' });
    if (route === 'campaigns/c1') return Response.json(change.campaign ?? campaign);
    if (route === 'ad-groups') return Response.json(groups);
    if (route.startsWith('ad-groups/')) return Response.json(groups.find(group => route.endsWith(String(group.id))));
    if (route === 'ads/a1') return Response.json(change.ad ?? ad);
    throw new Error(`Unexpected ${route}`);
  }) as unknown as typeof fetch;
  const provider = new GravityProvider(new GravityClient({ apiKey: 'k' }, fetchImpl), change.scopes), dir = await mkdtemp(path.join(tmpdir(), 'adport-gravity-copies-'));
  dirs.push(dir);
  const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(dir, 'pending')), new AuditLog(path.join(dir, 'audit'))), providerModules: [{ provider, tools: gravityTools(provider) }] });
  const call = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'gravity', account_id: 'adv', ...input }, runtime.ctx) as Promise<Row & { preview: { changes: string[]; budgetDeltas: Row[]; review: { fields: Row[]; notices: string[] } }; result: { resourceIds: string[]; warnings?: string[] } }>;
  return { call, writes, run: async (tool: string, input: Row) => call(tool, { ...input, pending_operation_id: (await call(tool, input)).pending_operation_id }) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('copies on Gravity', () => {
  it('shows a campaign copy first and sends nothing', async () => {
    const own = await setup(), { preview } = await own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Copy' });
    expect(own.writes).toEqual([]);
    expect(preview.budgetDeltas).toEqual([{ target: 'new campaign "Copy" daily budget', kind: 'daily', toMicros: 100_000_000, currency: 'USD' }, { target: 'copied ad group "Own" bid', kind: 'bid', toMicros: 1_500_000, currency: 'USD' }]);
    expect(preview.review.notices).toEqual(expect.arrayContaining([expect.stringContaining('"Gen" is always copied'), expect.stringContaining('not the existing ads')]));
    expect(preview.review.notices.join()).not.toContain('did not say');
  });

  it('shows every bid and the first ad group, also when nothing inside is copied', async () => {
    const own = await setup({ campaign: { ...campaign, max_cpa: 20, max_cpm: 33, max_cpc: 5 }, groups: [{ ...generative, max_cpc: 7 }, manual] }), input = { campaign_id: 'c1', name: 'Copy', include: 'nothing' };
    const { preview } = await own.call('campaign_duplicate', input), bids = [
      { target: 'new campaign "Copy" highest cost per conversion', kind: 'bid', toMicros: 20_000_000, currency: 'USD' }, { target: 'new campaign "Copy" highest cost per 1,000 impressions', kind: 'bid', toMicros: 33_000_000, currency: 'USD' },
      { target: 'new campaign "Copy" highest cost per click', kind: 'bid', toMicros: 5_000_000, currency: 'USD' }, { target: 'copied ad group "Gen" bid', kind: 'bid', toMicros: 7_000_000, currency: 'USD' },
    ];
    expect(preview.budgetDeltas.slice(1)).toEqual(bids);
    expect(preview.changes).toContain('+ ad group "Gen" from g1, on');
    expect(preview.review.fields).toEqual(expect.arrayContaining([{ label: 'Highest cost per click', after: 5_000_000, format: 'money', currency: 'USD' }, { label: 'Bid of "Gen"', after: 7_000_000, format: 'money', currency: 'USD' }, { label: 'Ad groups', after: '1' }]));
    expect((await own.call('campaign_duplicate', { ...input, include: 'ads' })).preview.budgetDeltas.slice(1, 5)).toEqual(bids);
    expect((await own.run('campaign_duplicate', input)).result.resourceIds).toEqual(['new', 'newg0']);
    expect(own.writes[0]![2]).toMatchObject({ max_cpa: 20, max_cpm: 33, max_cpc: 5, ad_groups: [{ name: 'Gen', status: 'active', max_cpc: 7 }] });
  });

  it('creates the campaign paused with its first ad group, then the rest', async () => {
    const own = await setup(), { result } = await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Copy' });
    expect(own.writes).toEqual([
      ['POST', 'campaigns', {
        campaign_objective: 'conversions', conversion_type: 'purchase', billing_model: 'cpm', bid_strategy: 'lowest_cost', utm_params: [{ key: 'utm_source', value: 'gravity' }], allowed_countries: ['US'], allowed_devices: ['web'], english_only: false,
        include_audience_ids: ['aud1'], landing_page: 'https://acme.com/s', budget_type: 'daily', daily_budget: 100, ad_groups: [{ name: 'Gen', status: 'active', group_type: 'generative', context: 'Shoes' }], name: 'Copy', status: 'paused', end_time: '2027-05-01T00:00:00.000Z',
      }],
      ['PATCH', 'campaigns/new', { custom_favicon_url: 'https://acme.com/f.png' }],
      ['POST', 'ad-groups', { group_type: 'manual', context: 'Shoes', brand_name: 'Acme', max_cpc: 1.5, name: 'Own', status: 'paused', campaign_id: 'new' }],
      ['POST', 'ad-groups/newg1/ads', { headline: 'Grip', copy: 'Trail shoes.', cta: 'Shop', landing_page: 'https://acme.com/t', name: 'Grip', status: 'paused' }],
    ]);
    expect(result.resourceIds).toEqual(['new', 'newg0', 'newg1', 'newa2']);
    expect(result.warnings).toBeUndefined();
  });

  it('keeps a total budget with its end and names settings that Gravity does not show', async () => {
    const { geo_targets: _geo, conversion_type: _event, ...rest } = campaign, own = await setup({ campaign: { ...rest, budget_type: 'total', daily_budget: null, total_budget: 700 } });
    const { preview } = await own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Copy', include: 'nothing' });
    expect(preview.review.notices.join()).toContain('Gravity did not say whether this campaign uses: regions, conversion event.');
    await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Copy', include: 'nothing', start_time: '2027-01-02T00:00:00Z' });
    expect(own.writes[0]![2]).toMatchObject({ budget_type: 'total', total_budget: 700, start_time: '2027-01-02T00:00:00Z' });
    expect(own.writes[0]![2]).not.toHaveProperty('daily_budget');
    expect(own.writes.map(([, route]) => route)).toEqual(['campaigns', 'campaigns/new']);
  });

  it('copies one ad group and one ad as paused', async () => {
    const own = await setup();
    await own.run('ad_group_duplicate', { ad_group_id: 'g1' });
    await own.run('ad_duplicate', { ad_id: 'a1' });
    expect(own.writes).toEqual([
      ['POST', 'ad-groups', { group_type: 'generative', context: 'Shoes', name: 'Gen - Copy', status: 'paused', campaign_id: 'c1' }],
      ['POST', 'ad-groups/g2/ads', { headline: 'Grip', copy: 'Trail shoes.', cta: 'Shop', landing_page: 'https://acme.com/t', name: 'Grip - Copy', status: 'paused' }],
    ]);
    await expect(own.call('ad_duplicate', { ad_id: 'a1', to_ad_group_id: 'g1' })).rejects.toThrow('Gravity writes the ads in "Gen" itself');
  });

  it('refuses names and dates that Gravity does not take in the preview', async () => {
    const own = await setup({ campaign: { ...campaign, budget_type: 'total', daily_budget: null, total_budget: 700 } });
    await expect(own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Copy', end_time: null })).rejects.toThrow('needs an end date');
    await expect(own.call('campaign_duplicate', { campaign_id: 'c1', name: 'x'.repeat(256) })).rejects.toThrow('campaign names of up to 255 characters');
    await expect(own.call('ad_group_duplicate', { ad_group_id: 'g1', name: 'x'.repeat(501) })).rejects.toThrow('ad group names of up to 500 characters');
    await expect(own.call('ad_duplicate', { ad_id: 'a1', name: 'x'.repeat(501) })).rejects.toThrow('ad names of up to 500 characters');
    expect(own.writes).toEqual([]);
  });

  it('refuses what cannot be copied before approval', async () => {
    const own = await setup(), copy = { campaign_id: 'c1', name: 'Copy' };
    await expect(own.call('campaign_duplicate', { ...copy, account_id: 'other' })).rejects.toThrow('does not match');
    await expect((await setup({ campaign: { ...campaign, status: 'archived' } })).call('campaign_duplicate', copy)).rejects.toThrow('archived');
    await expect((await setup({ groups: [] })).call('campaign_duplicate', copy)).rejects.toThrow('no ad groups');
    await expect((await setup({ groups: [{ ...manual, ads_total: 130 }] })).call('campaign_duplicate', copy)).rejects.toThrow('Gravity shows only 2 of the 130 ads');
    await expect((await setup({ ad: { ...ad, source: 'generated' } })).call('ad_duplicate', { ad_id: 'a1' })).rejects.toThrow('Copy its ad group instead');
    await expect((await setup({ scopes: ['read'] })).call('campaign_duplicate', copy)).rejects.toThrow('write permission');
    await expect((await setup({ scopes: ['read', 'write'] })).call('campaign_duplicate', copy)).rejects.toThrow('spend permission');
    await expect((await setup({ ad: { ...ad, headline: 'x'.repeat(60) } })).call('ad_duplicate', { ad_id: 'a1' })).resolves.toMatchObject({ preview: { review: { notices: expect.arrayContaining([expect.stringContaining('headline up to 50 characters')]) } } });
    expect(own.writes).toEqual([]);
  });
});
