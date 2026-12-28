// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signOut } from '@/app/dashboard/actions';
import { Shell } from '@/components/dashboard/shell';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: vi.fn(() => '/dashboard/preferences'), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/dashboard/actions', () => ({ signOut: vi.fn() }));
vi.mock('@/components/support/support-widget', () => ({ SupportWidget: () => null, SupportLauncher: ({ children }: { children: React.ReactNode }) => <button type="button" aria-label="Get help">{children}</button> }));

beforeEach(() => {
  vi.stubEnv('ADPORT_DEPLOYMENT_MODE', 'hosted');
  vi.stubEnv('ADPORT_SOURCE_URL', undefined);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

it('offers help and the account beside the project on phones', () => {
  const tenant = { organizationName: 'Adport', userName: 'Adport', avatarUrl: null, role: 'owner', organizationRole: 'owner' };
  const { container, unmount } = render(<Shell tenant={tenant}><h1>Overview</h1></Shell>);
  const shortcuts = within(container.querySelector<HTMLElement>('.phone-shortcuts')!);
  expect(shortcuts.getByRole('button', { name: 'Get help' })).toBeTruthy();
  expect(shortcuts.getByRole('link', { name: 'Your account' }).getAttribute('href')).toBe('/dashboard/preferences');
  unmount();
  vi.stubEnv('ADPORT_DEPLOYMENT_MODE', 'self-managed');
  vi.stubEnv('ADPORT_SOURCE_URL', 'https://code.example.test/adport');
  vi.stubEnv('STRIPE_SECRET_KEY', undefined);
  render(<Shell tenant={tenant}><h1>Overview</h1></Shell>);
  expect(screen.queryByRole('button', { name: 'Get help' })).toBeNull();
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
  expect(screen.getByText(/Applied today/).closest('details')?.open).toBe(false);
});

it('shows the review list again when Changes returns before another page has opened', async () => {
  const { ReviewDock } = await import('@/components/dashboard/review-dock');
  const { usePathname } = await import('next/navigation');
  vi.mocked(usePathname).mockReturnValue('/dashboard/approvals');
  const page = () => <Shell tenant={{ organizationName: 'Adport', userName: 'Adport', avatarUrl: null, role: 'owner', organizationRole: 'owner' }}>
    <ReviewDock pending={[{ provider: 'google', summary: 'Raise daily budget', expiresAt: new Date(Date.now() + 60_000), id: 'active' }]} recent={[]} />
  </Shell>;
  const { rerender } = render(page());
  expect(await screen.findByRole('link', { name: /Raise daily budget/ })).toBeTruthy();
  vi.mocked(usePathname).mockReturnValue('/dashboard');
  rerender(page());
  expect(screen.queryByRole('link', { name: /Raise daily budget/ })).toBeNull();
  vi.mocked(usePathname).mockReturnValue('/dashboard/approvals');
  rerender(page());
  expect(await screen.findByRole('link', { name: /Raise daily budget/ })).toBeTruthy();
});

it('keeps every page one step away while the sidebar is hidden', async () => {
  const { usePathname } = await import('next/navigation');
  vi.mocked(usePathname).mockReturnValue('/dashboard/approvals');
  render(<Shell tenant={{ organizationName: 'Adport', userName: 'Adport', avatarUrl: null, role: 'owner', organizationRole: 'owner' }}><h1>Approvals</h1></Shell>);
  const rail = within(screen.getByRole('navigation', { name: 'Dashboard' }));
  const changes = rail.getByRole('link', { name: 'Changes' });
  fireEvent.focus(changes);
  expect(rail.queryByRole('link', { name: 'History' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
  act(() => changes.focus());
  expect(rail.getByRole('link', { name: 'Approvals' }).getAttribute('aria-current')).toBe('page');
  expect(rail.getByRole('link', { name: 'Policies' })).toBeTruthy();
  act(() => rail.getByRole('link', { name: 'History' }).focus());
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(rail.queryByRole('link', { name: 'History' })).toBeNull();
  expect(document.activeElement).toBe(changes);

  act(() => rail.getByRole('link', { name: 'Accounts' }).focus());
  const accounts = rail.getByRole('link', { name: 'Ad accounts' });
  expect(accounts.getAttribute('href')).toBe('/dashboard/accounts');
  fireEvent.click(accounts);
  expect(rail.queryByRole('link', { name: 'Ad accounts' })).toBeNull();
  expect(document.activeElement?.id).toBe('content');
  expect(screen.getByRole('button', { name: 'Show sidebar' })).toBeTruthy();
});

it('opens the pages of an area on hover and leaves touch to open the sidebar', () => {
  vi.useFakeTimers();
  try {
    render(<Shell tenant={{ organizationName: 'Adport', userName: 'Adport', avatarUrl: null, role: 'owner', organizationRole: 'owner' }}><h1>Approvals</h1></Shell>);
    fireEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    const rail = within(screen.getByRole('navigation', { name: 'Dashboard' }));
    const changes = rail.getByRole('link', { name: 'Changes' });
    const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
    const area = changes.parentElement!;
    fireEvent.pointerEnter(area, { pointerType: 'touch' }); wait(500);
    expect(rail.queryByRole('link', { name: 'History' })).toBeNull();
    fireEvent.pointerEnter(area, { pointerType: 'mouse' }); wait(100);
    expect(rail.getByRole('link', { name: 'History' }).getAttribute('href')).toBe('/dashboard/audit');
    fireEvent.pointerLeave(area, { pointerType: 'mouse' }); wait(200);
    expect(rail.queryByRole('link', { name: 'History' })).toBeNull();
    fireEvent.click(changes);
    expect(screen.getByRole('button', { name: 'Hide sidebar' })).toBeTruthy();
  } finally { vi.useRealTimers(); }
});
