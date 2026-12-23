import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, PolicyEngine, type WriteOperation } from '@adport/core';
import { AppleAdsClient } from '../src/client.js';
import { AppleAdsProvider } from '../src/provider.js';

const privateKeyPem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const pause: WriteOperation = { tool: 'apple_set_ad_group_status', provider: 'apple', accountId: '1', kind: 'update', payload: { ad_group_id: '2', status: 'PAUSED' } };
// Code and message from a live response on 2026-12-23, in the documented v1 error shape.
const ended = { error: { code: 'INVALID_REQUEST', message: 'Invalid request', details: [{ code: 'END_TIME_CANNOT_BE_MODIFIED', message: "Cannot modify end time after campaign's end time has been reached." }] } };

let home: string;
beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'adport-apple-refusal-')); process.env.ADPORT_HOME = home; });
afterEach(() => { delete process.env.ADPORT_HOME; rmSync(home, { recursive: true, force: true }); });

/** Preview and apply a pause while Apple answers the PUT as given. */
async function apply(answer: () => Response) {
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => new URL(String(url)).hostname === 'appleid.apple.com' ? Response.json({ access_token: 'token', expires_in: 3600 })
    : init?.method === 'PUT' ? answer() : Response.json({ result: { id: 2, name: 'Test', status: 'ENABLED', adAccountId: 1 } });
  const provider = new AppleAdsProvider(new AppleAdsClient({ clientId: 'a', teamId: 'b', keyId: 'c', privateKeyPem }, fetcher as typeof fetch));
  const engine = new PolicyEngine(DEFAULT_POLICY), { pendingOperationId } = await engine.validate(provider, pause);
  const error = await engine.apply(provider, pause, pendingOperationId).catch(value => value);
  return { error, status: await engine.approvalState(pendingOperationId) };
}

describe('changes Apple refuses', () => {
  it('names the specific reason and says that nothing changed', async () => {
    const { error, status } = await apply(() => Response.json(ended, { status: 400 }));
    expect(error.message).toContain('Cannot modify end time'); expect(error.message).toContain('Nothing was changed.');
    expect(error.details).toMatchObject({ apply_state: 'REFUSED', refusal_reason: 'End time cannot be modified' });
    expect(status).toEqual({ state: 'used', outcome: 'REFUSED', reason: 'End time cannot be modified' });
  });
  it('uses the general code when Apple sends no details', async () => {
    expect((await apply(() => Response.json({ error: { code: 'FORBIDDEN', message: 'No access' } }, { status: 403 }))).status).toEqual({ state: 'used', outcome: 'REFUSED', reason: 'Forbidden' });
  });
  it.each<[string, () => Response]>([
    ['a server error', () => Response.json(ended, { status: 500 })],
    ['an error next to results', () => Response.json({ ...ended, result: [{ success: true }] }, { status: 400 })],
    ['a 4xx page that is not from the API', () => new Response('<html>Bad request</html>', { status: 400 })],
    ['a lost connection', () => { throw new TypeError('fetch failed'); }],
  ])('leaves %s unconfirmed', async (_name, answer) => {
    const { error, status } = await apply(answer);
    expect(error.details).toMatchObject({ apply_state: 'UNCONFIRMED' }); expect(status).toEqual({ state: 'used' });
  });
});
