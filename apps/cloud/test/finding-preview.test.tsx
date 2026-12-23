// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FindingActions } from '@/app/dashboard/findings/finding-actions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the provider preview and waits for a separate approval', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ preview: {
    summary: 'Pause Winter sale', changes: ['Campaign status: Enabled → Paused'],
    notes: ['Check conversion tracking before pausing.'], coercions: [],
    serverValidated: true, approvable: true, pending: 'sample', expires: '2026-12-20T14:30:00Z',
  } })));
  render(<FindingActions projectId="test" finding={{ id: '1', updatedAt: 'sample', actionable: true }} />);
  fireEvent.click(screen.getByText('Preview pause'));
  await screen.findByText('Hold to apply');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Campaign status: Enabled → Paused')).toBeTruthy();
  fireEvent.click(screen.getByText('Close preview'));
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('points to Approvals when someone else has to approve', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ preview: {
    summary: 'Pause Winter sale', changes: [], coercions: [], serverValidated: true, approvable: false, pending: 'sample', expires: '2026-12-20T14:30:00Z',
  } })));
  render(<FindingActions projectId="test" finding={{ id: '1', updatedAt: 'sample', actionable: true }} />);
  fireEvent.click(screen.getByText('Preview pause'));
  expect((await screen.findByRole('link', { name: 'Approvals' })).getAttribute('href')).toBe('/dashboard/approvals');
  expect(screen.getByText(/A project owner or admin can approve this change\./)).toBeTruthy();
  expect(screen.queryByText('Hold to apply')).toBeNull();
});
