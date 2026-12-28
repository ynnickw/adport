import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY, PolicyEngine, reviewAgainstRules, type ProjectRules, type WriteKind, type WriteOperation } from '@adport/core';
import { MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';
import { metaTools } from '../src/tools.js';

const account = '1234', guard = { forcePausedCreation: true };
type Item = Record<string, unknown> & { id: string; name: string; status: string };
type Meta = { items: Map<string, Item>; calls: Array<{ method: string; path: string; query: Record<string, string>; body: Record<string, string> }>; fail: (path: string, body: Record<string, string>) => string | Response | undefined; suffix: string };

/**
 * A small ad account that behaves as Meta documents its /copies edges, checked 2026-12-23 against the campaign, ad set
 * and ad copy references and Business SDK v27.0.2: shallow copies, rename_options, status_option and inherited dates.
 * Ads are the exception: a live account refused their /copies edge on the same day, so they are created again.
 */
function setup(change: (items: Record<string, Item>) => void = () => {}) {
  const items: Record<string, Item> = {
    c1: { id: '100', kind: 'campaign', name: 'Winter', status: 'ACTIVE', effective_status: 'ACTIVE', objective: 'OUTCOME_SALES' },
    c2: { id: '101', kind: 'campaign', name: 'Spring', status: 'ACTIVE', effective_status: 'ACTIVE', objective: 'OUTCOME_SALES' },
    s1: { id: '200', kind: 'adset', name: 'Women 25-45', status: 'ACTIVE', effective_status: 'ACTIVE', campaign_id: '100', daily_budget: '2000', lifetime_budget: '0', start_time: '2026-12-01T09:00:00+0100' },
    s2: { id: '201', kind: 'adset', name: 'Retargeting', status: 'PAUSED', effective_status: 'PAUSED', campaign_id: '100', daily_budget: '0', lifetime_budget: '30000', start_time: '2026-12-01T09:00:00+0100', end_time: '2027-01-31T09:00:00+0100' },
    a1: { id: '300', kind: 'ad', name: 'Video', status: 'ACTIVE', effective_status: 'ACTIVE', campaign_id: '100', adset_id: '200', creative: { id: '700' } },
    a2: { id: '301', kind: 'ad', name: 'Image', status: 'PAUSED', effective_status: 'PAUSED', campaign_id: '100', adset_id: '200', creative: { id: '701' } },
    a3: { id: '302', kind: 'ad', name: 'Carousel', status: 'ACTIVE', effective_status: 'CAMPAIGN_PAUSED', campaign_id: '100', adset_id: '201', creative: { id: '702' } },
  };
  change(items);
  const meta: Meta = { items: new Map(Object.values(items).map(item => [item.id, { account_id: account, ...item }])), calls: [], fail: () => undefined, suffix: '' };
  let next = 900;
  const fetcher = async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), where = url.pathname.replace('/v26.0/', ''), body = Object.fromEntries(new URLSearchParams(String(init.body ?? ''))), [first, edge] = where.split('/') as [string, string?];
    meta.calls.push({ method: init.method!, path: where, query: Object.fromEntries(url.searchParams), body });
    const refused = init.method === 'GET' ? undefined : meta.fail(where, body);
    if (refused instanceof Response) return refused;
    if (refused) return Response.json({ error: { message: refused, code: 100 } }, { status: 400 });
    if (first === `act_${account}`) {
      if (!edge) return Response.json({ timezone_name: 'Europe/Berlin' });
      if (init.method === 'POST') {
        if (body.execution_options) return Response.json({ success: true });
        const id = String(next++);
        meta.items.set(id, { ...body, id, account_id: account, kind: 'ad', name: body.name!, status: body.status!, creative: { id: JSON.parse(body.creative!).creative_id }, campaign_id: meta.items.get(body.adset_id!)!.campaign_id });
        return Response.json({ id });
      }
      const filter = JSON.parse(url.searchParams.get('filtering')!)[0], field = filter.field === 'campaign.id' ? 'campaign_id' : 'adset_id';
      return Response.json({ data: [...meta.items.values()].filter(item => `${item.kind}s` === edge && item[field] === filter.value && item.status !== 'DELETED') });
    }
    const item = meta.items.get(first);
    if (!item) return Response.json({ error: { message: 'Unsupported get request.', code: 100 } }, { status: 400 });
    if (init.method === 'DELETE') { item.status = 'DELETED'; return Response.json({ success: true }); }
    if (edge === 'copies') {
      if (item.kind === 'ad') return Response.json({ error: { message: 'Unsupported request - method type: post', type: 'GraphMethodException', code: 100 } }, { status: 400 });
      const id = String(next++), rename = JSON.parse(body.rename_options!);
      const name = rename.rename_strategy === 'NO_RENAME' ? item.name : `${rename.rename_prefix ?? ''}${item.name}${rename.rename_suffix ?? ''}${meta.suffix}`;
      const { campaign_id, start_time, end_time } = body;
      meta.items.set(id, { ...item, id, name, status: body.status_option === 'PAUSED' ? 'PAUSED' : item.status, ...Object.fromEntries(Object.entries({ campaign_id, start_time, end_time }).filter(([, value]) => value !== undefined)) });
      return Response.json({ [{ campaign: 'copied_campaign_id', adset: 'copied_adset_id' }[item.kind as string]!]: id });
    }
    if (init.method === 'POST') { if (!body.execution_options) Object.assign(item, body); return Response.json({ success: true }); }
    return Response.json(item);
  };
  return { meta, provider: new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', fetcher as typeof fetch)), writes: () => meta.calls.filter(call => call.method !== 'GET') };
}
const operation = (tool: string, payload: Record<string, unknown>): WriteOperation => ({ tool, provider: 'meta', accountId: account, kind: (/duplicate/.test(tool) ? 'create' : /delete/.test(tool) ? 'remove' : 'update') as WriteKind, payload });
const duplicate = (payload: Record<string, unknown> = {}) => operation('meta_duplicate_campaign', { campaign_id: '100', name: 'Winter - Copy', include: 'ads', ...payload });

let home: string;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date('2026-12-23T10:00:00Z') }); home = mkdtempSync(path.join(os.tmpdir(), 'adport-meta-manage-')); process.env.ADPORT_HOME = home; });
afterEach(() => { vi.useRealTimers(); delete process.env.ADPORT_HOME; rmSync(home, { recursive: true, force: true }); });

describe('copying', () => {
  it('previews a campaign copy with its size and budgets, and sends nothing to Meta', async () => {
    const { provider, writes } = setup(), preview = await provider.previewWrite(duplicate(), guard);
    expect(writes()).toEqual([]);
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Copy campaign "Winter" to "Winter - Copy" (PAUSED)' });
    expect(preview.budgetDeltas).toEqual([{ target: 'copied ad set "Women 25-45" daily budget', kind: 'daily', toMicros: 20_000_000 }, { target: 'copied ad set "Retargeting" lifetime budget', kind: 'total', toMicros: 300_000_000 }]);
    expect(preview.review).toMatchObject({ title: 'Copy campaign', subject: 'Winter - Copy', fields: [
      { label: 'Copy of', after: 'Winter' }, { label: 'Daily budget of "Women 25-45"', after: 20_000_000, format: 'money' }, { label: 'Lifetime budget of "Retargeting"', after: 300_000_000 },
      { label: 'Ad sets', after: '2' }, { label: 'Ads', after: '3' }] });
    expect(preview.review!.notices[0]).toBe('The new campaign starts paused, so nothing is delivered until you turn it on. What is inside keeps its on or off setting.');
  });

  it.each([['COST_CAP', 'cost per result', 'Cost per result'], ['LOWEST_COST_WITH_BID_CAP', 'bid', 'Bid']])('shows the amount of an ad set with %s', async (bid_strategy, target, label) => {
    const { provider } = setup(items => Object.assign(items.s1!, { bid_strategy, bid_amount: 450 })), preview = await provider.previewWrite(duplicate(), guard);
    expect(preview.budgetDeltas[1]).toEqual({ target: `copied ad set "Women 25-45" ${target}`, kind: 'bid', toMicros: 4_500_000 });
    expect(preview.review!.fields).toContainEqual({ label: `${label} of "Women 25-45"`, after: 4_500_000, format: 'money' });
  });

  it('copies a campaign level by level into a paused campaign after one approval', async () => {
    const { provider, meta } = setup(), engine = new PolicyEngine(DEFAULT_POLICY), op = duplicate();
    const { result } = await engine.apply(provider, op, (await engine.validate(provider, op)).pendingOperationId);
    const copy = [...meta.items.values()].filter(item => Number(item.id) >= 900), campaign = copy.find(item => item.kind === 'campaign')!;
    expect(campaign).toMatchObject({ name: 'Winter - Copy', status: 'PAUSED' });
    const adSets = copy.filter(item => item.kind === 'adset');
    expect(adSets.map(item => [item.name, item.status, item.campaign_id])).toEqual([['Women 25-45', 'ACTIVE', campaign.id], ['Retargeting', 'PAUSED', campaign.id]]);
    const parentOf = (name: string) => adSets.find(item => item.id === copy.find(ad => ad.kind === 'ad' && ad.name === name)!.adset_id)!.name;
    expect(['Video', 'Image', 'Carousel'].map(parentOf)).toEqual(['Women 25-45', 'Women 25-45', 'Retargeting']);
    expect(result.resourceIds).toHaveLength(6);
    expect(result.resourceIds[0]).toBe(campaign.id);
    expect(result).toMatchObject({ applied: true, details: { campaign_id: campaign.id, status: 'PAUSED' } });
    expect(result).not.toHaveProperty('warnings');
    expect(meta.items.get('100')).toMatchObject({ name: 'Winter', status: 'ACTIVE' });
    // Nothing may be on inside the copy before the copy itself is known to be paused.
    const order = meta.calls.map(call => `${call.method} ${call.path}`);
    expect(order.indexOf(`GET ${campaign.id}`)).toBeLessThan(order.indexOf('POST 200/copies'));
  });

  it.each([['Winter 2027', { rename_strategy: 'ONLY_TOP_LEVEL_RENAME', rename_suffix: ' 2027' }, 0], ['US | Winter', { rename_strategy: 'ONLY_TOP_LEVEL_RENAME', rename_prefix: 'US | ' }, 0], ['Summer', { rename_strategy: 'NO_RENAME' }, 1], ['Winter', { rename_strategy: 'NO_RENAME' }, 0]])(
    'gives the copy exactly the name "%s"', async (name, options, edits) => {
      const { provider, meta, writes } = setup();
      const { resourceIds } = await provider.applyWrite(duplicate({ name, include: 'campaign' }), guard);
      expect(meta.items.get(resourceIds[0]!)).toMatchObject({ name, status: 'PAUSED' });
      expect(JSON.parse(writes()[0]!.body.rename_options!)).toEqual(options);
      expect(writes()).toHaveLength(1 + edits);
    });

  it('reports what could not be copied and keeps the rest', async () => {
    const { provider, meta } = setup(); meta.fail = where => where === '201/copies' ? 'Payer is missing' : undefined;
    const result = await provider.applyWrite(duplicate(), guard);
    expect(result.warnings).toEqual(['Not copied: 1 of 2 ad sets and 1 of 3 ads. The reasons are in the result. Copy them into the new campaign one by one, or delete it and start again.']);
    expect(result.details).toMatchObject({ ad_sets: [{ source_id: '200' }], ads: [{ source_id: '300' }, { source_id: '301' }], failed: [
      { type: 'ad_set', source_id: '201', name: 'Retargeting', message: expect.stringContaining('Payer is missing') }, { type: 'ad', source_id: '302', message: 'Its ad set was not copied.' }] });
  });

  it('says that a copy may exist when Meta gives no clear answer', async () => {
    const { provider, meta } = setup(); meta.fail = (where, body) => where === `act_${account}/ads` && body.name === 'Image' ? Response.json({ error: { message: 'An unknown error occurred', code: 1 } }, { status: 500 }) : undefined;
    const result = await provider.applyWrite(duplicate(), guard);
    expect(result.warnings).toEqual(['Not copied: 1 of 3 ads. The reasons are in the result. Meta may have copied 1 of them anyway. Check Ads Manager first. Copy them into the new campaign one by one, or delete it and start again.']);
    expect(result.details).toMatchObject({ failed: [{ type: 'ad', source_id: '301', message: expect.stringMatching(/Meta may have created this ad\. Look for it in Ads Manager before trying again\.$/) }] });
  });

  it.each([['stops after three failures in a row', 'User request limit reached', 5], ['copies the ads after three refused ones', 'The ad was disapproved', 23]])('%s', async (_what, reason, tries) => {
    const { provider, meta, writes } = setup(items => { for (let i = 0; i < 20; i++) items[`x${i}`] = { ...items.a1!, id: String(400 + i), name: `Ad ${i}` }; });
    meta.fail = where => where === `act_${account}/ads` ? reason : undefined;
    const result = await provider.applyWrite(duplicate(), guard);
    expect(writes().filter(call => call.path === `act_${account}/ads`).length).toBeLessThanOrEqual(tries);
    expect((result.details as { failed: Array<{ message: string }> }).failed.some(item => item.message.startsWith('Skipped'))).toBe(tries === 5);
    expect(result.warnings![0]).toContain('23 of 23 ads');
  });

  it('copies nothing into a campaign that could not be confirmed as paused', async () => {
    const { provider, meta, writes } = setup(); meta.suffix = ' (Kopie)'; meta.fail = where => /^9\d\d$/.test(where) ? 'Temporary error' : undefined;
    const result = await provider.applyWrite(duplicate(), guard);
    expect(result.warnings).toEqual([expect.stringContaining('could not be confirmed. Its ad sets and ads were not copied.')]);
    expect(writes().filter(call => call.path.endsWith('/copies'))).toHaveLength(1);
  });

  it('does not report a copy without an ID as done', async () => {
    const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request, init: RequestInit = {}) => Response.json(init.method === 'POST' ? { success: true }
      : { id: new URL(String(raw)).pathname.split('/').at(-1), account_id: account, name: 'Video', status: 'ACTIVE', campaign_id: '100', adset_id: '200', creative: { id: '700' } })) as typeof fetch));
    await expect(provider.applyWrite(operation('meta_duplicate_ad', { ad_id: '300' }), guard)).rejects.toThrow('did not return the ID of the copied ad');
  });

  it('gives every copied ad set new dates and refuses dates that would fail halfway', async () => {
    const ended = setup(items => { items.s1!.end_time = '2026-12-20T09:00:00+0100'; });
    await expect(ended.provider.previewWrite(duplicate(), guard)).rejects.toThrow('Ad set "Women 25-45" has already ended. Pass start_time and end_time for the copy, or end_time null for no end date.');
    await expect(ended.provider.previewWrite(duplicate({ end_time: null }), guard)).rejects.toThrow('lifetime budget needs an end_time');
    const dates = { start_time: '2027-02-01T08:00:00Z', end_time: '2027-02-28T22:00:00Z' }, preview = await ended.provider.previewWrite(duplicate(dates), guard);
    expect(preview.review!.fields.slice(-2)).toEqual([{ label: 'Start', after: '1 Feb 2027, 09:00 (Europe/Berlin)' }, { label: 'End', after: '28 Feb 2027, 23:00 (Europe/Berlin)' }]);
    await ended.provider.applyWrite(duplicate(dates), guard);
    expect([...ended.meta.items.values()].filter(item => item.kind === 'adset' && Number(item.id) >= 900)).toMatchObject([dates, dates]);
    const open = setup();
    await open.provider.applyWrite(operation('meta_duplicate_ad_set', { ad_set_id: '200', include: 'ad_set', end_time: null }), guard);
    expect(open.writes()[0]!.body).toMatchObject({ campaign_id: '100', end_time: '0', status_option: 'PAUSED' });
  });

  it.each<[string, (items: Meta['items']) => void]>([
    ['another bid strategy', items => { items.get('100')!.bid_strategy = 'COST_CAP'; }],
    ['turning an ad set on', items => { items.get('201')!.status = 'ACTIVE'; }],
    ['renaming an ad', items => { items.get('300')!.name = 'Video 2'; }],
    ['another audience', items => { items.get('200')!.targeting = { geo_locations: { countries: ['US'] } }; }],
    ['another creative', items => { items.get('300')!.creative = { id: '799' }; }],
    ['another pixel', items => { items.get('300')!.tracking_specs = [{ fb_pixel: ['56'] }]; }],
    ['adding an ad', items => { items.set('303', { ...items.get('300')!, id: '303' }); }],
  ])('needs a new approval after %s in the original', async (_name, edit) => {
    const { provider, meta, writes } = setup(), engine = new PolicyEngine(DEFAULT_POLICY), { pendingOperationId } = await engine.validate(provider, duplicate());
    edit(meta.items);
    await expect(engine.apply(provider, duplicate(), pendingOperationId)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
    expect(writes()).toEqual([]);
    expect(meta.calls.find(call => call.path.endsWith('/adsets'))!.query.fields).toContain('targeting');
    expect(meta.calls.find(call => call.path === '100')!.query.fields).toContain('bid_strategy');
  });

  it('keeps an approved copy valid when only the delivery or the tracking of Meta changes', async () => {
    const { provider, meta } = setup(), engine = new PolicyEngine(DEFAULT_POLICY), { pendingOperationId } = await engine.validate(provider, duplicate());
    Object.assign(meta.items.get('300')!, { effective_status: 'WITH_ISSUES', tracking_specs: [{ 'action.type': ['post_engagement'], page: ['1'] }] });
    await expect(engine.apply(provider, duplicate(), pendingOperationId)).resolves.toMatchObject({ result: { applied: true } });
  });

  it('limits what one approval can copy', async () => {
    const { provider, writes } = setup(items => { for (let i = 0; i < 60; i++) items[`x${i}`] = { ...items.a1!, id: String(400 + i), name: `Ad ${i}` }; });
    await expect(provider.previewWrite(duplicate(), guard)).rejects.toThrow('One approval copies up to 50 objects');
    await expect(provider.previewWrite(duplicate({ include: 'ad_sets' }), guard)).resolves.toMatchObject({ review: { fields: expect.arrayContaining([{ label: 'Ads', after: '0' }]) } });
    expect(writes()).toEqual([]);
  });

  it('copies an ad set with its ads into another campaign, paused', async () => {
    const { provider, meta } = setup(), op = operation('meta_duplicate_ad_set', { ad_set_id: '200', campaign_id: '101', name: 'Women 25-45 | Spring' });
    expect((await provider.previewWrite(op, guard)).review!.notices).toContain('Campaign "Spring" is on. The copy starts delivering as soon as you turn it on.');
    const { resourceIds } = await provider.applyWrite(op, guard);
    expect(meta.items.get(resourceIds[0]!)).toMatchObject({ name: 'Women 25-45 | Spring', status: 'PAUSED', campaign_id: '101' });
    expect(resourceIds.slice(1).map(id => meta.items.get(id))).toMatchObject([{ name: 'Video', adset_id: resourceIds[0] }, { name: 'Image', adset_id: resourceIds[0] }]);
  });

  it('refuses a campaign that the ad set does not fit into', async () => {
    const other = setup(items => { items.c2!.objective = 'OUTCOME_TRAFFIC'; });
    const op = operation('meta_duplicate_ad_set', { ad_set_id: '200', campaign_id: '101' });
    await expect(other.provider.previewWrite(op, guard)).rejects.toThrow('same objective (OUTCOME_SALES)');
    await expect(setup(items => { items.c2!.daily_budget = '9000'; }).provider.previewWrite(op, guard)).rejects.toThrow('has its own budget');
    await expect(setup(items => { items.s1!.daily_budget = '0'; }).provider.previewWrite(op, guard)).rejects.toThrow('has no budget');
  });

  it('copies one ad into another ad set, paused, after Meta checked it', async () => {
    const { provider, meta, writes } = setup(), op = operation('meta_duplicate_ad', { ad_id: '300', ad_set_id: '201' });
    const preview = await provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: true, review: { title: 'Copy ad', subject: 'Video - Copy', notices: ['The new ad starts paused.', 'The copy goes into ad set "Retargeting".'] } });
    const { resourceIds, details } = await provider.applyWrite(op, guard);
    expect(meta.items.get(resourceIds[0]!)).toMatchObject({ name: 'Video - Copy', status: 'PAUSED', adset_id: '201', creative: { id: '700' } });
    expect(details).toEqual({ ad_id: resourceIds[0], name: 'Video - Copy', status: 'PAUSED' });
    expect(writes().map(call => [call.path, call.body.execution_options])).toEqual([[`act_${account}/ads`, '["validate_only"]'], [`act_${account}/ads`, undefined]]);
  });

  it('keeps the settings of a copied ad and leaves the tracking that Meta adds to Meta', async () => {
    // Tracking as a live ad returned it on 2026-12-23.
    const pixel = { 'action.type': ['offsite_conversion'], fb_pixel: ['55'] }, app = { 'action.type': ['app_custom_event'], application: ['66'] };
    const { provider, writes } = setup(items => { Object.assign(items.a1!, { conversion_domain: 'example.com', tracking_specs: [{ 'action.type': ['post_engagement'], page: ['1'], post: ['2'] }, pixel, app, { 'action.type': ['onsite_conversion'], conversion_id: ['3'] }] }); });
    await provider.applyWrite(operation('meta_duplicate_ad', { ad_id: '300' }), guard);
    expect(writes()[0]!.body).toEqual({ name: 'Video - Copy', adset_id: '200', creative: '{"creative_id":"700"}', status: 'PAUSED', conversion_domain: 'example.com', tracking_specs: JSON.stringify([pixel, app]) });
  });

  it('keeps the on or off setting of the ads inside a copy', async () => {
    const { provider, meta } = setup(), { details } = await provider.applyWrite(duplicate(), guard);
    expect((details as { ads: Array<{ id: string; name: string }> }).ads.map(ad => [ad.name, meta.items.get(ad.id)!.status]).sort()).toEqual([['Carousel', 'ACTIVE'], ['Image', 'PAUSED'], ['Video', 'ACTIVE']]);
  });

  it('follows the budget cap and the campaign names of the project', async () => {
    const { provider } = setup(), op = duplicate({ name: 'Copy' });
    await expect(new PolicyEngine({ ...DEFAULT_POLICY, max_daily_budget_micros: 15_000_000 }).validate(provider, op)).rejects.toThrow('exceeds the absolute budget cap');
    const rules: ProjectRules = { timeZone: 'UTC', blockedWords: [], campaignNamePattern: 'US | *', freezes: [], blockOverBudget: false, budgets: [], currencyOf: () => 'EUR' };
    const check = (change: WriteOperation) => reviewAgainstRules([{ op: change, preview: { summary: '', changes: [], coercions: [], budgetDeltas: [], serverValidated: true } }], rules, new Date()).violations.map(item => item.reason);
    expect(check(op)).toEqual(['The campaign name "Copy" does not match this project\'s pattern "US | *".']);
    expect(check(operation('meta_update_campaign', { campaign_id: '100', name: 'Old' }))).toHaveLength(1);
    expect(check(operation('meta_duplicate_ad_set', { ad_set_id: '200', name: 'Any' }))).toEqual([]);
  });
});

describe('renaming and rescheduling', () => {
  it('renames a campaign and nothing else', async () => {
    const { provider, writes } = setup(), op = operation('meta_update_campaign', { campaign_id: '100', name: 'Winter 2027' });
    const preview = await provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: true, review: { title: 'Update campaign', subject: 'Winter', fields: [{ label: 'Name', before: 'Winter', after: 'Winter 2027' }] } });
    await provider.applyWrite(op, guard);
    expect(writes().map(call => call.body)).toEqual([{ name: 'Winter 2027', execution_options: '["validate_only"]' }, { name: 'Winter 2027' }]);
  });

  it('renames an ad set without touching its dates', async () => {
    const { provider, writes } = setup();
    await provider.applyWrite(operation('meta_update_ad_set', { ad_set_id: '201', name: 'Visitors' }), guard);
    expect(writes()).toEqual([{ method: 'POST', path: '201', query: {}, body: { name: 'Visitors' } }]);
  });

  it('changes the end of an ad set and shows both times in the zone of the account', async () => {
    const { provider, writes } = setup(), preview = await provider.previewWrite(operation('meta_set_ad_set_schedule', { ad_set_id: '201', end_time: '2027-02-15T22:00:00Z' }), guard);
    expect(preview.review).toMatchObject({ title: 'Update ad set', subject: 'Retargeting', fields: [{ label: 'End', before: '31 Jan 2027, 09:00', after: '15 Feb 2027, 23:00' }], notices: ["Times are in the ad account's time zone (Europe/Berlin)."] });
    expect(writes()[0]!.body).toEqual({ end_time: '2027-02-15T22:00:00Z', execution_options: '["validate_only"]' });
  });

  it('ends a running ad set tonight, but not in the past or before it starts', async () => {
    const { provider } = setup(), end = (end_time: string, more = {}) => provider.previewWrite(operation('meta_set_ad_set_schedule', { ad_set_id: '200', end_time, ...more }), guard);
    await expect(end('2026-12-23T22:00:00+01:00')).resolves.toMatchObject({ serverValidated: true });
    await expect(end('2026-12-22T22:00:00+01:00')).rejects.toThrow('end_time is in the past');
    await expect(end('2027-01-05T00:00:00+01:00', { start_time: '2027-01-06T00:00:00+01:00' })).rejects.toThrow('must end after it starts');
  });

  it('says when new dates keep an ad set spending or start it again', async () => {
    const notices = async (end_time: string) => {
      const { provider } = setup(items => { items.s1!.end_time = end_time; });
      const preview = await provider.previewWrite(operation('meta_set_ad_set_schedule', { ad_set_id: '200', end_time: null }), guard);
      expect(preview.review!.fields[0]).toMatchObject({ label: 'End', after: 'None' });
      return preview.review!.notices;
    };
    const zone = "Times are in the ad account's time zone (Europe/Berlin).";
    expect(await notices('2027-01-10T09:00:00+0100')).toEqual(['This ad set is on. It keeps using its daily budget with no end date.', zone]);
    expect(await notices('2026-12-10T09:00:00+0100')).toEqual(['The ad set has ended but is still enabled. The new dates can restart delivery and spend immediately.', zone]);
  });
});

describe('deleting', () => {
  it('shows what goes with a campaign, deletes only after approval, and warns when it is on', async () => {
    const { provider, meta, writes } = setup(), engine = new PolicyEngine(DEFAULT_POLICY), op = operation('meta_delete_campaign', { campaign_id: '100' });
    const { preview, pendingOperationId } = await engine.validate(provider, op);
    expect(preview.review).toEqual({ provider: 'meta', accountId: account, kind: 'remove', title: 'Delete campaign', subject: 'Winter',
      fields: [{ label: 'Status', after: 'Active' }, { label: 'Ad sets deleted with it', after: '2' }, { label: 'Ads deleted with it', after: '3' }],
      notices: ['This cannot be undone. Pause the campaign instead if you may need it again.', 'This campaign is on. Deleting it stops its delivery.'] });
    expect(writes()).toEqual([]);
    await engine.apply(provider, op, pendingOperationId);
    // The campaign goes first, so nothing is delivered while its ad sets are removed.
    expect(writes().map(call => `${call.method} ${call.path}`)).toEqual(['DELETE 100', 'DELETE 200', 'DELETE 201']);
    expect(meta.items.get('100')!.status).toBe('DELETED');
    await expect(provider.previewWrite(op, guard)).rejects.toThrow('already deleted');
  });

  it.each<[string, (meta: Meta) => void]>([
    ['an ad was added', ({ items }) => { items.set('303', { ...items.get('300')!, id: '303' }); }],
    ['an ad set was replaced', ({ items }) => { items.set('202', { ...items.get('201')!, id: '202' }); items.get('201')!.status = 'DELETED'; }],
    ['the campaign was turned on', ({ items }) => { Object.assign(items.get('100')!, { status: 'ACTIVE', effective_status: 'ACTIVE' }); }],
  ])('needs a new approval when %s after the preview', async (_name, edit) => {
    const { provider, meta, writes } = setup(items => { Object.assign(items.c1!, { status: 'PAUSED', effective_status: 'PAUSED' }); }), engine = new PolicyEngine(DEFAULT_POLICY), op = operation('meta_delete_campaign', { campaign_id: '100' });
    const { pendingOperationId } = await engine.validate(provider, op);
    edit(meta);
    await expect(engine.apply(provider, op, pendingOperationId)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
    expect(writes()).toEqual([]);
  });

  it('keeps a campaign deletion successful when an ad set stays behind', async () => {
    const { provider, meta } = setup(); meta.fail = where => where === '201' ? 'Temporary error' : undefined;
    const result = await provider.applyWrite(operation('meta_delete_campaign', { campaign_id: '100' }), guard);
    expect(result).toMatchObject({ applied: true, resourceIds: ['100'], warnings: ['The campaign is deleted, but 1 of its 2 ad sets may still appear in lists. They cannot deliver.'] });
  });

  it.each([['meta_delete_ad_set', { ad_set_id: '201' }, ['Status', 'Ads deleted with it']], ['meta_delete_ad', { ad_id: '302' }, ['Status']]])('%s names its target', async (tool, payload, labels) => {
    const { provider } = setup(), preview = await provider.previewWrite(operation(tool, payload), guard);
    expect(preview.review!.fields.map(field => field.label)).toEqual(labels);
    expect(preview.review!.notices).toHaveLength(1);
  });
});

it.each(['meta_duplicate_campaign', 'meta_duplicate_ad_set', 'meta_duplicate_ad', 'meta_delete_campaign', 'meta_delete_ad_set', 'meta_delete_ad', 'meta_update_campaign', 'meta_update_ad_set', 'meta_set_ad_set_schedule', 'meta_set_campaign_status', 'meta_set_ad_set_status'])('%s rejects objects of another account or type without a write', async tool => {
  const ids = { campaign_id: '100', ad_set_id: '200', ad_id: '300', name: 'New' };
  const key = /campaign(?:_status)?$/.test(tool) ? 'campaign_id' : /ad_set(?:_schedule|_status)?$/.test(tool) ? 'ad_set_id' : 'ad_id', one = { [key]: ids[key], name: 'New', status: 'PAUSED' };
  const foreign = setup(items => { for (const item of Object.values(items)) item.account_id = '9999'; });
  await expect(foreign.provider.previewWrite(operation(tool, one), guard)).rejects.toThrow('does not belong to the selected ad account');
  const wrong = setup();
  await expect(wrong.provider.previewWrite(operation(tool, { ...one, [key]: key === 'campaign_id' ? '300' : '100' }), guard)).rejects.toThrow('is not a Meta');
  expect([...foreign.writes(), ...wrong.writes()]).toEqual([]);
});

it('explains a wrong ID when Meta refuses the fields of another type', async () => {
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async () => Response.json({ error: { message: '(#100) Tried accessing nonexisting field (objective)', code: 100 } }, { status: 400 })) as typeof fetch));
  await expect(provider.previewWrite(operation('meta_delete_campaign', { campaign_id: '200' }), guard)).rejects.toThrow('200 is not a Meta campaign.');
});

it('describes deletions as destructive and copies as not', () => {
  const tools = metaTools(setup().provider).filter(tool => /^meta_(?:duplicate_|delete_(?:campaign|ad_set|ad)$|update_(?:campaign|ad_set)$|set_ad_set_schedule$)/.test(tool.name));
  expect(tools).toHaveLength(9);
  for (const tool of tools) expect(tool.annotations, tool.name).toMatchObject({ readOnly: false, destructive: !tool.name.startsWith('meta_duplicate') });
  const schema = (name: string) => tools.find(tool => tool.name === name)!.input;
  expect(schema('meta_duplicate_campaign').safeParse({ account_id: account, campaign_id: '100' }).success).toBe(false);
  for (const name of ['meta_update_ad_set', 'meta_set_ad_set_schedule']) expect(schema(name).safeParse({ account_id: account, ad_set_id: '200' }).success, name).toBe(false);
});
