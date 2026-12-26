// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { afterEach, expect, it, vi } from 'vitest';
import { DashboardContent, DashboardLink, DashboardNavigation } from '@/components/dashboard/dashboard-navigation';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: vi.fn(), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({ default: ({ onNavigate, ...props }: { onNavigate(event: { preventDefault(): void }): void; href: string }) =>
  <a {...props} onClick={event => { event.preventDefault(); onNavigate({ preventDefault() {} }); }} /> }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('starts a chosen page at the top and returns to the earlier position on the way back', async () => {
  const scrollTo = vi.fn(({ top }: { top: number }) => { vi.stubGlobal('scrollY', top); });
  vi.stubGlobal('scrollTo', scrollTo);
  const show = (path: string) => {
    window.history.replaceState(null, '', path);
    vi.mocked(usePathname).mockReturnValue(path);
    return <DashboardNavigation>
      <DashboardLink href="/dashboard/policies">Policies</DashboardLink><DashboardContent>{path}</DashboardContent>
    </DashboardNavigation>;
  };
  const { rerender } = render(show('/dashboard/audit'));
  vi.stubGlobal('scrollY', 1500);
  await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Policies' })); });
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
  rerender(show('/dashboard/policies'));
  expect(window.scrollY).toBe(0);
  act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
  rerender(show('/dashboard/audit'));
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 1500, behavior: 'instant' });
  // Another way to a page, such as a redirect, is not a return.
  scrollTo.mockClear();
  rerender(show('/dashboard/policies'));
  rerender(show('/dashboard/audit'));
  expect(scrollTo).not.toHaveBeenCalled();
});
