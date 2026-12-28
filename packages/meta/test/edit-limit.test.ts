import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY, PolicyEngine, type WriteOperation } from '@adport/core';
import { isEditLimit, MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';

// Refusal copied from a live validate_only request on 2026-12-23. Rule: "one edit per object every 30 seconds",
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/overview/rate-limiting
const refusal = () => Response.json({ error: { message: '(#613) Calls to this API have exceeded the concurrent request rate limit of 1 calls per 30 seconds.', type: 'OAuthException', code: 613, error_subcode: 4841018, fbtrace_id: 'trace' } }, { status: 400 });
const guard = { forcePausedCreation: true };
const account = '1234';

/** Meta as documented: the second edit of an object within 30 seconds is refused, and dry runs count. */
function setup() {
  const edits = new Map<string, number>(), posts: Array<{ id: string; dryRun: boolean; refused: boolean }> = [];
  const fetcher = vi.fn(async (raw: string | URL | Request, init?: RequestInit) => {
    const id = new URL(String(raw)).pathname.split('/').at(-1)!;
    if (init?.method !== 'POST') return Response.json({ id, account_id: account, campaign_id: '10', objective: 'OUTCOME_SALES', name: 'Shoes', status: 'ACTIVE', daily_budget: '1000', lifetime_budget: '9000', bid_strategy: 'LOWEST_COST_WITHOUT_CAP' });
    const refused = Date.now() - (edits.get(id) ?? -Infinity) < 30_000;
    posts.push({ id, dryRun: String(init.body).includes('validate_only'), refused });
    if (refused) return refusal();
    edits.set(id, Date.now());
    return Response.json({ success: true });
  });
  return { provider: new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', fetcher as typeof fetch)), posts };
}
const operation = (tool: string, payload: Record<string, unknown>): WriteOperation => ({ tool, provider: 'meta', accountId: account, kind: 'update', payload });
const pause = operation('meta_set_ad_set_status', { ad_set_id: '30', status: 'PAUSED' });

const clock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
let home: string;
beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'adport-meta-edit-')); process.env.ADPORT_HOME = home; });
afterEach(() => { vi.useRealTimers(); delete process.env.ADPORT_HOME; rmSync(home, { recursive: true, force: true }); });

describe('Meta accepts one edit per object every 30 seconds', () => {
  it.each([
    pause,
    operation('meta_set_campaign_status', { campaign_id: '30', status: 'PAUSED' }),
    operation('meta_set_budget', { object_id: '30', daily_budget_cents: 1100 }),
    operation('meta_set_lifetime_budget', { object_id: '30', lifetime_budget_cents: 9900 }),
    operation('meta_set_ad_status', { ad_id: '30', status: 'PAUSED' }),
    operation('meta_update_ad', { ad_id: '30', name: 'New' }),
    operation('meta_update_targeting', { ad_set_id: '30', targeting: { geo_locations: { countries: ['US'] } } }),
    operation('meta_set_ad_set_schedule', { ad_set_id: '30', end_time: '2099-01-31T23:59:00+01:00' }),
    operation('meta_update_ad_set', { ad_set_id: '30', name: 'New' }),
    operation('meta_set_ad_set_bidding', { ad_set_id: '30', bid_strategy: 'COST_CAP', bid_amount: 500 }),
  ])('sends an approved $tool once instead of blocking it with a second dry run', async op => {
    clock();
    const { provider, posts } = setup(), engine = new PolicyEngine(DEFAULT_POLICY);
    const { pendingOperationId, preview } = await engine.validate(provider, op);
    expect(preview.serverValidated).toBe(true);
    await vi.advanceTimersByTimeAsync(40_000);
    await expect(engine.apply(provider, op, pendingOperationId)).resolves.toMatchObject({ result: { applied: true, resourceIds: ['30'] } });
    expect(posts).toEqual([{ id: '30', dryRun: true, refused: false }, { id: '30', dryRun: false, refused: false }]);
  });

  it('waits and sends the edit again when it is approved right after its preview', async () => {
    clock();
    const { provider, posts } = setup();
    await provider.previewWrite(pause, guard);
    await vi.advanceTimersByTimeAsync(5_000);
    const applied = provider.applyWrite(pause, guard);
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(applied).resolves.toMatchObject({ applied: true, resourceIds: ['30'] });
    expect(posts.map(post => [post.dryRun, post.refused])).toEqual([[true, false], [false, true], [false, false]]);
  });

  it('stops after one repetition and says that nothing changed', async () => {
    clock();
    const fetcher = vi.fn(async (_raw: unknown, init?: RequestInit) => init?.method === 'POST' ? refusal() : Response.json({ id: '30', account_id: account, campaign_id: '10', status: 'ACTIVE' }));
    const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', fetcher as unknown as typeof fetch));
    const failed = provider.applyWrite(pause, guard).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(31_000);
    const error = await failed;
    expect(isEditLimit(error)).toBe(true);
    expect((error as Error).message).toContain('This request changed nothing.');
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
  });

  it('still previews an edit when Meta refuses the dry run, and says so', async () => {
    const { provider } = setup();
    await provider.previewWrite(pause, guard);
    const second = await provider.previewWrite(pause, guard);
    expect(second.serverValidated).toBe(false);
    expect(second.notes).toEqual([expect.stringContaining('did not check this change in advance')]);
  });

  it('does not repeat other failures or new objects', async () => {
    const fetcher = vi.fn(async (_raw: unknown, init?: RequestInit) => init?.method === 'POST'
      ? Response.json({ error: { message: 'Invalid parameter', code: 100 } }, { status: 400 }) : Response.json({ id: '30', account_id: account, campaign_id: '10', status: 'ACTIVE' }));
    const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', fetcher as unknown as typeof fetch));
    await expect(provider.previewWrite(pause, guard)).rejects.toThrow('Invalid parameter');
    await expect(provider.applyWrite(pause, guard)).rejects.toThrow('Invalid parameter');
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
  });

  it('still checks a new campaign with Meta before its approval is used', async () => {
    const fetcher = vi.fn(async (_raw: unknown, init?: RequestInit) => Response.json(String(init?.body).includes('validate_only') ? { success: true } : { id: '99' }));
    const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', fetcher as unknown as typeof fetch));
    await provider.previewWrite({ ...operation('meta_create_campaign', { name: 'New', objective: 'OUTCOME_SALES' }), kind: 'create' }, { ...guard, applying: true });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe('Meta answers an outgoing API version with a newer one', () => {
  const page = (next: string) => new MetaGraphClient({ accessToken: 'test' }, 'v25.0', (async () => Response.json({ data: [{ id: '1' }], paging: { cursors: { after: 'c2' }, next } })) as typeof fetch)
    .getPage('act_1234/customaudiences', { limit: '1' });
  it('continues a list whose next link names the newer version', async () => {
    await expect(page('https://graph.facebook.com/v26.0/act_1234/customaudiences?after=c2')).resolves.toEqual({ rows: [{ id: '1' }], next_cursor: 'c2' });
  });
  it.each(['https://graph.facebook.com/v26.0/act_999/customaudiences?after=c2', 'https://graph.facebook.com/act_1234/customaudiences?after=c2',
    'https://graph.facebook.com/v24.0/act_1234/customaudiences?after=c2', 'https://graph.facebook.com/v26.0/v26.0/act_1234/customaudiences?after=c2', 'https://untrusted.example/v26.0/act_1234/customaudiences?after=c2'])('refuses another destination or an older version: %s', async next => {
    await expect(page(next)).rejects.toThrow('invalid pagination destination');
  });
});
