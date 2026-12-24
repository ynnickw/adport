import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, PolicyEngine, type WriteOperation } from '@adport/core';
import { GoogleAdsRestClient } from '../src/client.js';
import { GoogleAdsProvider } from '../src/provider.js';

const pause: WriteOperation = { tool: 'google_set_campaign_status', provider: 'google', accountId: '1234567890', kind: 'update', payload: { campaign_id: '77', status: 'PAUSED' } };
let home: string;
beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'adport-google-refusal-')); process.env.ADPORT_HOME = home; });
afterEach(() => { delete process.env.ADPORT_HOME; rmSync(home, { recursive: true, force: true }); });

/** The dry run succeeds, then Google answers the real mutate as given. */
async function apply(answer: () => Response) {
  const resourceName = 'customers/1234567890/campaigns/77';
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => new URL(String(url)).hostname === 'oauth2.googleapis.com' ? Response.json({ access_token: 'token', expires_in: 3600 })
    : String(url).includes(':search') ? Response.json({ results: [{ campaign: { id: '77', name: 'Brand', status: 'ENABLED', resourceName } }] })
    : JSON.parse(String(init?.body)).validateOnly ? Response.json({}) : answer();
  const provider = new GoogleAdsProvider(new GoogleAdsRestClient({ clientId: 'a', clientSecret: 'b', refreshToken: 'c' }, 'v25', fetcher as typeof fetch));
  const engine = new PolicyEngine(DEFAULT_POLICY), { pendingOperationId } = await engine.validate(provider, pause);
  const error = await engine.apply(provider, pause, pendingOperationId).catch(value => value);
  return { state: error.details.apply_state, status: await engine.approvalState(pendingOperationId) };
}
// GoogleAdsFailure inside google.rpc.Status, as returned over REST.
const failure = (code: number, errorCode: Record<string, string>) => () => Response.json({ error: { code, message: 'Request contains an invalid argument.', status: 'INVALID_ARGUMENT',
  details: [{ '@type': 'type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure', errors: [{ errorCode, message: 'private value' }], requestId: 'r' }] } }, { status: code });

describe('changes Google refuses', () => {
  it.each<[() => Response, string]>([
    [failure(400, { campaignError: 'CANNOT_MODIFY_REMOVED_CAMPAIGN' }), 'Cannot modify removed campaign'],
    // A conflict counts only with Google's own error list, which confirms that the atomic request was rejected.
    [failure(409, { databaseError: 'CONCURRENT_MODIFICATION' }), 'Concurrent modification'],
    [() => Response.json({ error: { code: 403, message: 'No', status: 'PERMISSION_DENIED' } }, { status: 403 }), 'Permission denied'],
  ])('reports nothing changed (%#)', async (answer, reason) => {
    expect(await apply(answer)).toEqual({ state: 'REFUSED', status: { state: 'used', outcome: 'REFUSED', reason } });
  });
  it.each<[string, () => Response]>([
    ['a server error', failure(500, { internalError: 'INTERNAL_ERROR' })],
    ['a deadline', () => Response.json({ error: { code: 504, status: 'DEADLINE_EXCEEDED' } }, { status: 504 })],
    ['an answer that is not from the API', () => new Response('Not found', { status: 404 })],
    ['a lost connection', () => { throw new TypeError('fetch failed'); }],
  ])('leaves %s unconfirmed', async (_name, answer) => {
    expect(await apply(answer)).toEqual({ state: 'UNCONFIRMED', status: { state: 'used' } });
  });
});
