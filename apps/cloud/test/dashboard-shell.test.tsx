// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signOut } from '@/app/dashboard/actions';
import { Shell } from '@/components/dashboard/shell';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: vi.fn(() => '/dashboard/preferences'), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/dashboard/actions', () => ({ signOut: vi.fn() }));
vi.mock('@/components/support/support-widget', () => ({ SupportWidget: () => null }));

beforeEach(() => {
  vi.stubEnv('ADPORT_DEPLOYMENT_MODE', 'hosted');
  vi.stubEnv('ADPORT_SOURCE_URL', undefined);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('keeps account settings, the source offer and sign-out accessible in the sidebar', async () => {
  render(<Shell tenant={{ organizationName: 'Adport', userName: 'Adport', avatarUrl: null, role: 'owner', organizationRole: 'owner' }}>
    <h1>Overview</h1>
  </Shell>);

  const brand = screen.getByRole('link', { name: 'Adport overview' });
  expect(brand.querySelector('.brand-mark')).toBeTruthy();
  expect(brand.textContent).toBe('');
  expect(screen.getByRole('link', { name: 'Account settings' }).getAttribute('href')).toBe('/dashboard/preferences');
  const source = screen.getByRole('link', { name: 'Source code' });
  expect(source.getAttribute('href')).toBe('/source');
  expect(source.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  const button = screen.getByRole('button', { name: 'Sign out' });
  expect(button.getAttribute('type')).toBe('submit');
  expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  fireEvent.submit(button.closest('form')!);
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});

it('pins the review list to Changes, hides expired entries and leaves recent activity closed', async () => {
  const { ReviewDock } = await import('@/components/dashboard/review-dock');
  const { usePathname } = await import('next/navigation');
  vi.mocked(usePathname).mockReturnValueOnce('/dashboard/approvals').mockReturnValue('/dashboard/approvals');
  const row = { provider: 'google', summary: 'Raise daily budget', expiresAt: new Date(Date.now() + 60_000), id: 'active' };
  render(<Shell tenant={{ organizationName: 'Adport', userName: 'Adport', avatarUrl: null, role: 'owner', organizationRole: 'owner' }}>
    <ReviewDock pending={[row, { ...row, summary: 'Expired preview', expiresAt: new Date(1), id: 'expired' }]}
      selected="active" recent={[{ provider: 'meta', summary: 'Pause ad set', count: 1, createdAt: new Date() }]} />
  </Shell>);
  const active = await screen.findByRole('link', { name: /Raise daily budget/ });
  expect(active.getAttribute('href')).toBe('/dashboard/approvals?review=active');
  expect(active.getAttribute('aria-current')).toBe('true');
  expect(screen.queryByText('Expired preview')).toBeNull();
  expect(screen.queryByText('Expiring first')).toBeNull();
  expect(screen.getByText(/Applied today/).closest('details')?.open).toBe(false);
});
