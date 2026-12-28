import path from 'node:path';
import { chmod, readdir } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { AuditRunner, FindingsStore, type Report } from '@adport/core';
import { createMockContext } from './fixtures/mock-provider.js';
import { useTempHome } from './fixtures/temp-home.js';

let home: string;
beforeEach(() => {
  home = useTempHome();
});

it('reports a findings folder that cannot be read instead of an empty list', async () => {
  const store = new FindingsStore();
  expect(await store.list()).toEqual([]);
  writeFileSync(path.join(process.env.ADPORT_HOME!, 'findings'), '');
  await expect(store.list()).rejects.toMatchObject({ code: 'ENOTDIR' });
});

const unused = {
  capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [],
  previewWrite: async () => { throw new Error('unused'); }, applyWrite: async () => { throw new Error('unused'); },
};

describe('AuditRunner + core-performance pack', () => {
  it.each([
    { missing: 'conversions', metrics: { spend: 300 } },
    { missing: 'ROAS', metrics: { spend: 300, conversions: 10, conversion_value: 100 } },
  ])('does not invent a performance finding when $missing is unavailable', async ({ metrics }) => {
    const { ctx } = await createMockContext();
    vi.spyOn(ctx.providers.get('mock'), 'report').mockResolvedValue({ rows: [{
      provider: 'mock', accountId: 'mock-1', entity: { level: 'campaign', id: 'c1', name: 'Incomplete metrics', status: 'ENABLED' }, metrics,
    }] });
    const result = await new AuditRunner(ctx.providers).run({ persist: false });
    expect(result.findings).toEqual([]);
    expect(await new FindingsStore().list()).toEqual([]);
  });

  it.each([
    { roas: 0, value: 0.1, expected: 1 },
    { roas: 0.5, value: 150, expected: 1 },
    { roas: 1, value: 300, expected: 0 },
  ])('keeps reported ROAS $roas distinct from unavailable ROAS', async ({ roas, value, expected }) => {
    const { ctx } = await createMockContext();
    vi.spyOn(ctx.providers.get('mock'), 'report').mockResolvedValue({ rows: [{
      provider: 'mock', accountId: 'mock-1', entity: { level: 'campaign', id: 'c1', name: 'Reported return', status: 'ENABLED' },
      metrics: { spend: 300, conversions: 10, conversion_value: value, roas },
    }] });
    const result = await new AuditRunner(ctx.providers).run({ persist: false });
    expect(result.findings.filter(finding => finding.ruleId === 'negative-roas')).toHaveLength(expected);
  });

  it.each([
    { cpas: [10, 10, 30, 70], found: ['"c4" CPA 70 EUR vs account median 20 EUR'] },
    { cpas: [10, 20, 30, 100], found: ['"c4" CPA 100 EUR vs account median 25 EUR'] },
    { cpas: [10, 10, 24, 100, 100], paused: 'c5', found: ['"c4" CPA 100 EUR vs account median 24 EUR'] },
  ])('compares active campaigns with the median of all CPAs $cpas', async ({ cpas, paused, found }) => {
    const { ctx } = await createMockContext();
    vi.spyOn(ctx.providers.get('mock'), 'report').mockResolvedValue({ rows: cpas.map((cpa, index) => {
      const id = `c${index + 1}`;
      return { provider: 'mock', accountId: 'mock-1', entity: { level: 'campaign' as const, id, name: id, status: id === paused ? 'PAUSED' : 'ENABLED' }, metrics: { spend: cpa, conversions: 1, cpa } };
    }) });
    const { findings } = await new AuditRunner(ctx.providers).run({ persist: false });
    expect(findings.filter(finding => finding.ruleId === 'cpa-outlier').map(finding => finding.title)).toEqual(found);
  });

  const wasted = (entity: object, row: object = {}) => ({ rows: [{
    provider: 'mock', accountId: 'mock-1', entity: { level: 'campaign' as const, id: 'c1', name: 'Wasted', ...entity }, metrics: { spend: 300, conversions: 0 }, ...row,
  }] });

  it.each(['PAUSED', 'paused', 'BudgetPaused', 'OPERATION_DISABLED', 'REMOVED', 'DELETED', 'CLOSED', 'ARCHIVED', 'ENDED', 'COMPLETED', 'CANCELED'])('does not call a %s campaign active', async (status) => {
    const { ctx } = await createMockContext();
    vi.spyOn(ctx.providers.get('mock'), 'report').mockResolvedValue(wasted({ status }));
    expect((await new AuditRunner(ctx.providers).run({ persist: false })).findings).toEqual([]);
  });

  it.each([
    { status: 'ENABLED', pause: true }, { status: 'ENDING_SOON', pause: true }, { status: undefined, pause: false },
  ])('proposes a pause for status $status: $pause', async ({ status, pause }) => {
    const { ctx } = await createMockContext();
    vi.spyOn(ctx.providers.get('mock'), 'report').mockResolvedValue(wasted({ status }));
    const [finding] = (await new AuditRunner(ctx.providers).run({ persist: false })).findings;
    expect(finding).toMatchObject({ ruleId: 'zero-conversion-spend' });
    expect(finding!.proposedAction !== undefined).toBe(pause);
  });

  it.each([
    { currency: 'JPY', spend: 300, severity: undefined },
    { currency: 'JPY', spend: 30_000, severity: 'critical' },
    { currency: 'EUR', spend: 300, severity: 'critical' },
  ])('rates $spend $currency as $severity', async ({ currency, spend, severity }) => {
    const { ctx } = await createMockContext();
    const provider = ctx.providers.get('mock');
    // The row has no currency, so it comes from the account.
    vi.spyOn(provider, 'listAccounts').mockResolvedValue([{ provider: 'mock', id: 'mock-1', name: 'Shop', currency }]);
    vi.spyOn(provider, 'report').mockResolvedValue(wasted({ status: 'ENABLED' }, { metrics: { spend, conversions: 0 } }));
    const { findings } = await new AuditRunner(ctx.providers).run({ persist: false });
    expect(findings.map((finding) => [finding.severity, finding.title])).toEqual(severity ? [[severity, `"Wasted" spent ${spend} ${currency} with 0 conversions`]] : []);
  });

  it('checks the other platforms when one fails, and names the one that failed', async () => {
    const { ctx, registry } = await createMockContext();
    const report = vi.fn(async (): Promise<Report> => { throw new Error('Rate limit reached.'); });
    ctx.providers.register({ ...unused, id: 'broken', report });
    vi.spyOn(ctx.providers.get('mock'), 'report').mockResolvedValue({ ...wasted({ status: 'ENABLED' }), truncated: true, errors: [{ missing: 'Account 2 could not be read.', reason: 'HTTP 403' }] });
    expect(await registry.call('audit_preview', {}, ctx)).toMatchObject({
      evaluatedAccounts: 1, findings: [{ provider: 'mock' }],
      errors: [{ provider: 'mock', message: 'Account 2 could not be read. HTTP 403', missing: 'Account 2 could not be read.' }, { provider: 'mock', message: expect.stringContaining('some were not checked') }, { provider: 'broken', message: 'Rate limit reached.' }],
    });
    await expect(registry.call('audit_preview', { provider: 'broken' }, ctx)).rejects.toThrow('Rate limit reached.');
  });

  it('sends each requested account only to its own platform', async () => {
    const { ctx, registry } = await createMockContext();
    const other = vi.fn(async (): Promise<Report> => ({ rows: [] }));
    ctx.providers.register({ ...unused, id: 'google', report: other });
    const report = vi.spyOn(ctx.providers.get('mock'), 'report');
    await registry.call('audit_preview', { account_ids: ['mock-1'] }, ctx);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['mock-1'] }));
    expect(other).not.toHaveBeenCalled();
    await expect(registry.call('audit_preview', { account_ids: ['outside'] }, ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('finds the zero-conversion campaign and proposes a pause action', async () => {
    const { ctx } = await createMockContext();
    const runner = new AuditRunner(ctx.providers);
    const result = await runner.run({ dateRange: 'last_30_days' });

    const zombie = result.findings.find((f) => f.ruleId === 'zero-conversion-spend');
    expect(zombie).toBeDefined();
    expect(zombie!.entity.name).toBe('Legacy Retargeting');
    expect(zombie!.severity).toBe('critical'); // ~8.64/day * 30 days >> 3x threshold
    expect(zombie!.proposedAction).toEqual({
      tool: 'mock_set_campaign_status',
      input: { account_id: 'mock-1', campaign_id: 'c4', status: 'PAUSED' },
    });
    // Findings persist to disk (durable across restarts).
    const stored = await new FindingsStore().get(zombie!.id);
    expect(stored?.status).toBe('open');
    expect(result.counts.critical).toBeGreaterThanOrEqual(1);
  });

  it('does not reopen dismissed findings on later runs', async () => {
    const { ctx, registry } = await createMockContext();
    const first = await new AuditRunner(ctx.providers).run({});
    const finding = first.findings.find((f) => f.ruleId === 'zero-conversion-spend')!;

    await registry.call('recommendation_dismiss', { finding_id: finding.id }, ctx);
    const second = await new AuditRunner(ctx.providers).run({});
    expect(second.findings.find((f) => f.id === finding.id)).toBeUndefined();
    expect((await new FindingsStore().get(finding.id))!.status).toBe('dismissed');
  });
});

describe('FindingsStore', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reports a folder that it cannot read instead of an empty list', async () => {
    const { ctx } = await createMockContext();
    const { findings } = await new AuditRunner(ctx.providers).run({});
    const dir = path.join(home, 'findings');
    await chmod(dir, 0o000);
    try {
      await expect(new FindingsStore().list()).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      await chmod(dir, 0o700);
    }
    expect(await new FindingsStore().list()).toHaveLength(findings.length);
  });

  it('uses file names that Windows allows', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
    const { ctx } = await createMockContext();
    const { findings } = await new AuditRunner(ctx.providers).run({});
    for (const name of await readdir(path.join(home, 'findings'))) expect(name).toMatch(/^[^<>:"/\\|?*]+$/);
    expect(await new FindingsStore().get(findings[0]!.id)).toEqual(findings[0]);
  });
});

describe('recommendation tools', () => {
  it('returns an actionable input error for a nonexistent dismissal without writing', async () => {
    const { ctx, registry } = await createMockContext();
    const store = new FindingsStore();
    ctx.findings = store;
    const setStatus = vi.spyOn(store, 'setStatus');
    await expect(registry.call('recommendation_dismiss', { finding_id: 'missing-finding' }, ctx))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', message: 'Finding not found: missing-finding' });
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('previews audit findings without persisting them', async () => {
    const { ctx, registry } = await createMockContext();
    const result = (await registry.call('audit_preview', {}, ctx)) as { findings: Array<{ id: string }> };
    expect(result.findings.length).toBeGreaterThan(0);
    expect(await new FindingsStore().get(result.findings[0]!.id)).toBeUndefined();
  });

  it('applies a proposed action through the two-step policy gate and marks the finding applied', async () => {
    const { ctx, registry } = await createMockContext();
    await registry.call('audit_run', {}, ctx);

    const listed = (await registry.call('recommendations_list', {}, ctx)) as {
      findings: Array<{ id: string; ruleId: string }>;
    };
    const finding = listed.findings.find((f) => f.ruleId === 'zero-conversion-spend')!;

    // Step 1: validate to get the dry-run preview + pending token.
    const first = (await registry.call('recommendation_apply', { finding_id: finding.id }, ctx)) as {
      result: { status: string; pending_operation_id: string };
    };
    expect(first.result.status).toBe('pending_validation');

    // Step 2: apply with the token. The campaign pauses, finding flips to applied.
    const second = (await registry.call(
      'recommendation_apply',
      { finding_id: finding.id, pending_operation_id: first.result.pending_operation_id },
      ctx,
    )) as { result: { status: string } };
    expect(second.result.status).toBe('applied');
    expect((await new FindingsStore().get(finding.id))!.status).toBe('applied');

    const campaigns = (await registry.call('mock_list_campaigns', { account_id: 'mock-1' }, ctx)) as {
      campaigns: Array<{ id: string; status: string }>;
    };
    expect(campaigns.campaigns.find((c) => c.id === 'c4')!.status).toBe('PAUSED');
  });
});
