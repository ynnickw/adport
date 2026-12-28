// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssistantConnect } from '@/components/assistants/assistant-connect';

beforeEach(() => { vi.spyOn(document, 'hidden', 'get').mockReturnValue(false); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([
  { authorized: false, hasAccounts: false, canManage: true, heading: 'Connect ChatGPT', showAction: false },
  { authorized: true, hasAccounts: false, canManage: true, heading: 'Enable account access', showAction: true },
  { authorized: true, hasAccounts: false, canManage: false, heading: 'Enable account access', showAction: false },
  { authorized: true, hasAccounts: true, canManage: true, heading: 'What changed this week?', showAction: false },
])('sets the account action only when setup needs it and the user can manage accounts ($authorized, $hasAccounts, $canManage)', async ({
  authorized, hasAccounts, canManage, heading, showAction,
}) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ authorized, verified: false, hasAccounts, clientName: null })));
  const onStatusChange = vi.fn();
  render(<AssistantConnect organizationId="project" baseUrl="https://app.adport.test" projectName="Northstar" canManageAccounts={canManage} onStatusChange={onStatusChange} />);
  await waitFor(() => expect(onStatusChange).toHaveBeenCalled());
  expect(vi.mocked(fetch).mock.calls[0]![0]).toBe('/api/onboarding?organization_id=project&agent=chatgpt');
  expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
  const action = screen.queryByRole('link', { name: 'Add accounts' });
  if (showAction) expect(action?.getAttribute('href')).toBe('/dashboard/accounts');
  else expect(action).toBeNull();
  if (!canManage) expect(screen.getByText(/Ask a project owner or admin/)).toBeTruthy();
});

it('copies a scoped first question and switches to a read-only audit', async () => {
  const status = { authorized: true, verified: false, hasAccounts: true, providers: ['google', 'meta'], clientName: 'Claude' };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(status)));
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    render(<AssistantConnect organizationId="project" baseUrl="https://app.adport.test" projectName="Northstar" initialStatus={status} />);
    expect(screen.getByText('Google Ads').closest('.provider')?.querySelector('.google-logo')).toBeTruthy();
    expect(screen.getByText('Meta Ads').closest('.provider')?.querySelector('.meta-logo')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/Northstar.*Google Ads.*last 7 complete days.*Do not make any ad changes/));
    fireEvent.click(screen.getByRole('button', { name: 'Account audit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/Northstar.*Run an Adport audit.*Do not make any ad changes/));
  } finally { Reflect.deleteProperty(navigator, 'clipboard'); }
});
