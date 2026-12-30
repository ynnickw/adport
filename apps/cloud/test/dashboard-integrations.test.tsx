// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Integrations from '@/app/dashboard/integrations/page';
import { LegacySlackLink } from '@/app/dashboard/developer/legacy-slack-link';

const mocks = vi.hoisted(() => ({ sql: vi.fn(), configured: vi.fn(), admin: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock('@/components/dashboard/dashboard-navigation', () => ({ DashboardLink: 'a' }));
vi.mock('@/lib/auth/dashboard-tenant', () => ({
  canAdminister: mocks.admin, requireDashboardTenant: async () => ({ organizationId: 'project' }),
}));
vi.mock('@/lib/db', () => ({ db: () => mocks.sql }));
vi.mock('@/lib/slack/service', () => ({ configured: mocks.configured }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.admin.mockReturnValue(true);
  mocks.configured.mockReturnValue(true);
  mocks.sql.mockResolvedValue([]);
});
afterEach(cleanup);

it('restricts settings before reading project installations', async () => {
  mocks.admin.mockReturnValue(false);
  render(await Integrations());
  expect(screen.getByText(/Only project owners/)).toBeTruthy();
  expect(mocks.sql).not.toHaveBeenCalled();
  expect(screen.queryAllByRole('link')).toHaveLength(0);
});

it('keeps setup guides available when the Slack app is disabled', async () => {
  mocks.configured.mockReturnValue(false);
  render(await Integrations());
  expect(mocks.sql).not.toHaveBeenCalled();
  expect(screen.queryByText('Slack')).toBeNull();
  expect(screen.getByRole('link', { name: /Add to Discord/ }).getAttribute('href')).toMatch(/^https:\/\/discord.com\//);
  expect(screen.getByRole('link', { name: /Open report/ }).getAttribute('href')).toBe('/teams');
  for (const service of ['n8n', 'Supabase']) expect(screen.getByText(service)).toBeTruthy();
});

it('opens Slack on demand and requires project sharing consent', async () => {
  render(await Integrations());
  expect(mocks.sql.mock.calls[0]?.[1]).toBe('project');
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Set up Slack' }));
  const consent = screen.getByRole<HTMLInputElement>('checkbox');
  expect(consent.required).toBe(true);
  expect(consent.checked).toBe(false);
  expect(consent.form?.getAttribute('action')).toBe('/api/slack');
  expect(new FormData(consent.form!).get('project')).toBe('project');
});

it('keeps saved alert settings and the disconnect action available on validation errors', async () => {
  mocks.sql.mockResolvedValue([{ id: 'install', teamName: 'Team', channelName: '#ads',
    currency: 'EUR', threshold: 200, deliveryStatus: 'failed' }]);
  render(await Integrations({ searchParams: Promise.resolve({ slack: 'limit' }) }));
  expect(screen.getByRole('alert').textContent).toContain('positive amount');
  expect(screen.getByText('Last delivery failed')).toBeTruthy();
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Disconnect Slack' });
  expect(button.formNoValidate).toBe(true);
  expect(Object.fromEntries(new FormData(button.form!))).toEqual({
    project: 'project', installation: 'install', currency: 'EUR', threshold: '200',
  });
});

it('preserves published Slack setup links', () => {
  history.replaceState(null, '', '/dashboard/developer#slack');
  render(<LegacySlackLink />);
  expect(mocks.replace).toHaveBeenCalledWith('/dashboard/integrations?slack=setup#slack');
  history.replaceState(null, '', '/');
});
