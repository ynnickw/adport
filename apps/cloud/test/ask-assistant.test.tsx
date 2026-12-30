// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AskAssistant } from '@/components/assistants/ask-assistant';
import { ToastProvider } from '@/components/ui/toast';

vi.mock('@/components/dashboard/dashboard-navigation', () => ({ DashboardLink: 'a' }));

const props = { userId: 'owner', projectName: 'Northstar', clientName: 'Claude Code (adport)', providers: ['google', 'meta'], verified: true, lastRead: '2 hours ago' };
const show = (overrides = {}) => render(<ToastProvider><AskAssistant {...props} {...overrides} /></ToastProvider>);
const writeText = vi.fn();

beforeEach(() => {
  localStorage.clear();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, 'clipboard'); });

it('copies each question with one click and names the connected assistant', async () => {
  show();
  expect(screen.getByRole('link', { name: 'Ask Claude Code' }).getAttribute('title')).toBe('Last read 2 hours ago');
  fireEvent.click(screen.getByRole('button', { name: 'Copy prompt: What changed this week?' }));
  expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/Northstar.*Google Ads, Meta Ads.*last 7 complete days.*Do not make any ad changes/));
  fireEvent.click(screen.getByRole('button', { name: 'Copy prompt: What needs my attention?' }));
  expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/Run an Adport audit.*Do not make any ad changes/));
  expect(await screen.findAllByText('Copied!')).toHaveLength(2);
  expect(screen.queryByText(/Prompt copied/)).toBeNull();
});

it('stays hidden for this person after it is dismissed', () => {
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Hide suggested questions' }));
  expect(screen.queryByRole('region', { name: 'Suggested questions' })).toBeNull();
  cleanup();
  show({ projectName: 'Another project' });
  expect(screen.queryByRole('region', { name: 'Suggested questions' })).toBeNull();
  cleanup();
  show({ userId: 'teammate' });
  expect(screen.getByRole('region', { name: 'Suggested questions' })).toBeTruthy();
});

it('can be dismissed when browser storage is blocked', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Hide suggested questions' }));
  expect(screen.queryByRole('region', { name: 'Suggested questions' })).toBeNull();
});

it('shows the prompt when the browser blocks copying', async () => {
  writeText.mockRejectedValue(new Error('denied'));
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Copy prompt: Which accounts can I use?' }));
  await waitFor(() => expect((screen.getByRole('textbox', { name: 'Prompt to copy manually' }) as HTMLTextAreaElement).value).toMatch(/List the available accounts/));
});

it('points an unverified or unknown assistant to its first answer', () => {
  show({ verified: false, clientName: 'Custom assistant', lastRead: undefined });
  expect(screen.getByRole('link', { name: 'Get your first answer from your assistant' })).toBeTruthy();
});
