import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdportError } from '../src/errors.js';
import { AuditLog } from '../src/policy/audit.js';
import { runChangeSet, type ChangeSet, type ChangeSetItem } from '../src/policy/change-set.js';
import { PolicyEngine, type ChangeReviewer } from '../src/policy/engine.js';
import { PendingStore } from '../src/policy/pending.js';
import { policySchema } from '../src/policy/policy.js';
import { writePlanFor, budgetKind, type WriteOperation } from '../src/provider.js';
import { MockProvider } from './fixtures/mock-provider.js';
import { useTempHome } from './fixtures/temp-home.js';

let provider: MockProvider, audit: AuditLog;
beforeEach(() => {
  useTempHome();
  provider = new MockProvider(); audit = new AuditLog();
});

const engineWith = (policy: Record<string, unknown> = {}, reviewer?: ChangeReviewer) =>
  new PolicyEngine(policySchema.parse(policy), new PendingStore(), audit, {}, reviewer);
const child = (tool: string, accountId: string, id: string, payload: Record<string, unknown>): ChangeSetItem => ({
  provider, target: `campaign ${id}`, op: { tool, provider: 'mock', accountId, kind: 'update', payload: { campaign_id: id, ...payload } },
});
const pause = (id: string, account = 'mock-1') => child('mock_set_campaign_status', account, id, { status: 'PAUSED' });
const budget = (id: string, micros: number, account = 'mock-1') => child('mock_set_budget', account, id, { daily_budget_micros: micros });
const setOf = (...items: ChangeSetItem[]): ChangeSet => ({ items, compose: async previews => ({ summary: `${previews.length} changes`, changes: previews.map(preview => preview.summary) }) });
const operation = (items: readonly ChangeSetItem[]): WriteOperation => ({
  tool: 'campaigns_bulk_update', provider: 'multiple', accountId: 'multiple', kind: 'update', payload: { changes: items.map(item => item.op) },
});
const campaign = (id: string, account = 'mock-1') => provider.listCampaigns(account).find(value => value.id === id)!;

it('keeps each rechecked batch plan separate and consumes it exactly once', async () => {
  const engine = engineWith(), set = setOf(pause('c1'), pause('c2')), op = operation(set.items);
  const preview = provider.previewWrite.bind(provider);
  let builds = 0;
  provider.previewWrite = async (item, guard) => {
    await writePlanFor(guard, async () => ({ id: item.payload.campaign_id, build: ++builds }));
    return preview(item, guard);
  };
  const executed: unknown[] = [];
  provider.applyWrite = async (item, guard) => {
    const rebuild = async () => ({ id: item.payload.campaign_id, build: ++builds });
    executed.push(await writePlanFor(guard, rebuild));
    await expect(writePlanFor(guard, rebuild)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
    return { applied: true, resourceIds: [] };
  };
  await engine.applySet(op, set, (await engine.validateSet(op, set)).pendingOperationId);
  expect(builds).toBe(4);
  expect(executed).toEqual([{ id: 'c1', build: 3 }, { id: 'c2', build: 4 }]);
});

it('tells providers that the second reading belongs to an approved change', async () => {
  const engine = engineWith(), read = vi.spyOn(provider, 'previewWrite'), one = budget('c1', 12_000_000), set = setOf(pause('c1'), pause('c2')), op = operation(set.items);
  await engine.apply(provider, one.op, (await engine.validate(provider, one.op)).pendingOperationId);
  await engine.applySet(op, set, (await engine.validateSet(op, set)).pendingOperationId);
  expect(read.mock.calls.map(([, guard]) => guard.applying)).toEqual([undefined, true, undefined, undefined, true, true]);
});

describe('checking rules once more after an apply has started', () => {
  const allowed = { violations: [], notices: [] };
  it('stops an increase that no longer fits next to one that started earlier, without calling the platform', async () => {
    const reviewer = vi.fn<ChangeReviewer>(async (_changes, startedBy) => startedBy ? { violations: [{ change: 0, reason: 'The budget is taken.' }], notices: [] } : allowed);
    const engine = engineWith({}, reviewer), { op } = budget('c1', 12_000_000), before = campaign('c1').dailyBudgetMicros;
    const { pendingOperationId } = await engine.validate(provider, op);
    await expect(engine.apply(provider, op, pendingOperationId)).rejects.toMatchObject({ code: 'POLICY_VIOLATION', message: expect.stringContaining('The budget is taken. The approval was consumed and nothing was changed.'), details: { approval_consumed: true, apply_state: 'NOT_STARTED' } });
    expect(campaign('c1').dailyBudgetMicros).toBe(before);
    expect(reviewer.mock.calls.map(([, startedBy]) => startedBy)).toEqual([undefined, undefined, pendingOperationId]);
    expect((await audit.read()).slice(1)).toMatchObject([
      { event: 'note', pendingId: pendingOperationId, details: { phase: 'apply_started', budgets: [{ provider: 'mock', accountId: 'mock-1', budgetDeltas: [{ toMicros: 12_000_000 }] }] } },
      { event: 'rejected', pendingId: pendingOperationId, details: { outcome: 'NOT_STARTED' } },
    ]);
    await expect(engine.apply(provider, op, pendingOperationId)).rejects.toMatchObject({ code: 'PENDING_NOT_FOUND' });
  });

  it('does the same for a set, and stops when the rules cannot be read', async () => {
    const engine = engineWith({}, async (_changes, startedBy) => { if (startedBy) throw new Error('database down'); return allowed; });
    const set = setOf(pause('c1'), budget('c2', 26_000_000)), op = operation(set.items);
    const { pendingOperationId } = await engine.validateSet(op, set);
    await expect(engine.applySet(op, set, pendingOperationId)).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringContaining('could not be checked again'), details: { apply_state: 'NOT_STARTED' } });
    expect(campaign('c1').status).toBe('ENABLED');
  });

  it('asks only when a daily budget goes up', async () => {
    const reviewer = vi.fn<ChangeReviewer>(async () => allowed), engine = engineWith({}, reviewer);
    for (const { op } of [pause('c1'), budget('c1', 9_000_000)]) {
      const { pendingOperationId } = await engine.validate(provider, op);
      await engine.apply(provider, op, pendingOperationId);
    }
    expect(reviewer.mock.calls.every(([, startedBy]) => startedBy === undefined)).toBe(true);
  });
});

describe('one approval for several changes', () => {
  it('previews every change, then applies and audits each one under the same approval', async () => {
    const set = setOf(pause('c1'), budget('c2', 21_000_000), budget('c3', 6_000_000, 'mock-2')), op = operation(set.items);
    const before = campaign('c2').dailyBudgetMicros;
    const engine = engineWith({ max_budget_delta_pct: null });
    const { pendingOperationId, preview } = await engine.validateSet(op, set);
    expect(preview).toMatchObject({ summary: '3 changes', serverValidated: false, budgetDeltas: [{ fromMicros: before, toMicros: 21_000_000 }, { fromMicros: 5_000_000, toMicros: 6_000_000 }] });
    expect(campaign('c1').status).toBe('ENABLED');

    const { result } = await engine.applySet(op, set, pendingOperationId);
    expect(result).toMatchObject({ applied: true, resourceIds: ['c1', 'c2', 'c3'], details: { counts: { applied: 3, failed: 0, not_attempted: 0 } } });
    expect(result.warnings).toBeUndefined();
    expect([campaign('c1').status, campaign('c2').dailyBudgetMicros, campaign('c3', 'mock-2').dailyBudgetMicros]).toEqual(['PAUSED', 21_000_000, 6_000_000]);

    const entries = await audit.read();
    expect(entries.map(entry => entry.event)).toEqual(['validated', 'note', 'applied', 'applied', 'applied', 'applied']);
    expect(entries.every(entry => entry.pendingId === pendingOperationId)).toBe(true);
    expect(entries.filter(entry => (entry.details as { change?: number } | undefined)?.change)).toEqual(expect.arrayContaining([
      expect.objectContaining({ tool: 'mock_set_budget', accountId: 'mock-2', details: { budgetDeltas: [expect.objectContaining({ target: expect.stringContaining('daily budget') })], resourceIds: ['c3'], change: 3, changes: 3 } }),
    ]));
    expect(entries.at(-1)).toMatchObject({ event: 'applied', tool: 'campaigns_bulk_update', details: { counts: { applied: 3 } } });
    await expect(engine.applySet(op, set, pendingOperationId)).rejects.toMatchObject({ code: 'PENDING_NOT_FOUND' });
  });

  it('names every problem at once and leaves nothing to approve', async () => {
    const set = setOf(pause('c1'), budget('c2', 900_000_000), pause('missing'));
    const engine = engineWith();
    const error = await engine.validateSet(operation(set.items), set).catch(value => value) as AdportError;
    expect(error).toMatchObject({ code: 'POLICY_VIOLATION', details: { problems: [
      { change: 2, target: 'campaign c2', reason: expect.stringContaining('25% budget-delta cap') },
      { change: 3, target: 'campaign missing', reason: expect.stringContaining('unknown campaign') },
    ] } });
    expect(error.message).toContain('2 of 3 changes cannot be previewed');
    expect((await audit.read()).map(entry => entry.event)).toEqual(['rejected']);
  });

  it('blocks the whole set when one change touches a protected account, before reading any platform', async () => {
    const set = setOf(pause('c1'), pause('c3', 'mock-2')), read = vi.spyOn(provider, 'previewWrite');
    await expect(engineWith({ protected_accounts: ['mock-2'] }).validateSet(operation(set.items), set)).rejects.toMatchObject({ code: 'POLICY_VIOLATION', message: expect.stringContaining('Account mock-2 is protected') });
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects two budgets that resolve to one shared budget', async () => {
    const original = provider.previewWrite.bind(provider);
    vi.spyOn(provider, 'previewWrite').mockImplementation(async (...args) => { const preview = await original(...args); return { ...preview, budgetDeltas: preview.budgetDeltas.map(delta => ({ ...delta, resource: 'shared-1' })) }; });
    const set = setOf(budget('c1', 11_000_000), budget('c2', 21_000_000));
    await expect(engineWith({ max_budget_delta_pct: null }).validateSet(operation(set.items), set)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('same shared budget as change 1') });
  });

  it('keeps going after one platform refusal and reports it without claiming success', async () => {
    const set = setOf(pause('c1'), pause('c2'), pause('c3', 'mock-2')), op = operation(set.items), engine = engineWith();
    const { pendingOperationId } = await engine.validateSet(op, set);
    const original = provider.applyWrite.bind(provider);
    vi.spyOn(provider, 'applyWrite').mockImplementation(async (value, guard) => {
      if (value.payload.campaign_id === 'c2') throw new AdportError('PROVIDER_ERROR', 'Campaign is locked');
      return original(value, guard);
    });
    const { result } = await engine.applySet(op, set, pendingOperationId);
    expect(result).toMatchObject({ resourceIds: ['c1', 'c3'], details: { counts: { applied: 2, failed: 1, not_attempted: 0 }, changes: [
      { change: 1, status: 'applied' }, { change: 2, status: 'failed', target: 'campaign c2', message: 'Campaign is locked' }, { change: 3, status: 'applied' },
    ] } });
    expect(result.warnings).toEqual(['1 of 3 changes were not confirmed. Check their current state before trying again.']);
    const entries = await audit.read();
    expect(entries).toEqual(expect.arrayContaining([expect.objectContaining({ event: 'note', details: expect.objectContaining({ phase: 'apply_failed', outcome: 'UNCONFIRMED', change: 2 }) })]));
    expect(entries.at(-1)!.summary).toContain('2 of 3 changes applied');
    expect(JSON.stringify(entries)).not.toContain('Campaign is locked');
  });

  it('never reports a set as applied when no change was confirmed', async () => {
    const set = setOf(pause('c1'), pause('c2')), op = operation(set.items), engine = engineWith();
    const { pendingOperationId } = await engine.validateSet(op, set);
    vi.spyOn(provider, 'applyWrite').mockRejectedValue(new Error('https://private.invalid?token=secret'));
    const error = await engine.applySet(op, set, pendingOperationId).catch(value => value);
    expect(error).toMatchObject({ code: 'PROVIDER_ERROR', details: { approval_consumed: true, apply_state: 'UNCONFIRMED', counts: { applied: 0, failed: 2 } } });
    expect(JSON.stringify(error.toJSON())).not.toContain('private.invalid');
    expect((await audit.read()).some(entry => entry.event === 'applied')).toBe(false);
  });

  it('starts nothing when one change became invalid after the preview', async () => {
    const set = setOf(budget('c1', 11_000_000), pause('c2')), op = operation(set.items), engine = engineWith();
    const { pendingOperationId } = await engine.validateSet(op, set);
    await provider.applyWrite(budget('c1', 1_000_000).op, engine.guard());
    const apply = vi.spyOn(provider, 'applyWrite');
    await expect(engine.applySet(op, set, pendingOperationId)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    expect(apply).not.toHaveBeenCalled();
    expect(await new PendingStore().get(pendingOperationId)).toBeDefined();
  });

  it('gives reading again and applying one shared time limit', async () => {
    const set = setOf(pause('c1'), pause('c2')), op = operation(set.items), engine = engineWith();
    const { pendingOperationId } = await engine.validateSet(op, set);
    const start = Date.now(), read = provider.previewWrite.bind(provider), apply = provider.applyWrite.bind(provider);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    vi.spyOn(provider, 'previewWrite').mockImplementation(async (...args) => { clock.mockReturnValue(start + 95_000); return read(...args); });
    // The first write is slow, so nothing else may start in this request.
    vi.spyOn(provider, 'applyWrite').mockImplementation(async (...args) => { const result = await apply(...args); clock.mockReturnValue(start + 220_000); return result; });
    const one = setOf(pause('c1'), { ...pause('c2'), target: pause('c1').target });
    const { result } = await engine.applySet(op, { ...set, items: one.items }, pendingOperationId);
    expect(result.details).toMatchObject({ counts: { applied: 1, not_attempted: 1 }, changes: [{ status: 'applied' }, { status: 'not_attempted', message: expect.stringContaining('smaller sets') }] });
  });

  it('binds the approval to the exact list', async () => {
    const set = setOf(pause('c1')), engine = engineWith(), { pendingOperationId } = await engine.validateSet(operation(set.items), set);
    const other = setOf(pause('c1'), pause('c2'));
    await expect(engine.applySet(operation(other.items), other, pendingOperationId)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  });
});

describe('project rules', () => {
  it('blocks a violation and shows notices without blocking', async () => {
    const reviewer = vi.fn<ChangeReviewer>(async changes => ({
      violations: changes.flatMap(({ op }, change) => op.payload.campaign_id === 'c2' ? [{ change, reason: 'Frozen until Monday.' }] : []),
      notices: [{ change: 0, text: 'Over the monthly plan.' }],
    }));
    const engine = engineWith({}, reviewer);
    const single = pause('c1');
    expect((await engine.validate(provider, single.op)).preview.notes).toEqual(['Over the monthly plan.']);
    await expect(engine.validate(provider, pause('c2').op)).rejects.toMatchObject({ code: 'POLICY_VIOLATION', message: expect.stringContaining('Frozen until Monday.') });
    const set = setOf(pause('c1'), pause('c2'));
    await expect(engine.validateSet(operation(set.items), set)).rejects.toMatchObject({ code: 'POLICY_VIOLATION', message: expect.stringContaining('Change 2 (campaign c2): Frozen until Monday.') });
    expect(reviewer.mock.calls.at(-1)![0]).toHaveLength(2);
  });

  it('checks again at apply, so a rule added after the preview still counts', async () => {
    let frozen = false;
    const engine = engineWith({}, async () => ({ violations: frozen ? [{ change: 0, reason: 'Frozen.' }] : [], notices: [] }));
    const { op } = pause('c1'), { pendingOperationId } = await engine.validate(provider, op);
    frozen = true;
    await expect(engine.apply(provider, op, pendingOperationId)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    expect(campaign('c1').status).toBe('ENABLED');
  });
});

describe('running many changes', () => {
  const item = (account: string, target: string): ChangeSetItem => ({ provider, target, op: { tool: 't', provider: 'mock', accountId: account, kind: 'update', payload: {} } });

  it('limits parallel calls per account and overall, and keeps changes to one object in order', async () => {
    const items = [...Array.from({ length: 12 }, (_, i) => item('a', `campaign ${i}`)), ...Array.from({ length: 12 }, (_, i) => item('b', `campaign ${i}`)), item('a', 'campaign 0'), item('c', 'x'), item('c', 'y')];
    const active = new Map<string, number>(), order: number[] = []; let total = 0, peak = 0, accountPeak = 0;
    const outcomes = await runChangeSet(items, { failuresInARow: 3, deadline: Date.now() + 60_000, run: async ({ op }, index) => {
      active.set(op.accountId, (active.get(op.accountId) ?? 0) + 1); total++;
      peak = Math.max(peak, total); accountPeak = Math.max(accountPeak, active.get(op.accountId)!);
      await new Promise(resolve => setTimeout(resolve, 1));
      active.set(op.accountId, active.get(op.accountId)! - 1); total--; order.push(index);
      return index;
    } });
    expect(outcomes.map(outcome => outcome.value)).toEqual(items.map((_, index) => index));
    expect(peak).toBeLessThanOrEqual(6); expect(accountPeak).toBeLessThanOrEqual(3);
    expect(order.indexOf(0)).toBeLessThan(order.indexOf(24));
  });

  it('stops only the account that keeps failing', async () => {
    const items = [...Array.from({ length: 10 }, (_, i) => item('broken', `campaign ${i}`)), ...Array.from({ length: 5 }, (_, i) => item('fine', `campaign ${i}`))];
    const outcomes = await runChangeSet(items, { failuresInARow: 3, deadline: Date.now() + 60_000, run: async ({ op }) => { if (op.accountId === 'broken') throw new AdportError('PROVIDER_ERROR', 'Rate limited'); } });
    expect(outcomes.slice(10).every(outcome => outcome.status === 'applied')).toBe(true);
    expect(outcomes.slice(0, 10).filter(outcome => outcome.status === 'failed').length).toBeLessThanOrEqual(5);
    expect(outcomes.slice(0, 10).some(outcome => outcome.status === 'not_attempted' && /in a row failed/.test(outcome.message!))).toBe(true);
  });
});

describe('budgetKind', () => {
  it('reads the words around a name, never the name', () => {
    expect(budgetKind({ target: 'campaign "Daily deals" total budget' })).toBe('total');
    expect(budgetKind({ target: 'campaign “Bid test” daily budget' })).toBe('daily');
    expect(budgetKind({ target: 'campaign "A "lifetime" club" daily budget' })).toBe('daily');
    expect(budgetKind({ target: 'ad group g1 bid' })).toBe('bid');
    expect(budgetKind({ target: 'body.ad_groups[0].cpc_bid_micros' })).toBe('bid');
    expect(budgetKind({ target: 'body.bidAmount' })).toBe('bid');
  });

  it('finds no bid in an ID, and trusts the kind that a platform names', () => {
    expect(budgetKind({ target: 'line item 7bid8 daily_budget_amount_local_micro' })).toBe('daily');
    expect(budgetKind({ target: 'campaign cmpn_a1Bid9 daily_spend_limit_micros' })).toBe('daily');
    expect(budgetKind({ target: 'ad group g1 target CPA', kind: 'bid' })).toBe('bid');
  });

  it('handles a long name with unclosed quotes quickly', () => {
    const start = performance.now();
    expect(budgetKind({ target: `campaign ${'“'.repeat(200_000)} daily budget` })).toBe('daily');
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
