import { expect, it, vi } from 'vitest';
import { GoogleAdsProvider, GoogleAdsRestClient, googleTools } from '@adport/provider-google';
import { MetaAdsProvider, MetaGraphClient, metaTools } from '@adport/provider-meta';
import { connectedCards, project } from './connected-cards.js';

it.each(['5550001111', '555-000-1111'])('edits and pages Google assets when the account is written as %s', async account_id => {
  const asset = (id: string) => ({ asset: { resourceName: `customers/5550001111/assets/${id}`, id, name: `Asset ${id}`, type: 'TEXT', textAsset: { text: `Copy ${id}` } } });
  const provider = new GoogleAdsProvider(new GoogleAdsRestClient({ clientId: 'x', clientSecret: 'x', refreshToken: 'x' }, 'v25', async (raw, init = {}) => {
    if (new URL(String(raw)).hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'x', expires_in: 3600 });
    return Response.json({ results: String(init.body).includes('asset.id > 1') ? [asset('2')] : [asset('1'), asset('2')] });
  }));
  const { call, mount } = await connectedCards({ provider, tools: googleTools(provider) }, { scope: { project_id: project, account_id } });
  const card = mount(await call('google_assets', { limit: 1 }));
  expect(card.querySelectorAll('.creative-menu')).toHaveLength(1);
  card.querySelector<HTMLButtonElement>('[data-provider-more]')!.click();
  await vi.waitFor(() => expect(card.querySelectorAll('.creative-menu')).toHaveLength(2));
});

it.each(['123', 'act_123'])('edits Meta ads when the account is written as %s', async account_id => {
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'x' }, 'v26.0', async () => Response.json({ data: [{ id: '7', account_id: '123', name: 'Ad', status: 'ACTIVE', creative: { id: '8', account_id: '123', title: 'Title' } }] })));
  const { call, mount } = await connectedCards({ provider, tools: metaTools(provider) }, { scope: { project_id: project, account_id } });
  expect(mount(await call('meta_list_ads', {})).querySelectorAll('.creative-menu')).toHaveLength(1);
});
