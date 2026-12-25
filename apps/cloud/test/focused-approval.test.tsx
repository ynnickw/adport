// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@adport/core';
import ApprovalPage from '@/app/approvals/[id]/page';
import type { PendingOperationRow } from '@/lib/repository';

const mocks = vi.hoisted(() => ({ tenant: vi.fn(), list: vi.fn(), plan: vi.fn(), policy: vi.fn() }));
vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: mocks.tenant }));
vi.mock('@/lib/billing/plans', () => ({ applyPlanToPrincipal: mocks.plan }));
vi.mock('@/lib/repository', () => ({ listPendingOperations: mocks.list, getOrganizationPolicy: mocks.policy }));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('Not found'); },
  useRouter: () => ({ refresh: vi.fn() }),
}));

const id = '11111111-1111-4111-8111-111111111111';
const projectId = '22222222-2222-4222-8222-222222222222';
const project = { id: projectId, name: 'Test project', organizationName: 'Test organization', role: 'member' };
const page = () => ApprovalPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ projectId }) });
const policy = { ...DEFAULT_POLICY, require_dashboard_approval: true };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tenant.mockResolvedValue({ userId: 'signed-in-user', organizationId: 'another-project', projects: [project] });
  mocks.policy.mockResolvedValue(policy);
  mocks.plan.mockResolvedValue({ scopes: ['tools:write'] });
  const preview: PendingOperationRow = {
    id, provider: 'google', operationHash: '', operation: { tool: 'google_add_campaign_negative_keywords', accountId: '123' },
    preview: { summary: 'Add campaign negative keywords', changes: ['Add [synthetic term] to campaign 42'], coercions: [], budgetDeltas: [], serverValidated: true },
    createdBy: null, createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000), consumedAt: null, dashboardApproval: 'ready',
  };
  mocks.list.mockResolvedValue([preview]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('loads only the linked proposal and applies it from the authorized project regardless of the active project', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'applied' }));
  vi.stubGlobal('fetch', fetch);
  render(await page());
  expect(mocks.list).toHaveBeenCalledExactlyOnceWith(projectId, 1, { policy, pendingId: id });
  expect(screen.getByText('Test project · Test organization')).toBeTruthy();
  expect(screen.getByText('Add [synthetic term] to campaign 42', { selector: '.ticket-statements li' })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  const button = screen.getByRole('button', { name: 'Hold to apply' });
  // Dispatched events have no active pointer, so jsdom refuses to capture one.
  const capture = vi.fn();
  button.setPointerCapture = capture;
  vi.useFakeTimers();
  fireEvent.click(button, { detail: 1 });
  expect(fetch).not.toHaveBeenCalled();

  fireEvent.keyDown(button, { key: ' ' });
  expect(button.getAttribute('data-holding')).toBe('true');
  act(() => vi.advanceTimersByTime(899));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.keyUp(button, { key: ' ' });
  expect(button.hasAttribute('data-holding')).toBe(false);
  act(() => vi.advanceTimersByTime(100));
  expect(fetch).not.toHaveBeenCalled();

  fireEvent(button, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  expect(button.getAttribute('data-holding')).toBe('true');
  expect(capture).toHaveBeenCalledOnce();
  fireEvent(button, new MouseEvent('pointercancel', { bubbles: true }));
  act(() => vi.advanceTimersByTime(900));
  expect(fetch).not.toHaveBeenCalled();

  fireEvent(button, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  await act(async () => { vi.advanceTimersByTime(900); });
  vi.useRealTimers();
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`/api/approvals/${id}?projectId=${projectId}`, { method: 'POST' });
  expect(await screen.findByText('Change applied.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Hold to apply' })).toBeNull();
});

it('rejects a link to an inaccessible project before loading its proposal', async () => {
  mocks.tenant.mockResolvedValue({ userId: 'signed-in-user', projects: [] });
  await expect(page()).rejects.toThrow('Not found');
  expect(mocks.list).not.toHaveBeenCalled();
});

it('tells a member that only owners and admins approve', async () => {
  mocks.policy.mockResolvedValue({ ...policy, dashboard_approvers: 'admins' });
  const { rerender } = render(await page());
  expect(screen.getAllByText('A project owner or admin can approve this change.')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Hold to apply' })).toBeNull();
  mocks.tenant.mockResolvedValue({ userId: 'signed-in-user', projects: [{ ...project, role: 'admin' }] });
  rerender(await page());
  expect(screen.getByRole('button', { name: 'Hold to apply' })).toBeTruthy();
});

it('shows an unavailable preview or a read-only preview without an approval action', async () => {
  mocks.tenant.mockResolvedValue({ userId: 'signed-in-user', projects: [{ ...project, role: 'viewer' }] });
  const { rerender } = render(await page());
  expect(screen.getByText('A project member with write access can approve this change.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Hold to apply' })).toBeNull();
  mocks.list.mockResolvedValue([]);
  rerender(await page());
  expect(screen.getByRole('heading', { name: 'Preview unavailable' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Hold to apply' })).toBeNull();
});

/** What a reviewer reads before opening the technical details. */
const shown = (container: HTMLElement) => [...container.querySelectorAll('.ticket-body > .ticket-fields > div')].map(row => row.textContent);
const single = (preview: Partial<PendingOperationRow['preview']>): PendingOperationRow => ({
  id, provider: 'meta', operationHash: '', operation: { tool: 'meta_duplicate_campaign', accountId: '456', kind: 'create' },
  preview: { summary: 'Copy campaign "Winter" to "Winter 2027" (PAUSED)', changes: ['+ campaign "Winter 2027" from 100, status PAUSED'], coercions: [], budgetDeltas: [], serverValidated: false, ...preview },
  createdBy: null, createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000), consumedAt: null, dashboardApproval: 'ready',
});

it('shows one change in readable words, with every budget and warning it brings', async () => {
  const budgets = [{ target: 'copied ad set "Women" daily budget', currency: 'EUR', toMicros: 20_000_000 }, { target: 'copied ad set "Men" daily budget', currency: 'EUR', toMicros: 30_000_000 }];
  mocks.list.mockResolvedValue([single({ budgetDeltas: budgets, notes: ['The new campaign starts paused.', 'Project note.'], review: { provider: 'meta', accountId: '456', kind: 'create', title: 'Copy campaign', subject: 'Winter 2027',
    notices: ['The new campaign starts paused.', 'Meta does not check copies in advance.'], fields: [{ label: 'Copy of', after: 'Winter' }, { label: 'Women', after: 20_000_000, format: 'money', currency: 'EUR' }, { label: 'Countries', after: ['DE', 'AT'] }] } })]);
  const { container } = render(await page());
  // The review forgot the second budget. It is listed all the same.
  expect(shown(container)).toEqual(['Copy ofWinter', 'Women€20.00', 'CountriesGermany, Austria', 'Copied ad set "Men" daily budget€30.00', 'StatusPaused']);
  expect(container.querySelector('.ticket-diff')).toBeNull();
  expect(container.querySelector('.ticket-statements')).toBeNull();
  expect(container.querySelector('.ticket-lines')?.textContent).toBe('+ campaign "Winter 2027" from 100, status PAUSED');
  expect([...container.querySelectorAll('.ticket-notes li')].map(note => note.textContent)).toEqual(['The new campaign starts paused.', 'Meta does not check copies in advance.', 'Project note.']);
});

it('shows a single budget large and not a second time in the list', async () => {
  mocks.list.mockResolvedValue([single({ budgetDeltas: [{ target: 'new ad set "Women" daily budget', currency: 'EUR', toMicros: 20_000_000 }], review: { provider: 'meta', accountId: '456', kind: 'create', title: 'Create ad set', notices: [],
    fields: [{ label: 'Daily budget', after: 20_000_000, format: 'money', currency: 'EUR' }, { label: 'Locations', after: 'Germany' }] } })]);
  const { container } = render(await page());
  expect(container.querySelector('.ticket-diff strong')?.textContent).toBe('€20.00');
  expect(shown(container)).toEqual(['LocationsGermany', 'StatusPaused']);
});

it('lists every change of a set with its own platform, account and amounts', async () => {
  const items = [
    { provider: 'google', accountId: '123', subject: 'Brand', fields: [{ label: 'Daily budget', format: 'money' as const, currency: 'EUR', before: 50_000_000, after: 60_000_000 }] },
    { provider: 'meta', accountId: '456', subject: 'Retargeting', fields: [{ label: 'Status', before: 'ACTIVE', after: 'PAUSED' }], notices: ['Runs on a shared audience.'] },
  ];
  mocks.list.mockResolvedValue([{
    id, provider: 'multiple', operationHash: '', operation: { tool: 'campaigns_bulk_update', accountId: 'multiple' }, accounts: { 'meta:456': { name: 'Kestrel · Social', currency: 'EUR' } },
    preview: {
      summary: 'Pause 1 campaign, set 1 daily budget in 2 accounts', changes: ['~ pause 1 campaign'], coercions: [], serverValidated: true, items,
      budgetDeltas: [{ target: '"Brand" daily budget', currency: 'EUR', fromMicros: 50_000_000, toMicros: 60_000_000 }], notes: ['Project note.'],
      review: { provider: 'multiple', accountId: 'multiple', kind: 'update', title: 'Apply 2 changes', notices: ['1 item will be able to spend after this is applied.'],
        fields: [{ label: 'Changes', after: 2 }, { label: 'Daily budgets in total', format: 'money', currency: 'EUR', before: 50_000_000, after: 60_000_000 }] },
    },
    createdBy: null, createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000), consumedAt: null, dashboardApproval: 'ready',
  }] satisfies PendingOperationRow[]);
  const { container } = render(await page());
  const list = screen.getByRole('region', { name: 'All 2 changes' });
  expect([...list.querySelectorAll('li')].map(row => row.textContent)).toEqual([
    'BrandGoogle Ads · Account 123Daily budget€50.00 to €60.00', 'RetargetingMeta Ads · Kestrel · SocialRuns on a shared audience.StatusActive to Paused',
  ]);
  expect(screen.getByText('Daily budgets in total · EUR')).toBeTruthy();
  expect(container.querySelector('.ticket-total .ticket-values')?.textContent).toBe('€50.00 to €60.00');
  expect(screen.getByText('+20.0%')).toBeTruthy();
  expect(container.querySelector('.ticket-diff')).toBeNull();
  expect(container.textContent).toContain('2 platforms');
  expect(container.textContent).not.toMatch(/multiple/i);
  expect(screen.getByText('All platforms checked these changes and accept them.')).toBeTruthy();
  expect(screen.getByText('1 item will be able to spend after this is applied.')).toBeTruthy();
  expect(screen.getByText('Project note.')).toBeTruthy();
});
