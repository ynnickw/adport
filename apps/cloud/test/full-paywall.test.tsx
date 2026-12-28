// @vitest-environment jsdom
import { cleanup, render as mount, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps, ReactNode } from 'react';
import { PlanLimitModal } from '@/components/billing/plan-limit-modal';
import { UpgradeProvider } from '@/components/billing/upgrade-context';
import type { BillingOptions } from '@/lib/billing/billing-options';

const mocks = vi.hoisted(() => ({ checkout: vi.fn(), portal: vi.fn(), manage: vi.fn(), billing: vi.fn(), forms: vi.fn() }));
vi.mock('@/components/ui/dialog', () => ({ Dialog: ({ title, children, portal }: { title: string; children: ReactNode; portal: boolean }) => <section role="dialog" aria-label={title} data-portal={portal}>{children}</section> }));
vi.mock('@/app/dashboard/billing/actions', () => ({ startProjectSubscriptionForm: mocks.checkout, changeProjectSubscriptionForm: mocks.portal, currentProjectBilling: mocks.billing, openProjectBillingPortalForm: mocks.manage }));
vi.mock('@/app/dashboard/billing/billing-form', () => ({ BillingForm: (props: { label: string }) => { mocks.forms(props); return <button>{props.label}</button>; } }));

const options: BillingOptions = { hasSubscription: false, portalAvailable: false, available: { pro: { monthly: true, annual: true }, growth: { monthly: true, annual: true }, business: { monthly: true, annual: true } } };
const limit = { kind: 'active_accounts' as const, currentPlan: 'Free', recommendedPlan: 'growth' as const, message: 'Your selection needs 12 accounts.' };
const paywall = (canManageBilling = true, billingOptions = options, selection?: ComponentProps<typeof PlanLimitModal>['selection']) => <UpgradeProvider value={{ planId: 'free', canManageBilling, projectId: 'project', billingOptions }}><PlanLimitModal limit={limit} selection={selection} onClose={() => {}} /></UpgradeProvider>;
const render = (canManageBilling?: boolean, billingOptions?: BillingOptions) => renderToStaticMarkup(paywall(canManageBilling, billingOptions));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);
describe('contextual upgrade paywall', () => {
  const selection = { id: 'selection', projectId: 'project', added: 2, saveLater: () => {} };
  it('explains the plan limit and shows paid options, optional comparison, and a single Free exit', () => {
    const html = render();
    for (const text of ['More account slots', 'Your selection needs 12 accounts.', 'Pro plan', 'Growth plan', 'Business plan', '€19', '€39', '€79', 'Continue with Free', 'Compare all features', 'Plan feature comparison', 'Doesn’t cover this request']) expect(html).toContain(text);
    expect(html).toContain('data-portal="true"');
    expect(html.match(/Continue with Free/g)).toHaveLength(1);
  });
  it('starts checkout directly for the selected paid plan instead of routing through another pricing page', async () => {
    render();
    expect(mocks.forms).toHaveBeenCalledTimes(2);
    for (const [index, id] of ['growth', 'business'].entries()) {
      await mocks.forms.mock.calls[index]![0].action({}, new FormData());
      expect(mocks.checkout).toHaveBeenLastCalledWith('project', id, 'monthly', {}, expect.any(FormData));
    }
    expect(mocks.portal).not.toHaveBeenCalled();
  });
  it('offers owner handoff instead of purchase actions for teammates', () => {
    const html = render(false);
    for (const name of ['Growth', 'Business']) expect(html).toContain(`Copy ${name} plan link`);
    expect(html).not.toContain('Copy Pro plan link');
    expect(mocks.forms).not.toHaveBeenCalled();
  });
  it.each(['monthly', 'annual'] as const)('routes %s subscriptions to the billing portal at their own interval without creating a second checkout', async interval => {
    mocks.billing.mockResolvedValue({ interval, hold: null });
    mount(paywall(true, { ...options, hasSubscription: true, portalAvailable: true }));
    expect(mocks.forms).not.toHaveBeenCalled();
    await screen.findByText('Upgrade to Growth');
    expect(mocks.billing).toHaveBeenCalledExactlyOnceWith('project');
    await mocks.forms.mock.calls[0]![0].action({}, new FormData());
    expect(mocks.portal).toHaveBeenCalledOnce();
    expect(mocks.portal).toHaveBeenCalledWith('project', 'growth', interval, {}, expect.any(FormData));
    expect(mocks.checkout).not.toHaveBeenCalled();
  });
  it('shows the yearly price for more accounts to a yearly subscriber', async () => {
    mocks.billing.mockResolvedValue({ interval: 'annual', hold: null });
    mount(paywall(true, { ...options, hasSubscription: true, portalAvailable: true }, selection));
    expect(await screen.findByText('€390 / year')).toBeTruthy();
  });
  it.each([['all plans', undefined], ['more accounts', selection]])('says that the prices are monthly when the current interval cannot be loaded: %s', async (_, selection) => {
    mocks.billing.mockRejectedValue(new Error('Billing is unavailable.'));
    mount(paywall(true, { ...options, hasSubscription: true, portalAvailable: true }, selection));
    expect(await screen.findByText(/^Your billing cycle could not be loaded, so these are monthly prices\./)).toBeTruthy();
    expect(screen.getByText('Upgrade to Growth')).toBeTruthy();
  });
  it.each([['all plans', undefined], ['more accounts', selection]])('points to Manage billing instead of offering plans that cannot be changed to yet: %s', async (_, selection) => {
    mocks.billing.mockResolvedValue({ interval: 'annual', hold: 'Remove the scheduled change in Manage billing first.' });
    mount(paywall(true, { ...options, hasSubscription: true, portalAvailable: true }, selection));
    expect(await screen.findByText('Remove the scheduled change in Manage billing first.')).toBeTruthy();
    expect(new Set(mocks.forms.mock.calls.map(([props]) => props.label))).toEqual(new Set(['Manage billing']));
    await mocks.forms.mock.calls[0]![0].action({}, new FormData());
    expect(mocks.manage).toHaveBeenCalledWith('project', {}, expect.any(FormData));
  });
  it('keeps the comparison usable when checkout is not configured', () => {
    const html = render(true, { ...options, available: { pro: { monthly: false, annual: false }, growth: { monthly: false, annual: false }, business: { monthly: false, annual: false } } });
    expect(html).toContain('Checkout unavailable');
    expect(html).toContain('Continue with Free');
    expect(mocks.forms).not.toHaveBeenCalled();
  });
});

it.each(['active_accounts', 'alerts', 'scheduled_reports'] as const)('shows all core limits on the %s paywall, with monitoring first when relevant', kind => {
  const html = renderToStaticMarkup(<UpgradeProvider value={{ planId: 'free', canManageBilling: true, billingOptions: options }}>
    <PlanLimitModal limit={{ ...limit, kind }} onClose={() => {}} /></UpgradeProvider>);
  const cards = html.split('Compare all features')[0]!;
  expect(cards).toContain('approvals, budget limits, unlimited projects and unlimited read-only viewers');
  for (const [name, accounts, editors, days, count, frequency] of [
    ['Pro', 5, 2, 90, 5, 'every 6 hours'],
    ['Growth', 20, 5, 365, 25, 'hourly'],
    ['Business', 60, 15, 730, 100, 'hourly'],
  ] as const) {
    const card = cards.split(`aria-label="${name} plan"`)[1]!.split('</article>')[0]!;
    expect(card).toContain(`<strong>${accounts}</strong> active ad accounts`);
    expect(card).toContain(`<strong>${editors}</strong> editors`);
    expect(card).toContain(`<strong>${days}</strong> days of audit history`);
    expect(card).toContain(`<strong>${count}</strong> email alerts · ${frequency}`);
    expect(card).toContain(`<strong>${count}</strong> scheduled reports`);
    expect(card.includes('SAML single sign-on')).toBe(name === 'Business');
    expect(card.indexOf('email alerts') < card.indexOf('active ad accounts')).toBe(kind === 'alerts' || kind === 'scheduled_reports');
  }
});
