// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { parseCampaignRange } from '@/app/dashboard/reports/range';
import { FindingsTable } from '@/app/dashboard/findings/findings-table';
import { AccountAccessManager } from '@/app/dashboard/accounts/account-access-manager';
import { DEFAULT_POLICY } from '@adport/core';
import DashboardError from '@/app/dashboard/error';
import { ApprovalQueue } from '@/app/dashboard/approvals/approval-queue';
import { ToastProvider } from '@/components/ui/toast';
import { PendingAccountSelections } from '@/components/connections/pending-account-selections';
import type { PendingOperationRow } from '@/lib/repository';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('uses a stable report default and carries supported Overview ranges through', () => {
  expect(parseCampaignRange({})).toEqual({ range: 'last_30_days' });
  expect(parseCampaignRange({ range: 'last_7_days' })).toEqual({ range: 'last_7_days' });
  expect(parseCampaignRange({ range: 'custom', from: '2025-01-02', to: '2025-01-03' })).toEqual({ range: { start: '2025-01-02', end: '2025-01-03' } });
  for (const params of [
    { range: 'all_time' },
    { range: 'custom', from: '2025-03-02', to: '2025-03-01' },
  ]) expect(parseCampaignRange(params)).toMatchObject({ range: 'last_30_days', warning: expect.stringContaining('isn’t valid') });
});

it('gives a support reference for a failed page instead of the internal message', () => {
  const retry = vi.fn();
  render(<DashboardError error={Object.assign(new Error('Minified React error #441'), { digest: '491145550' })} retry={retry} />);
  expect(screen.getByRole('alert').textContent).toContain('491145550');
  expect(screen.queryByText(/Minified/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(retry).toHaveBeenCalledOnce();
});

it('separates unusable grants from working access and does not expose role-gated actions', () => {
  const account = { provider: 'google', currency: 'EUR', status: 'active', enabled: true };
  render(<AccountAccessManager organizationId="project" accounts={[
    { ...account, accountId: 'a', name: 'Ready', connectionStatus: 'connected' },
    { ...account, accountId: 'b', name: 'Expired', connectionStatus: 'revoked' },
  ]} canManage={false} maxActiveAccounts={15} />);
  expect(screen.getByText('Ready')).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: /Access status/ })).toBeNull();
  expect(screen.getByText('Expired')).toBeTruthy();
  expect(screen.getByText('Connection needs attention')).toBeTruthy();
  expect(screen.queryByRole('link', { name: /Reconnect/ })).toBeNull();
  expect(screen.queryByRole('switch')).toBeNull();
});

it('announces successful access changes without inserting a row or hiding a save error', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ error: 'Retry this change' }, { status: 500 })));
  render(<ToastProvider><AccountAccessManager organizationId="project" canManage maxActiveAccounts={15}
    accounts={[{ provider: 'gsc', accountId: 'domain', name: 'Example', currency: null, status: 'siteOwner', enabled: false }]} category="analytics" /></ToastProvider>);
  const toggle = screen.getByRole('switch', { name: 'Adport access for Example' });
  fireEvent.click(toggle);
  expect(await within(screen.getByRole('region', { name: 'Notifications' })).findByText('Adport access enabled for Example.')).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Analytics account access' })).queryByText(/Adport access enabled/)).toBeNull();
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(within(screen.getByRole('region', { name: 'Notifications' })).getByRole('button', { name: 'Dismiss notification' }));
  await waitFor(() => expect(screen.queryByText('Adport access enabled for Example.')).toBeNull());
  fireEvent.click(toggle);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Retry this change');
  expect(toggle.getAttribute('aria-checked')).toBe('true');
});

it('opens a pending Search Console site selection directly on Analytics', () => {
  render(<PendingAccountSelections canManage connections={[{ provider: 'gsc', status: 'connected', accountSelectionId: 'fixture-selection' }]} />);
  expect(screen.getByRole('heading', { name: 'Finish adding sources' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Choose sites' }).getAttribute('href')).toBe('/dashboard/analytics?selection_id=fixture-selection');
});

it('shows open findings by severity and distinguishes a cleared queue from an empty audit history', () => {
  const common = { provider: 'google', accountId: 'a', detail: 'Details', recommendation: 'Check tracking', entity: { id: '123', level: 'campaign', name: 'Brand' }, updatedAt: '2025-01-01T00:00:00Z', updatedLabel: 'Jan 1, 2025, 12:00 AM UTC' };
  const resolved = { ...common, id: 'a', title: 'Done', status: 'applied', severity: 'critical' } as const;
  const { rerender } = render(<FindingsTable findings={[
    { ...common, id: 'b', title: 'Notice', status: 'open', severity: 'info' },
    { ...common, id: 'c', title: 'Action needed', status: 'open', severity: 'critical' },
    resolved,
  ]} />);
  expect(within(screen.getAllByRole('row')[1]!).getByText('Action needed')).toBeTruthy();
  expect(screen.queryByText('Done')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Resolved 1' }));
  expect(screen.getByText('Done')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open 2' }));
  rerender(<FindingsTable findings={[resolved]} />);
  expect(screen.getByRole('heading', { name: 'No open findings' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'View all findings' }));
  expect(screen.getByText('Done')).toBeTruthy();
});

it('keeps active approvals in expiry order and leaves assistant-only previews read-only', () => {
  const now = Date.now();
  function operation(id: string, delay: number): PendingOperationRow {
    return { id, provider: 'google', operationHash: '', operation: { tool: id, accountId: '123' },
      preview: { summary: id, changes: [], coercions: [], budgetDeltas: [], serverValidated: false },
      createdBy: null, createdAt: new Date(now), expiresAt: new Date(now + delay), consumedAt: null };
  }
  render(<ApprovalQueue projectId="project" policy={DEFAULT_POLICY} canApprove={false}
    pending={[operation('Later', 50_000), operation('Expired', -10), operation('Soon', 30_000)]} />);
  expect(screen.queryByRole('heading', { name: 'Expired' })).toBeNull();
  expect(within(screen.getAllByRole('article')[0]!).getByRole('heading', { name: 'Soon' })).toBeTruthy();
  expect(screen.getByRole('link', { name: /Next/ }).getAttribute('href')).toBe('/dashboard/approvals?review=Later');
  expect(screen.queryByRole('button', { name: 'Hold to apply' })).toBeNull();
});

it('says a budget change once, in words and with its currency', () => {
  const line = '~ dailyBudget: 10 → 12.000000 USD';
  const operation: PendingOperationRow = {
    id: 'budget', provider: 'linkedin', operationHash: '', operation: { tool: 'campaign_set_budget', accountId: '123' },
    preview: { summary: 'Change LinkedIn campaign "Spring" budget', changes: [line], coercions: [], serverValidated: false,
      budgetDeltas: [{ target: 'campaign 9 dailyBudget', currency: 'USD', fromMicros: 10_000_000, toMicros: 12_000_000 }] },
    createdBy: null, createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000), consumedAt: null,
  };
  const { container, rerender } = render(<ApprovalQueue projectId="project" policy={DEFAULT_POLICY} canApprove={false} pending={[operation]} />);
  expect(screen.getByText('Daily budget', { selector: '.diff-target' })).toBeTruthy();
  expect(screen.queryByText('Currency unavailable')).toBeNull();
  expect(container.querySelector('.ticket-statements')).toBeNull();
  expect(container.querySelector('.ticket-details')?.textContent).toContain(line);

  // Another change next to the budget has to stay visible.
  rerender(<ApprovalQueue projectId="project" policy={DEFAULT_POLICY} canApprove={false} pending={[{ ...operation, preview: { ...operation.preview, changes: [line, '~ bid strategy'] } }]} />);
  expect(container.querySelector('.ticket-statements')?.textContent).toBe('Bid strategy');
});

it('offers dashboard approval only to editors for a current proposal', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'applied' }));
  vi.stubGlobal('fetch', fetch);
  const operation: PendingOperationRow = {
    id: 'pending', provider: 'google', operationHash: '', operation: { tool: 'google_add_campaign_negative_keywords', accountId: '123' },
    preview: { summary: 'Add campaign negative keywords', changes: ['Add [synthetic term] to campaign 42'], coercions: [], budgetDeltas: [], serverValidated: true },
    createdBy: null, createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000), consumedAt: null, dashboardApproval: 'ready',
  };
  const { rerender } = render(<ApprovalQueue projectId="project" policy={{ ...DEFAULT_POLICY, require_dashboard_approval: true }} canApprove={false} pending={[operation]} />);
  expect(screen.queryByRole('button', { name: 'Hold to apply' })).toBeNull();
  rerender(<ToastProvider><ApprovalQueue projectId="project" policy={{ ...DEFAULT_POLICY, require_dashboard_approval: true }} canApprove
    pending={[{ ...operation, id: 'stale', dashboardApproval: 'stale' }, operation]} /></ToastProvider>);
  expect(screen.getByText('Request a fresh preview to apply this change.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Hold to apply' })).toBeNull();
  rerender(<ToastProvider><ApprovalQueue projectId="project" policy={{ ...DEFAULT_POLICY, require_dashboard_approval: true }} canApprove
    selected="pending" pending={[{ ...operation, id: 'stale', dashboardApproval: 'stale' }, operation]} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Hold to apply' }), { detail: 0 });
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/approvals/pending?projectId=project', { method: 'POST' });
  expect(await screen.findByText('Change applied.')).toBeTruthy();
  cleanup();

  // Declining is one click and leaves the platform alone.
  fetch.mockReset().mockResolvedValue(Response.json({ status: 'declined' }));
  render(<ToastProvider><ApprovalQueue projectId="project" policy={DEFAULT_POLICY} canApprove pending={[operation]} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  expect(await screen.findByText('Declined. Nothing was changed.')).toBeTruthy();
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/approvals/pending?projectId=project', { method: 'DELETE' });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Hold to apply' }).disabled).toBe(true);
  cleanup();

  const adminsOnly = { ...DEFAULT_POLICY, require_dashboard_approval: true, dashboard_approvers: 'admins' as const };
  const queue = (role: 'member' | 'admin') => <ToastProvider><ApprovalQueue projectId="project" policy={adminsOnly} canApprove role={role} pending={[operation]} /></ToastProvider>;
  const second = render(queue('member'));
  expect(screen.getByText('A project owner or admin can approve this change.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Hold to apply' })).toBeNull();
  second.rerender(queue('admin'));
  expect(screen.getByRole('button', { name: 'Hold to apply' })).toBeTruthy();
});
