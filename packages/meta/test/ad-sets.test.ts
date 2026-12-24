import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WriteOperation, WritePreview } from '@adport/core';
import { MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';
import { metaTools } from '../src/tools.js';

// Fields and combinations: Meta's ad set, promoted object and campaign (ODAX) references and Business SDK v27.0.2,
// plus validate_only requests against a live ad account, all on 2026-12-23.
const account = '1234', guard = { forcePausedCreation: true };
const pixel = { id: '900', name: 'Shop', last_fired_time: '2026-12-16T08:00:00+0000' };
const purchase = { pixel_id: pixel.id, custom_event_type: 'PURCHASE' };

function setup(options: { objective?: string; pixels?: unknown[]; conversion?: Record<string, unknown>; currency?: string; selectedPages?: string[] } = {}) {
  const calls: Array<{ method: string; path: string; body: URLSearchParams }> = [];
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const path = new URL(String(raw)).pathname.replace('/v26.0/', '');
    calls.push({ method: init.method!, path, body: new URLSearchParams(String(init.body ?? '')) });
    if (init.method === 'POST') return Response.json(String(init.body).includes('validate_only') ? { success: true } : { id: '777' });
    if (path === '456') return Response.json({ id: '456', account_id: account, name: 'Winter sale', status: 'PAUSED', objective: options.objective ?? 'OUTCOME_SALES' });
    if (path === `act_${account}/adspixels`) return Response.json({ data: options.pixels ?? [pixel] });
    if (path === `act_${account}`) return Response.json({ timezone_name: 'Europe/Berlin', currency: options.currency });
    if (path === '701') return Response.json({ id: '701', account_id: account, name: 'Trial booked', ...options.conversion });
    // Shapes read live on 2026-12-23.
    if (path.endsWith('/targetingvalidation')) return Response.json({ data: (JSON.parse(new URL(String(raw)).searchParams.get('targeting_list')!) as Array<{ type: string; id: string }>).map(({ type, id }) => id === '111' ? { id, type, valid: false } : { id, type, valid: true, name: id === '6002714895372' ? 'Frequent Travelers' : 'Yoga' }) });
    if (path === 'search') return Response.json(raw.toString().includes('adlocale') ? { data: [{ name: 'English (US)', key: 6 }] } : { data: { cities: { 2418956: { key: '2418956', name: 'Austin', region: 'Texas', country_name: 'United States' } }, regions: {} } });
    if (path === '801') return Response.json({ id: '801', name: 'Past buyers' });
    if (path === 'me/accounts') return Response.json({ data: [{ id: '50', name: 'Shop page' }] });
    throw new Error(`Unexpected call ${init.method} ${path}`);
  }) as typeof fetch), options.selectedPages && new Set(options.selectedPages));
  return { provider, calls, posted: () => Object.fromEntries(calls.at(-1)!.body) as Record<string, string> };
}
const create = (payload: Record<string, unknown> = {}): WriteOperation => ({ tool: 'meta_create_ad_set', provider: 'meta', accountId: account, kind: 'create',
  payload: { campaign_id: '456', name: 'Buyers', countries: ['US'], daily_budget_cents: 2000, ...payload } });
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));
const input = metaTools(setup().provider).find(tool => tool.name === 'meta_create_ad_set')!.input;
const parse = (payload: Record<string, unknown>) => input.safeParse({ account_id: account, campaign_id: '456', name: 'Buyers', countries: ['US'], ...payload });

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('ad sets that optimize for conversions', () => {
  it('optimizes for purchases of a pixel in the account and says what the pixel received', async () => {
    const { provider, calls, posted } = setup();
    const preview = await provider.previewWrite(create({ promoted_object: purchase, status: 'ACTIVE' }), guard);
    expect(posted()).toEqual({ name: 'Buyers', campaign_id: '456', optimization_goal: 'OFFSITE_CONVERSIONS', billing_event: 'IMPRESSIONS', targeting: '{"geo_locations":{"countries":["US"]}}', status: 'PAUSED',
      promoted_object: JSON.stringify(purchase), bid_strategy: 'LOWEST_COST_WITHOUT_CAP', daily_budget: '2000', execution_options: '["validate_only"]' });
    expect(preview).toMatchObject({ serverValidated: true, coercions: ['status coerced to PAUSED by policy (paused_creation)'] });
    expect(preview.review).toEqual({ provider: 'meta', accountId: account, kind: 'create', title: 'Create ad set', subject: 'Buyers', notices: [], fields: [
      { label: 'Campaign', after: 'Winter sale' }, { label: 'Daily budget', after: 20_000_000, format: 'money' }, { label: 'Optimizes for', after: 'Purchase, pixel "Shop"' }, { label: 'Last pixel data', after: '16 Dec 2026' },
      { label: 'Locations', after: 'United States' }, { label: 'Age', after: '18 and older' }, { label: 'Gender', after: 'All' }, { label: 'Placements', after: 'Chosen by Meta' }, { label: 'Advantage+ audience', after: 'Meta decides' },
      { label: 'Bidding', after: 'Highest volume, no cap' }, { label: 'Status', after: 'Paused' }] });
    expect(calls.map(call => `${call.method} ${call.path}`)).toEqual(['GET 456', `GET act_${account}/adspixels`, `GET act_${account}`, `POST act_${account}/adsets`]);
    await expect(provider.applyWrite(create({ promoted_object: purchase }), guard)).resolves.toMatchObject({ resourceIds: ['777'] });
    expect(posted()).not.toHaveProperty('execution_options');
  });

  it('shows caps in the currency of the account, also without a budget of its own', async () => {
    const { provider } = setup({ currency: 'JPY' });
    const { review, budgetDeltas } = await provider.previewWrite(create({ daily_budget_cents: undefined, promoted_object: purchase, bid_strategy: 'LOWEST_COST_WITH_BID_CAP', bid_amount: 800 }), guard);
    expect(budgetDeltas).toEqual([]);
    expect(review!.fields).toContainEqual({ label: 'Bid', after: 800_000_000, format: 'money', currency: 'JPY' });
  });

  it('warns when the pixel never received data', async () => {
    const { provider } = setup({ pixels: [{ id: '900', name: 'Shop' }] });
    expect((await provider.previewWrite(create({ promoted_object: purchase }), guard)).notes).toEqual([expect.stringContaining('has not received any data yet')]);
  });

  it('refuses a pixel of another account and names the available ones', async () => {
    const { provider, calls } = setup();
    await expect(provider.previewWrite(create({ promoted_object: { ...purchase, pixel_id: '901' } }), guard)).rejects.toThrow('Pixel 901 is not available to this ad account. Available: Shop (900).');
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  // Live: Meta's validate_only accepts a purchase goal in a traffic campaign, although its reference rules it out.
  it.each(['OUTCOME_TRAFFIC', 'OUTCOME_AWARENESS'])('refuses a conversion goal in an %s campaign, which the dry run of Meta lets through', async objective => {
    const { provider, calls } = setup({ objective });
    await expect(provider.previewWrite(create({ promoted_object: purchase }), guard)).rejects.toThrow('OUTCOME_SALES or OUTCOME_LEADS');
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('uses an own event, a custom conversion or an instant form', async () => {
    const own = setup({ objective: 'OUTCOME_LEADS' });
    const named = await own.provider.previewWrite(create({ promoted_object: { pixel_id: '900', custom_event_type: 'OTHER', custom_event_str: 'demo_booked' } }), guard);
    expect(shown(named)).toMatchObject({ 'Optimizes for': 'demo_booked, pixel "Shop"' });
    const custom = setup();
    expect(shown(await custom.provider.previewWrite(create({ promoted_object: { custom_conversion_id: '701' } }), guard))).toMatchObject({ 'Optimizes for': 'Custom conversion "Trial booked"' });
    expect(custom.posted()).toMatchObject({ optimization_goal: 'OFFSITE_CONVERSIONS', promoted_object: '{"custom_conversion_id":"701"}' });
    const form = setup({ objective: 'OUTCOME_LEADS' });
    await form.provider.previewWrite(create({ promoted_object: { page_id: '50' }, destination_type: 'ON_AD' }), guard);
    expect(form.posted()).toMatchObject({ optimization_goal: 'LEAD_GENERATION', destination_type: 'ON_AD', promoted_object: '{"page_id":"50"}' });
    // Meta lists Page 50, but this project did not select it.
    const other = setup({ objective: 'OUTCOME_LEADS', selectedPages: ['51'] });
    await expect(other.provider.previewWrite(create({ promoted_object: { page_id: '50' }, destination_type: 'ON_AD' }), guard)).rejects.toThrow('Facebook Page 50 is not selected for this project.');
    expect(other.calls.every(call => call.method === 'GET')).toBe(true);
    await expect(setup({ conversion: { is_archived: true } }).provider.previewWrite(create({ promoted_object: { custom_conversion_id: '701' } }), guard)).rejects.toThrow('archived');
    await expect(setup({ conversion: { account_id: '9' } }).provider.previewWrite(create({ promoted_object: { custom_conversion_id: '701' } }), guard)).rejects.toThrow('does not belong');
  });

  it('points out a sales campaign that would only optimize for clicks', async () => {
    const { provider } = setup();
    expect((await provider.previewWrite(create(), guard)).notes).toEqual([expect.stringContaining('Optimizes for link clicks, not for purchases.')]);
    expect((await provider.previewWrite(create({ optimization_goal: 'LINK_CLICKS' }), guard)).notes).toBeUndefined();
    await expect(provider.previewWrite(create({ optimization_goal: 'OFFSITE_CONVERSIONS' }), guard)).rejects.toThrow('needs a promoted_object');
  });

  it.each([
    [{ pixel_id: '900' }, 'custom_event_type'],
    [{ pixel_id: '900', custom_event_type: 'OTHER' }, 'custom_event_str'],
    [{ ...purchase, custom_event_str: 'x' }, 'custom_event_str'],
    [{ ...purchase, custom_conversion_id: '701' }, 'Choose one'],
    [{ custom_event_type: 'PURCHASE', page_id: '50' }, 'needs pixel_id'],
    [{ application_id: '1' }, 'object_store_url'],
    [{}, 'Pass pixel_id'],
    [{ ...purchase, access_token: 'x' }, 'access_token'],
  ])('explains an incomplete goal: %j', (promoted_object, message) => {
    const result = parse({ promoted_object });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error!.issues)).toContain(message);
  });
});

describe('audience, budget and dates of a new ad set', () => {
  const audience = { geo_locations: { cities: [{ key: '2418956', radius: 20, distance_unit: 'mile' }] }, age_min: 25, age_max: 45, genders: [2],
    flexible_spec: [{ interests: [{ id: '6003306084421', name: 'Yoga' }], behaviors: [{ id: '6002714895372', name: 'Frequent Travelers' }] }] };

  // Live: without the flag Meta refuses ages and genders, and accepts interests while it may deliver beyond them.
  it('keeps Meta to the chosen audience unless told otherwise', async () => {
    const { provider, posted } = setup();
    const strict = await provider.previewWrite(create({ countries: undefined, targeting: audience, promoted_object: purchase }), guard);
    expect(JSON.parse(posted().targeting!)).toEqual({ ...audience, targeting_automation: { advantage_audience: 0 } });
    expect(strict.notes).toBeUndefined();
    expect(shown(strict)).toMatchObject({ Locations: 'Austin, Texas, United States (20 mile radius)', Age: '25 to 45', Gender: 'Women', 'Interests and behaviors': 'Yoga or Frequent Travelers', 'Advantage+ audience': 'Off' });
    const wide = await provider.previewWrite(create({ countries: undefined, targeting: { ...audience, age_max: 65 }, advantage_audience: true, promoted_object: purchase }), guard);
    expect(JSON.parse(posted().targeting!)).toMatchObject({ targeting_automation: { advantage_audience: 1 } });
    expect(wide.notes![0]).toContain('may deliver beyond');
    await expect(provider.previewWrite(create({ targeting: { targeting_automation: { advantage_audience: 1 } }, advantage_audience: false }), guard)).rejects.toThrow('differ');
  });

  it('adds countries and systems to a targeting object without a place, and leaves a broad audience to Meta', async () => {
    const { provider, posted } = setup();
    await provider.previewWrite(create({ targeting: { locales: [6], publisher_platforms: ['instagram'] }, user_os: ['iOS'], promoted_object: purchase }), guard);
    expect(JSON.parse(posted().targeting!)).toEqual({ locales: [6], publisher_platforms: ['instagram'], geo_locations: { countries: ['US'] }, user_os: ['iOS'] });
  });

  it('shows every setting of an audience with the names Meta uses, not the ones it was given', async () => {
    const { provider } = setup();
    const preview = await provider.previewWrite(create({ countries: undefined, promoted_object: purchase, bid_strategy: 'COST_CAP', bid_amount: 1500, dsa_beneficiary: 'Shop Ltd', dsa_payor: 'Agency Ltd', targeting: {
      geo_locations: { countries: ['DE', 'AT'], zips: [{ key: 'US:94304' }], location_types: ['travel_in'], custom_locations: [{ latitude: 52.5, longitude: 13.4, radius: 5, distance_unit: 'kilometer' }], country_groups: ['europe'] },
      excluded_geo_locations: { regions: [{ key: '3847', name: 'California' }] }, locales: [6], custom_audiences: [{ id: '801', name: 'Something else' }], excluded_custom_audiences: [{ id: '802' }],
      flexible_spec: [{ interests: [{ id: '1', name: 'Not yoga' }] }, { interests: [{ id: '111', name: 'Gone' }] }], publisher_platforms: ['facebook', 'instagram'], facebook_positions: ['feed', 'facebook_reels'], audience_network_positions: ['classic'],
      device_platforms: ['mobile'], app_install_state: 'not_installed', brand_safety_content_filter_levels: ['FACEBOOK_STRICT'], targeting_optimization_types: { detailed: 1 } } }), guard);
    expect(shown(preview)).toEqual({
      Campaign: 'Winter sale', 'Daily budget': 20_000_000, 'Optimizes for': 'Purchase, pixel "Shop"', 'Last pixel data': '16 Dec 2026', Locations: 'Germany, Austria, ID US:94304, 52.5, 13.4 (5 kilometer radius), Country groups: europe', 'Excluded locations': 'California (3847)',
      Age: '18 and older', Gender: 'All', Languages: 'English (US)', 'Interests and behaviors': 'Yoga; and also Gone (111)', 'Custom audiences': 'Past buyers', 'Excluded audiences': 'ID 802', Placements: 'Facebook (feed, facebook reels), Instagram', Devices: 'Mobile',
      'Advantage+ audience': 'Off', 'Audience network positions': 'classic', 'App install state': 'Not installed', 'Brand safety content filter levels': 'FACEBOOK_STRICT', 'Targeting optimization types': '{"detailed":1}', 'Location types': 'travel_in',
      Bidding: 'Cost per result goal', 'Cost per result': 15_000_000, Advertiser: 'Shop Ltd', Payer: 'Agency Ltd', Status: 'Paused' });
    expect(preview.notes).toContain('Meta no longer offers 111 for targeting. Look for a replacement with meta_search_targeting.');
  });

  it('sends a lifetime budget with dates and shows them in the time zone of the account', async () => {
    const { provider, posted } = setup();
    const preview = await provider.previewWrite(create({ daily_budget_cents: undefined, lifetime_budget_cents: 50_000, start_time: '2027-01-05T08:00:00Z', end_time: '2027-01-31T23:00:00+01:00', promoted_object: purchase,
      attribution_spec: [{ event_type: 'CLICK_THROUGH', window_days: 7 }, { event_type: 'VIEW_THROUGH', window_days: 1 }] }), guard);
    expect(posted()).toMatchObject({ lifetime_budget: '50000', start_time: '2027-01-05T08:00:00Z', end_time: '2027-01-31T23:00:00+01:00', bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      attribution_spec: '[{"event_type":"CLICK_THROUGH","window_days":7},{"event_type":"VIEW_THROUGH","window_days":1}]' });
    expect(posted()).not.toHaveProperty('daily_budget');
    expect(shown(preview)).toMatchObject({ 'Lifetime budget': 500_000_000, Start: '5 Jan 2027, 09:00 (Europe/Berlin)', End: '31 Jan 2027, 23:00 (Europe/Berlin)', Attribution: '7 days after a click, 1 day after a view' });
    expect(preview.budgetDeltas).toEqual([{ target: 'new ad set "Buyers" lifetime budget', toMicros: 500_000_000 }]);
  });

  it.each([
    [{ end_time: '2026-12-20T00:00:00Z' }, 'in the past'],
    [{ start_time: '2027-01-05T00:00:00Z', end_time: '2027-01-04T00:00:00Z' }, 'after start_time'],
    [{ start_time: '2027-01-05T00:00:00Z', end_time: '2027-01-05T12:00:00Z' }, 'at least 24 hours'],
  ])('refuses impossible dates before asking Meta: %j', async (payload, message) => {
    const { provider, calls } = setup();
    await expect(provider.previewWrite(create(payload), guard)).rejects.toThrow(message);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [{ countries: undefined }, 'countries'],
    [{ targeting: { geo_locations: { countries: ['DE'] } } }, 'countries'],
    [{ user_os: ['iOS'], targeting: { user_os: ['Android'] } }, 'user_os'],
    [{ lifetime_budget_cents: 5000 }, 'end_time'],
    [{ daily_budget_cents: 5, lifetime_budget_cents: 5000, end_time: '2027-01-31T00:00:00Z' }, 'lifetime_budget_cents'],
    [{ start_time: '2027-01-05T09:00:00' }, 'start_time'],
  ])('explains contradicting inputs: %j', (payload, field) => {
    const result = parse(payload);
    expect(result.success).toBe(false);
    expect(result.error!.issues.map(issue => issue.path[0])).toContain(field);
  });
});

describe('targeting search and updates', () => {
  const rows = [
    { id: '1', raw_name: 'Frequent Travelers', name: 'Frequent Travelers', type: 'behaviors', path: ['Behaviors', 'Travel', 'Frequent Travelers'], audience_size_lower_bound: 10 },
    { id: '2', raw_name: 'Parents (All)', name: 'Parents (All)', type: 'family_statuses', path: ['Demographics', 'Parents', 'All parents'] },
    { id: '3', raw_name: 'Commuters', name: 'Commuters', type: 'behaviors', path: ['Behaviors', 'Travel', 'Commuters'] },
  ];
  function search() {
    const calls: URL[] = [];
    const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request) => { calls.push(new URL(String(raw))); return Response.json({ data: rows }); }) as typeof fetch));
    const tool = metaTools(provider).find(item => item.name === 'meta_search_targeting')!;
    return { calls, tool, run: (args: Record<string, unknown>) => tool.handler(tool.input.parse({ account_id: `act_${account}`, ...args }) as never, undefined as never) as Promise<{ rows: Array<Record<string, unknown>>; truncated: boolean }> };
  }

  it('finds interests, behaviors and demographics by name', async () => {
    const { calls, run } = search();
    const result = await run({ type: 'detailed', query: 'travel', category: 'behaviors', limit: 2 });
    expect(calls[0]!.pathname).toBe(`/v26.0/act_${account}/targetingsearch`);
    expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({ q: 'travel', limit: '3', limit_type: 'behaviors' });
    expect(result).toMatchObject({ truncated: true, rows: [{ id: '1', type: 'behaviors' }, { id: '2' }] });
    expect(result.rows[0]).not.toHaveProperty('raw_name');
  });

  it('browses the options of Meta and filters them by any word of their path', async () => {
    const { calls, run } = search();
    expect((await run({ type: 'browse', query: 'travel behaviors' })).rows.map(row => row.id)).toEqual(['1', '3']);
    expect(calls[0]!.pathname).toBe(`/v26.0/act_${account}/targetingbrowse`);
    expect(await run({ type: 'browse', limit: 1 })).toMatchObject({ truncated: true, rows: [{ id: '1' }] });
  });

  it('suggests similar options within the limit of Meta', async () => {
    const { calls, run } = search();
    await run({ type: 'suggestions', related_to: [{ type: 'interests', id: '6003306084421' }], limit: 200 });
    expect(calls[0]!.pathname).toBe(`/v26.0/act_${account}/targetingsuggestions`);
    expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({ targeting_list: '[{"type":"interests","id":"6003306084421"}]', limit: '45' });
  });

  it('asks for what each search needs', () => {
    const { tool } = search(), ok = (args: Record<string, unknown>) => tool.input.safeParse({ account_id: account, ...args }).success;
    expect([ok({ type: 'detailed' }), ok({ type: 'suggestions' }), ok({ type: 'adgeolocation' })]).toEqual([false, false, false]);
    expect([ok({ type: 'browse' }), ok({ type: 'adlocale', query: 'german' }), ok({ type: 'adinterest', query: 'yoga' })]).toEqual([true, true, true]);
  });

  it.each([[0, { age_min: 30, targeting_automation: { advantage_audience: 0 } }], [1, { age_min: 30 }]])('keeps a strict audience strict when the targeting is replaced (Advantage+ was %s)', async (before, sent) => {
    let body = new URLSearchParams();
    const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (_raw: unknown, init: RequestInit = {}) => {
      if (init.method === 'POST') { body = new URLSearchParams(String(init.body)); return Response.json({ success: true }); }
      return Response.json({ id: '30', account_id: account, name: 'Buyers', targeting: { age_min: 25, targeting_automation: { advantage_audience: before } } });
    }) as typeof fetch));
    const { review } = await provider.previewWrite({ tool: 'meta_update_targeting', provider: 'meta', accountId: account, kind: 'update', payload: { ad_set_id: '30', targeting: { age_min: 30 } } }, guard);
    expect(JSON.parse(body.get('targeting')!)).toEqual(sent);
    // Only what changes, so a widened audience cannot hide in a long list.
    expect(review).toMatchObject({ title: 'Change audience', subject: 'Buyers', fields: [{ label: 'Age', before: '25 and older', after: '30 and older' }, ...(before ? [{ label: 'Advantage+ audience', before: 'On', after: 'Meta decides' }] : [])] });
  });
});
