import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdportError, AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, trackWriteRequest, type AdProvider, type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from '../src/index.js';

type Row = Record<string, unknown>;
const folders: string[] = [];
const object = (id: string, extra: Partial<CopySource> = {}): CopySource => ({ id, name: `Name ${id}`, active: true, settings: { from: id }, ...extra });

async function setup(change: { target?: Partial<CopyTarget>; tree?: Record<string, Array<{ level: 'ad_group' | 'ad'; source: CopySource }>>; objects?: Record<string, CopySource>; currency?: string } = {}) {
  const objects: Record<string, CopySource> = { c1: object('c1', { budgets: [{ kind: 'daily', micros: 50_000_000, currency: 'EUR' }] }), c2: object('c2', { active: false }), g1: object('g1', { parentId: 'c1' }), a1: object('a1', { parentId: 'g1', active: false }), ...change.objects };
  const tree = change.tree ?? { c1: [{ level: 'ad_group' as const, source: objects.g1! }], g1: [{ level: 'ad' as const, source: objects.a1! }] };
  let next = 0;
  const create = vi.fn(async (_level: CopyLevel, _source: CopySource, _into: CopyInto) => `new${++next}`);
  const read = vi.fn(async (_level: CopyLevel, id: string) => objects[id] ?? Promise.reject(new AdportError('INVALID_INPUT', 'missing')));
  const target: CopyTarget = { platform: 'Reddit', labels: { campaign: 'campaign', ad_group: 'ad group', ad: 'ad' }, read, children: async (_level, source) => tree[source.id] ?? [], create, ...change.target };
  const copies = vi.fn(() => target), refuse = async () => { throw new Error('native write'); };
  const provider: AdProvider = { id: 'reddit', capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [], report: async () => ({ rows: [] }), previewWrite: refuse, applyWrite: refuse, copies, accountMetadata: async () => change.currency ? { currency: change.currency } : {} };
  const dir = await mkdtemp(path.join(tmpdir(), 'adport-copies-'));
  folders.push(dir);
  const engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(dir, 'pending')), new AuditLog(path.join(dir, 'audit')));
  const runtime = await createContext({ engine, providerModules: [{ provider, tools: [] }] });
  const call = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'reddit', account_id: 'acc', ...input }, runtime.ctx) as Promise<Row & { preview: { changes: string[]; budgetDeltas: Row[]; review: { fields: Row[]; notices: string[]; title: string } }; result: { resourceIds: string[]; details: Row; warnings?: string[] } }>;
  return { objects, call, copies, create, read, runtime, run: async (tool: string, input: Row) => call(tool, { ...input, pending_operation_id: (await call(tool, input)).pending_operation_id }) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(folders.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('campaign_duplicate, ad_group_duplicate and ad_duplicate', () => {
  it('previews the whole copy, creates nothing before approval, then copies top down', async () => {
    const own = await setup(), pending = await own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Test' });
    expect(own.create).not.toHaveBeenCalled();
    expect(pending.preview).toMatchObject({ summary: 'Copy Reddit campaign "Name c1" to "Test" (paused)', budgetDeltas: [{ target: 'new campaign "Test" daily budget', toMicros: 50_000_000, currency: 'EUR' }] });
    expect(pending.preview.review).toMatchObject({ title: 'Copy campaign', fields: [{ label: 'Copy of', after: 'Name c1' }, { label: 'Daily budget', after: 50_000_000, format: 'money' }, { label: 'Ad groups', after: '1' }, { label: 'Ads', after: '1' }] });
    expect(pending.preview.review.notices[0]).toContain('starts paused, so nothing runs');
    const done = await own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Test', pending_operation_id: pending.pending_operation_id });
    expect(own.create.mock.calls.map(([level, source, into]) => [level, source.id, into])).toEqual([
      ['campaign', 'c1', { name: 'Test', active: false }], ['ad_group', 'g1', { name: 'Name g1', active: true, parentId: 'new1' }], ['ad', 'a1', { name: 'Name a1', active: false, parentId: 'new2' }]]);
    expect(done.result).toMatchObject({ resourceIds: ['new1', 'new2', 'new3'], details: { campaign_id: 'new1', status: 'paused' } });
    expect(own.copies).toHaveBeenCalledWith('acc');
  });

  it('executes the rechecked budget without reading a different plan after approval', async () => {
    let reads = 0;
    const own = await setup({ target: { read: async () => object('c1', {
      budgets: [{ kind: 'daily', micros: ++reads > 2 ? 90_000_000 : 50_000_000, currency: 'EUR' }],
    }) } });
    await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Copy', include: 'nothing' });
    expect(own.create.mock.calls[0]![1].budgets?.[0]?.micros).toBe(50_000_000);
    expect(reads).toBe(2);
  });

  it('copies as deep as asked', async () => {
    const own = await setup();
    await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'A', include: 'nothing' });
    expect(own.create).toHaveBeenCalledTimes(1);
    await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'B', include: 'ad_groups' });
    expect(own.create.mock.calls.slice(1).map(([level]) => level)).toEqual(['campaign', 'ad_group']);
  });

  it('puts an ad group into another campaign and says when that campaign is on', async () => {
    const own = await setup({ target: { fits: () => ['Check the goal.'] } });
    const { preview } = await own.call('ad_group_duplicate', { ad_group_id: 'g1' });
    expect(preview.review.notices).toEqual(expect.arrayContaining(['Check the goal.', 'Campaign "Name c1" is on. The copy can start running as soon as you turn it on.']));
    const moved = await own.run('ad_group_duplicate', { ad_group_id: 'g1', to_campaign_id: 'c2' });
    expect(own.create.mock.calls[0]).toMatchObject(['ad_group', { id: 'g1' }, { name: 'Name g1 - Copy', active: false, parentId: 'c2' }]);
    expect(moved.preview.review.fields).toContainEqual({ label: 'Campaign', after: 'Name c2' });
    await expect(own.call('ad_duplicate', { ad_id: 'a1', to_campaign_id: 'c2' })).rejects.toThrow('to_ad_group_id');
  });

  it('keeps future dates, moves a past start and asks for new dates after the end', async () => {
    const dated = (schedule: CopySource['schedule']) => setup({ objects: { g1: object('g1', { parentId: 'c1', schedule }) } });
    let own = await dated({ start: '2026-12-01T00:00:00Z', end: '2027-02-01T00:00:00Z' });
    await own.run('ad_group_duplicate', { ad_group_id: 'g1' });
    expect(own.create.mock.calls[0]![2]).toEqual({ name: 'Name g1 - Copy', active: false, parentId: 'c1', end: '2027-02-01T00:00:00Z' });
    own = await dated({ start: '2027-01-01T00:00:00Z', end: null });
    await own.run('ad_group_duplicate', { ad_group_id: 'g1' });
    expect(own.create.mock.calls[0]![2]).toMatchObject({ start: '2027-01-01T00:00:00Z', end: null });
    own = await dated({ start: '2026-11-01T00:00:00Z', end: '2026-12-01T00:00:00Z' });
    await expect(own.call('ad_group_duplicate', { ad_group_id: 'g1' })).rejects.toThrow('has already ended. Pass a later end_time for the copy.');
    await expect(own.call('ad_group_duplicate', { ad_group_id: 'g1', start_time: '2027-03-01T00:00:00Z', end_time: '2027-02-01T00:00:00Z' })).rejects.toThrow('end before it starts. Pass a later end_time for the copy.');
    await own.run('ad_group_duplicate', { ad_group_id: 'g1', end_time: null });
    expect(own.create.mock.calls[0]![2]).toMatchObject({ end: null });
    await expect(own.call('ad_duplicate', { ad_id: 'a1', end_time: null })).rejects.toThrow('do not apply');
  });

  it.each([['an end date', { schedule: { end: null } }], ['the targeting', { settings: { from: 'g1', targeting: 'other' } }], ['the status', { active: false }]])('asks again when %s of a part changed after the preview', async (_what, change) => {
    const g1 = object('g1', { parentId: 'c1', schedule: { end: '2027-02-01T00:00:00Z' } }), own = await setup({ objects: { g1 } });
    const { pending_operation_id } = await own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Test' });
    Object.assign(g1, change);
    await expect(own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Test', pending_operation_id })).rejects.toThrow(/changed/);
    expect(own.create).not.toHaveBeenCalled();
  });

  it('reports what could not be copied and leaves out what was inside', async () => {
    const own = await setup();
    own.create.mockImplementation(async level => { if (level === 'ad_group') throw new AdportError('PROVIDER_ERROR', 'Bid too low'); return 'n'; });
    const { result } = await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Test' });
    expect(result.warnings![0]).toContain('Not copied: 1 of 1 ad group and 1 of 1 ad.');
    expect(result.details.failed).toMatchObject([{ source_id: 'g1', message: 'Bid too low' }, { source_id: 'a1', message: 'Its ad group was not copied.' }]);
  });

  const refused = (message: string) => { trackWriteRequest()(['INVALID_REQUEST']); throw new AdportError('PROVIDER_ERROR', message); };
  const sent = (message: string, details?: unknown) => { trackWriteRequest(); throw new AdportError('PROVIDER_ERROR', message, details); };
  it.each<[string, () => never, number, string, boolean]>([
    ['refuses every ad', () => refused('The ad was disapproved'), 4, 'The ad was disapproved', false],
    ['limits the requests', () => refused('HTTP 429'), 3, 'HTTP 429', false],
    ['limits the requests like Meta', () => refused('User request limit reached'), 3, 'User request limit reached', false],
    ['limits the requests like TikTok', () => refused('TikTok API error 40016: Requests made too frequently.'), 3, 'TikTok API error 40016: Requests made too frequently.', false],
    ['limits the requests like Microsoft', () => refused('117 CallRateExceeded'), 3, '117 CallRateExceeded', false],
    ['gives no clear answer', () => sent('HTTP 200 without an ID'), 3, 'This copy may exist. HTTP 200 without an ID', true],
    ['drops the connection', () => { trackWriteRequest(); throw new TypeError('fetch failed'); }, 3, 'This copy may exist. Reddit did not confirm it.', true],
    ['created only a part', () => sent('Ad 7 was created without its link.', { resource_ids: ['7'] }), 3, 'Ad 7 was created without its link.', true],
    ['fails before anything is sent', () => { throw new AdportError('PROVIDER_ERROR', 'The creative was not found'); }, 4, 'The creative was not found', false],
  ])('stops the ads of an ad group only for a reason that concerns the next ad: the platform %s', async (_what, fail, tries, message, unclear) => {
    const ads = ['x1', 'x2', 'x3', 'x4'].map(id => ({ level: 'ad' as const, source: object(id) }));
    const own = await setup({ tree: { c1: [{ level: 'ad_group', source: object('g1') }, { level: 'ad_group', source: object('g2') }], g1: ads } });
    own.create.mockImplementation(async level => { if (level === 'ad') fail(); trackWriteRequest(); return 'n'; });
    const { result } = await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Test' }), failed = result.details.failed as Row[];
    expect(own.create.mock.calls.map(([, source]) => source.id)).toEqual(['c1', 'g1', ...ads.slice(0, tries).map(ad => ad.source.id), 'g2']);
    expect(failed.map(item => item.message)).toEqual([...Array<string>(tries).fill(message), ...Array<string>(4 - tries).fill('Skipped because three copies in a row failed.')]);
    expect(result.warnings![0]!.includes(`${tries} of them may exist all the same, so check Reddit first.`)).toBe(unclear);
  });

  it('says what every bid is', async () => {
    const own = await setup({ objects: { g1: object('g1', { parentId: 'c1', budgets: [{ kind: 'bid', label: 'target CPA', micros: 9_000_000 }, { kind: 'bid', micros: 1_000_000 }] }) } });
    const { preview } = await own.call('ad_group_duplicate', { ad_group_id: 'g1', name: 'Copy' });
    expect(preview.budgetDeltas).toEqual([{ target: 'new ad group "Copy" target CPA', kind: 'bid', toMicros: 9_000_000 }, { target: 'new ad group "Copy" bid', kind: 'bid', toMicros: 1_000_000 }]);
    expect(preview.review.fields.filter(field => field.format === 'money').map(field => field.label)).toEqual(['Target CPA', 'Bid']);
  });

  it('lets the platform check dates before approval, and never calls something paused that cannot be', async () => {
    const check = vi.fn((_level: CopyLevel, _source: CopySource, into: Omit<CopyInto, 'parentId'>) => { if (into.end === null) throw new AdportError('INVALID_INPUT', 'Needs an end'); });
    const own = await setup({ target: { check, alwaysOn: ['ad'] }, objects: { g1: object('g1', { parentId: 'c2', schedule: { end: '2027-02-01T00:00:00Z' } }), g2: object('g2') } });
    await expect(own.call('ad_group_duplicate', { ad_group_id: 'g1', end_time: null })).rejects.toThrow('Needs an end');
    const { preview, result } = await own.run('ad_duplicate', { ad_id: 'a1', to_ad_group_id: 'g2' });
    expect(JSON.stringify([preview, result])).not.toMatch(/paused/);
  });

  it('refuses more than 50 objects', async () => {
    const own = await setup({ tree: { c1: Array.from({ length: 50 }, (_, index) => ({ level: 'ad_group' as const, source: object(`g${index}`) })) } });
    await expect(own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Test' })).rejects.toThrow('up to 50 objects');
  });

  it('names a renamed original as the reason, not its amounts, and shows the currency of the account', async () => {
    const own = await setup({ objects: { c1: object('c1', { budgets: [{ kind: 'daily', micros: 5_000_000 }] }), g1: object('g1', { parentId: 'c1', budgets: [{ kind: 'bid', micros: 1_000_000 }] }) }, currency: 'EUR' });
    const first = await own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Copy' });
    expect(first.preview.review.fields.filter(field => field.format === 'money')).toEqual([expect.objectContaining({ currency: 'EUR' }), expect.objectContaining({ currency: 'EUR' })]);
    own.objects.g1!.name = 'Renamed';
    await expect(own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Copy', pending_operation_id: first.pending_operation_id })).rejects.toThrow('The current values changed after preview');
    expect(own.create).not.toHaveBeenCalled();
  });

  it('is only offered where the platform can be read for it', async () => {
    const bare = await createContext({ providerModules: [{ provider: { id: 'reddit', capabilities: () => ({ serverDryRun: false }) } as AdProvider, tools: [] }] });
    expect(bare.registry.list().some(tool => tool.name === 'campaign_duplicate')).toBe(false);
  });
});
