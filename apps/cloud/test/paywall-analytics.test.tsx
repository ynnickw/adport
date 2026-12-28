// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYTICS_PREFERENCES_EVENT, ProductAnalytics } from '@/components/product-analytics/product-analytics';
import { UpgradeButton } from '@/components/billing/upgrade-button';
import { UpgradeProvider } from '@/components/billing/upgrade-context';
import { PaywallImpression } from '@/components/product-analytics/billing-analytics';

const mocks = vi.hoisted(() => ({ checkout: vi.fn(), change: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard/accounts', useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/dashboard/billing/actions', () => ({ startProjectSubscriptionForm: mocks.checkout, changeProjectSubscriptionForm: mocks.change }));
vi.mock('@/components/ui/dialog', () => ({ Dialog: ({ title, children }: { title: string; children: ReactNode }) => <section role="dialog" aria-label={title}>{children}</section> }));

const projectId = '11111111-1111-4111-8111-111111111111';
let preference: boolean | null;
const fetchMock = vi.fn();

function billingEvents() {
  return fetchMock.mock.calls.flatMap(([, options]) => {
    if (!options?.body) return [];
    const body = JSON.parse(options.body);
    return body.action === 'billing' ? [body] : [];
  });
}

function renderPaywall(canManageBilling = true) {
  return render(<StrictMode><ProductAnalytics projectId={projectId}>
    <UpgradeProvider value={{ planId: 'free', projectId, canManageBilling, billingOptions: {
      hasSubscription: false, portalAvailable: false,
      available: { pro: { monthly: true, annual: true }, growth: { monthly: true, annual: true }, business: { monthly: true, annual: true } },
    } }}><UpgradeButton kind="active_accounts" required={4} message="Private account details must not be sent" /></UpgradeProvider>
  </ProductAnalytics></StrictMode>);
}

beforeEach(() => {
  preference = true;
  vi.clearAllMocks();
  mocks.checkout.mockResolvedValue({});
  fetchMock.mockImplementation(async (_url, options) => {
    if (options?.body) {
      const body = JSON.parse(options.body);
      if (body.action === 'preference') preference = body.enabled;
    }
    return Response.json({ configured: true, enabled: preference });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('consented paywall tracking', () => {
  it('records each opening once, ignores interval changes, and tracks the selected plan before checkout', async () => {
    renderPaywall();
    await waitFor(() => expect(fetchMock.mock.calls.some(([, options]) => options?.body?.includes('"action":"page"'))).toBe(true));
    expect(billingEvents()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Compare plans' }));
    await waitFor(() => expect(billingEvents()).toEqual([{ action: 'billing', projectId, interaction: { event: 'paywall_shown', limit_kind: 'active_accounts', recommended_plan: 'pro', source: 'compare_modal' } }]));
    fireEvent.click(screen.getByRole('button', { name: /Yearly/ }));
    expect(billingEvents()).toHaveLength(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Subscribe to Pro' })[0]!);
    await waitFor(() => expect(mocks.checkout).toHaveBeenCalledOnce());
    expect(billingEvents()[1]).toEqual({ action: 'billing', projectId, interaction: { event: 'upgrade_clicked', limit_kind: 'active_accounts', target_plan: 'pro', source: 'compare_modal', interval: 'annual', action: 'checkout' } });
    expect(JSON.stringify(billingEvents())).not.toContain('Private account details');
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Free' }));
    fireEvent.click(screen.getByRole('button', { name: 'Compare plans' }));
    await waitFor(() => expect(billingEvents().filter(event => event.interaction.event === 'paywall_shown')).toHaveLength(2));
  });

  it.each([false, null])('makes no billing analytics requests without opt-in (%s)', async enabled => {
    preference = enabled;
    renderPaywall();
    if (enabled === null) await screen.findByRole('button', { name: 'Allow analytics' });
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Compare plans' }));
    await screen.findByRole('dialog', { name: 'More account slots' });
    expect(billingEvents()).toEqual([]);
  });

  it('tracks sharing a plan link as an owner handoff, not checkout', async () => {
    renderPaywall(false);
    await waitFor(() => expect(fetchMock.mock.calls.some(([, options]) => options?.body?.includes('"action":"page"'))).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Compare plans' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy Pro plan link' }));
    expect(billingEvents()[1]).toEqual({ action: 'billing', projectId, interaction: { event: 'upgrade_clicked', limit_kind: 'active_accounts', target_plan: 'pro', source: 'compare_modal', interval: 'monthly', action: 'share' } });
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  it('tracks contextual billing views but stops sending after withdrawal', async () => {
    const view = render(<ProductAnalytics projectId={projectId}><PaywallImpression limit_kind="active_accounts" recommended_plan="pro" source="billing_page" /></ProductAnalytics>);
    await waitFor(() => expect(billingEvents()).toHaveLength(1));
    act(() => window.dispatchEvent(new Event(ANALYTICS_PREFERENCES_EVENT)));
    fireEvent.click(await screen.findByRole('button', { name: 'Decline analytics' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Decline analytics' })).toBeNull());
    view.rerender(<ProductAnalytics projectId={projectId}><PaywallImpression limit_kind="members" recommended_plan="growth" source="billing_page" /></ProductAnalytics>);
    expect(billingEvents()).toHaveLength(1);
  });

  it('asks for the settings again when the first request failed, and never reports a failure as disabled analytics', async () => {
    preference = false;
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 })).mockResolvedValueOnce(new Response(null, { status: 401 }));
    render(<ProductAnalytics projectId={projectId} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    act(() => window.dispatchEvent(new Event(ANALYTICS_PREFERENCES_EVENT)));
    expect((await screen.findByRole('alert')).textContent).toContain('could not be loaded');
    expect(screen.queryByText('Product analytics is currently disabled.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    act(() => window.dispatchEvent(new Event(ANALYTICS_PREFERENCES_EVENT)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow analytics' })).toHaveProperty('disabled', false));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
