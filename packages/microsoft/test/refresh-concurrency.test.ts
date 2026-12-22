import { expect, it, vi } from 'vitest';
import { MicrosoftAdsClient } from '../src/client.js';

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

it('does not reuse a credential whose rotation was rejected', async () => {
  const save = vi.fn(async () => { throw new Error('grant changed'); });
  const client = new MicrosoftAdsClient(grant, save, async () => token());
  await expect(client.getAccessToken()).rejects.toThrow('grant changed');
  await expect(client.getAccessToken()).rejects.toThrow('grant changed');
});
