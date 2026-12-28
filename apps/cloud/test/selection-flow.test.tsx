// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProviderAccountPicker } from '@/app/account-selection/provider-account-picker';
import { UpgradeProvider } from '@/components/billing/upgrade-context';
import { SelectionReturn, resumeSelection, markSelectionReturn } from '@/components/billing/selection-return';
import { matchesProvider } from '@/lib/connections/providers';
import { ProviderConnections } from '@/app/dashboard/connections/provider-connections';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/app/dashboard/billing/actions', () => ({ startProjectSubscriptionForm: vi.fn(), changeProjectSubscriptionForm: vi.fn() }));

const selectionId = '00000000-0000-4000-8000-000000000010';
const props = { selectionId, organizationId: 'project', provider: 'meta', maxActiveAccounts: 2, organizationActiveCount: 1,
  accounts: ['One', 'Two', 'Three', 'Four'].map(id => ({ provider: 'meta', id, name: id })),
  initialSelectedIds: ['One', 'Two'], initialEnabledIds: ['One'], initialPageIds: ['123'], pages: [{ id: '123', name: 'West' }] };
const yes = { monthly: true, annual: true };
const owner = { planId: 'free' as const, canManageBilling: true, projectId: 'project', billingOptions: {
  hasSubscription: false, portalAvailable: false, available: { pro: yes, growth: yes, business: yes } } };
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ saved: true })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); vi.clearAllMocks(); });

it('counts only new accounts and confirms removing an existing Page', async () => {
  render(<ProviderAccountPicker {...props} />);
  expect(screen.getByText('Disabled')).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/Three/));
  expect(screen.getByText('2 of 2 slots across projects')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add 1 account' })).toBeTruthy();
  const page = screen.getByLabelText(/Allow Page West/);
  expect(page).toHaveProperty('checked', true);
  fireEvent.click(page);
  fireEvent.click(screen.getByText('Review changes'));
  expect(screen.getByRole('dialog', { name: 'Remove 1 Facebook Page from this project?' })).toBeTruthy();
  fireEvent.click(screen.getByText('Cancel'));
  expect(fetch).not.toHaveBeenCalled();
});

it('saves only a draft before offering an upgrade and restores the same selection', async () => {
  const view = render(<UpgradeProvider value={owner}><ProviderAccountPicker {...props} /></UpgradeProvider>);
  fireEvent.click(screen.getByText('Select all'));
  fireEvent.click(screen.getByText('Continue'));
  expect(await screen.findByText('Upgrade to Pro')).toBeTruthy();
  expect(document.querySelector('.connection-progress [aria-current]')?.textContent).toContain('Choose accounts');
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
  expect(body).toEqual({ selectionId, organizationId: 'project', draft: true, accountIds: ['One', 'Two', 'Three', 'Four'], pageIds: ['123'] });
  expect(router.replace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Choose fewer accounts'));
  expect(screen.getByLabelText(/Four/)).toHaveProperty('checked', true);
  view.unmount();
  render(<ProviderAccountPicker {...props} maxActiveAccounts={5} draft={body} />);
  fireEvent.click(screen.getByText('Add 2 accounts'));
  await waitFor(() => expect(router.replace).toHaveBeenCalled());
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body))).toMatchObject({ enableAccess: true, pageIds: ['123'] });
});

it('lets admins share a plan or explicitly import with new access off', async () => {
  render(<UpgradeProvider value={{ ...owner, canManageBilling: false }}><ProviderAccountPicker {...props} /></UpgradeProvider>);
  fireEvent.click(screen.getByText('Select all'));
  fireEvent.click(screen.getByText('Continue'));
  expect(await screen.findByText('Copy Pro plan link')).toBeTruthy();
  expect(screen.queryByText('Upgrade to Pro')).toBeNull();
  fireEvent.click(screen.getByText('Save for later'));
  await waitFor(() => expect(router.replace).toHaveBeenCalled());
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body))).toMatchObject({ enableAccess: false });
});

it.each(['complete', 'canceled', 'review'])('resumes once after billing returns with %s', checkout => {
  markSelectionReturn('project', selectionId);
  const navigate = vi.fn();
  const state = { projectId: 'project', pending: false, checkout };
  resumeSelection({ ...state, pending: true }, navigate);
  expect(navigate).not.toHaveBeenCalled();
  resumeSelection(state, navigate);
  resumeSelection(state, navigate);
  expect(navigate).toHaveBeenCalledExactlyOnceWith('/account-selection?selection_id=' + selectionId);
});

it('only offers a pending selection to the originating project', () => {
  markSelectionReturn('project', selectionId);
  const view = render(<SelectionReturn projectId="different" pending />);
  expect(screen.queryByRole('link')).toBeNull();
  view.rerender(<SelectionReturn projectId="project" pending />);
  expect(screen.getByRole('link').getAttribute('href')).toBe('/account-selection?selection_id=' + selectionId);
});

it('distinguishes a working connection from a pending reconnect and a failed authorization', () => {
  const connection = { provider: 'google', status: 'connected' as const, externalLabel: null, lastError: null, connectedAt: '', lastVerifiedAt: null };
  render(<ProviderConnections variant="chooser" canManage projectName="Demo" organizationId="project"
    oauthProviders={(['google', 'meta', 'tiktok'] as const).map(id => ({ id, available: true }))}
    connections={[connection, { ...connection, provider: 'meta', pendingReconnectId: selectionId }, { ...connection, provider: 'tiktok', status: 'error' }]} />);
  expect(screen.getByText('Add accounts')).toBeTruthy();
  expect(screen.getByText('Continue setup').getAttribute('href')).toContain(selectionId);
  expect(screen.getByText('Reconnect')).toBeTruthy();
});

it('matches familiar platform names and tracking abbreviations', () => {
  expect(matchesProvider('meta', ' Facebook ')).toBe(true);
  expect(matchesProvider('microsoft', 'Bing')).toBe(true);
  expect(matchesProvider('x', 'Twitter')).toBe(true);
  expect(matchesProvider('ga4', 'GA4')).toBe(true);
  expect(matchesProvider('gsc', 'GSC')).toBe(true);
});
