import type { WriteOperation } from '@adport/core';
import { MicrosoftAdsClient } from '../src/client.js';

export type Row = Record<string, unknown>;
export type Call<Body = Row> = { path: string; url: string; method: string; body: Body; init: RequestInit; headers: RequestInit['headers'] };
type Options<Body> = { accounts?: () => Row[]; override?: (call: Call<Body>, calls: Call<Body>[]) => unknown; sandbox?: boolean };

/** Answers sign-in and account lookup and records each API call. `respond` answers the endpoints a suite is about. */
export function fakeMicrosoft<Body = Row>({ accounts = () => [{ Id: '777', ParentCustomerId: '9001' }], override, sandbox }: Options<Body>, respond: (call: Call<Body>) => Response) {
  const calls: Call<Body>[] = [];
  const client = new MicrosoftAdsClient({ developerToken: 'dev', clientId: 'client', refreshToken: 'refresh', sandbox }, undefined, async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'login.microsoftonline.com') return Response.json({ access_token: 'token', expires_in: 3600 });
    const call: Call<Body> = { path: url.pathname.replace(/^.*\/v13\//, ''), url: String(input), method: init.method ?? 'POST', body: JSON.parse(String(init.body ?? '{}')), init, headers: init.headers };
    calls.push(call);
    const custom = override?.(call, calls);
    if (custom !== undefined) return custom instanceof Response ? custom : Response.json(custom);
    if (call.path === 'User/Query') return Response.json({ User: { Id: '1' } });
    if (call.path === 'Accounts/Search') return Response.json({ Accounts: accounts() });
    return respond(call);
  });
  return { client, calls };
}

export const op = (tool: string, payload: Row, kind: WriteOperation['kind'] = 'update'): WriteOperation => ({ tool, provider: 'microsoft', accountId: '777', payload, kind });
