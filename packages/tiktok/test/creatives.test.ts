import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TikTokClient } from '../src/client.js';
import { TikTokAdsProvider } from '../src/provider.js';
import { tiktokTools } from '../src/tools.js';

function fixture(records: Record<string, unknown> = {}) {
  const calls: Array<{ url: URL; init: RequestInit; body: Record<string, unknown> }> = [];
  const provider = new TikTokAdsProvider(new TikTokClient({ accessToken: 'test-token' }, (async (url: string | URL, init: RequestInit = {}) => {
    const parsed = new URL(String(url)), path = parsed.pathname.replace('/open_api/v1.3/', '').replace(/\/$/, '');
    calls.push({ url: parsed, init, body: typeof init.body === 'string' ? JSON.parse(init.body) : {} });
    const result = records[path] ?? (path.endsWith('/get') ? { list: [] } : {});
    return Response.json({ code: 0, message: 'OK', data: result });
  }) as typeof fetch), { appId: 'test', secret: 'test' });
  const tools = tiktokTools(provider);
  const op = (tool: string, input: Record<string, unknown>, kind: 'create' | 'update' | 'remove' = 'update') => {
    const { account_id, ...payload } = tools.find(definition => definition.name === tool)!.input.parse({ account_id: '1', ...input }) as Record<string, unknown>;
    return { tool, provider: 'tiktok', accountId: String(account_id), kind, payload };
  };
  return { provider, calls, tools, op };
}
const posts = (calls: ReturnType<typeof fixture>['calls']) => calls.filter(call => call.init.method === 'POST').map(call => [call.url.pathname.replace('/open_api/v1.3/', ''), call.body]);

// Wire contracts: official tiktok-business-api-sdk f809c396, including multipart file_api.py and OpenAPI targeting specs.
describe('TikTok child authoring and edits', () => {
  const guard = { forcePausedCreation: true };
  const group = { adgroup_id: '2', advertiser_id: '1', campaign_id: '3', adgroup_name: 'Test', operation_status: 'DISABLE', budget: 50, budget_mode: 'BUDGET_MODE_DAY', bid_price: 1 };
  const campaign = { campaign_id: '3', advertiser_id: '1', campaign_name: 'Parent', objective_type: 'TRAFFIC', campaign_automation_type: 'MANUAL' };
  const ad = { ad_id: '4', advertiser_id: '1', adgroup_id: '2', ad_name: 'Creative', ad_text: 'Actual copy', operation_status: 'DISABLE', ad_format: 'SINGLE_VIDEO' };
  it('creates ad groups with flat native targeting, paused status and policy-reported whole-currency money', async () => {
    const { provider, calls, op } = fixture({ 'campaign/get': { list: [{ campaign_id: '3', advertiser_id: '1' }] }, 'adgroup/create': { adgroup_id: '2', advertiser_id: '1' } });
    const input = op('tiktok_create_ad_group', { campaign_id: '3', adgroup_name: 'QA', promotion_type: 'WEBSITE', placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_TIKTOK'], budget: 50, budget_mode: 'BUDGET_MODE_DAY', optimization_goal: 'CLICK', billing_event: 'CPC', bid_type: 'BID_TYPE_CUSTOM', bid_price: 1, pacing: 'PACING_MODE_SMOOTH', schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time: '2026-11-03 00:00:00', targeting: { location_ids: ['6252001'], age_groups: ['AGE_25_34'] }, operation_status: 'ENABLE' }, 'create');
    const preview = await provider.previewWrite(input, guard);
    expect(preview.budgetDeltas.map(delta => delta.toMicros)).toEqual([50_000_000, 1_000_000]);
    expect(preview.coercions).toHaveLength(1);
    expect(calls.every(call => call.init.method === 'GET')).toBe(true);
    expect(await provider.applyWrite(input, guard)).toEqual({ applied: true, resourceIds: ['2'] });
    expect(calls.at(-1)!.body).toMatchObject({ advertiser_id: '1', campaign_id: '3', budget: 50, bid_price: 1, location_ids: ['6252001'], age_groups: ['AGE_25_34'], operation_status: 'DISABLE' });
    expect(calls.at(-1)!.body.targeting).toBeUndefined();
  });
  // adgroup/create, v1.3 reference read 2026-12-28: with budget_optimize_on, budget, budget_mode and pacing are ignored.
  it('needs no budget in a manual campaign that shares its budget, and says when a given one is not used', async () => {
    const { provider, calls, op } = fixture({ 'campaign/get': { list: [{ ...campaign, budget_optimize_on: true }] }, 'adgroup/create': { adgroup_id: '2' } }), base = { campaign_id: '3', adgroup_name: 'QA', promotion_type: 'WEBSITE', placement_type: 'PLACEMENT_TYPE_AUTOMATIC', optimization_goal: 'CLICK', billing_event: 'CPC', bid_type: 'BID_TYPE_NO_BID', schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time: '2026-11-03 00:00:00', targeting: { location_ids: ['6252001'] }, operation_status: 'DISABLE' };
    const create = op('tiktok_create_ad_group', base, 'create');
    expect(await provider.previewWrite(create, guard)).toMatchObject({ coercions: [], budgetDeltas: [] });
    await provider.applyWrite(create, guard);
    expect(calls.at(-1)!.body).toMatchObject({ budget_mode: 'BUDGET_MODE_INFINITE', budget: 0, pacing: 'PACING_MODE_SMOOTH' });
    const given = await provider.previewWrite(op('tiktok_create_ad_group', { ...base, budget: 50, budget_mode: 'BUDGET_MODE_DAY', pacing: 'PACING_MODE_FAST' }, 'create'), guard);
    expect(given.coercions).toEqual(['budget, budget_mode, pacing not used: this campaign shares its budget across ad groups']);
    expect(given.budgetDeltas).toEqual([]);
    const own = fixture({ 'campaign/get': { list: [campaign] } });
    await expect(own.provider.previewWrite(create, guard)).rejects.toThrow('budget, budget_mode and pacing are required');
  });
  it('creates all ad creatives paused and extracts only created ad IDs', async () => {
    const { provider, calls, op } = fixture({ 'campaign/get': { list: [campaign] }, 'adgroup/get': { list: [group] }, 'ad/create': { ad_ids: ['4', '5'], advertiser_id: '1', adgroup_id: '2' } });
    const input = op('tiktok_create_ads', { ad_group_id: '2', creatives: [{ ad_name: 'QA', ad_format: 'SINGLE_VIDEO', ad_text: 'Copy', video_id: 'video1', image_ids: ['cover1'], identity_type: 'TT_USER', identity_id: 'identity1', operation_status: 'ENABLE' }] }, 'create');
    expect((await provider.previewWrite(input, guard)).coercions).toHaveLength(1);
    // adgroup_id is a parent in this response, not a newly created resource.
    const result = await provider.applyWrite(input, guard);
    expect(result.resourceIds).toEqual(['4', '5']);
    expect(calls.at(-1)!.body).toMatchObject({ advertiser_id: '1', adgroup_id: '2', creatives: [{ operation_status: 'DISABLE', identity_id: 'identity1' }] });
  });
  it('accepts Spark source posts without forcing an ad-text override', async () => {
    const { provider, calls, op } = fixture({ 'campaign/get': { list: [campaign] }, 'adgroup/get': { list: [group] }, 'ad/create': { ad_ids: ['4'] } });
    await provider.applyWrite(op('tiktok_create_ads', { ad_group_id: '2', creatives: [{ ad_name: 'Authorized post', ad_format: 'SINGLE_VIDEO', identity_type: 'AUTH_CODE', identity_id: 'authorized-identity', tiktok_item_id: '12345' }] }, 'create'), guard);
    expect(calls.at(-1)!.body.creatives).toEqual([{ ad_name: 'Authorized post', ad_format: 'SINGLE_VIDEO', identity_type: 'AUTH_CODE', identity_id: 'authorized-identity', tiktok_item_id: '12345', operation_status: 'DISABLE' }]);
  });
  // identity/info: available_status and can_push_video, and the end of custom identities on TikTok, v1.3 reference read 2026-12-24.
  it('names a profile that TikTok will probably refuse in the preview, and asks TikTok once per profile', async () => {
    const base = { ad_name: 'QA', ad_format: 'SINGLE_VIDEO', ad_text: 'Copy', video_id: 'video1', image_ids: ['cover1'], identity_type: 'TT_USER', identity_id: 'identity1' };
    const preview = async (profile: unknown, creative: Record<string, unknown> = {}, placement: Record<string, unknown> = {}) => {
      const { provider, calls, op } = fixture({ 'campaign/get': { list: [campaign] }, 'adgroup/get': { list: [{ ...group, ...placement }] }, 'identity/info': { identity_info: profile } });
      const result = await provider.previewWrite(op('tiktok_create_ads', { ad_group_id: '2', creatives: [{ ...base, ...creative }, { ...base, ...creative, ad_name: 'Second' }] }, 'create'), guard);
      return { warnings: result.changes.filter(change => change.startsWith('!')), reads: calls.filter(call => call.url.pathname.endsWith('/identity/info/')) };
    };
    const ready = { display_name: 'QA profile', available_status: 'AVAILABLE', can_push_video: true, can_pull_video: true };
    const ok = await preview(ready);
    expect(ok.warnings).toEqual([]); expect(ok.reads).toHaveLength(1);
    expect(Object.fromEntries(ok.reads[0]!.url.searchParams)).toEqual({ advertiser_id: '1', identity_type: 'TT_USER', identity_id: 'identity1' });
    expect((await preview({ ...ready, available_status: 'IS_PRIVATE_ACCOUNT' })).warnings).toEqual([expect.stringMatching(/"QA profile" is private.*public/)]);
    expect((await preview({ ...ready, available_status: 'NEW_STATUS' })).warnings).toEqual([expect.stringContaining('NEW_STATUS')]);
    expect((await preview({ ...ready, can_push_video: false })).warnings).toEqual([expect.stringContaining('only ads from its existing posts')]);
    expect((await preview({ ...ready, can_push_video: false }, { video_id: undefined, image_ids: undefined, ad_text: undefined, tiktok_item_id: '9' })).warnings).toEqual([]);
    expect((await preview(null)).warnings).toEqual([expect.stringContaining('could not check')]);
    const custom = { identity_type: 'CUSTOMIZED_USER' }, tiktok = { placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_TIKTOK'] };
    expect(await preview(ready, custom, tiktok)).toEqual({ warnings: [expect.stringContaining('no longer accepts a custom name')], reads: [] });
    expect((await preview(ready, custom, { ...tiktok, placements: ['PLACEMENT_PANGLE'] })).warnings).toEqual([]);
    expect((await preview(ready, custom, { ...tiktok, catalog_id: '7' })).warnings).toEqual([]);
  });
  // ad/create: image_ids is the required cover of an uploaded video and music_id is required for carousels, v1.3 reference read 2026-12-23.
  it('uses the first cover TikTok suggests when a video has none, and requires music for carousels', async () => {
    const records = { 'campaign/get': { list: [campaign] }, 'adgroup/get': { list: [group] }, 'file/video/suggestcover': { list: [{ id: 'cover/1', url: 'https://p.example/1' }] }, 'ad/create': { ad_ids: ['4'] } };
    const { provider, calls, op } = fixture(records), base = { ad_name: 'QA', ad_text: 'Copy', identity_type: 'TT_USER', identity_id: 'identity1' };
    await provider.applyWrite(op('tiktok_create_ads', { ad_group_id: '2', creatives: [{ ...base, ad_format: 'SINGLE_VIDEO', video_id: 'video1' }] }, 'create'), guard);
    expect(calls.find(call => call.url.pathname.endsWith('/file/video/suggestcover/'))!.url.searchParams.get('video_id')).toBe('video1');
    expect(calls.at(-1)!.body.creatives).toEqual([{ ...base, ad_format: 'SINGLE_VIDEO', video_id: 'video1', image_ids: ['cover/1'], operation_status: 'DISABLE' }]);
    expect(() => op('tiktok_create_ads', { ad_group_id: '2', creatives: [{ ...base, ad_format: 'CAROUSEL_ADS', image_ids: ['image1'] }] }, 'create')).toThrow('tiktok_music');
    const none = fixture({ ...records, 'file/video/suggestcover': { list: [] } });
    await expect(none.provider.previewWrite(op('tiktok_create_ads', { ad_group_id: '2', creatives: [{ ...base, ad_format: 'SINGLE_VIDEO', video_id: 'video1' }] }, 'create'), guard)).rejects.toThrow('no cover');
  });
  it('patches copy with native creatives and patch_update, preserving omitted serving settings', async () => {
    const { provider, calls, op } = fixture({ 'ad/get': { list: [ad] }, 'adgroup/get': { list: [group] } });
    await provider.applyWrite(op('tiktok_update_ad', { ad_group_id: '2', ad_id: '4', ad_text: 'Edited copy' }), guard);
    expect(calls.at(-1)).toMatchObject({ init: { method: 'POST' }, body: { advertiser_id: '1', adgroup_id: '2', patch_update: true, creatives: [{ ad_id: '4', ad_text: 'Edited copy' }] } });
    expect(calls.at(-1)!.url.pathname).toBe('/open_api/v1.3/ad/update/');
    expect(calls.at(-1)!.body.operation_status).toBeUndefined();
    await expect(provider.previewWrite(op('tiktok_update_ad', { ad_group_id: '9', ad_id: '4', ad_text: 'Wrong parent' }), guard)).rejects.toThrow('selected ad group');
  });
  // Live on 2026-12-25: 40002 "only these fields are currently supported in Patch Update mode", without landing_page_url.
  it('refuses a landing page change of a manual ad before anything is sent', async () => {
    const { provider, calls, op } = fixture({ 'ad/get': { list: [ad] }, 'adgroup/get': { list: [group] } });
    await expect(provider.previewWrite(op('tiktok_update_ad', { ad_group_id: '2', ad_id: '4', ad_text: 'Edited copy', landing_page_url: 'https://example.com/new' }), guard)).rejects.toThrow('Create a new ad');
    expect(calls.every(call => call.init.method === 'GET')).toBe(true);
  });
  it('uses separate child-status endpoints and rejects every missing or foreign-account target', async () => {
    const { provider, calls, op } = fixture({ 'ad/get': { list: [ad] }, 'adgroup/get': { list: [group] } });
    await provider.applyWrite(op('tiktok_set_ad_group_status', { ad_group_ids: ['2'], operation_status: 'DISABLE' }), guard);
    expect(calls.at(-1)!.body).toEqual({ advertiser_id: '1', adgroup_ids: ['2'], operation_status: 'DISABLE', allow_partial_success: false });
    await provider.applyWrite(op('tiktok_set_ad_status', { ad_ids: ['4'], operation_status: 'ENABLE' }), guard);
    expect(calls.at(-1)!.body).toEqual({ advertiser_id: '1', ad_ids: ['4'], operation_status: 'ENABLE' });
    await expect(provider.previewWrite(op('tiktok_set_ad_status', { ad_ids: ['4', '9'], operation_status: 'ENABLE' }), guard)).rejects.toThrow('not found');
    const foreign = fixture({ 'ad/get': { list: [{ ...ad, advertiser_id: '9' }] } });
    await expect(foreign.provider.previewWrite(op('tiktok_set_ad_status', { ad_ids: ['4'], operation_status: 'ENABLE' }), guard)).rejects.toThrow('selected advertiser');
    expect(foreign.calls.some(call => call.init.method === 'POST')).toBe(false);
  });
  it('checks current budgets/bids in micros and sends only supplied targeting arrays', async () => {
    const { provider, calls, op } = fixture({ 'adgroup/get': { list: [group] } });
    expect((await provider.previewWrite(op('tiktok_set_ad_group_budget', { ad_group_id: '2', budget: 60 }), guard)).budgetDeltas).toEqual([{ target: 'ad group 2 daily budget', fromMicros: 50_000_000, toMicros: 60_000_000 }]);
    expect((await provider.previewWrite(op('tiktok_set_ad_group_bidding', { ad_group_id: '2', bid_price: 1.2 }), guard)).budgetDeltas[0]).toMatchObject({ fromMicros: 1_000_000, toMicros: 1_200_000 });
    await provider.applyWrite(op('tiktok_update_targeting', { ad_group_id: '2', targeting: { age_groups: ['AGE_35_44'], audience_ids: [] } }), guard);
    expect(posts(calls)).toEqual([['adgroup/update/', { advertiser_id: '1', adgroup_id: '2', age_groups: ['AGE_35_44'], audience_ids: [] }]]);
  });
  it('coerces missing child statuses on generic creates and rejects monetary generic updates', async () => {
    const { provider, calls } = fixture({ 'ad/create': { ad_ids: ['4'] } });
    const input = { tool: 'tiktok_api_create', provider: 'tiktok', accountId: '1', kind: 'create' as const, payload: { path: 'ad/create', body: { adgroup_id: '2', creatives: [{ ad_name: 'Default status' }] } } };
    expect((await provider.previewWrite(input, guard)).coercions).toContain('creatives[0].operation_status set to DISABLE by policy (paused_creation)');
    await provider.applyWrite(input, guard);
    expect(calls.at(-1)!.body.creatives).toEqual([{ ad_name: 'Default status', operation_status: 'DISABLE' }]);
    await expect(provider.previewWrite({ tool: 'tiktok_api_update', provider: 'tiktok', accountId: '1', kind: 'update', payload: { path: 'adgroup/update', body: { adgroup_id: '2', bid_price: 999 } } }, guard)).rejects.toThrow('typed budget tool');
  });
  it('keeps long IDs exact that TikTok sends as numbers', async () => {
    const provider = new TikTokAdsProvider(new TikTokClient({ accessToken: 'test-token' }, (async () => new Response('{"code":0,"data":{"list":[{"ad_id":"4","advertiser_id":"1","adgroup_id":"2","ad_name":"Form","page_id":7300000000000000123}]}}')) as unknown as typeof fetch), { appId: 'test', secret: 'test' });
    const tool = tiktokTools(provider).find(tool => tool.name === 'tiktok_ads')!;
    expect(await tool.handler(tool.input.parse({ account_id: '1' }) as never, {} as never)).toMatchObject({ ads: [{ page_id: '7300000000000000123' }] });
  });
  // file/video/ad/search: page_size 1 to 100. file/video/ad/info: up to 60 IDs. v1.3 reference read 2026-12-28.
  it('asks only for as many videos as TikTok returns at once', () => {
    const { tools } = fixture(), accepts = (name: string, input: Record<string, unknown>) => tools.find(tool => tool.name === name)!.input.safeParse({ account_id: '1', ...input }).success, ids = (length: number) => Array.from({ length }, (_, index) => `video${index}`);
    expect([accepts('tiktok_videos', { page_size: 100 }), accepts('tiktok_videos', { page_size: 101 })]).toEqual([true, false]);
    expect([accepts('tiktok_video_info', { video_ids: ids(60) }), accepts('tiktok_video_info', { video_ids: ids(61) })]).toEqual([true, false]);
  });
  it('returns configuration and safe creative actions with correct pagination; POST search is read-only', async () => {
    const { calls, tools } = fixture({ 'ad/get': { list: [ad], page_info: { total_page: 2 } } });
    const tool = tools.find(tool => tool.name === 'tiktok_ads')!;
    const result = await tool.handler(tool.input.parse({ account_id: '1' }) as never, {} as never);
    expect(tool.output!.parse(result)).toMatchObject({ ads: [ad], truncated: true, creatives: [{ descriptions: ['Actual copy'], actions: expect.arrayContaining([expect.objectContaining({ tool: 'tiktok_update_ad', arguments: { account_id: '1', ad_group_id: '2', ad_id: '4' } })]) }] });
    await tool.handler(tool.input.parse({ account_id: '1', campaign_ids: ['3'], ad_group_ids: ['2'] }) as never, {} as never);
    expect(JSON.parse(calls.at(-1)!.url.searchParams.get('filtering')!)).toEqual({ campaign_ids: ['3'], adgroup_ids: ['2'] });
    const search = tools.find(tool => tool.name === 'tiktok_search_targeting')!;
    await search.handler(search.input.parse({ account_id: '1', keywords: ['Germany'], placements: ['PLACEMENT_TIKTOK'], objective_type: 'TRAFFIC', promotion_type: 'WEBSITE' }) as never, {} as never);
    expect(search.annotations.readOnly).toBe(true);
    expect(calls.at(-1)!.body).toMatchObject({ advertiser_id: '1', keywords: ['Germany'], search_type: 'FUZZY_SEARCH' });
    expect(calls.at(-1)!.url.pathname).toBe('/open_api/v1.3/tool/targeting/search/');
  });
  it('uploads the checksum-approved bytes as multipart with MD5, and rejects bytes changed after preview', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'adport-tiktok-media-'));
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64');
    const path = join(dir, 'qa.png'); await writeFile(path, bytes);
    try {
      const { provider, calls, op } = fixture({ 'file/image/ad/upload': { image_id: 'image-1' } });
      const input = op('tiktok_upload_image', { file_path: path, expected_sha256: createHash('sha256').update(bytes).digest('hex') }, 'create');
      await provider.previewWrite(input, guard); expect(calls).toHaveLength(0);
      await writeFile(path, Buffer.concat([bytes, Buffer.from('changed')]));
      await expect(provider.applyWrite(input, guard)).rejects.toThrow('SHA-256 mismatch'); expect(calls).toHaveLength(0);
      await writeFile(path, bytes); expect((await provider.applyWrite(input, guard)).resourceIds).toEqual(['image-1']);
      const call = calls[0]!, form = call.init.body as FormData;
      expect(call.url.pathname).toBe('/open_api/v1.3/file/image/ad/upload/');
      expect(call.init.headers).toEqual({ 'Access-Token': 'test-token' });
      expect(form.get('upload_type')).toBe('UPLOAD_BY_FILE');
      expect(form.get('image_signature')).toBe(createHash('md5').update(bytes).digest('hex'));
      expect(Buffer.from(await (form.get('image_file') as Blob).arrayBuffer())).toEqual(bytes);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

// adgroup/update schedule rules from TikTok's v1.3 reference, read 2026-12-23: UTC+0 times;
// schedule_start_time is required with schedule_type and fixed once it has passed.
describe('TikTok ad group dates', () => {
  const guard = { forcePausedCreation: true };
  const row = { adgroup_id: '2', advertiser_id: '1', campaign_id: '3', adgroup_name: 'Holiday', operation_status: 'ENABLE', budget_mode: 'BUDGET_MODE_DAY', schedule_type: 'SCHEDULE_START_END', schedule_start_time: '2020-01-01 00:00:00', schedule_end_time: '2020-01-31 00:00:00' };
  const setup = (fields: Record<string, unknown> = {}) => fixture({ 'adgroup/get': { list: [{ ...row, ...fields }] } });
  it('sends only the new end for a started group and warns about restarted spend', async () => {
    const { provider, calls, op } = setup(), input = op('tiktok_set_ad_group_schedule', { ad_group_id: '2', end_time: '2099-01-31 23:00:00' });
    const preview = await provider.previewWrite(input, guard);
    expect(preview.changes[0]).toBe('~ ad group 2 end_time 2020-01-31 00:00:00 → 2099-01-31 23:00:00');
    expect(preview.changes[1]).toMatch(/^! The ad group has ended/);
    await provider.applyWrite(input, guard);
    expect(posts(calls)).toEqual([['adgroup/update/', { advertiser_id: '1', adgroup_id: '2', schedule_end_time: '2099-01-31 23:00:00' }]]);
  });
  it('switches the schedule type when an end date is added or removed', async () => {
    const open = setup({ schedule_type: 'SCHEDULE_FROM_NOW', schedule_end_time: '2030-01-01 00:00:00' });
    const added = open.op('tiktok_set_ad_group_schedule', { ad_group_id: '2', end_time: '2099-01-31 23:00:00' });
    expect((await open.provider.previewWrite(added, guard)).changes).toEqual(['~ ad group 2 end_time no end date → 2099-01-31 23:00:00']);
    await open.provider.applyWrite(added, guard);
    expect(posts(open.calls)).toEqual([['adgroup/update/', { advertiser_id: '1', adgroup_id: '2', schedule_type: 'SCHEDULE_START_END', schedule_start_time: '2020-01-01 00:00:00', schedule_end_time: '2099-01-31 23:00:00' }]]);
    const bounded = setup();
    await bounded.provider.applyWrite(bounded.op('tiktok_set_ad_group_schedule', { ad_group_id: '2', end_time: null }), guard);
    expect(posts(bounded.calls)).toEqual([['adgroup/update/', { advertiser_id: '1', adgroup_id: '2', schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time: '2020-01-01 00:00:00' }]]);
  });
  it('keeps an end date for total budgets and rejects invalid times', async () => {
    const { provider, op, calls } = setup({ budget_mode: 'BUDGET_MODE_TOTAL' });
    await expect(provider.previewWrite(op('tiktok_set_ad_group_schedule', { ad_group_id: '2', end_time: null }), guard)).rejects.toThrow('total budget needs an end date');
    await expect(provider.previewWrite(op('tiktok_set_ad_group_schedule', { ad_group_id: '2', end_time: '2019-01-01 00:00:00' }), guard)).rejects.toThrow('must end after it starts');
    expect(() => op('tiktok_set_ad_group_schedule', { ad_group_id: '2', end_time: '2099-13-01 00:00:00' })).toThrow('UTC time');
    expect(() => op('tiktok_set_ad_group_schedule', { ad_group_id: '2' })).toThrow('Provide start_time or end_time');
    expect(calls.every(call => call.init.method === 'GET')).toBe(true);
  });
});

// /{campaign,adgroup,ad}/status/update/ with operation_status DELETE, v1.3 reference read 2026-12-23.
// Deletion is permanent; deleted rows read back with a secondary_status ending in _DELETE.
describe('TikTok deletion', () => {
  const guard = { forcePausedCreation: true };
  const rows = {
    'campaign/get': { list: [{ campaign_id: '3', advertiser_id: '1', campaign_name: 'Old', operation_status: 'DISABLE', campaign_automation_type: 'MANUAL' }] },
    'adgroup/get': { list: [{ adgroup_id: '2', advertiser_id: '1', adgroup_name: 'Old group', operation_status: 'ENABLE' }] },
    'ad/get': { list: [{ ad_id: '4', advertiser_id: '1', ad_name: 'Old ad', operation_status: 'DISABLE' }] },
  };
  it.each([
    ['campaign', '3', 'campaign', 'campaign_ids', '- campaign 3 "Old" (DISABLE)'],
    ['ad_group', '2', 'adgroup', 'adgroup_ids', '- ad group 2 "Old group" (ENABLE)'],
    ['ad', '4', 'ad', 'ad_ids', '- ad 4 "Old ad" (DISABLE)'],
  ])('previews and deletes one %s', async (entity, id, path, key, change) => {
    const { provider, calls, op } = fixture(rows), input = op('tiktok_delete_entity', { entity, resource_id: id }, 'remove');
    const preview = await provider.previewWrite(input, guard);
    expect(preview.summary).toMatch(/^Permanently delete TikTok/);
    expect(preview.changes[0]).toBe(change);
    expect(preview.changes.some(line => /deleted too/.test(line))).toBe(entity !== 'ad');
    expect(calls.every(call => call.init.method === 'GET')).toBe(true);
    expect(await provider.applyWrite(input, guard)).toEqual({ applied: true, resourceIds: [id] });
    expect(calls.at(-1)!.url.pathname).toBe(`/open_api/v1.3/${path}/status/update/`);
    expect(calls.at(-1)!.body).toEqual({ advertiser_id: '1', [key]: [id], operation_status: 'DELETE' });
  });
  it('refuses missing, foreign and already deleted campaigns before writing', async () => {
    const campaign = rows['campaign/get'].list[0]!;
    for (const [list, message] of [
      [[], 'was not found'], [[{ ...campaign, advertiser_id: '9' }], 'was not found'],
      [[{ ...campaign, secondary_status: 'CAMPAIGN_STATUS_DELETE' }], 'was not found'],
    ] as const) {
      const { provider, calls, op } = fixture({ 'campaign/get': { list } });
      await expect(provider.applyWrite(op('tiktok_delete_entity', { entity: 'campaign', resource_id: '3' }, 'remove'), guard)).rejects.toThrow(message);
      expect(calls.every(call => call.init.method === 'GET')).toBe(true);
    }
  });
  it('does not let the general update tool delete', async () => {
    const { provider, calls } = fixture(rows);
    await expect(provider.previewWrite({ tool: 'tiktok_api_update', provider: 'tiktok', accountId: '1', kind: 'update', payload: { path: 'campaign/status/update', body: { campaign_ids: ['3'], operation_status: 'DELETE' } } }, guard)).rejects.toThrow('use tiktok_delete_entity');
    expect(calls).toHaveLength(0);
  });
});

// /campaign/update/, /adgroup/update/ and their /smart_plus/ counterparts; v1.3 reference read 2026-12-23.
describe('TikTok names', () => {
  const guard = { forcePausedCreation: true };
  const campaign = { campaign_id: '3', advertiser_id: '1', campaign_name: 'Old', operation_status: 'DISABLE' };
  const group = { adgroup_id: '2', advertiser_id: '1', adgroup_name: 'Old group', operation_status: 'ENABLE', dayparting: '1'.repeat(336), languages: ['de'], age_groups: ['AGE_25_34'], modify_time: '1' };
  it.each([['MANUAL', 'campaign/update/'], ['UPGRADED_SMART_PLUS', 'smart_plus/campaign/update/']])('renames a %s campaign through %s', async (campaign_automation_type, path) => {
    const { provider, calls, op } = fixture({ 'campaign/get': { list: [{ ...campaign, campaign_automation_type }] } }), input = op('tiktok_rename_campaign', { campaign_id: '3', name: 'New' });
    expect((await provider.previewWrite(input, guard)).changes).toEqual(['~ campaign 3 name: Old → New']);
    expect(posts(calls)).toEqual([]);
    expect(await provider.applyWrite(input, guard)).toEqual({ applied: true, resourceIds: ['3'] });
    expect(posts(calls)).toEqual([[path, { advertiser_id: '1', campaign_id: '3', campaign_name: 'New' }]]);
  });
  it('uses the Smart+ endpoint for Upgraded Smart+ ad groups and refuses foreign ones', async () => {
    const smart = fixture({ 'adgroup/get': { list: [{ ...group, campaign_automation_type: 'UPGRADED_SMART_PLUS' }] } }), input = smart.op('tiktok_rename_ad_group', { ad_group_id: '2', name: 'New' });
    await smart.provider.applyWrite(input, guard);
    expect(posts(smart.calls)).toEqual([['smart_plus/adgroup/update/', { advertiser_id: '1', adgroup_id: '2', adgroup_name: 'New' }]]);
    const foreign = fixture({ 'adgroup/get': { list: [{ ...group, advertiser_id: '9' }] } });
    await expect(foreign.provider.applyWrite(input, guard)).rejects.toThrow();
    expect(posts(foreign.calls)).toEqual([]);
  });
});

// The v1.3 reference of /adgroup/update/, read 2026-12-28, calls it a full replacement. Left out, dayparting means all hours, languages
// means all languages, age_groups means all ages, automated_keywords_enabled and deep_funnel_optimization_status are off, and app
// retargeting has no audience.
describe('TikTok ad group settings that an update would reset', () => {
  const guard = { forcePausedCreation: true }, hours = '0'.repeat(16) + '1'.repeat(32);
  const kept = { dayparting: hours.repeat(7), languages: ['de'], age_groups: ['AGE_25_34'] };
  const group = { adgroup_id: '2', advertiser_id: '1', adgroup_name: 'Old', operation_status: 'ENABLE', budget: 50, budget_mode: 'BUDGET_MODE_DAY', bid_price: 1, audience_ids: ['8'], audience_type: null,
    automated_keywords_enabled: false, deep_funnel_optimization_status: 'OFF', schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time: '2020-01-01 00:00:00', schedule_end_time: '2030-01-01 00:00:00', modify_time: '1', ...kept };
  const setup = (fields: Record<string, unknown> = {}) => fixture({ 'adgroup/get': { list: [{ ...group, ...fields }] } });
  it.each([
    ['tiktok_set_ad_group_budget', { budget: 60 }, { budget: 60 }],
    ['tiktok_set_ad_group_bidding', { bid_price: 1.2 }, { bid_price: 1.2 }],
    ['tiktok_update_targeting', { targeting: { age_groups: ['AGE_35_44'] } }, { age_groups: ['AGE_35_44'] }],
    ['tiktok_set_ad_group_schedule', { end_time: '2099-01-31 23:00:00' }, { schedule_type: 'SCHEDULE_START_END', schedule_start_time: '2020-01-01 00:00:00', schedule_end_time: '2099-01-31 23:00:00' }],
    ['tiktok_rename_ad_group', { name: 'New' }, { adgroup_name: 'New' }],
  ])('%s sends hours, languages and ages again and says so in the preview', async (tool, input, change) => {
    const { provider, calls, op } = setup(), write = op(tool, { ad_group_id: '2', ...input });
    expect((await provider.previewWrite(write, guard)).changes.at(-1)).toMatch(/^! .*sent again: delivery hours, languages/);
    expect(posts(calls)).toEqual([]);
    expect(await provider.applyWrite(write, guard)).toEqual({ applied: true, resourceIds: ['2'] });
    expect(posts(calls)).toEqual([['adgroup/update/', { advertiser_id: '1', adgroup_id: '2', ...kept, ...change }]]);
  });
  it('lets the user change them, and leaves out what is not in use', async () => {
    const { provider, calls, op } = setup();
    await provider.applyWrite(op('tiktok_update_targeting', { ad_group_id: '2', targeting: { languages: [] } }), guard);
    const plain = setup({ dayparting: '1'.repeat(336), languages: [], age_groups: null }), budget = plain.op('tiktok_set_ad_group_budget', { ad_group_id: '2', budget: 60 });
    expect((await plain.provider.previewWrite(budget, guard)).changes).toHaveLength(1);
    await plain.provider.applyWrite(budget, guard);
    expect([...posts(calls), ...posts(plain.calls)].map(([, body]) => body)).toEqual([
      { advertiser_id: '1', adgroup_id: '2', ...kept, languages: [] }, { advertiser_id: '1', adgroup_id: '2', budget: 60 },
    ]);
  });
  it('sends app retargeting, automated keywords and deep funnel optimization again', async () => {
    const used = { audience_type: 'NEW_CUSTOM_AUDIENCE', audience_ids: ['8'], automated_keywords_enabled: true, deep_funnel_optimization_status: 'ON', deep_funnel_event_source: 'PIXEL', deep_funnel_event_source_id: '9', deep_funnel_optimization_event: 'SHOPPING' };
    const { provider, calls, op } = setup({ ...used, excluded_audience_ids: [] });
    await provider.applyWrite(op('tiktok_set_ad_group_budget', { ad_group_id: '2', budget: 60 }), guard);
    expect(posts(calls)).toEqual([['adgroup/update/', { advertiser_id: '1', adgroup_id: '2', budget: 60, ...kept, ...used }]]);
  });
  it('expects a new end time when the start of an ad group without an end date moves', async () => {
    let reads = 0;
    const before = { ...group, schedule_start_time: '2099-01-01 00:00:00', schedule_end_time: '2109-01-01 00:00:00' };
    const after = { ...group, schedule_start_time: '2099-01-02 00:00:00', schedule_end_time: '2109-01-02 00:00:00' };
    const { provider, op } = fixture({ 'adgroup/get': { get list() { return [reads++ ? after : before]; } } });
    expect(await provider.applyWrite(op('tiktok_set_ad_group_schedule', { ad_group_id: '2', start_time: after.schedule_start_time }), guard)).toEqual({ applied: true, resourceIds: ['2'] });
  });
  it('reports other settings that changed, and an ad group that cannot be read again', async () => {
    let reads = 0;
    const { provider, op } = fixture({ 'adgroup/get': { get list() { return [[group], [{ ...group, budget: 60, modify_time: '2', age_groups: null }], [group], []][reads++]; } } });
    const write = op('tiktok_set_ad_group_budget', { ad_group_id: '2', budget: 60 });
    expect(await provider.applyWrite(write, guard)).toEqual({ applied: true, resourceIds: ['2'], warnings: [expect.stringContaining('after the change: age_groups.')] });
    expect(await provider.applyWrite(write, guard)).toEqual({ applied: true, resourceIds: ['2'], warnings: [expect.stringContaining('could not be read again')] });
  });
});
