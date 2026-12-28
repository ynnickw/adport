import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  checkout: vi.fn(), portal: vi.fn(), redirect: vi.fn((url: string): never => { throw new Error(`redirect:${url}`); }),
  sessionPrincipal: vi.fn(), entitlement: vi.fn(), organization: vi.fn(), change: vi.fn(), details: vi.fn(), endComplimentary: vi.fn(), revalidate: vi.fn(),
}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/product-analytics/product-analytics', () => ({ captureProductEvent: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: () => ({ ADPORT_CLOUD_BASE_URL: 'https://app.adport.dev', STRIPE_BILLING_PORTAL_CONFIGURATION_ID: 'bpc_expected' }) }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.sessionPrincipal }));
vi.mock('@/lib/billing/plans', () => ({ getOrganizationEntitlement: mocks.entitlement }));
vi.mock('@/lib/organizations/workspaces', () => ({ requireOrganizationAdmin: mocks.organization }));
vi.mock('@/lib/billing/billing-checkout', () => ({ subscriptionCheckoutUrl: mocks.checkout }));
vi.mock('@/lib/billing/billing-plan-changes', () => ({ currentBillingDetails: mocks.details, subscriptionPlanChangeUrl: mocks.change, endComplimentaryPlan: mocks.endComplimentary }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { changeProjectSubscriptionForm, currentProjectBillingInterval } from '@/app/dashboard/billing/actions';
vi.mock('@/lib/billing/billing', () => ({ stripeClient: () => ({ billingPortal: { sessions: { create: mocks.portal } } }) }));
import { startSubscription, startSubscriptionForm, openBillingPortalForm, startProjectSubscriptionForm, openProjectBillingPortalForm } from '@/app/dashboard/billing/actions';

describe('billing actions and ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessionPrincipal.mockResolvedValue({ organizationId: 'client-project', userId: 'owner', role: 'owner' });
    mocks.entitlement.mockResolvedValue({ billingOrganizationId: 'shared-company', providerCustomerId: 'cus_existing' });
    mocks.organization.mockResolvedValue({ role: 'owner' });
    mocks.checkout.mockResolvedValue('https://checkout.stripe.com/session');
    mocks.portal.mockResolvedValue({ url: 'https://billing.stripe.com/session' });
    mocks.change.mockResolvedValue('https://billing.stripe.com/confirm');
  });
  it('rejects direct checkout, downgrade and portal calls for managed organizations', async () => {
    mocks.entitlement.mockResolvedValue({ billingOrganizationId: 'shared-company', managedAnnual: true, providerCustomerId: 'cus_existing' });
    await expect(startSubscription('business', 'annual')).rejects.toThrow(/managed/);
    await changeProjectSubscriptionForm('project', 'free', 'annual', {}, new FormData());
    await openProjectBillingPortalForm('project', {}, new FormData());
    expect(mocks.checkout).not.toHaveBeenCalled();
    expect(mocks.change).not.toHaveBeenCalled();
    expect(mocks.portal).not.toHaveBeenCalled();
  });
  it('uses the shared billing organization when checkout starts inside a project', async () => {
    await expect(startSubscription('growth', 'annual')).rejects.toThrow('redirect:');
    expect(mocks.checkout).toHaveBeenCalledWith('shared-company', 'owner', 'growth', 'annual');
  });
  it('checks organization ownership in addition to project ownership', async () => {
    mocks.organization.mockResolvedValue({ role: 'admin' });
    await expect(startSubscription('pro', 'monthly')).rejects.toThrow('Only the workspace owner');
    expect(mocks.checkout).not.toHaveBeenCalled();
  });
  it('rejects non-owners before starting checkout or a portal session', async () => {
    mocks.sessionPrincipal.mockResolvedValue({ role: 'member' });
    await expect(startSubscription('pro', 'monthly')).rejects.toThrow('Only the workspace owner');
    await openBillingPortalForm({}, new FormData());
    expect(mocks.checkout).not.toHaveBeenCalled(); expect(mocks.portal).not.toHaveBeenCalled();
  });
  it('validates the plan and interval before requesting checkout', async () => {
    await expect(startSubscription('free', 'monthly')).rejects.toThrow('Choose Pro');
    await expect(startSubscription('pro', 'invalid' as never)).rejects.toThrow('Choose monthly');
    expect(mocks.checkout).not.toHaveBeenCalled();
  });
  it('keeps provider errors private and permits retrying the form', async () => {
    mocks.checkout.mockRejectedValueOnce(new Error('private provider detail'));
    expect(await startSubscriptionForm('growth', 'annual', {}, new FormData())).toEqual({ error: 'Checkout could not be opened. Please try again or contact support.' });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
  it('keeps successful redirects outside form error handling', async () => {
    await expect(startSubscriptionForm('growth', 'annual', {}, new FormData())).rejects.toThrow('redirect:https://checkout.stripe.com/session');
  });
  it('opens the configured portal for the billing customer', async () => {
    await expect(openBillingPortalForm({}, new FormData())).rejects.toThrow('redirect:https://billing.stripe.com/session');
    expect(mocks.portal).toHaveBeenCalledWith({ customer: 'cus_existing', configuration: 'bpc_expected', return_url: 'https://app.adport.dev/dashboard/billing' });
  });
  it('binds paywall checkout and portal access to the displayed project instead of the active cookie', async () => {
    await expect(startProjectSubscriptionForm('displayed-project', 'growth', 'annual', {}, new FormData())).rejects.toThrow('redirect:');
    expect(mocks.sessionPrincipal).toHaveBeenLastCalledWith('displayed-project');
    expect(mocks.checkout).toHaveBeenCalledWith('shared-company', 'owner', 'growth', 'annual');
    await expect(openProjectBillingPortalForm('displayed-project', {}, new FormData())).rejects.toThrow('redirect:');
    expect(mocks.sessionPrincipal).toHaveBeenLastCalledWith('displayed-project');
  });
  it('does not create a checkout when membership in the displayed project has been revoked', async () => {
    mocks.sessionPrincipal.mockRejectedValue(new Error('Project access revoked'));
    expect(await startProjectSubscriptionForm('revoked-project', 'pro', 'monthly', {}, new FormData())).toHaveProperty('error');
    expect(mocks.checkout).not.toHaveBeenCalled();
    expect(mocks.portal).not.toHaveBeenCalled();
  });

});

describe('plan change authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessionPrincipal.mockResolvedValue({ organizationId: 'client-project', userId: 'owner', role: 'owner' });
    mocks.entitlement.mockResolvedValue({ billingOrganizationId: 'shared-company', providerCustomerId: 'cus_existing' });
    mocks.organization.mockResolvedValue({ role: 'owner' });
    mocks.change.mockResolvedValue('https://billing.stripe.com/confirm');
  });
  it.each(['pro', 'business', 'free'] as const)('confirms the selected %s change on the shared owned billing account', async plan => {
    const form = new FormData(); form.set('customer', 'cus_attacker');
    await expect(changeProjectSubscriptionForm('client-project', plan, 'annual', {}, form)).rejects.toThrow('redirect:https://billing.stripe.com/confirm');
    expect(mocks.sessionPrincipal).toHaveBeenCalledWith('client-project');
    expect(mocks.change).toHaveBeenCalledWith(expect.objectContaining({ providerCustomerId: 'cus_existing' }), 'shared-company', plan, 'annual', false);
    expect(mocks.checkout).not.toHaveBeenCalled();
  });
  it.each(['project', 'organization'])('requires ownership at the %s boundary', async boundary => {
    if (boundary === 'project') mocks.sessionPrincipal.mockResolvedValue({ role: 'member' });
    else mocks.organization.mockResolvedValue({ role: 'admin' });
    await expect(currentProjectBillingInterval('client-project')).rejects.toThrow('Only the workspace owner');
    expect(mocks.details).not.toHaveBeenCalled();
    expect((await changeProjectSubscriptionForm('client-project', 'business', 'monthly', {}, new FormData())).error).toBeTruthy();
    expect(mocks.change).not.toHaveBeenCalled(); expect(mocks.endComplimentary).not.toHaveBeenCalled();
  });
  it('reads the current interval from the shared billing account of the displayed project', async () => {
    mocks.details.mockResolvedValue({ interval: 'annual' });
    expect(await currentProjectBillingInterval('client-project')).toBe('annual');
    expect(mocks.sessionPrincipal).toHaveBeenCalledWith('client-project');
    expect(mocks.details).toHaveBeenCalledWith(expect.objectContaining({ providerCustomerId: 'cus_existing' }), 'shared-company');
  });
  it('validates plan changes and keeps provider failures private', async () => {
    await changeProjectSubscriptionForm('project', 'enterprise', 'monthly', {}, new FormData());
    await changeProjectSubscriptionForm('project', 'business', 'bad' as never, {}, new FormData());
    expect(mocks.sessionPrincipal).not.toHaveBeenCalled();
    mocks.change.mockRejectedValueOnce(new Error('private Stripe detail'));
    const result = await changeProjectSubscriptionForm('project', 'business', 'monthly', {}, new FormData());
    expect(result.error).not.toContain('private Stripe detail'); expect(mocks.redirect).not.toHaveBeenCalled();
  });
  it('ends complimentary access only for the owned billing organization when Free is explicitly selected', async () => {
    mocks.entitlement.mockResolvedValue({ billingOrganizationId: 'shared-company', providerCustomerId: null, providerSubscriptionId: null });
    expect(await changeProjectSubscriptionForm('client-project', 'free', 'monthly', {}, new FormData())).toEqual({});
    expect(mocks.endComplimentary).toHaveBeenCalledWith('shared-company', 'owner');
    expect(mocks.revalidate).toHaveBeenCalledWith('/dashboard', 'layout'); expect(mocks.change).not.toHaveBeenCalled();
  });
});
