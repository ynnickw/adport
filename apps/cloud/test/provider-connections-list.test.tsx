// @vitest-environment jsdom
import { fireEvent, render as renderClient, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProviderConnections, type ConnectionView } from '@/app/dashboard/connections/provider-connections';
import { MatomoOAuthForm } from '@/app/dashboard/connections/matomo-oauth-form';
import { OAUTH_PROVIDERS } from '@/lib/types';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const connection: ConnectionView = {
  provider: 'google', status: 'connected', externalLabel: '2 accessible Google Ads account(s)',
  connectedAt: '2026-08-31T12:00:00Z', lastVerifiedAt: null, lastError: null,
};

type Options = { canManage?: boolean; available?: boolean; connections?: ConnectionView[]; returnTo?: string };

function providerList(options: Options) {
  return <ProviderConnections organizationId="org" projectName="Fixture" canManage={options.canManage ?? true}
    connections={options.connections ?? [connection]} returnTo={options.returnTo}
    oauthProviders={OAUTH_PROVIDERS.map(id => ({ id, available: options.available ?? true }))} />;
}

const render = (options: Options = {}) => renderToStaticMarkup(providerList(options));

function renderManaged(platform: string, options: Options = {}) {
  const view = renderClient(providerList(options));
  try {
    const manage = view.getByRole('button', { name: `Manage ${platform}` });
    expect(view.queryByRole('dialog', { name: `Manage ${platform}` })).toBeNull();
    fireEvent.click(manage);
    expect(view.getByRole('dialog', { name: `Manage ${platform}` })).toBeTruthy();
    return view.container.innerHTML;
  } finally {
    view.unmount();
  }
}

describe('compact provider connection list', () => {
  it('adds accounts on a healthy TikTok connection with native same-tab navigation', () => {
    const view = renderClient(providerList({ connections: [{ ...connection, provider: 'tiktok' }] }));
    const row = within(view.getByRole('listitem', { name: 'TikTok Ads' }));
    expect(row.getByRole('link', { name: 'View accounts' }).getAttribute('href')).toBe('/dashboard/accounts?select_provider=tiktok');
    fireEvent.click(row.getByRole('button', { name: 'Manage TikTok Ads' }));
    const menu = within(row.getByRole('dialog', { name: 'Manage TikTok Ads' }));
    const reconnect = menu.getByRole('link', { name: 'Add accounts for TikTok Ads' });
    expect(reconnect.getAttribute('href')).toBe('/api/oauth/tiktok/start?organization_id=org&return_to=%2Fdashboard%2Fconnections');
    expect(reconnect.getAttribute('target')).toBeNull();
    const popup = vi.spyOn(window, 'open').mockReturnValue(null);
    const navigation = vi.fn((event: Event) => {
      const followsLink = !event.defaultPrevented;
      event.preventDefault();
      return followsLink;
    });
    document.addEventListener('click', navigation, { once: true });
    try {
      fireEvent.click(reconnect);
      expect(navigation).toHaveReturnedWith(true);
      expect(popup).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('click', navigation);
      popup.mockRestore();
      view.unmount();
    }
  });

  it('continues initial authorization in this tab when the popup is blocked', () => {
    vi.stubGlobal('BroadcastChannel', class { close() {} });
    const popup = vi.spyOn(window, 'open').mockReturnValue(null);
    const view = renderClient(providerList({ connections: [] }));
    const navigation = vi.fn((event: Event) => {
      const followsLink = !event.defaultPrevented;
      event.preventDefault();
      return followsLink;
    });
    document.addEventListener('click', navigation, { once: true });
    try {
      const connect = view.getByRole('link', { name: 'Connect TikTok Ads' });
      expect(connect.getAttribute('href')).toBe('/api/oauth/tiktok/start?organization_id=org&return_to=%2Fdashboard%2Fconnections');
      fireEvent.click(connect);
      expect(popup).toHaveBeenCalledOnce();
      expect(navigation).toHaveReturnedWith(true);
      expect(view.queryByRole('dialog', { name: 'TikTok Ads setup' })).toBeNull();
    } finally {
      document.removeEventListener('click', navigation);
      popup.mockRestore();
      vi.unstubAllGlobals();
      view.unmount();
    }
  });

  it('retries a failed Matomo callback lookup and copies the returned URL', async () => {
    const redirect = 'https://app.adport.test/api/oauth/matomo/callback?instance=test-instance';
    const request = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ error: 'Temporary failure' }, { status: 503 }))
      .mockResolvedValue(Response.json({ redirect_uri: redirect }));
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const view = renderClient(<MatomoOAuthForm organizationId="org" />);
    try {
      const input = view.getByLabelText('Matomo instance URL');
      fireEvent.click(view.getByText('Set up this instance for the first time'));
      fireEvent.change(input, { target: { value: 'https://analytics.example.test' } });
      expect((await view.findByRole('alert')).textContent).toContain('Could not load the callback URL');
      expect(view.queryByRole('button', { name: 'Copy callback URL' })).toBeNull();
      fireEvent.click(view.getByRole('button', { name: 'Retry callback lookup' }));
      const copy = await view.findByRole('button', { name: 'Copy callback URL' });
      expect(request).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenCalledWith('/api/oauth/matomo/registration?instance=https%3A%2F%2Fanalytics.example.test', expect.anything());
      fireEvent.click(copy);
      expect(writeText).toHaveBeenCalledWith(redirect);

      fireEvent.change(input, { target: { value: 'https://other.example.test' } });
      expect(view.queryByRole('button', { name: 'Copy callback URL' })).toBeNull();
    } finally {
      view.unmount();
      request.mockRestore();
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('offers to finish a pending reconnect while the current connection stays available', () => {
    const view = renderClient(providerList({ connections: [{ ...connection, provider: 'tiktok', pendingReconnectId: 'candidate' }] }));
    try {
      const row = within(view.getByRole('listitem', { name: 'TikTok Ads' }));
      expect(row.getByText('Checking…')).toBeTruthy();
      expect(row.getByRole('link', { name: 'View accounts' })).toBeTruthy();
      fireEvent.click(row.getByRole('button', { name: 'Manage TikTok Ads' }));
      expect(row.getByRole('link', { name: 'Finish reconnecting' }).getAttribute('href')).toBe('/dashboard/accounts?selection_id=candidate');
    } finally {
      view.unmount();
    }
  });

  it('connects OpenAI through the key dialog and keeps account selection separate', () => {
    const html = renderToStaticMarkup(<ProviderConnections organizationId="org" projectName="Fixture" canManage connections={[]}
      oauthProviders={[{ id: 'openai', available: true }]} />);
    expect(html).toContain('Connect OpenAI Ads');
    expect(html).not.toContain('/api/oauth/openai/');
  });
  it('offers Pin management separately and preserves an enabled opt-in on reconnection', () => {
    const pinterest = { ...connection, provider: 'pinterest', status: 'error' as const };
    const basic = renderManaged('Pinterest Ads', { connections: [pinterest] });
    expect(basic).toContain('Authorize Pinterest public board, Pin and media management with additional permissions');
    expect(basic).not.toContain('secret_pins=1');
    expect(basic).toContain('/api/oauth/pinterest/start?organization_id=org&amp;pin_management=1');
    const enabled = renderManaged('Pinterest Ads', { connections: [{ ...pinterest, pinManagementEnabled: true }] });
    expect(enabled).not.toContain('Enable Pin management');
    expect(enabled).toContain('/api/oauth/pinterest/start?organization_id=org&amp;pin_management=1');
    expect(render({ connections: [pinterest], canManage: false })).not.toContain('Enable Pin management');
  });
  it('offers secret content separately from a public grant and retains it on reconnect', () => {
    const pinterest = { ...connection, provider: 'pinterest', pinManagementEnabled: true };
    const publicOnly = renderManaged('Pinterest Ads', { connections: [pinterest] });
    expect(publicOnly).toContain('four additional private-content permissions');
    expect(publicOnly).toContain('pin_management=1&amp;secret_pins=1');
    const secret = renderManaged('Pinterest Ads', { connections: [{ ...pinterest, secretPinsEnabled: true }] });
    expect(secret).not.toContain('Enable secret Pin management');
    expect(secret).not.toContain('pin_management=1');
    expect(secret).toContain('/api/oauth/pinterest/start?organization_id=org&amp;secret_pins=1');
    expect(render({ connections: [pinterest], canManage: false })).not.toContain('Enable secret Pin management');
    expect(renderManaged('Pinterest Ads', { connections: [{ ...pinterest, accountSelectionId: 'pending' }] })).not.toContain('Enable secret Pin management');
  });
  it('offers catalogs separately and preserves all existing Pinterest grants in either upgrade direction', () => {
    const pinterest = { ...connection, provider: 'pinterest', pinManagementEnabled: true, secretPinsEnabled: true };
    const html = renderManaged('Pinterest Ads', { connections: [pinterest] });
    expect(html).toContain('two additional catalog permissions'); expect(html).toContain('secret_pins=1&amp;catalog_management=1');
    const enabled = renderManaged('Pinterest Ads', { connections: [{ ...pinterest, catalogManagementEnabled: true }] });
    expect(enabled).not.toContain('Enable catalogs'); expect(enabled).toContain('secret_pins=1&amp;catalog_management=1');
    const catalogOnly = renderManaged('Pinterest Ads', { connections: [{ ...pinterest, secretPinsEnabled: false, pinManagementEnabled: false, catalogManagementEnabled: true }] });
    expect(catalogOnly).toContain('catalog_management=1&amp;pin_management=1');
    expect(render({ connections: [pinterest], canManage: false })).not.toContain('Enable catalogs');
    expect(renderManaged('Pinterest Ads', { connections: [{ ...pinterest, accountSelectionId: 'pending' }] })).not.toContain('Enable catalogs');
  });
  it('offers conversion permission separately and retains it on later Google reconnection', () => {
    const basic = renderManaged('Google Ads');
    expect(basic).toContain('Authorize Google conversion imports and customer lists with additional Data Manager permission');
    expect(basic).toContain('/api/oauth/google/start?organization_id=org&amp;data_manager=1');
    const enabled = renderManaged('Google Ads', { connections: [{ ...connection, dataManagerEnabled: true }] });
    expect(enabled).not.toContain('Enable conversions and customer lists');
    expect(enabled).toContain('/api/oauth/google/start?organization_id=org&amp;data_manager=1');
    expect(render({ canManage: false })).not.toContain('Enable conversions and customer lists');
  });
  it('offers Reddit conversion events separately and keeps the permission on later reconnection', () => {
    const reddit = { ...connection, provider: 'reddit' };
    const basic = renderManaged('Reddit Ads', { connections: [reddit] });
    expect(basic).toContain('Authorize Reddit conversion events with the additional adsconversions permission');
    expect(basic).toContain('/api/oauth/reddit/start?organization_id=org&amp;conversions=1');
    const enabled = renderManaged('Reddit Ads', { connections: [{ ...reddit, redditConversionsEnabled: true }] });
    expect(enabled).not.toContain('Enable conversion events');
    expect(enabled).toContain('/api/oauth/reddit/start?organization_id=org&amp;conversions=1');
    expect(render({ connections: [reddit], canManage: false })).not.toContain('Enable conversion events');
  });
  it('renders every provider as a list row without card descriptions or OAuth flow details', () => {
    const html = render();
    expect(html.match(/class="connection-row"/g)).toHaveLength(OAUTH_PROVIDERS.length);
    expect(html).toContain('role="list"');
    expect(html).not.toContain('connection-grid');
    expect(html).not.toContain('connection-copy');
    expect(html).not.toContain('>Flow<');
    expect(html).toContain('2 accounts');
    expect(html).toContain('/dashboard/accounts?select_provider=google');
    expect(html).toContain('Connection details for Google Ads');
  });

  it.each([['0', '0 accounts'], ['1', '1 account'], ['12', '12 accounts']])('shows an accurate %s-account summary', (count, expected) => {
    expect(render({ connections: [{ ...connection, externalLabel: `${count} accessible Google Ads account(s)` }] })).toContain(expected);
  });

  it('preserves custom labels and handles missing labels', () => {
    expect(render({ connections: [{ ...connection, externalLabel: 'Agency account' }] })).toContain('Agency account');
    expect(render({ connections: [{ ...connection, externalLabel: null }] })).toContain('View accounts');
  });

  it('keeps tenant binding and onboarding return path in OAuth links', () => {
    const html = renderManaged('Google Ads', { returnTo: '/onboarding' });
    expect(html).toContain('/api/oauth/linkedin/start?organization_id=org&amp;return_to=%2Fonboarding');
    expect(html).toContain('aria-label="Connect LinkedIn Ads"');
    expect(html).toContain('aria-label="Disconnect Google Ads"');
  });

  it('keeps error details visible and offers reconnection', () => {
    const html = render({ connections: [{ ...connection, status: 'error', lastError: 'Access expired. Reconnect.' }] });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Access expired. Reconnect.');
    expect(html).toContain('>Reconnect</a>');
    expect(html).not.toContain('/dashboard/accounts?select_provider=google');
  });

  it('offers reconnection for revoked grants without implying healthy access', () => {
    const html = render({ connections: [{ ...connection, status: 'revoked' }] });
    expect(html).toContain('>Reconnect</a>');
    expect(html).toContain('Reconnect needed');
  });

  it('restarts an unavailable selection instead of sending users back to an expired link', () => {
    const html = render({ connections: [{ ...connection, accountSelectionId: 'expired-fixture', accountSelectionUnavailable: true }] });
    expect(html).toContain('Restart selection for Google Ads');
    expect(html).toContain('/api/oauth/google/start?organization_id=org');
    expect(html).not.toContain('/account-selection?selection_id=expired-fixture');
  });

  it('does not expose management actions to members', () => {
    const html = render({ canManage: false });
    expect(html).not.toContain('/api/oauth/');
    expect(html).not.toContain('>Disconnect</button>');
    expect(html).not.toContain('Manage Google Ads');
    expect(html.match(/Owners and admins manage connections/g)).toHaveLength(1);
  });

  it('hides unavailable unconnected platforms while retaining existing connections and disconnect', () => {
    const html = renderManaged('Google Ads', { available: false });
    expect(html).not.toContain('LinkedIn Ads');
    expect(html).toContain('Google Ads');
    expect(html).not.toContain('/api/oauth/');
    expect(html).toContain('aria-label="Disconnect Google Ads"');
  });

  it('explains how to continue when no platforms can be connected', () => {
    const html = render({ available: false, connections: [] });
    expect(html).toContain('Platform connections are temporarily unavailable');
    expect(html).toContain('finish setup now');
    expect(html).not.toContain('connection-list-heading');
  });
});

it('offers reconnect directly when a saved grant fails a live read', async () => {
  const fetch = vi.fn(async () => Response.json({ linkedin: 'reconnect' }));
  vi.stubGlobal('fetch', fetch);
  const view = renderClient(providerList({ connections: [{ ...connection, provider: 'linkedin' }] }));
  try {
    const row = within(view.getByRole('listitem', { name: 'LinkedIn Ads' }));
    expect(await row.findByText('Reconnect needed')).toBeTruthy();
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; };
    fireEvent.click(row.getByRole('link', { name: 'Reconnect LinkedIn Ads' }));
    expect(await view.findByText('Reconnect LinkedIn Ads for Fixture?')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { view.unmount(); vi.unstubAllGlobals(); }
});

it('prioritizes issues, shows enabled counts and rechecks only the unavailable connection', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ google: 'connected', apple: 'unknown', pinterest: 'empty', linkedin: 'reconnect' }))
    .mockResolvedValueOnce(Response.json({ apple: 'connected' }));
  vi.stubGlobal('fetch', fetch);
  const view = renderClient(providerList({ connections: ['google', 'apple', 'pinterest', 'linkedin'].map(provider => ({
    ...connection, provider, accountCounts: { enabled: provider === 'pinterest' ? 0 : 1, total: 1 },
  })) }));
  try {
    const retry = await view.findByRole('button', { name: 'Check again for Apple Ads' });
    const rows = () => [...view.container.querySelectorAll('.connection-row')].map(row => row.id);
    expect(rows().slice(0, 4)).toEqual(['platform-linkedin', 'platform-pinterest', 'platform-apple', 'platform-google']);
    expect(view.getByText('0 of 1 enabled')).toBeTruthy();
    fireEvent.click(retry);
    expect(await within(view.getByRole('listitem', { name: 'Apple Ads' })).findByText('Connected')).toBeTruthy();
    expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({ organization_id: 'org', category: 'advertising', provider: 'apple' });
    expect(rows().slice(0, 2)).toEqual(['platform-linkedin', 'platform-pinterest']);
    expect(view.getByText('Reconnect needed')).toBeTruthy();
  } finally { view.unmount(); vi.unstubAllGlobals(); }
});

it('links assistant selections to access settings without claiming a successful client sync', () => {
  const html = render({ connections: [{ ...connection, assistantCount: 2 }] });
  expect(html).toContain('Selected in 2 assistants');
  expect(html).toContain('/dashboard/agents#connected-assistants');
  expect(render({ connections: [{ ...connection, assistantCount: 0 }] })).toContain('No assistant selected');
  expect(render()).not.toContain('No assistant selected');
});
