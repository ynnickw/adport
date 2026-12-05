// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DashboardPageHeader } from '@/components/ui/ui';
import { RouteLoading } from '@/components/ui/route-loading';
import { dashboardPageDescription } from '@/lib/dashboard/dashboard-page-copy';
import { CopyButton } from '@/components/ui/copy-button';
import { ToastProvider } from '@/components/ui/toast';

afterEach(cleanup);

it('uses the same visible page identity in the route skeleton and resolved dashboard', () => {
  for (const title of ['Overview', 'Ad accounts', 'AI assistants', 'Approvals', 'Creative library', 'Organization', 'Policies', 'Plan & billing']) {
    const description = dashboardPageDescription(title)!;
    expect(description).toBeTruthy();
    const { rerender, unmount } = render(<RouteLoading title={title} label={`Loading ${title}`} />);
    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    expect(screen.getByText(description)).toBeTruthy();
    rerender(<DashboardPageHeader title={title} />);
    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    expect(screen.getByText(description)).toBeTruthy();
    unmount();
  }
});

it('uses four metric-shaped placeholders while the Overview route loads', () => {
  const { container } = render(<RouteLoading title="Overview" label="Loading overview" layout="overview" />);
  expect(container.querySelectorAll('.overview-metrics .metric')).toHaveLength(4);
  expect(screen.getByRole('status').textContent).toBe('Loading overview');
});

it('keeps the copy control label stable when the clipboard is unavailable and announces the reason', async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('Unavailable')) } });
  const failure = vi.fn();
  try {
    render(<ToastProvider><CopyButton label="Copy endpoint" caption="Copy URL" value="https://example.test" onCopyFailure={failure} /></ToastProvider>);
    const button = screen.getByRole('button', { name: 'Copy endpoint' });
    fireEvent.click(button);
    expect(await screen.findByText('Could not copy. Select the text and copy it manually.')).toBeTruthy();
    expect(within(button).getByText('Copy URL')).toBeTruthy();
    expect(button.title).toContain('Select the text');
    expect(failure).toHaveBeenCalledOnce();
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});
