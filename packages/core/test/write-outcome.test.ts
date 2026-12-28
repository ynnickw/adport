import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdportError, AuditLog, PendingStore, PolicyEngine, errorCode, isRefusedStatus, policySchema, trackWriteRequest, writeRefusal } from '../src/index.js';
import type { ChangeSet, ChangeSetItem, WriteOperation } from '../src/index.js';
import { MockProvider } from './fixtures/mock-provider.js';
import { useTempHome } from './fixtures/temp-home.js';

let provider: MockProvider, audit: AuditLog, engine: PolicyEngine;
const pause = (id: string): WriteOperation => ({ tool: 'mock_set_campaign_status', provider: 'mock', accountId: id === 'c3' ? 'mock-2' : 'mock-1', kind: 'update', payload: { campaign_id: id, status: 'PAUSED' } });
const failure = () => new AdportError('PROVIDER_ERROR', 'Platform said: private-value is too late.', { error: { code: 'X' } });

beforeEach(() => {
  useTempHome();
  provider = new MockProvider(); audit = new AuditLog();
  engine = new PolicyEngine(policySchema.parse({}), new PendingStore(), audit);
});
afterEach(() => { vi.restoreAllMocks(); });

/** Apply one change whose provider sends the given requests and then fails. */
async function attempt(send: () => void | Promise<void>) {
  const op = pause('c1'), { pendingOperationId } = await engine.validate(provider, op);
  vi.spyOn(provider, 'applyWrite').mockImplementation(async () => { await send(); throw failure(); });
  const error = await engine.apply(provider, op, pendingOperationId).catch(value => value) as AdportError;
  return { error, entry: (await audit.read()).at(-1)!, status: await engine.approvalState(pendingOperationId), id: pendingOperationId, op };
}

describe('a change the platform refused', () => {
  it('is reported as not applied, with the reason but without the platform message in the audit log', async () => {
    const { error, entry, status, id, op } = await attempt(() => trackWriteRequest()(['END_TIME_CANNOT_BE_MODIFIED']));
    expect(error).toMatchObject({ code: 'PROVIDER_ERROR', details: { error: { code: 'X' }, approval_consumed: true, apply_state: 'REFUSED', refusal_reason: 'End time cannot be modified', failure_audit_recorded: true } });
    expect(error.message).toBe('Platform said: private-value is too late. Nothing was changed. The approval was used. Correct the request, then ask for a new preview.');
    expect(entry).toMatchObject({ event: 'rejected', summary: expect.stringMatching(/^Not applied: .+ The platform refused this change: End time cannot be modified\. Nothing was changed\.$/), details: { phase: 'apply_failed', outcome: 'REFUSED', reason: 'End time cannot be modified' } });
    expect(JSON.stringify(entry)).not.toContain('private-value');
    expect(status).toEqual({ state: 'used', outcome: 'REFUSED', reason: 'End time cannot be modified' });
    await expect(engine.apply(provider, op, id)).rejects.toMatchObject({ code: 'PENDING_NOT_FOUND' });
  });

  it('stays refused when a second try of the same request is refused too', async () => {
    const { status } = await attempt(() => { trackWriteRequest()(['EDITED_LESS_THAN_30_SECONDS_AGO']); trackWriteRequest()(['TOO_MANY_REQUESTS']); });
    expect(status).toEqual({ state: 'used', outcome: 'REFUSED', reason: 'Too many requests' });
  });

  it('is known to the provider before its apply returns', async () => {
    let seen: unknown[] = [];
    await attempt(() => { const refuse = trackWriteRequest(); seen = [writeRefusal()]; refuse(['TOO_LOW']); seen.push(writeRefusal()); });
    expect(seen).toEqual([undefined, { reason: 'Too low' }]);
    expect(writeRefusal()).toBeUndefined();
  });

  it.each([
    ['no request was reported', () => {}],
    ['the only request has no clear answer', () => { trackWriteRequest(); }],
    ['an earlier request went through', () => { trackWriteRequest(); trackWriteRequest()(['TOO_LOW']); }],
    ['a later request has no clear answer', () => { trackWriteRequest()(['TOO_LOW']); trackWriteRequest(); }],
  ])('stays unconfirmed when %s', async (_name, send) => {
    const { error, entry, status } = await attempt(send);
    expect(error.details).toMatchObject({ apply_state: 'UNCONFIRMED' }); expect(error.message).toContain('Reconcile provider state');
    expect(entry).toMatchObject({ event: 'note', details: { outcome: 'UNCONFIRMED' } }); expect(status).toEqual({ state: 'used' });
  });

  it('keeps anything but plain codes out of the reason', async () => {
    const { status } = await attempt(() => trackWriteRequest()(['Budget for user@example.com is too low', { secret: 1 }, undefined, 'a'.repeat(200)]));
    expect(status).toEqual({ state: 'used', outcome: 'REFUSED' });
  });

  it('brings the codes of all platforms into one form', () => {
    expect(['accessDenied', 'InvalidCampaignId', 'INVALID.AD_SET.START_TIME', 'capi_event_not_received', 'TOO_LOW'].map(errorCode)).toEqual(['ACCESS_DENIED', 'INVALID_CAMPAIGN_ID', 'INVALID_AD_SET_START_TIME', 'CAPI_EVENT_NOT_RECEIVED', 'TOO_LOW']);
    expect(['Budget is too low', 'user@example.com', '', 'a'.repeat(200), 400, null].map(errorCode)).toEqual(Array(6).fill(undefined));
  });

  it('counts only answers that mean the request was not carried out', () => {
    expect([400, 401, 403, 404, 422, 429].every(isRefusedStatus)).toBe(true);
    expect([200, 302, 408, 409, 423, 499, 500, 502, 503, 504].some(isRefusedStatus)).toBe(false);
  });
});

describe('a set with refused changes', () => {
  const setOf = (...ids: string[]): ChangeSet => ({ items: ids.map((id): ChangeSetItem => ({ provider, op: pause(id), target: `campaign ${id}` })), compose: async previews => ({ summary: `Change ${previews.length} campaigns`, changes: ['~ paused'] }) });
  const operation = (set: ChangeSet): WriteOperation => ({ tool: 'campaigns_bulk_update', provider: 'multiple', accountId: 'multiple', kind: 'update', payload: { changes: set.items.map(item => item.op.payload) } });
  /** Requests run at the same time, so each change must see only its own. */
  async function apply(outcomes: Record<string, 'refused' | 'unknown' | 'applied'>) {
    const set = setOf(...Object.keys(outcomes)), op = operation(set), { pendingOperationId } = await engine.validateSet(op, set);
    vi.spyOn(provider, 'applyWrite').mockImplementation(async ({ payload }) => {
      const id = String(payload.campaign_id), refuse = trackWriteRequest();
      await new Promise(resolve => setTimeout(resolve, 5));
      if (outcomes[id] === 'applied') return { applied: true, resourceIds: [id] };
      if (outcomes[id] === 'refused') refuse(['CAMPAIGN_REMOVED']);
      throw failure();
    });
    const result = await engine.applySet(op, set, pendingOperationId).catch(value => value);
    return { result, entries: await audit.read(), status: await engine.approvalState(pendingOperationId) };
  }

  it('separates refused changes from unknown ones', async () => {
    const { result, entries, status } = await apply({ c1: 'applied', c2: 'refused', c3: 'unknown' });
    expect(result.result).toMatchObject({ details: { counts: { applied: 1, refused: 1, failed: 1, not_attempted: 0 }, changes: [{ status: 'applied' }, { status: 'refused' }, { status: 'failed' }] }, warnings: ['1 of 3 changes were not confirmed. Check their current state before trying again.', 'The platform refused 1 of 3 changes. Those changed nothing.'] });
    expect(entries.filter(entry => entry.event === 'rejected')).toMatchObject([{ details: { change: 2, outcome: 'REFUSED', reason: 'Campaign removed' } }]);
    expect(status).toEqual({ state: 'applied' });
  });

  it('changed nothing if every change was refused', async () => {
    const { result, entries, status } = await apply({ c1: 'refused', c2: 'refused' });
    expect(result).toMatchObject({ details: { apply_state: 'REFUSED', refusal_reason: 'Campaign removed', counts: { refused: 2, failed: 0 } } });
    expect(result.message).toContain('None of the 2 changes were applied.');
    expect(entries.at(-1)).toMatchObject({ event: 'rejected', details: { outcome: 'REFUSED' } });
    expect(status).toEqual({ state: 'used', outcome: 'REFUSED', reason: 'Campaign removed' });
  });

  it('stays unconfirmed if one of the failures is unknown', async () => {
    const { result, status } = await apply({ c1: 'refused', c2: 'unknown' });
    expect(result.details).toMatchObject({ apply_state: 'UNCONFIRMED', counts: { refused: 1, failed: 1 } }); expect(status).toEqual({ state: 'used' });
  });
});
