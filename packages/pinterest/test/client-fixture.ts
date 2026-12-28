import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import type { WriteOperation } from '@adport/core';
import { PinterestAdsClient, PINTEREST_TOKEN_URL } from '../src/client.js';
import { PinterestAdsProvider } from '../src/provider.js';

const ACCOUNT = '549000000001';
export type Call = { url: URL; init: RequestInit };
export type Handler = (call: Call) => unknown;
export const body = (call: Call) => JSON.parse(String(call.init.body));
export const writes = (calls: Call[]) => calls.filter(c => c.init.method !== 'GET' && c.url.href !== PINTEREST_TOKEN_URL);
export const op = (tool: string, payload: Record<string, unknown>, kind: WriteOperation['kind'] = 'create'): WriteOperation => ({ provider: 'pinterest', accountId: ACCOUNT, tool, payload, kind });

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
export async function tempDir(prefix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** The handler answers first, then the file's default replies. A request that neither answers fails the test. */
export function mockPinterest(handler: Handler | undefined, defaults: Handler, media?: ConstructorParameters<typeof PinterestAdsProvider>[1]) {
  const calls: Call[] = [];
  const client = new PinterestAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' }, async (url, init = {}) => {
    const call = { url: new URL(String(url)), init };
    calls.push(call);
    if (String(url) === PINTEREST_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const custom = handler?.(call);
    const reply = custom !== undefined ? custom : defaults(call);
    if (reply === undefined) throw new Error(`Unexpected ${init.method} ${call.url.pathname}`);
    return reply instanceof Response ? reply : Response.json(reply);
  });
  return { provider: new PinterestAdsProvider(client, media), client, calls };
}
