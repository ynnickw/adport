// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@adport/core';
import { ApprovalQueue } from '@/app/dashboard/approvals/approval-queue';
import { ToastProvider } from '@/components/ui/toast';
import type { PendingOperationRow } from '@/lib/repository';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function queue() {
  const pending = ['google', 'meta', 'apple', 'google'].map((provider, index): PendingOperationRow => ({
    provider, id: String(index), operationHash: '', selectionKeys: [provider], dashboardApproval: index === 2 ? 'stale' : 'ready',
    operation: { kind: 'update', accountId: '123', tool: 'campaign_set_budget' }, createdAt: new Date(), createdBy: null,
    expiresAt: new Date(Date.now() + 3000 + index * 1000), consumedAt: null,
    preview: { summary: 'Change ' + index, changes: [], coercions: [], serverValidated: false,
      budgetDeltas: [{ target: 'Daily budget', fromMicros: 10e6, toMicros: 12e6, currency: index ? 'USD' : 'EUR' }] },
  }));
  render(<ToastProvider><ApprovalQueue projectId="project" policy={DEFAULT_POLICY} canApprove role="owner" pending={pending} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Select changes' }));
  const checks = screen.getAllByRole('checkbox') as HTMLInputElement[];
  fireEvent.click(checks[0]!);
  fireEvent.click(checks[1]!);
  return checks;
}

it('holds the exact selection for 900ms, then shows each outcome', async () => {
  vi.useFakeTimers();
  const send = vi.fn().mockResolvedValue(Response.json({ results: [{ id: '0', status: 'applied' }, { id: '1', status: 'unconfirmed' }] }));
  vi.stubGlobal('fetch', send);
  const checks = queue();
  expect(checks[2]!.disabled).toBe(true);
  expect(checks[3]!.disabled).toBe(true);
  expect(screen.getByText(/EUR daily.*USD daily/)).toBeTruthy();
  const hold = screen.getByRole('button', { name: 'Hold to approve (2)' });
  fireEvent.keyDown(hold, { key: 'Enter' });
  act(() => vi.advanceTimersByTime(899));
  fireEvent.keyUp(hold, { key: 'Enter' });
  act(() => vi.advanceTimersByTime(1));
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(hold, { key: ' ' });
  await act(async () => { vi.advanceTimersByTime(900); });
  expect(send).toHaveBeenCalledOnce();
  expect(JSON.parse(send.mock.calls[0]![1].body)).toEqual({ projectId: 'project', pendingIds: ['0','1'], requestId: expect.any(String) });
  expect(screen.getByText('Applied')).toBeTruthy();
  expect(screen.getByText(/Unconfirmed/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Hold/ })).toBeNull();
});

it('cancels an in-progress hold if selection changes and blocks expired previews', () => {
  vi.useFakeTimers();
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  const checks = queue();
  fireEvent.keyDown(screen.getByRole('button', { name: /Hold to approve/ }), { key: 'Enter' });
  fireEvent.click(checks[1]!);
  act(() => vi.advanceTimersByTime(900));
  fireEvent.click(checks[1]!);
  act(() => vi.advanceTimersByTime(2200));
  expect(screen.getByText('Expired')).toBeTruthy();
  expect((screen.getByRole('button', { name: /Hold to approve/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(send).not.toHaveBeenCalled();
});

it('opens and closes a preview without toggling its selection', () => {
  const checks = queue();
  const preview = screen.getByRole('button', { name: /Change 0/ });
  const details = document.getElementById(preview.getAttribute('aria-controls')!)!;
  expect(details.hidden).toBe(true);
  fireEvent.click(preview);
  expect(preview.getAttribute('aria-expanded')).toBe('true');
  expect(details.hidden).toBe(false);
  expect(checks[0]!.checked).toBe(true);
  fireEvent.click(preview);
  expect(details.hidden).toBe(true);
  expect(checks[0]!.checked).toBe(true);
});
