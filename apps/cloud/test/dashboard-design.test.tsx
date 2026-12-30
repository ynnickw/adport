// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DashboardPageHeader } from '@/components/ui/ui';
import { RouteLoading } from '@/components/ui/route-loading';
import { CopyButton } from '@/components/ui/copy-button';
import { ToastProvider } from '@/components/ui/toast';

afterEach(cleanup);

it('shows Overview in the same slim header while the page loads and after', () => {
  const title = 'Overview';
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

it('shows the check only on the copied button and restarts its timer on repeat copies', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  try {
    render(<ToastProvider><CopyButton label="Copy URL" value="url" /><CopyButton label="Copy JSON" value="{}" /></ToastProvider>);
    const button = screen.getByRole('button', { name: 'Copy URL' });
    const copy = () => act(async () => { fireEvent.click(button); });
    await copy();
    expect(button.querySelector('svg')).toBeTruthy();
    expect(within(button).getByText('Copy URL').style.visibility).toBe('hidden');
    expect(screen.getByRole('button', { name: 'Copy JSON' }).querySelector('svg')).toBeNull();
    act(() => { vi.advanceTimersByTime(1000); });
    await copy();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(button.querySelector('svg')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Notifications' }).textContent).toBe('');
    act(() => { vi.advanceTimersByTime(500); });
    expect(button.querySelector('svg')).toBeNull();
    expect(within(button).getByText('Copy URL').style.visibility).toBe('');
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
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
