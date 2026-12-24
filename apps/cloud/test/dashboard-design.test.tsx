// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DashboardPageHeader } from '@/components/ui/ui';
import { RouteLoading } from '@/components/ui/route-loading';
import { DASHBOARD_PAGES } from '@/lib/dashboard/pages';
import { CopyButton } from '@/components/ui/copy-button';
import { ToastProvider } from '@/components/ui/toast';

afterEach(cleanup);

it.each(Object.values(DASHBOARD_PAGES))('shows %s in the same slim header while the page loads and after', title => {
  const { container, rerender } = render(<RouteLoading title={title} label={`Loading ${title}`} />);
  const header = () => container.querySelector('.page-title')!.outerHTML.replaceAll(/ id="[^"]*"| aria-[a-z]+="[^"]*"/g, '');
  expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy();
  const loading = header();
  rerender(<DashboardPageHeader title={title} />);
  expect(header()).toBe(loading);
  // The name and the main control are enough. No introduction pushes the content down.
  expect(container.querySelector('.page-context, .subhead')).toBeNull();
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
