// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LiveData } from '@/app/dashboard/live-data';
import { ToolCatalogEditor } from '@/components/assistants/tool-catalog-editor';
import { ToastProvider } from '@/components/ui/toast';
import { ApiKeyManager } from '@/app/dashboard/agents/api-key-manager';
import { DeveloperReference } from '@/app/dashboard/developer/developer-reference';

const requests: Array<{ url: string; init?: RequestInit; resolve: (value: Response) => void }> = [];
beforeEach(() => {
  requests.length = 0;
  window.history.replaceState(null, '', '/dashboard');
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => new Promise<Response>(resolve => requests.push({ url, init, resolve }))));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function report(name: string, spend: number) {
  return Response.json({ rows: [{ provider: 'meta', accountId: 'fixture', entity: { id: name, name }, currency: 'EUR', metrics: { spend, clicks: 1, conversions: 1, roas: null } }],
    summary: { complete: true, groups: [{ key: 'EUR', currency: 'EUR', accounts: [{ provider: 'meta', account_id: 'fixture' }], metrics: { spend, clicks: 1, conversions: 1, roas: null } }] } });
}

it('applies dates to the report and ignores an older response after changing range again', async () => {
  render(<LiveData organizationId="fixture" />);
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => requests[0]!.resolve(report('Initial campaign', 7)));
  expect(await screen.findByText('Initial campaign')).toBeTruthy();
  expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeTruthy();
  expect(screen.getByRole('group', { name: 'Report filters' })).toBeTruthy();
  const metrics = within(screen.getByRole('region', { name: 'Performance summary' }));
  expect(metrics.getByText('In EUR')).toBeTruthy();
  expect(metrics.getByText('Platform-reported')).toBeTruthy();
  expect(metrics.getByText('Return on ad spend')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Date range: Last 7 days' }));
  fireEvent.click(screen.getByRole('button', { name: 'Today' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply range' }));
  expect(screen.queryByText('Initial campaign')).toBeNull();
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1]!.url).toContain('range=today');
  fireEvent.click(screen.getByRole('button', { name: 'Date range: Today' }));
  fireEvent.click(screen.getByRole('button', { name: 'Yesterday' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply range' }));
  await waitFor(() => expect(requests).toHaveLength(3));
  await act(async () => { requests[2]!.resolve(report('Yesterday campaign', 3)); requests[1]!.resolve(report('Stale today campaign', 99)); });
  expect(await screen.findByText('Yesterday campaign')).toBeTruthy();
  expect(screen.queryByText('Stale today campaign')).toBeNull();
  expect(window.location.search).toContain('range=yesterday');
  expect(screen.getByRole('link', { name: 'Campaign report' }).getAttribute('href')).toBe('/dashboard/reports?range=yesterday');
});

it('keeps draft dates local until Apply and leaves the report unchanged on Cancel', async () => {
  render(<LiveData organizationId="fixture" />);
  fireEvent.click(screen.getByRole('button', { name: 'Date range: Last 7 days' }));
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-31' } });
  expect(requests).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('button', { name: 'Date range: Last 7 days' })).toBeTruthy();
  expect(requests).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Date range: Last 7 days' }));
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-31' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply range' }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1]!.url).toContain('range=custom&from=2026-01-01&to=2026-01-31');
  expect(window.location.search).toContain('from=2026-01-01');
});

it('opens the linked connection’s settings and saves only after an explicit user action', async () => {
  window.history.replaceState(null, '', '/dashboard/agents?connection=fixture&kind=key#connected-assistants');
  render(<ToastProvider><ToolCatalogEditor organizationId="fixture-project" connection={{ type: 'key', id: 'fixture' }} initialSelection={{ profile: 'standard', providers: ['meta'] }} onSaved={vi.fn()} /></ToastProvider>);
  const dialog = screen.getByRole('dialog', { name: 'API key tool access' });
  expect(within(dialog).getByRole('radio', { name: /^Standard/ })).toHaveProperty('checked', true);
  expect(within(dialog).getByRole('button', { name: 'Save tool access' })).toHaveProperty('disabled', true);
  expect(requests).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole('radio', { name: /^Full/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save tool access' }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(JSON.parse(requests[0]!.init!.body as string)).toMatchObject({ selection: { profile: 'full', providers: ['meta'] } });
  await act(async () => requests[0]!.resolve(Response.json({ selection: { profile: 'full', providers: ['meta'] } })));
  expect(await screen.findByText('Tool access saved. Refresh tools in your assistant.')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('reveals API key settings in Developer settings when following a capability link', async () => {
  window.history.replaceState(null, '', '/dashboard/developer?connection=fixture&kind=key');
  render(<ApiKeyManager organizationId="fixture-project" suggestedProviders={[]} />);
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => requests[0]!.resolve(Response.json({ oauthGrants: [], keys: [{ id: 'fixture', name: 'Fixture key', keyPrefix: 'fixture', createdAt: new Date().toISOString(), lastUsedAt: null, toolSelection: { profile: 'standard', providers: ['meta'] } }] })));
  const dialog = await screen.findByRole('dialog', { name: 'API key tool access' });
  expect(within(dialog).getByRole('radio', { name: /^Standard/ })).toHaveProperty('checked', true);
  expect(requests).toHaveLength(1);
});

it('marks keys that cannot change ads as read only', async () => {
  render(<ApiKeyManager organizationId="fixture-project" suggestedProviders={[]} />);
  await waitFor(() => expect(requests).toHaveLength(1));
  const key = { keyPrefix: 'fixture', createdAt: new Date().toISOString(), lastUsedAt: null };
  await act(async () => requests[0]!.resolve(Response.json({ keys: [
    { ...key, id: 'reader', name: 'Reader key', scopes: ['tools:read'] },
    { ...key, id: 'editor', name: 'Editor key', scopes: ['tools:read', 'tools:write'] },
  ] })));
  expect(screen.getByText('Reader key').closest('li')?.textContent).toContain('Read only');
  expect(screen.getByText('Editor key').closest('li')?.textContent).not.toContain('Read only');
});

it('previews a Standard migration and limits it to connected platforms when saved', async () => {
  render(<ToastProvider><ToolCatalogEditor organizationId="fixture-project" connection={{ type: 'key', id: 'fixture' }}
    initialSelection={{ profile: 'full', providers: null }} suggestedProviders={['meta']} scopes={['tools:read']}
    catalogCounts={[
      { providers: [], counts: { full: { read: 3, write: 1 }, reporting: { read: 3, write: 0 }, standard: { read: 3, write: 1 } } },
      { providers: ['meta'], counts: { full: { read: 20, write: 10 }, reporting: { read: 20, write: 0 }, standard: { read: 7, write: 4 } } },
      { providers: ['google'], counts: { full: { read: 30, write: 15 }, reporting: { read: 30, write: 0 }, standard: { read: 8, write: 2 } } },
    ]} onSaved={vi.fn()} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: /^Tool access/ }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('status', { name: 'Estimated tool count' }).textContent).toBe('53 → 10 tools with Standard');
  expect(dialog.getByRole('link', { name: /on-demand tool loading/ }).getAttribute('href')).toBe('/dashboard/developer#tool-search');
  fireEvent.click(dialog.getByRole('button', { name: 'Use Standard' }));
  expect(dialog.getByRole('status', { name: 'Estimated tool count' }).textContent).toBe('53 → 10 tools after saving');
  expect(dialog.getByRole('checkbox', { name: 'Meta Ads' })).toHaveProperty('checked', true);
  expect(dialog.getByRole('checkbox', { name: 'Google Ads' })).toHaveProperty('checked', false);
  expect(requests).toHaveLength(0);
  fireEvent.click(dialog.getByRole('button', { name: 'Save tool access' }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(JSON.parse(requests[0]!.init!.body as string)).toMatchObject({ selection: { profile: 'standard', providers: ['meta'] } });
  await act(async () => requests[0]!.resolve(Response.json({ selection: { profile: 'standard', providers: ['meta'] } })));
});

it('counts every tool for Full when specialist categories were selected before', () => {
  const none = { read: 0, write: 0 };
  render(<ToolCatalogEditor organizationId="fixture-project" connection={{ type: 'key', id: 'fixture' }}
    initialSelection={{ profile: 'standard', providers: null, categories: ['audiences'] }} scopes={['tools:read']}
    catalogCounts={[{ providers: ['meta'], counts: { full: { read: 20, write: 0 }, reporting: { read: 5, write: 0 }, standard: { read: 7, write: 0 } }, categories: {
      audiences: { reportingBase: none, reportingCategory: { read: 4, write: 0 }, standardBase: none, standardCategory: { read: 4, write: 0 }, full: { read: 4, write: 0 } },
      measurement: { reportingBase: { read: 5, write: 0 }, reportingCategory: { read: 5, write: 0 }, standardBase: { read: 7, write: 0 }, standardCategory: { read: 7, write: 0 }, full: { read: 16, write: 0 } },
    } }]} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /^Tool access/ }));
  const count = screen.getByRole('status', { name: 'Estimated tool count' });
  fireEvent.click(screen.getByRole('radio', { name: /^Full/ }));
  expect(count.textContent).toBe('11 → 20 tools after saving');
  fireEvent.click(screen.getByRole('radio', { name: /^Reporting/ }));
  expect(count.textContent).toBe('11 → 9 tools after saving');
});

it('keeps unsaved access choices after a failure and discards them only when canceled', async () => {
  render(<ToolCatalogEditor organizationId="fixture-project" name="Claude"
    connection={{ type: 'oauth', client_id: 'client', user_id: 'owner', resource: 'https://app.adport.test/mcp', organization_group_id: null }}
    initialSelection={{ profile: 'reporting', providers: null }} onSaved={vi.fn()} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Manage access for Claude' }));
  const dialog = screen.getByRole('dialog', { name: 'Claude access' });
  expect(within(dialog).queryByRole('checkbox')).toBeNull();
  fireEvent.click(within(dialog).getByRole('radio', { name: 'Choose platforms' }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Google Ads' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save tool access' }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(JSON.parse(requests[0]!.init!.body as string)).toMatchObject({ selection: { profile: 'reporting', providers: ['google'] } });
  await act(async () => requests[0]!.resolve(Response.json({ error: 'Try again.' }, { status: 503 })));
  expect(await within(dialog).findByRole('alert')).toHaveProperty('textContent', 'Try again.');
  expect(within(dialog).getByRole('checkbox', { name: 'Google Ads' })).toHaveProperty('checked', true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Manage access for Claude' }));
  expect(within(screen.getByRole('dialog')).getByRole('radio', { name: 'All platforms' })).toHaveProperty('checked', true);
  expect(requests).toHaveLength(1);
});

it('explains each access tier without changing the current selection', () => {
  render(<ToolCatalogEditor organizationId="fixture-project" name="Claude"
    connection={{ type: 'key', id: 'fixture' }} initialSelection={{ profile: 'standard', providers: null }} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Manage access for Claude' }));
  const dialog = screen.getByRole('dialog', { name: 'Claude access' });
  for (const [tier, details] of [['Reporting', 'Read-only access'], ['Standard', 'everyday campaign tools'], ['Full', 'advanced tools where supported']]) {
    const icon = within(dialog).getByRole('button', { name: `About ${tier} access` });
    fireEvent.click(icon);
    expect(within(dialog).getByRole('tooltip').textContent).toContain(details);
    expect(icon.getAttribute('aria-describedby')).toBe(within(dialog).getByRole('tooltip').id);
    expect(fireEvent.keyDown(icon, { key: 'Escape' })).toBe(false);
    expect(within(dialog).queryByRole('tooltip')).toBeNull();
  }
  expect(within(dialog).getByRole('radio', { name: /^Standard/ })).toHaveProperty('checked', true);
  expect(within(dialog).getByRole('button', { name: 'Save tool access' })).toHaveProperty('disabled', true);
  expect(requests).toHaveLength(0);
});

it.each([false, true])('creates a read-only key unless changes are explicitly selected (%s)', async write => {
  render(<ApiKeyManager organizationId="fixture-project" suggestedProviders={['google']} />);
  await waitFor(() => expect(requests).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  const form = within(screen.getByRole('dialog', { name: 'Create API key' }));
  const allowChanges = form.getByRole('checkbox', { name: 'Allow ad changes' });
  expect(allowChanges).toHaveProperty('checked', false);
  if (write) fireEvent.click(allowChanges);
  fireEvent.click(form.getByRole('button', { name: /^Create key$/ }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(JSON.parse(requests[1]!.init?.body as string)).toMatchObject({
    name: 'Agent key', scopes: write ? ['tools:read', 'tools:write'] : ['tools:read'],
    selection: { profile: 'standard', providers: ['google'] },
  });
  await act(async () => requests[1]!.resolve(Response.json({ key: 'fixture-key-secret' })));
  const result = within(screen.getByRole('dialog', { name: 'API key created' }));
  expect(result.getByLabelText('New API key')).toHaveProperty('type', 'password');
  fireEvent.click(result.getByRole('button', { name: 'Show key' }));
  expect(result.getByLabelText('New API key')).toHaveProperty('value', 'fixture-key-secret');
  fireEvent.click(result.getByRole('button', { name: 'Done' }));
  expect(screen.queryByLabelText('New API key')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Create API key' }));
  expect(requests[0]!.init?.signal?.aborted).toBe(true);
  await act(async () => {
    requests[2]!.resolve(Response.json({ keys: [{ id: 'new', name: 'Agent key', keyPrefix: 'fixture', createdAt: new Date().toISOString(), lastUsedAt: null }] }));
    requests[0]!.resolve(Response.json({ keys: [] }));
  });
  expect(screen.getByText('Agent key', { exact: true })).toBeTruthy();
});

it('copies the API tool search configuration with a placeholder for the key', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(<ToastProvider><DeveloperReference baseUrl="https://app.adport.test" /></ToastProvider>);
  expect(screen.getByRole('heading', { name: /Tool search/ }).closest('section')?.id).toBe('tool-search');
  fireEvent.click(screen.getByRole('button', { name: 'Copy OpenAI Responses API tool search config' }));
  fireEvent.click(screen.getByRole('button', { name: 'Claude Messages API' }));
  expect(screen.getByRole('button', { name: 'Claude Messages API' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Copy Claude Messages API tool search config' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy List ad accounts URL' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
  expect(JSON.parse(writeText.mock.calls[0]![0]).tools).toEqual([
    { type: 'tool_search' },
    expect.objectContaining({ type: 'mcp', server_url: 'https://app.adport.test/mcp', authorization: 'YOUR_ADPORT_API_KEY', defer_loading: true }),
  ]);
  expect(JSON.parse(writeText.mock.calls[1]![0])).toMatchObject({
    mcp_servers: [{ name: 'adport', url: 'https://app.adport.test/mcp', authorization_token: 'YOUR_ADPORT_API_KEY' }],
    tools: [
      { type: 'tool_search_tool_bm25_20251119' },
      { type: 'mcp_toolset', mcp_server_name: 'adport', default_config: { defer_loading: true } },
    ],
  });
  expect(writeText.mock.calls[2]![0]).toBe('https://app.adport.test/api/v1/accounts');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Copy List ad accounts URL' }).textContent).toContain('Copied!'));
  expect(screen.queryByText('Copied to clipboard.')).toBeNull();
});

it('stops a stuck overview request and lets the user retry without displaying late results', async () => {
  vi.useFakeTimers();
  try {
    render(<LiveData organizationId="fixture" />);
    await act(() => vi.advanceTimersByTimeAsync(25_000));
    expect(requests[0]?.init?.signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retry report' }));
    await act(async () => {
      requests[1]!.resolve(report('New result', 7));
      requests[0]!.resolve(report('Late result', 99));
    });
    expect(screen.getByText('New result')).toBeTruthy();
    expect(screen.queryByText('Late result')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('shows the current report before comparing it, and discards a previous period after the range changes', async () => {
  render(<LiveData organizationId="fixture" />);
  const current = await report('Current', 40).json();
  const resolved_range = { start: '2026-01-01', end: '2026-01-07' };
  await act(async () => requests[0]!.resolve(Response.json({ ...current, resolved_range })));
  expect(await screen.findByText('Current')).toBeTruthy();
  expect(requests[1]?.url).toContain('range=custom&from=2025-12-25&to=2025-12-31');
  await act(async () => requests[1]!.resolve(report('Current', 20)));
  expect(await screen.findByText('What changed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Date range: Last 7 days' }));
  fireEvent.click(screen.getByRole('button', { name: 'Yesterday' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply range' }));
  expect(screen.queryByText('What changed')).toBeNull();
  await act(async () => requests[2]!.resolve(Response.json({ ...current, resolved_range, truncated: true })));
  expect(screen.getByText('Current')).toBeTruthy();
  expect(requests).toHaveLength(3);
});
