import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, PolicyEngine, type WriteOperation } from '@adport/core';
import { MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';

const pause: WriteOperation = { tool: 'meta_set_ad_set_status', provider: 'meta', accountId: '1234', kind: 'update', payload: { ad_set_id: '30', status: 'PAUSED' } };
let home: string;
beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'adport-meta-refusal-')); process.env.ADPORT_HOME = home; });
afterEach(() => { delete process.env.ADPORT_HOME; rmSync(home, { recursive: true, force: true }); });

/** The dry run succeeds, then Meta answers the real edit as given. */
async function apply(answer: () => Response) {
  const fetcher = async (raw: string | URL | Request, init?: RequestInit) => init?.method !== 'POST'
    ? Response.json({ id: '30', account_id: '1234', campaign_id: '10', name: 'Shoes', status: 'ACTIVE' })
    : String(init.body).includes('validate_only') ? Response.json({ success: true }) : answer();
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', fetcher as typeof fetch));
  const engine = new PolicyEngine(DEFAULT_POLICY), { pendingOperationId } = await engine.validate(provider, pause);
  const error = await engine.apply(provider, pause, pendingOperationId).catch(value => value);
  return { state: error.details.apply_state, status: await engine.approvalState(pendingOperationId) };
}
// Graph API error fields and codes: https://developers.facebook.com/docs/graph-api/guides/error-handling
const refusal = (error: Record<string, unknown>, status = 400) => () => Response.json({ error: { message: 'private value', type: 'OAuthException', fbtrace_id: 'trace', ...error } }, { status });

describe('changes Meta refuses', () => {
  it.each([
    [refusal({ code: 100, error_subcode: 1885183 }), 'Meta error 100 subcode 1885183'],
    [refusal({ code: 190 }, 401), 'Access token expired or invalid'],
    [refusal({ code: 200 }, 403), 'Missing permission'],
    [refusal({ code: 80004, is_transient: true }), 'Too many requests'],
  ])('reports nothing changed (%#)', async (answer, reason) => {
    expect(await apply(answer)).toEqual({ state: 'REFUSED', status: { state: 'used', outcome: 'REFUSED', reason } });
  });
  it.each<[string, () => Response]>([
    ['an unknown error', refusal({ code: 1 })],
    ['a temporary service error', refusal({ code: 2, is_transient: true })],
    ['any other temporary error', refusal({ code: 100, is_transient: true })],
    ['a server error', refusal({ code: 100 }, 500)],
    ['a lost connection', () => { throw new TypeError('fetch failed'); }],
  ])('leaves %s unconfirmed', async (_name, answer) => {
    expect(await apply(answer)).toEqual({ state: 'UNCONFIRMED', status: { state: 'used' } });
  });
});
