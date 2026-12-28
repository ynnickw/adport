import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WriteOperation, WritePreview } from '@adport/core';
import { MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';
import { metaTools } from '../src/tools.js';

// Requests and results follow Meta's split testing guide, ad study reference and Business SDK v27.0.2, read on 2026-12-23.
// Studies have no dry run, so every answer to a write below is simulated.
type Row = Record<string, unknown>;
const account = '1234', guard = { forcePausedCreation: true };
const study = (more: Row = {}): Row => ({ id: '500', name: 'Audience test', type: 'SPLIT_TEST', start_time: '2026-12-20T08:00:00+0000', end_time: '2027-01-03T08:00:00+0000',
  cells: { data: [{ id: '1', name: 'A', treatment_percentage: 50, adsets: { data: [{ id: '30', name: 'Broad', status: 'ACTIVE' }] } }, { id: '2', name: 'B', treatment_percentage: 50, adsets: { data: [{ id: '31', name: 'Lookalike', status: 'ACTIVE' }] } }] }, ...more });

function setup(options: { studies?: Row[]; objects?: Record<string, Row>; answer?: Row } = {}) {
  const calls: Array<{ method: string; path: string; body: Record<string, string> }> = [];
  const objects: Record<string, Row> = {
    20: { name: 'Spring', objective: 'OUTCOME_SALES', daily_budget: '9000' }, 21: { name: 'Summer', objective: 'OUTCOME_SALES' },
    30: { name: 'Broad', campaign_id: '20', daily_budget: '5000' }, 31: { name: 'Lookalike', campaign_id: '20' }, 32: { name: 'Interests', campaign_id: '20', lifetime_budget: '90000' },
    40: { name: 'Cup', campaign_id: '20', adset_id: '30' }, 41: { name: 'Beans', campaign_id: '20', adset_id: '30' }, 42: { name: 'Far', campaign_id: '20', adset_id: '31' }, 43: { name: 'Long 1', campaign_id: '20', adset_id: '32' }, 44: { name: 'Long 2', campaign_id: '20', adset_id: '32' }, 45: { name: 'Far 2', campaign_id: '20', adset_id: '31' },
  };
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/v26.0/', '');
    calls.push({ method: init.method!, path, body: Object.fromEntries(new URLSearchParams(String(init.body ?? ''))) });
    if (init.method !== 'GET') return Response.json(options.answer ?? (path === 'me/ad_studies' ? { id: '501' } : { success: true }));
    if (path === `act_${account}`) return Response.json({ timezone_name: 'Europe/Berlin', currency: 'EUR' });
    if (path === `act_${account}/impacting_ad_studies`) return Response.json({ data: options.studies ?? [study()] });
    if (path === `act_${account}/ads`) return Response.json({ data: [{ id: '40', name: 'Cup', status: 'ACTIVE' }] });
    if (objects[path]) return Response.json({ id: path, account_id: account, status: 'ACTIVE', effective_status: 'ACTIVE', ...objects[path], ...options.objects?.[path] });
    throw new Error(`Unexpected call ${init.method} ${path}`);
  }) as typeof fetch)), tools = metaTools(provider), tool = (name: string) => tools.find(item => item.name === name)!;
  const operation = (name: string, kind: WriteOperation['kind'], payload: Row): WriteOperation => { const { account_id: _account, ...parsed } = tool(name).input.parse({ account_id: account, ...payload }) as Row; return { tool: name, provider: 'meta', accountId: account, kind, payload: parsed }; };
  return { provider, tool, create: (payload: Row) => operation('meta_create_ab_test', 'create', { name: 'Audience test', end_time: '2027-01-06T10:00:00+01:00', ...payload }), operation, writes: () => calls.filter(call => call.method !== 'GET') };
}
const shown = (preview: WritePreview) => preview.review!.fields.map(field => [field.label, field.before, field.after].filter(value => value !== undefined));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Meta A/B tests', () => {
  it('splits people equally between ad sets and starts right away', async () => {
    const own = setup({ objects: { 31: { effective_status: 'PAUSED' } } }), op = own.create({ ad_set_ids: ['30', '31', '32'] }), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, budgetDeltas: [], notes: ['Meta cannot check a test in advance. It decides when you approve.'] });
    expect(shown(preview)).toEqual([['Version A', 'Broad, 34% of people'], ['Version B', 'Lookalike, 33% of people'], ['Version C', 'Interests, 33% of people'], ['Compares', '3 ad sets'], ['Start', 'Right away'], ['End', '6 Jan 2027, 10:00 (Europe/Berlin)']]);
    expect(preview.review!.notices).toEqual(['Not running at the moment: Lookalike. The test measures only what runs.']);
    expect(own.writes()).toEqual([]);
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, { ...guard, applying: true })).changes).toEqual(preview.changes);
    await expect(own.provider.applyWrite(op, guard)).resolves.toMatchObject({ applied: true, resourceIds: ['501'] });
    expect(own.writes()).toEqual([{ method: 'POST', path: 'me/ad_studies', body: { name: 'Audience test', type: 'SPLIT_TEST', start_time: String(Date.UTC(2026, 11, 23, 10, 6) / 1000), end_time: String(Date.UTC(2027, 0, 6, 9) / 1000),
      cells: JSON.stringify([{ name: 'Broad', treatment_percentage: 34, adsets: ['30'] }, { name: 'Lookalike', treatment_percentage: 33, adsets: ['31'] }, { name: 'Interests', treatment_percentage: 33, adsets: ['32'] }]) } }]);
  });

  it('gives a test of ads a part of the budget they already have', async () => {
    const own = setup(), op = own.create({ ad_ids: ['40', '41'], split: [60, 40], daily_test_budget_cents: 1000, start_time: '2026-12-24T08:00:00+01:00' }), preview = await own.provider.previewWrite(op, guard);
    expect(shown(preview)).toEqual([['Version A', 'Cup, 60% of people'], ['Version B', 'Beans, 40% of people'], ['Compares', '2 ads'], ['Test budget per day', 10_000_000], ['Start', '24 Dec 2026, 08:00 (Europe/Berlin)'], ['End', '6 Jan 2027, 10:00 (Europe/Berlin)']]);
    expect(preview.review!.notices).toEqual(['The test budget is part of the budget you already have. It is not added on top.']);
    await own.provider.applyWrite(op, guard);
    const start = String(Date.UTC(2026, 11, 24, 7) / 1000), end = String(Date.UTC(2027, 0, 6, 9) / 1000);
    expect(own.writes()[0]!.body).toEqual({ name: 'Audience test', type: 'SPLIT_TEST_V2', start_time: start, cooldown_start_time: start, end_time: end, observation_end_time: end, creative_test_config: '{"daily_budget":1000}',
      cells: JSON.stringify([{ name: 'Cup', treatment_percentage: 60, ads: ['40'] }, { name: 'Beans', treatment_percentage: 40, ads: ['41'] }]) });
    // The campaign holds the budget when the ad set has none.
    await expect(own.provider.previewWrite(own.create({ ad_ids: ['42', '45'], daily_test_budget_cents: 9000 }), guard)).resolves.toBeDefined();
    expect(shown(await own.provider.previewWrite(own.create({ ad_ids: ['43', '44'], lifetime_budget_percentage: 20 }), guard))).toContainEqual(['Test budget', '20% of the lifetime budget']);
  });

  it('starts right away when the start passes while the approval waits', async () => {
    const own = setup(), op = own.create({ ad_set_ids: ['30', '31'], start_time: '2026-12-23T10:02:00Z' }), preview = await own.provider.previewWrite(op, guard), applying = { ...guard, applying: true };
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, applying)).changes).toEqual(preview.changes);
    await own.provider.applyWrite(op, applying);
    expect(own.writes()[0]!.body.start_time).toBe(String(Date.UTC(2026, 11, 23, 10, 6) / 1000));
  });

  it.each<[string, Row, Parameters<typeof setup>[0]?]>([
    ['Choose what to compare', {}],
    ['Choose what to compare', { campaign_ids: ['20', '21'], ad_set_ids: ['30', '31'] }],
    ['A campaign is listed twice', { campaign_ids: ['20', '20'] }],
    ['together they must be 100', { ad_set_ids: ['30', '31'], split: [50, 40] }],
    ['one share for each ad set', { ad_set_ids: ['30', '31'], split: [40, 30, 30] }],
    ['needs either daily_test_budget_cents', { ad_ids: ['40', '41'] }],
    ['needs either daily_test_budget_cents', { ad_ids: ['40', '41'], daily_test_budget_cents: 1000, lifetime_budget_percentage: 20 }],
    ['Only a test of ads has its own test budget', { ad_set_ids: ['30', '31'], daily_test_budget_cents: 1000 }],
    ['from the same ad set', { ad_ids: ['40', '42'], daily_test_budget_cents: 1000 }],
    ['part of the daily budget of the ads, which is 5000', { ad_ids: ['40', '41'], daily_test_budget_cents: 5001 }],
    ['Pass lifetime_budget_percentage', { ad_ids: ['43', '44'], daily_test_budget_cents: 1000 }],
    ['Pass daily_test_budget_cents', { ad_ids: ['40', '41'], lifetime_budget_percentage: 20 }],
    ['end_time is in the past', { ad_set_ids: ['30', '31'], end_time: '2026-12-01T10:00:00Z' }],
    ['at least a full day', { ad_set_ids: ['30', '31'], end_time: '2026-12-24T09:59:00Z' }],
    ['start_time is in the past. Leave it out to start right away.', { ad_set_ids: ['30', '31'], start_time: '2026-12-23T09:59:00Z' }],
    ['does not belong to the selected ad account', { ad_set_ids: ['30', '31'] }, { objects: { 31: { account_id: '9' } } }],
    ['already archived', { ad_set_ids: ['30', '31'] }, { objects: { 31: { status: 'ARCHIVED' } } }],
    ['is not a Meta campaign', { campaign_ids: ['20', '30'] }],
  ])('refuses before anything is sent: %s', async (message, payload, options) => {
    const own = setup(options);
    await expect(own.provider.previewWrite(own.create(payload), guard)).rejects.toThrow(message);
    expect(own.writes()).toEqual([]);
  });

  it('lists versions, state and the result in the time zone of the account', async () => {
    const creative = study({ id: '502', name: 'Images', type: 'SPLIT_TEST_V2', end_time: '2026-12-22T08:00:00+0000', cells: { data: [{ id: '3', name: 'Cup', treatment_percentage: 50, ad_ids: ['40'] }, { id: '4', name: 'Gone', treatment_percentage: 50, ad_ids: ['49'] }] },
      objectives: { data: [{ id: '9', is_primary: true, results: ['{"high_performer_ids":[120254354558540392],"winner_ad_object_id":null,"winner_confidence":null,"confidence_by_ad_object_id":{"40":0.91,"49":0.2}}'] }] } });
    const own = setup({ studies: [study(), study({ id: '503', start_time: '2026-12-29T08:00:00+0000' }), study({ id: '504', canceled_time: '2026-12-21T08:00:00+0000' }), creative, study({ id: '505', objectives: { data: [{ id: '8', results: ['nothing useful'] }] } })] }), tool = own.tool('meta_list_ab_tests');
    const result = await tool.handler(tool.input.parse({ account_id: account }) as never, {} as never) as { tests: Row[] };
    expect(tool.output!.safeParse(result).success).toBe(true);
    expect(result.tests.map(item => item.state)).toEqual(['running', 'scheduled', 'canceled', 'ended', 'running']);
    expect(result.tests[0]).toEqual({ id: '500', name: 'Audience test', state: 'running', type: 'SPLIT_TEST', start: '20 Dec 2026, 09:00', end: '3 Jan 2027, 09:00', versions: [
      { name: 'A', share_percent: 50, compares: [{ id: '30', name: 'Broad', status: 'ACTIVE' }] }, { name: 'B', share_percent: 50, compares: [{ id: '31', name: 'Lookalike', status: 'ACTIVE' }] }] });
    expect(result.tests[3]).toMatchObject({ versions: [{ compares: [{ id: '40', name: 'Cup', status: 'ACTIVE' }] }, { compares: [{ id: '49' }] }], result: { winner_ids: ['120254354558540392'], confidence_by_id: { 40: 0.91, 49: 0.2 } } });
    expect(result.tests[4]).not.toHaveProperty('result');
  });

  it('renames a test, moves its end and cancels it without touching what it compares', async () => {
    const own = setup(), update = own.operation('meta_update_ab_test', 'update', { test_id: '500', name: 'Renamed', end_time: '2027-01-10T10:00:00+01:00' }), preview = await own.provider.previewWrite(update, guard);
    expect(shown(preview)).toEqual([['Name', 'Audience test', 'Renamed'], ['End', '3 Jan 2027, 09:00', '10 Jan 2027, 10:00 (Europe/Berlin)']]);
    await own.provider.applyWrite(update, guard);
    const cancel = own.operation('meta_cancel_ab_test', 'remove', { test_id: '500' });
    expect((await own.provider.previewWrite(cancel, guard)).review).toMatchObject({ title: 'Cancel A/B test', notices: [expect.stringContaining('keep spending') as string] });
    await own.provider.applyWrite(cancel, guard);
    expect(own.writes()).toEqual([{ method: 'POST', path: '500', body: { name: 'Renamed', end_time: String(Date.UTC(2027, 0, 10, 9) / 1000) } }, { method: 'DELETE', path: '500', body: {} }]);
  });

  it.each<[string, string, Row, Parameters<typeof setup>[0]?]>([
    ['meta_cancel_ab_test', 'The selected ad account has no such test', { test_id: '999' }],
    ['meta_cancel_ab_test', 'has already ended', { test_id: '500' }, { studies: [study({ end_time: '2026-12-22T08:00:00+0000' })] }],
    ['meta_update_ab_test', 'already been canceled', { test_id: '500', name: 'New' }, { studies: [study({ canceled_time: '2026-12-22T08:00:00+0000' })] }],
    ['meta_update_ab_test', 'Pass a new name or a new end_time', { test_id: '500' }],
    ['meta_update_ab_test', 'already has this name and end', { test_id: '500', name: 'Audience test' }],
    ['meta_update_ab_test', 'end_time is in the past', { test_id: '500', end_time: '2026-12-22T08:00:00Z' }],
    ['meta_update_ab_test', 'This test starts on 28 Dec 2026, 09:00. end_time must be at least a full day later.', { test_id: '500', end_time: '2026-12-29T07:59:00Z' }, { studies: [study({ start_time: '2026-12-28T08:00:00+0000' })] }],
  ])('%s refuses: %s', async (tool, message, payload, options) => {
    const own = setup(options);
    await expect(own.provider.previewWrite(own.operation(tool, tool.includes('cancel') ? 'remove' : 'update', payload), guard)).rejects.toThrow(message);
    expect(own.writes()).toEqual([]);
  });

  it('does not report success that Meta did not confirm', async () => {
    const own = setup({ answer: { success: false } });
    await expect(own.provider.applyWrite(own.create({ ad_set_ids: ['30', '31'] }), guard)).rejects.toThrow('did not return the ID');
    await expect(own.provider.applyWrite(own.operation('meta_cancel_ab_test', 'remove', { test_id: '500' }), guard)).rejects.toThrow('did not confirm');
  });
});
