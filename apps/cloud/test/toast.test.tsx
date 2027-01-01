// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { CheckoutStatus } from '@/app/dashboard/billing/checkout-status';
import { Dialog } from '@/components/ui/dialog';
import { SupportWidget } from '@/components/support/support-widget';
import { ToastProvider, useToast } from '@/components/ui/toast';

const { router } = vi.hoisted(() => ({ router: { refresh: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const notifications = () => screen.getByRole('region', { name: 'Notifications' });

it('hydrates the existing page before mounting the notification portal', async () => {
  const page = <ToastProvider><main>Dashboard</main></ToastProvider>;
  const host = document.createElement('div');
  vi.stubGlobal('document', undefined);
  try {
    host.innerHTML = renderToString(page);
  } finally {
    vi.unstubAllGlobals();
  }
  const original = host.firstElementChild;
  const onRecoverableError = vi.fn();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    await act(async () => { root = hydrateRoot(host, page, { onRecoverableError }); });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(host.firstElementChild).toBe(original);
    expect(notifications()).toBeTruthy();
  } finally {
    await act(async () => root?.unmount());
  }
});

function NestedDialogs() {
  const [outerOpen, setOuterOpen] = useState(false);
  const [innerOpen, setInnerOpen] = useState(false);
  const toast = useToast();
  return <>
    <button onClick={() => setOuterOpen(true)}>Open settings</button>
    {outerOpen ? <Dialog title="Settings" onClose={() => setOuterOpen(false)}>
      <button onClick={() => setInnerOpen(true)}>Open review</button>
      {innerOpen ? <Dialog title="Review" onClose={() => setInnerOpen(false)} portal>
        <button onClick={() => toast('Saved successfully.')}>Save</button>
      </Dialog> : null}
    </Dialog> : null}
  </>;
}

it('shows a single shared notification in the top dialog, and keeps it when dialogs close', async () => {
  render(<ToastProvider><NestedDialogs /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open review' }));
  const review = screen.getByRole('dialog', { name: 'Review' });
  fireEvent.click(within(review).getByRole('button', { name: 'Save' }));
  fireEvent.click(within(review).getByRole('button', { name: 'Save' }));
  expect(review.contains(notifications())).toBe(true);
  expect(await screen.findAllByText('Saved successfully.')).toHaveLength(1);
  fireEvent.click(within(review).getByRole('button', { name: 'Close Review' }));
  const settings = screen.getByRole('dialog', { name: 'Settings' });
  expect(settings.contains(notifications())).toBe(true);
  fireEvent.click(within(settings).getByRole('button', { name: 'Close Settings' }));
  expect(within(notifications()).getByText('Saved successfully.')).toBeTruthy();
  fireEvent.click(within(notifications()).getByRole('button', { name: 'Dismiss notification' }));
  await waitFor(() => expect(screen.queryByText('Saved successfully.')).toBeNull());
});

it('keeps checkout recovery visible until the subscription is confirmed', async () => {
  const { rerender } = render(<ToastProvider><CheckoutStatus status="pending" planName="Pro" /></ToastProvider>);
  expect(screen.getByText(/Finalizing your subscription/)).toBeTruthy();
  expect(within(notifications()).queryByText('Your Pro plan is ready.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh plan' }));
  expect(router.refresh).toHaveBeenCalledOnce();
  rerender(<ToastProvider><CheckoutStatus status="ready" planName="Pro" /></ToastProvider>);
  expect(await within(notifications()).findByText('Your Pro plan is ready.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Refresh plan' })).toBeNull();
});

it('uses an informational toast for a canceled checkout', async () => {
  render(<ToastProvider><CheckoutStatus status="canceled" planName="Pro" /></ToastProvider>);
  const notice = await within(notifications()).findByText('Checkout canceled. Your current plan is unchanged.');
  expect(notice.closest('[data-type]')?.getAttribute('data-type')).toBe('info');
  expect(screen.queryByRole('button', { name: 'Refresh plan' })).toBeNull();
});

it('keeps support failures next to the form and shows a receipt only after a successful retry', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: 'Unable to save the message.' }, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ notificationDelayed: true }));
  vi.stubGlobal('fetch', request);
  render(<ToastProvider><SupportWidget /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Need help? Message Yannick' }));
  const dialog = screen.getByRole('dialog', { name: 'Message Yannick' });
  const message = within(dialog).getByRole('textbox', { name: 'Your message' });
  fireEvent.change(message, { target: { value: 'An isolated support test message.' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send to Yannick' }));
  expect(await within(dialog).findByRole('alert')).toHaveProperty('textContent', 'Unable to save the message.');
  expect(message).toHaveProperty('value', 'An isolated support test message.');
  expect(screen.queryByText('Message saved. Email notification is delayed.')).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send to Yannick' }));
  expect(await within(notifications()).findByText('Message saved. Email notification is delayed.')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]?.[0]).toBe('/api/support');
});
