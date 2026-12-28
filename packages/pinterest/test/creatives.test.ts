import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, type WriteOperation } from '@adport/core';
import { pinterestTools } from '../src/tools.js';
import { body, mockPinterest, tempDir, writes, type Call, type Handler } from './client-fixture.js';

// Native wire contracts from Pinterest-owned OpenAPI5.28.0, fetched2026-11-03.
const A = '549000000001', C = '549000000002', G = '549000000003', AD = '549000000004', PIN = '1234567890123456789';
const campaign = { id: C, ad_account_id: A, name: 'QA campaign', status: 'PAUSED', is_campaign_budget_optimization: false };
const group = { id: G, ad_account_id: A, campaign_id: C, name: 'QA group', status: 'PAUSED', budget_type: 'DAILY', budget_in_micro_currency: 100_000_000, bid_in_micro_currency: 1_000_000, bid_strategy_type: 'MAX_BID', targeting_spec: { LOCATION: ['DE'], INTEREST: ['11'] }, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { conversion_tag_id: '9', cpa_goal_value_in_micro_currency: '5000000' } } };
const ad = { id: AD, ad_account_id: A, campaign_id: C, ad_group_id: G, pin_id: PIN, creative_type: 'REGULAR', name: 'QA ad', status: 'PAUSED', destination_url: 'https://example.com' };
const guard = { forcePausedCreation: true };
const fixture = (handler?: Handler) => mockPinterest(handler, call => {
  if (call.init.method === 'GET') {
    if (call.url.pathname.endsWith(`/campaigns/${C}`)) return Response.json(campaign);
    if (call.url.pathname.endsWith(`/ad_groups/${G}`)) return Response.json(group);
    if (call.url.pathname.endsWith(`/ads/${AD}`)) return Response.json(ad);
    if (call.url.pathname.endsWith('/conversion_tags/9')) return Response.json({ id: '9', ad_account_id: A });
  }
});
function op(tool: string, payload: Record<string, unknown>, kind: WriteOperation['kind'] = 'update'): WriteOperation { return { provider: 'pinterest', accountId: A, tool, kind, payload }; }
const successful = (call: Call, current: object) => ({ items: [{ data: { ...current, ...body(call)[0] }, exceptions: [] }] });

describe('Pinterest account-owned child workflows', () => {
  it('reads an exact native child ID and verifies its parent without relying on a filtered collection', async () => {
    const { provider, calls } = fixture(); expect(await provider.creatives.getEntity(A, 'ad_groups', G)).toEqual(group);
    expect(calls.slice(1).map(call => call.url.pathname)).toEqual([`/v5/ad_accounts/${A}/ad_groups/${G}`, `/v5/ad_accounts/${A}/campaigns/${C}`]);
    expect(writes(calls)).toEqual([]);
  });
  it('forces paused creation and posts native array bodies with micro bids and explicit targeting expansion', async () => {
    const { provider, calls } = fixture(call => call.init.method === 'POST' ? successful(call, group) : undefined);
    const operation = op('pinterest_create_ad_group', { name: 'QA group', campaign_id: C, billable_event: 'IMPRESSION', bid_strategy_type: 'MAX_BID', bid_in_micro_currency: 1_000_000, budget_in_micro_currency: 100_000_000, targeting_spec: { LOCATION: ['DE'] }, status: 'ACTIVE' }, 'create');
    const preview = await provider.previewWrite(operation, guard); expect(writes(calls)).toEqual([]); expect(preview.coercions).toContain('status coerced to PAUSED by policy (paused_creation)');
    // The name stands in quotes, so a name with "bid" does not turn the budget into a bid.
    expect(preview.budgetDeltas).toEqual([{ target: 'new ad group "QA group" daily budget', toMicros: 100_000_000 }, { target: 'new ad group "QA group" bid_in_micro_currency', toMicros: 1_000_000 }]);
    await provider.applyWrite(operation, guard);
    const request = writes(calls)[0]!; expect(request.url.pathname).toBe(`/v5/ad_accounts/${A}/ad_groups`);
    expect(body(request)).toEqual([{ ...operation.payload, status: 'PAUSED', budget_type: 'DAILY', pacing_delivery_type: 'STANDARD', auto_targeting_enabled: false }]);
  });
  it('keeps CBO budgets at campaign level and refuses an accidental child budget', async () => {
    const { provider, calls } = fixture(call => call.url.pathname.endsWith(`/campaigns/${C}`) ? { ...campaign, is_campaign_budget_optimization: true } : undefined);
    await expect(provider.previewWrite(op('pinterest_create_ad_group', { name: 'QA group', campaign_id: C, billable_event: 'IMPRESSION', bid_strategy_type: 'MAX_BID', bid_in_micro_currency: 1_000_000, budget_in_micro_currency: 100_000_000, targeting_spec: { LOCATION: ['DE'] } }, 'create'), guard)).rejects.toThrow('CBO campaigns own');
    expect(writes(calls)).toEqual([]);
  });
  it('preserves targeting dimensions and treats an empty legacy age array as a clear', async () => {
    const { provider, calls } = fixture(call => call.init.method === 'PATCH' ? successful(call, group) : undefined);
    await provider.applyWrite(op('pinterest_update_ad_group', { ad_group_id: G, targeting_spec: { INTEREST: ['22'], AGE_BUCKET: [], MINIMUM_AGE: '18', MAXIMUM_AGE: '65+' } }), guard);
    expect(body(writes(calls)[0]!)[0]).toEqual({ id: G, targeting_spec: { LOCATION: ['DE'], INTEREST: ['22'], AGE_BUCKET: [], MINIMUM_AGE: '18', MAXIMUM_AGE: '65+' } });
  });
  it('checks nested string micro CPA targets against the current value and preserves the tag ID', async () => {
    const { provider, calls } = fixture(call => call.init.method === 'PATCH' ? successful(call, group) : undefined);
    const operation = op('pinterest_update_ad_group', { ad_group_id: G, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { cpa_goal_value_in_micro_currency: '6000000' } } });
    expect((await provider.previewWrite(operation, guard)).budgetDeltas).toEqual([{ target: `ad group ${G} cpa_goal_value_in_micro_currency`, kind: 'bid', fromMicros: 5_000_000, toMicros: 6_000_000 }]);
    await provider.applyWrite(operation, guard);
    expect(body(writes(calls)[0]!)[0].optimization_goal_metadata.conversion_tag_v3_goal_metadata).toEqual({ conversion_tag_id: '9', cpa_goal_value_in_micro_currency: '6000000' });
  });
  it('rejects foreign conversion tags and foreign parent accounts before writing', async () => {
    const { provider, calls } = fixture(call => call.url.pathname.endsWith('/conversion_tags/9') ? { id: '9', ad_account_id: G } : undefined);
    await expect(provider.previewWrite(op('pinterest_update_ad_group', { ad_group_id: G, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { conversion_tag_id: '9' } } }), guard)).rejects.toThrow('not owned'); expect(writes(calls)).toEqual([]);
    const foreign = fixture(call => call.url.pathname.endsWith(`/campaigns/${C}`) ? { ...campaign, ad_account_id: G } : undefined);
    await expect(foreign.provider.applyWrite(op('pinterest_set_ad_status', { ad_id: AD, status: 'PAUSED' }), guard)).rejects.toThrow('mismatch'); expect(writes(foreign.calls)).toEqual([]);
  });
  it('creates paused ads using long native Pin IDs without changing the original Pin', async () => {
    const { provider, calls } = fixture(call => call.init.method === 'POST' ? successful(call, ad) : undefined);
    await provider.applyWrite(op('pinterest_create_ad', { ad_group_id: G, pin_id: PIN, creative_type: 'REGULAR', name: 'QA ad', status: 'ACTIVE' }, 'create'), guard);
    expect(body(writes(calls)[0]!)[0]).toEqual({ ad_group_id: G, pin_id: PIN, creative_type: 'REGULAR', name: 'QA ad', status: 'PAUSED' });
    expect(calls.every(c => !c.url.pathname.startsWith('/v5/pins'))).toBe(true);
  });
  it('refuses Pin replacement on a published ad and patches only requested metadata', async () => {
    const { provider, calls } = fixture(call => call.init.method === 'PATCH' ? successful(call, ad) : undefined);
    await expect(provider.previewWrite(op('pinterest_update_ad', { ad_id: AD, pin_id: '22' }), guard)).rejects.toThrow('only be replaced');
    await provider.applyWrite(op('pinterest_update_ad', { ad_id: AD, destination_url: 'https://example.com/new' }), guard);
    expect(body(writes(calls)[0]!)).toEqual([{ id: AD, destination_url: 'https://example.com/new' }]);
  });
  it('retains native DAILY budget type and policy-checks current/proposed micros', async () => {
    const { provider, calls } = fixture(call => call.init.method === 'PATCH' ? successful(call, group) : undefined);
    const operation = op('pinterest_set_ad_group_budget', { ad_group_id: G, budget_micros: 110_000_000 });
    expect((await provider.previewWrite(operation, guard)).budgetDeltas).toEqual([{ target: `ad group ${G} daily budget`, fromMicros: 100_000_000, toMicros: 110_000_000 }]);
    await provider.applyWrite(operation, guard); expect(body(writes(calls)[0]!)).toEqual([{ id: G, budget_in_micro_currency: 110_000_000 }]);
  });
  it('returns created IDs when a batch item reports exceptions and refuses silent money/status mismatches', async () => {
    const failing = fixture(call => call.init.method === 'PATCH' ? { items: [{ data: group, exceptions: [{ code: 'PARTIAL_ERROR' }] }] } : undefined);
    try { await failing.provider.applyWrite(op('pinterest_set_ad_group_budget', { ad_group_id: G, budget_micros: 110_000_000 }), guard); throw Error('Expected failure'); } catch (error) { expect(error).toMatchObject({ details: { resource_ids: [G] } }); }
    const mismatch = fixture(call => call.init.method === 'PATCH' ? { items: [{ data: group, exceptions: [] }] } : undefined);
    await expect(mismatch.provider.applyWrite(op('pinterest_set_ad_group_budget', { ad_group_id: G, budget_micros: 110_000_000 }), guard)).rejects.toThrow('money mismatch');
    await expect(mismatch.provider.applyWrite(op('pinterest_update_ad_group', { ad_group_id: G, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { cpa_goal_value_in_micro_currency: '6000000' } } }), guard)).rejects.toThrow('optimization receipt mismatch');
  });
  it.each([
    ['one object', { code: 2885, message: 'Bid too low.' }],
    ['a list', [{ code: 2885, message: 'Bid too low.' }]],
  ])('shows why Pinterest refused a batch item whose exceptions are %s', async (_, exceptions) => {
    const { provider } = fixture(call => call.init.method === 'PATCH' ? { items: [{ data: null, exceptions }] } : undefined);
    for (const operation of [op('pinterest_update_ad', { ad_id: AD, name: 'New' }), op('pinterest_update_ad_group', { ad_group_id: G, name: 'New' }), op('pinterest_rename_campaign', { campaign_id: C, name: 'New' })]) {
      await expect(provider.applyWrite(operation, guard)).rejects.toThrow('Bid too low.');
    }
  });
  it.each([
    ['pinterest_update_ad_group', { ad_group_id: G, end_time: 4_000_000_000 }, group, 'end_time'],
    ['pinterest_update_ad_group', { ad_group_id: G, name: 'New', start_time: 3_000_000_000 }, group, 'name, start_time'],
    ['pinterest_update_ad', { ad_id: AD, name: 'New', destination_url: 'https://example.com/new' }, ad, 'name, destination_url'],
    ['pinterest_update_ad', { ad_id: AD, click_tracking_url: 'https://example.com/click', view_tracking_url: 'https://example.com/view' }, ad, 'click_tracking_url, view_tracking_url'],
  ])('%s with %j does not count as applied while the answer has the old values', async (tool, payload, current, fields) => {
    const { provider } = fixture(call => call.init.method === 'PATCH' ? { items: [{ data: current }] } : undefined);
    await expect(provider.applyWrite(op(tool, payload), guard)).rejects.toThrow(`without the new ${fields}.`);
  });
  it.each([
    ['pinterest_create_campaign', { name: 'Spring', objective_type: 'AWARENESS', budget_micros: 5_000_000 }],
    ['pinterest_set_campaign_schedule', { campaign_id: C }],
    ['pinterest_create_ad_group', { campaign_id: C, name: 'Gardeners', targeting_spec: { LOCATION: ['DE'] }, billable_event: 'IMPRESSION', bid_strategy_type: 'AUTOMATIC_BID' }],
    ['pinterest_update_ad_group', { ad_group_id: G }],
  ])('%s takes dates in seconds and refuses milliseconds', (tool, payload) => {
    const { input } = pinterestTools(fixture().provider).find(item => item.name === tool)!;
    expect(input.safeParse({ account_id: A, ...payload, start_time: 1_893_456_000, end_time: 1_893_542_400 }).success).toBe(true);
    expect(input.safeParse({ account_id: A, ...payload, start_time: 1_893_456_000_000, end_time: 1_893_542_400_000 }).error?.issues).toMatchObject(['start_time', 'end_time'].map(field => ({ path: [field], message: expect.stringContaining('Use Unix seconds') })));
  });
  it('says before a date change that a campaign budget (CBO) can override ad group dates', async () => {
    const preview = async (cbo: boolean, payload: object) => (await fixture(call => call.url.pathname.endsWith(`/campaigns/${C}`) ? { ...campaign, is_campaign_budget_optimization: cbo } : undefined).provider.previewWrite(op('pinterest_update_ad_group', { ad_group_id: G, ...payload }), guard)).changes;
    expect(await preview(true, { end_time: 4_000_000_000 })).toContainEqual(expect.stringContaining('pinterest_set_campaign_schedule'));
    expect(await preview(true, { lifetime_frequency_cap: 3 })).toHaveLength(1);
    expect(await preview(false, { end_time: 4_000_000_000 })).toHaveLength(1);
  });
  it('leaves out unset fields of the current targeting and optimization goal', async () => {
    const current = { ...group, targeting_spec: { LOCATION: ['DE'], INTEREST: null, MINIMUM_AGE: null }, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { conversion_tag_id: '9', cpa_goal_value_in_micro_currency: null, reporting_event: null }, scrollup_goal_metadata: null } };
    const { provider, calls } = fixture(call => call.url.pathname.endsWith(`/ad_groups/${G}`) ? current : call.init.method === 'PATCH' ? successful(call, current) : undefined);
    await provider.applyWrite(op('pinterest_update_ad_group', { ad_group_id: G, targeting_spec: { GENDER: ['male'] }, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { conversion_event: 'SIGNUP' } } }), guard);
    expect(body(writes(calls)[0]!)).toEqual([{ id: G, targeting_spec: { LOCATION: ['DE'], GENDER: ['male'] }, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { conversion_tag_id: '9', conversion_event: 'SIGNUP' } } }]);
  });
  // OpenAPI 5.32.0: SET null removes MINIMUM_AGE and MAXIMUM_AGE; targeting_spec cannot be sent with operations.
  const ages = { MINIMUM_AGE: '25', MAXIMUM_AGE: '44' }, noAges = [{ field: 'MINIMUM_AGE', operation: 'SET', value: null }, { field: 'MAXIMUM_AGE', operation: 'SET', value: null }];
  it.each([
    ['age buckets replace the age limits', ages, { AGE_BUCKET: ['25-34'], GENDER: ['male'] }, { targeting_spec_operations: [{ field: 'AGE_BUCKET', operation: 'SET', values: ['25-34'] }, { field: 'GENDER', operation: 'SET', values: ['male'] }, ...noAges] }],
    ['null removes the age limits', ages, { MINIMUM_AGE: null, MAXIMUM_AGE: null }, { targeting_spec_operations: noAges }],
    ['age limits replace the age buckets', { AGE_BUCKET: ['25-34'] }, ages, { targeting_spec: { LOCATION: ['DE'], AGE_BUCKET: [], ...ages } }],
  ])('%s', async (_, targeting, change, sent) => {
    const current = { ...group, targeting_spec: { LOCATION: ['DE'], ...targeting } };
    const { provider, calls } = fixture(call => call.url.pathname.endsWith(`/ad_groups/${G}`) ? current : call.init.method === 'PATCH' ? successful(call, current) : undefined);
    const operation = op('pinterest_update_ad_group', { ad_group_id: G, targeting_spec: change });
    expect((await provider.previewWrite(operation, guard)).changes).toEqual([`PATCH ad_groups: ${JSON.stringify({ id: G, ...sent })}`]);
    await provider.applyWrite(operation, guard);
    expect(body(writes(calls)[0]!)).toEqual([{ id: G, ...sent }]);
  });
  it.each([[{ MINIMUM_AGE: null }], [{ AGE_BUCKET: ['25-34'], ...ages }]])('still refuses the contradictory ages %j', async change => {
    const { provider } = fixture(call => call.url.pathname.endsWith(`/ad_groups/${G}`) && call.init.method === 'GET' ? { ...group, targeting_spec: { LOCATION: ['DE'], ...ages } } : undefined);
    await expect(provider.previewWrite(op('pinterest_update_ad_group', { ad_group_id: G, targeting_spec: change }), guard)).rejects.toThrow(/age/);
  });
  it('uses native bookmark parameters and exposes explicit truncation on advertiser configuration reads', async () => {
    const { provider, calls } = fixture(() => ({ items: [group], bookmark: 'next+page=' }));
    const result = await provider.creatives.page({ account_id: A, page_size: 2, campaign_ids: [C, G] }, 'ad_groups');
    expect(result).toMatchObject({ truncated: true, next_cursor: 'next+page=' }); expect(calls[1]!.url.searchParams.getAll('campaign_ids')).toEqual([`${C},${G}`]); expect(calls[1]!.url.searchParams.get('entity_statuses')!.split(',')).toContain('ARCHIVED');
  });
  it('preserves native targeting option arrays and the selected advertiser query parameter', async () => {
    const { provider, calls } = fixture(() => [{ value: 'DE', name: 'Germany' }]);
    expect(await provider.creatives.targetingOptions(A, 'LOCATION')).toEqual([{ value: 'DE', name: 'Germany' }]);
    expect(calls[1]!.url.pathname).toBe('/v5/resources/targeting/LOCATION'); expect(calls[1]!.url.searchParams.get('ad_account_id')).toBe(A);
  });
  it('keeps gallery actions bound to the displayed account and real native destination', async () => {
    const { provider } = fixture(() => ({ items: [ad], bookmark: null }));
    const result = await provider.creatives.ads({ account_id: A, page_size: 50 });
    expect(result.creatives[0]).toMatchObject({ id: AD, account_id: A, landing_urls: ['https://example.com'], media: [] });
    expect(result.creatives[0]!.actions.map(action => action.arguments)).toEqual([{ account_id: A, ad_id: AD }, { account_id: A, ad_id: AD }]);
  });
  it('hydrates only referenced Pins and renders native image/copy without modifying Pins', async () => {
    const { provider, calls } = fixture(call => call.url.pathname.endsWith(`/pins/${PIN}`) ? { id: PIN, title: 'Actual Pin title', description: 'Actual Pin copy', media: { media_type: 'image', images: { original: { url: 'https://i.pinimg.com/qa.png', width: 640, height: 640 } } } } : { items: [ad], bookmark: null });
    const result = await provider.creatives.ads({ account_id: A, page_size: 50, include_pin_details: true });
    expect(result.creatives[0]).toMatchObject({ headlines: ['Actual Pin title'], descriptions: ['Actual Pin copy'], media: [{ type: 'image', url: 'https://i.pinimg.com/qa.png' }] });
    expect(calls.at(-1)!.url.searchParams.get('ad_account_id')).toBe(A); expect(writes(calls)).toEqual([]);
    expect(calls[1]!.url.searchParams.has('include_pin_details')).toBe(false);
  });
  it('keeps account ad settings available and reports missing Pin scopes accurately', async () => {
    const { provider } = fixture(call => call.url.pathname.endsWith(`/pins/${PIN}`) ? Response.json({}, { status: 403 }) : { items: [ad], bookmark: null });
    const result = await provider.creatives.ads({ account_id: A, page_size: 50, include_pin_details: true });
    expect(result.creatives).toHaveLength(1); expect(result.creatives[0]!.media).toEqual([]); expect(result.warnings[0]?.message).toContain('boards:read');
  });
  it('keeps preview, apply and budget caps for new child tools', async () => {
    const { provider, calls } = fixture(call => call.init.method === 'PATCH' ? successful(call, group) : undefined);
    const dir = await tempDir('adport-pinterest-creative-');
    const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(dir, 'pending')), new AuditLog(path.join(dir, 'audit'))), providerModules: [{ provider, tools: pinterestTools(provider) }] });
    const args = { account_id: A, ad_group_id: G, budget_micros: 110_000_000 };
    const preview = await runtime.registry.call('pinterest_set_ad_group_budget', args, runtime.ctx) as { pending_operation_id: string }; expect(writes(calls)).toEqual([]);
    await runtime.registry.call('pinterest_set_ad_group_budget', { ...args, pending_operation_id: preview.pending_operation_id }, runtime.ctx); expect(writes(calls)).toHaveLength(1);
    await expect(runtime.registry.call('pinterest_set_ad_group_budget', { ...args, budget_micros: 150_000_000 }, runtime.ctx)).rejects.toThrow('cap');
  });
});

// PATCH campaigns and ad_groups change only the supplied fields; OpenAPI 5 read 2026-12-23.
describe('Pinterest names', () => {
  it.each([
    ['pinterest_rename_campaign', { campaign_id: C, name: 'New' }, C, campaign, `~ campaign ${C} name: QA campaign → New`],
    ['pinterest_update_ad_group', { ad_group_id: G, name: 'New' }, G, group, `~ ad group ${G} name: QA group → New`],
  ])('%s shows the current name and sends only the new one', async (tool, payload, id, current, change) => {
    const { provider, calls } = fixture(call => call.init.method === 'PATCH' ? successful(call, current) : undefined);
    expect(await provider.previewWrite(op(tool, payload), guard)).toMatchObject({ changes: [change], budgetDeltas: [] });
    expect(writes(calls)).toHaveLength(0);
    expect(await provider.applyWrite(op(tool, payload), guard)).toMatchObject({ applied: true, resourceIds: [id] });
    expect(body(writes(calls)[0]!)).toEqual([{ id, name: 'New' }]);
  });
  it('refuses a receipt that still has the old name', async () => {
    const { provider } = fixture(call => call.init.method === 'PATCH' ? { items: [{ data: campaign, exceptions: [] }] } : undefined);
    await expect(provider.applyWrite(op('pinterest_rename_campaign', { campaign_id: C, name: 'New' }), guard)).rejects.toThrow();
  });
});
