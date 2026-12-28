import { CredentialStore, providerFailure } from '@adport/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { MicrosoftAdsClient } from '../src/client.js';
import { createMicrosoftModule } from '../src/index.js';

const grant = { clientId: 'client', developerToken: 'fixture', refreshToken: 'initial' };
const token = () => Response.json({ access_token: 'short-lived', refresh_token: 'new', expires_in: 3600 });

it('shares a single refresh and persistence across simultaneous requests', async () => {
  const save = vi.fn(async () => {});
  const exchange = vi.fn(async () => token());
  const client = new MicrosoftAdsClient(grant, save, exchange);
  await Promise.all(Array.from({ length: 10 }, () => client.getAccessToken()));
  expect(exchange).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(1);
});

it.each([
  [400, 'invalid_grant', 'Microsoft Advertising OAuth refresh_token failed (HTTP 400, invalid_grant). The sign-in has expired or was revoked. Connect Microsoft Advertising again.', 'authorization'],
  [401, 'invalid_client', 'Microsoft Advertising OAuth refresh_token failed (HTTP 401, invalid_client). Check the client ID and client secret of the Microsoft Advertising app.', 'unknown'],
  [429, undefined, 'Microsoft Advertising OAuth refresh_token failed (HTTP 429). Try again later.', 'rate_limit'],
  [503, 'temporarily_unavailable', 'Microsoft Advertising OAuth refresh_token failed (HTTP 503, temporarily_unavailable). Try again later.', 'temporary'],
  [400, 'not a code: secret', 'Microsoft Advertising OAuth refresh_token failed (HTTP 400). Check the client ID and client secret of the Microsoft Advertising app.', 'unknown'],
])('says what to do after a refused refresh: %s %s', async (status, error, message, kind) => {
  const failure = await new MicrosoftAdsClient(grant, undefined, async () => Response.json({ error }, { status })).getAccessToken().catch((reason: unknown) => reason);
  expect(failure).toMatchObject({ message });
  expect(providerFailure(failure)).toBe(kind);
});

it('does not reuse a credential whose rotation was rejected', async () => {
  const save = vi.fn(async () => { throw new Error('grant changed'); });
  const client = new MicrosoftAdsClient(grant, save, async () => token());
  await expect(client.getAccessToken()).rejects.toThrow('grant changed');
  await expect(client.getAccessToken()).rejects.toThrow('grant changed');
});

it('saves a renewed token unless the connection was replaced', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'adport-microsoft-store-'));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('oauth2') ? token() : new Response('{}', { status: 400 })));
  try {
    const store = new CredentialStore(dir), data = { client_id: 'client', developer_token: 'fixture', refresh_token: 'initial' };
    for (const [stored, expected] of [[data, 'new'], [{ ...data, refresh_token: 'new-sign-in' }, 'new-sign-in'], [{ ...data, client_id: 'new-app' }, 'initial']] as const) {
      await store.set({ provider: 'microsoft', source: 'byo', data });
      const module = await createMicrosoftModule(store);
      await store.set({ provider: 'microsoft', source: 'byo', data: stored });
      await expect(module!.provider.listAccounts()).rejects.toThrow();
      expect((await store.get('microsoft'))!.data).toEqual({ ...stored, refresh_token: expected });
    }
  } finally {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});
