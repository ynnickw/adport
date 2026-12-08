// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signOut } from '@/app/dashboard/actions';
import { Shell } from '@/components/dashboard/shell';

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard', useRouter: () => ({ push: vi.fn() }) }));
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
