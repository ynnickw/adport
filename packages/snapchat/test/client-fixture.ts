import type { MediaResolver, WriteOperation } from '@adport/core';
import { SnapchatAdsClient, SNAPCHAT_TOKEN_URL } from '../src/client.js';
import { SnapchatAdsProvider } from '../src/provider.js';

export type Call = { url: URL; init: RequestInit };
export type Handler = (call: Call) => unknown;
export const guard = { forcePausedCreation: true };
export const body = (call: Call) => JSON.parse(String(call.init.body));
export const envelope = (plural: string, singular: string, rows: unknown[]) => ({ request_status: 'SUCCESS', [plural]: rows.map(row => ({ sub_request_status: 'SUCCESS', [singular]: row })) });
export const writes = (calls: Call[]) => calls.filter(call => call.init.method !== 'GET' && call.url.href !== SNAPCHAT_TOKEN_URL);
export const op = (tool: string, payload: Record<string, unknown>, kind: WriteOperation['kind'] = 'update'): WriteOperation => ({ provider: 'snapchat', accountId: 'account-1', tool, kind, payload });

/** The handler answers first, then the file's default GET replies by path. A request that neither answers fails the test. */
export function mockSnapchat(handler: Handler | undefined, defaults: (call: Call) => Record<string, unknown>, resolver?: MediaResolver) {
  const calls: Call[] = [];
  const client = new SnapchatAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' }, async (url, init = {}) => {
    const call = { url: new URL(String(url)), init };
    calls.push(call);
    if (String(url) === SNAPCHAT_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const custom = handler?.(call);
    if (custom !== undefined) return custom instanceof Response ? custom : Response.json(custom);
    const reply = init.method === 'GET' ? defaults(call)[call.url.pathname] : undefined;
    if (!reply) throw new Error(`Unexpected request ${init.method} ${call.url.href}`);
    return Response.json(reply);
  });
  return { provider: new SnapchatAdsProvider(client, resolver), client, calls };
}
