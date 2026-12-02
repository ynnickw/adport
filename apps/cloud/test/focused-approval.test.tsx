// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@adport/core';
import ApprovalPage from '@/app/approvals/[id]/page';
import type { PendingOperationRow } from '@/lib/cloud/repository';

const mocks = vi.hoisted(() => ({ tenant: vi.fn(), list: vi.fn(), plan: vi.fn(), policy: vi.fn() }));
vi.mock('@/lib/cloud/dashboard', () => ({ requireDashboardTenant: mocks.tenant }));
vi.mock('@/lib/cloud/plans', () => ({ applyPlanToPrincipal: mocks.plan }));
vi.mock('@/lib/cloud/repository', () => ({ listPendingOperations: mocks.list, getOrganizationPolicy: mocks.policy }));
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
  expect(screen.getByText('Add [synthetic term] to campaign 42')).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  const button = screen.getByRole('button', { name: 'Hold to apply' });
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
