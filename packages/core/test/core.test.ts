import { promises as fs, statSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore } from '../src/credentials/store.js';
import { addRatios, resolveDateRange, rangeDayCount } from '../src/model.js';
import { createMockContext } from './fixtures/mock-provider.js';
import { useTempHome } from './fixtures/temp-home.js';
import { createContext } from '../src/context.js';

let home: string;

beforeEach(() => {
  home = useTempHome();
});

describe('CredentialStore', () => {
  it('round-trips records and keeps the file private (0600)', async () => {
    const store = new CredentialStore();
    await store.set({ provider: 'google', source: 'byo', data: { refresh_token: 'secret' } });
    const record = await store.get('google');
    expect(record?.data.refresh_token).toBe('secret');
    const mode = statSync(path.join(home, 'credentials.json')).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(await store.delete('google')).toBe(true);
    expect(await store.get('google')).toBeUndefined();
  });

  it('keeps every login when several are saved and removed at the same time', async () => {
    const providers = Array.from({ length: 20 }, (_, index) => `p${index}`);
    await new CredentialStore().set({ provider: 'old', source: 'byo', data: {} });
    await Promise.all([new CredentialStore().delete('old'), ...providers.map(provider => new CredentialStore().set({ provider, source: 'byo', data: { refresh_token: provider } }))]);
    expect((await new CredentialStore().list()).map(record => record.data.refresh_token).sort()).toEqual([...providers].sort());
    expect(await fs.readdir(home)).toEqual(['credentials.json']);
  });

  it('keeps the stored logins readable until a new file is complete', async () => {
    const store = new CredentialStore(), write = fs.writeFile;
    await store.set({ provider: 'google', source: 'byo', data: { refresh_token: 'first' } });
    vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (file, _data, options) => { await write(file, '{', options); throw new Error('disk full'); });
    await expect(store.set({ provider: 'google', source: 'byo', data: { refresh_token: 'second' } })).rejects.toThrow('disk full');
    expect((await store.get('google'))?.data.refresh_token).toBe('first');
    await store.set({ provider: 'google', source: 'byo', data: { refresh_token: 'third' } });
    expect((await store.get('google'))?.data.refresh_token).toBe('third');
  });

  it('saves to the file that a link points to', async () => {
    const link = path.join(home, 'credentials.json'), target = path.join(home, 'elsewhere.json');
    await fs.writeFile(target, '{"version":1,"credentials":{}}');
    await fs.symlink(target, link);
    await new CredentialStore().set({ provider: 'google', source: 'byo', data: {} });
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await fs.readFile(target, 'utf8'))).toMatchObject({ credentials: { google: { source: 'byo' } } });
  });

  it('continues after a process that ended while saving', async () => {
    const lock = path.join(home, 'credentials.lock'), minuteAgo = new Date(Date.now() - 60_000);
    await fs.mkdir(lock);
    await fs.utimes(lock, minuteAgo, minuteAgo);
    await new CredentialStore().set({ provider: 'google', source: 'byo', data: {} });
    expect(await new CredentialStore().list()).toHaveLength(1);
  });
});

describe('resolveDateRange', () => {
  const now = new Date('2026-08-05T10:00:00Z');

  it('resolves presets', () => {
    expect(resolveDateRange('yesterday', now)).toEqual({ start: '2026-08-04', end: '2026-08-04' });
    expect(resolveDateRange('last_7_days', now)).toEqual({ start: '2026-07-29', end: '2026-08-04' });
    expect(resolveDateRange('this_month', now)).toEqual({ start: '2026-08-01', end: '2026-08-05' });
  });

  it.each([
    ['America/Los_Angeles', { start: '2026-07-31', end: '2026-07-31' }, '2026-07-01'],
    ['Australia/Sydney', { start: '2026-08-01', end: '2026-08-01' }, '2026-08-01'],
  ])('starts the day in %s when a time zone is given', (timeZone, today, month) => {
    const instant = new Date('2026-08-01T03:00:00Z');
    expect(resolveDateRange('today', instant, timeZone)).toEqual(today);
    expect(resolveDateRange('this_month', instant, timeZone)).toEqual({ start: month, end: today.end });
  });

  it('passes explicit ranges through and counts days inclusively', () => {
    const range = resolveDateRange({ start: '2026-01-01', end: '2026-01-07' }, now);
    expect(rangeDayCount(range)).toBe(7);
  });
});

describe('addRatios', () => {
  it('leaves out a ratio without a denominator', () => {
    expect(addRatios({ spend: 300, impressions: 9000, clicks: 0, conversions: 0, conversion_value: 0 }))
      .toEqual({ spend: 300, impressions: 9000, clicks: 0, conversions: 0, conversion_value: 0, ctr: 0, cpm: 300 / 9, roas: 0 });
  });
});

describe('createContext + ToolRegistry', () => {
  it('says that no ad platform is connected when only analytics sources are', async () => {
    const report = vi.fn();
    const { ctx, registry } = await createContext();
    ctx.providers.register({
      id: 'matomo', capabilities: () => ({ serverDryRun: false, reporting: false }), listAccounts: async () => [], report,
      previewWrite: async () => { throw new Error('unused'); }, applyWrite: async () => { throw new Error('unused'); },
    });
    for (const tool of ['report', 'audit_preview']) {
      await expect(registry.call(tool, {}, ctx)).rejects.toMatchObject({ code: 'NOT_CONNECTED', message: expect.stringContaining('No ad platform is connected') });
    }
    expect(report).not.toHaveBeenCalled();
  });

  it('marks a report as incomplete when a provider had to leave out an account', async () => {
    const { ctx, registry } = await createMockContext();
    vi.spyOn(ctx.providers.get('mock'), 'report').mockResolvedValue({ rows: [], errors: [{ missing: 'Account 2 could not be read.', reason: 'HTTP 403' }] });
    expect(await registry.call('report', {}, ctx)).toMatchObject({ errors: [{ provider: 'mock', message: 'Account 2 could not be read. HTTP 403', missing: 'Account 2 could not be read.' }], summary: { complete: false } });
  });

  it('fails closed when no provider is connected', async () => {
    const { ctx, registry } = await createContext();
    expect(registry.list().some((tool) => tool.name.startsWith('mock_'))).toBe(false);
    await expect(registry.call('accounts_list', {}, ctx)).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
      message: expect.stringContaining('No ad providers are connected'),
    });
  });

  it('can preserve successful reads when another provider fails', async () => {
    const { ctx, registry } = await createMockContext();
    ctx.providers.register({
      id: 'broken',
      capabilities: () => ({ serverDryRun: false }),
      listAccounts: async () => { throw new Error('broken account read'); },
      report: async () => { throw new Error('broken report read'); },
      previewWrite: async () => { throw new Error('unused'); },
      applyWrite: async () => { throw new Error('unused'); },
    });
    const accounts = await registry.call('accounts_list', { continue_on_error: true }, ctx) as {
      accounts: unknown[]; errors: Array<{ provider: string; message: string }>;
    };
    expect(accounts.accounts).toHaveLength(2);
    expect(accounts.errors).toEqual([{ provider: 'broken', message: 'broken account read' }]);

    const report = await registry.call('report', {
      metrics: ['spend'], continue_on_error: true,
    }, ctx) as { rows: unknown[]; errors: Array<{ provider: string; message: string }> };
    expect(report.rows.length).toBeGreaterThan(0);
    expect(report.errors).toEqual([{ provider: 'broken', message: 'broken report read' }]);
    expect(report).toMatchObject({ summary: { scope: 'returned_rows', complete: false } });
  });

  it('summarizes only the rows returned after the global limit', async () => {
    const { ctx, registry } = await createMockContext();
    const result = await registry.call('report', { metrics: ['spend'], limit: 1 }, ctx) as {
      rows: Array<{ metrics: { spend: number } }>; truncated: boolean;
      summary: { complete: boolean; groups: Array<{ row_count: number; metrics: { spend: number } }> };
    };
    expect(result.rows).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(result.summary.complete).toBe(false);
    expect(result.summary.groups).toHaveLength(1);
    expect(result.summary.groups[0]?.row_count).toBe(1);
    expect(result.summary.groups[0]?.metrics.spend).toBe(result.rows[0]?.metrics.spend);
  });

  it('rejects invalid tool input with INVALID_INPUT', async () => {
    const { ctx, registry } = await createMockContext();
    await expect(registry.call('report', { metrics: ['nope'] }, ctx)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('adds account currency without mixing provider identities and preserves upstream truncation', async () => {
    const { ctx, registry } = await createContext();
    const listAccounts = vi.fn(async () => [
      { provider: 'google', id: 'same', name: 'EU', currency: 'EUR' },
      { provider: 'meta', id: 'same', name: 'US', currency: 'USD' },
    ]);
    ctx.providers.register({
      id: 'google', capabilities: () => ({ serverDryRun: true }), listAccounts,
      report: async () => ({ truncated: true, rows: [{ provider: 'google', accountId: 'same', entity: { level: 'campaign', id: 'c', name: 'Campaign' }, metrics: { spend: 100 } }] }),
      previewWrite: async () => { throw new Error('unused'); }, applyWrite: async () => { throw new Error('unused'); },
    });
    const report = await registry.call('report', { metrics: ['spend'] }, ctx);
    expect(report).toMatchObject({ rows: [{ currency: 'EUR' }], truncated: true, errors: [], warnings: [], date_range: 'last_7_days' });
    expect(listAccounts).toHaveBeenCalledOnce();
  });

  it('preserves report data when currency metadata fails without returning raw errors or guessing currency', async () => {
    const { ctx, registry } = await createContext();
    ctx.providers.register({
      id: 'google', capabilities: () => ({ serverDryRun: true }),
      listAccounts: async () => { throw new Error('private diagnostic'); },
      report: async () => ({ rows: [{ provider: 'google', accountId: 'one', entity: { level: 'campaign', id: 'c', name: 'Campaign' }, metrics: { spend: 100 } }] }),
      previewWrite: async () => { throw new Error('unused'); }, applyWrite: async () => { throw new Error('unused'); },
    });
    const report = await registry.call('report', {}, ctx) as { rows: object[]; warnings: unknown[] };
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).not.toHaveProperty('currency');
    expect(report.warnings).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain('private diagnostic');
  });

  it('routes mixed account selections only to matching providers, reuses metadata, and skips empty providers', async () => {
    const { ctx, registry } = await createContext();
    const reports = new Map<string, ReturnType<typeof vi.fn>>();
    const inventories = new Map<string, ReturnType<typeof vi.fn>>();
    for (const [id, accountId] of [['google', '1234567890'], ['meta', '123'], ['snapchat', 'snap-one'], ['reddit', '']]) {
      const listAccounts = vi.fn(async () => accountId ? [{ provider: id!, id: accountId, name: 'Fixture', currency: 'EUR' }] : []);
      const report = vi.fn(async () => ({ rows: [] }));
      reports.set(id!, report); inventories.set(id!, listAccounts);
      ctx.providers.register({ id: id!, capabilities: () => ({ serverDryRun: false }), listAccounts, report,
        previewWrite: async () => { throw new Error('unused'); }, applyWrite: async () => { throw new Error('unused'); } });
    }
    const result = await registry.call('report', { account_ids: ['123-456-7890', '1234567890', 'act_123', 'snap-one'] }, ctx);
    expect(result).toMatchObject({ rows: [], errors: [] });
    expect(reports.get('google')).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['1234567890'] }));
    expect(reports.get('meta')).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['123'] }));
    expect(reports.get('snapchat')).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['snap-one'] }));
    expect(reports.get('reddit')).not.toHaveBeenCalled();
    for (const lookup of inventories.values()) expect(lookup).toHaveBeenCalledOnce();
  });

  it.each([
    ['google', ['123-456-7890', '1234567890', '9'], ['123-456-7890', '9']],
    ['meta', ['1', 'act_1', '1'], ['1']],
    ['snapchat', ['one', 'one'], ['one']],
  ])('reads each %s account once when a request or an audit names it twice', async (id, requested, read) => {
    const { ctx, registry } = await createContext(), report = vi.fn(async () => ({ rows: [] })), unused = async () => { throw new Error('unused'); };
    ctx.providers.register({ id, capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [], report, previewWrite: unused, applyWrite: unused });
    await registry.call('report', { provider: id, account_ids: requested }, ctx);
    await registry.call('audit_preview', { provider: id, account_ids: requested }, ctx);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenNthCalledWith(1, expect.objectContaining({ accountIds: read }));
    expect(report).toHaveBeenNthCalledWith(2, expect.objectContaining({ accountIds: read }));
  });

  it('does not broaden empty or unresolved account selections and retains explicit provider authorization', async () => {
    const { ctx, registry } = await createMockContext();
    const provider = ctx.providers.get('mock');
    const report = vi.spyOn(provider, 'report');
    expect(await registry.call('report', { account_ids: [] }, ctx)).toMatchObject({ rows: [] });
    await expect(registry.call('report', { account_ids: ['outside'] }, ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(report).not.toHaveBeenCalled();
    expect(await registry.call('report', { account_ids: ['mock-1', 'outside'], continue_on_error: true }, ctx)).toMatchObject({ errors: [{ provider: 'core' }] });
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ accountIds: ['mock-1'] }));
    await registry.call('report', { provider: 'mock', account_ids: ['outside'] }, ctx);
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ accountIds: ['outside'] }));
  });

  it('never reports unscoped after inventory failure during cross-provider account routing', async () => {
    const { ctx, registry } = await createMockContext();
    const report = vi.fn(async () => ({ rows: [] }));
    ctx.providers.register({ id: 'broken', capabilities: () => ({ serverDryRun: false }), report,
      listAccounts: async () => { throw new Error('inventory unavailable'); },
      previewWrite: async () => { throw new Error('unused'); }, applyWrite: async () => { throw new Error('unused'); } });
    const result = await registry.call('report', { account_ids: ['mock-1'], continue_on_error: true }, ctx);
    expect(result).toMatchObject({ errors: [{ provider: 'broken', message: 'inventory unavailable' }] });
    expect(report).not.toHaveBeenCalled();
  });

  it('runs the hosted authorization hook after parsing and before the handler', async () => {
    const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
    const { ctx, registry } = await createMockContext({
      authorizeToolCall(tool, input) {
        calls.push({ name: tool.name, input });
        if (input.account_id === 'mock-2') throw new Error('account outside tenant scope');
      },
    });
    await registry.call('mock_list_campaigns', { account_id: 'mock-1' }, ctx);
    expect(calls).toEqual([{ name: 'mock_list_campaigns', input: { account_id: 'mock-1' } }]);
    await expect(registry.call('mock_list_campaigns', { account_id: 'mock-2' }, ctx))
      .rejects.toThrow('account outside tenant scope');
  });

  it('runs the full two-step write through the guarded tool', async () => {
    const { ctx, registry } = await createMockContext();
    const first = (await registry.call(
      'mock_set_budget',
      { account_id: 'mock-1', campaign_id: 'c1', daily_budget_micros: 11_000_000 },
      ctx,
    )) as { status: string; pending_operation_id: string };
    expect(first.status).toBe('pending_validation');

    const second = (await registry.call(
      'mock_set_budget',
      {
        account_id: 'mock-1',
        campaign_id: 'c1',
        daily_budget_micros: 11_000_000,
        pending_operation_id: first.pending_operation_id,
      },
      ctx,
    )) as { status: string };
    expect(second.status).toBe('applied');

    const campaigns = (await registry.call('mock_list_campaigns', { account_id: 'mock-1' }, ctx)) as {
      campaigns: Array<{ id: string; dailyBudgetMicros: number }>;
    };
    expect(campaigns.campaigns.find((c) => c.id === 'c1')?.dailyBudgetMicros).toBe(11_000_000);
  });
});
