import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PLANS } from '@/lib/billing/plans';
const mocks = vi.hoisted(() => ({ tenant: vi.fn(), entitlement: vi.fn(), usage: vi.fn(), details: vi.fn(), forms: vi.fn(), checkout: vi.fn(), change: vi.fn(), portal: vi.fn() }));
vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: mocks.tenant }));
vi.mock('@/lib/billing/plans', async original => ({ ...await original<typeof import('@/lib/billing/plans')>(), getOrganizationEntitlement: mocks.entitlement }));
vi.mock('@/lib/billing/usage', async original => ({ ...await original<typeof import('@/lib/billing/usage')>(), getOrganizationUsage: mocks.usage }));
vi.mock('@/lib/organizations/workspaces', () => ({ listOrganizationProjects: async () => [] }));
vi.mock('@/lib/billing/billing', () => ({ billingConfigured: () => true, billingPlanConfigured: () => true }));
vi.mock('@/lib/billing/billing-plan-changes', () => ({ currentBillingDetails: mocks.details }));
vi.mock('@/components/billing/plan-usage', () => ({ PlanUsage: () => <div>Usage</div> }));
vi.mock('@/app/dashboard/billing/billing-form', () => ({ BillingForm: (props: { label: string }) => { mocks.forms(props); return <button>{props.label}</button>; } }));
vi.mock('@/app/dashboard/billing/actions', () => ({ startProjectSubscriptionForm: mocks.checkout, changeProjectSubscriptionForm: mocks.change, openProjectBillingPortalForm: mocks.portal }));
import BillingPage from '@/app/dashboard/billing/page';
const base = { plan: PLANS.growth, status: 'active', providerCustomerId: 'cus_owned', providerSubscriptionId: 'sub_owned', billingOrganizationId: 'company', currentPeriodEnd: null, cancelAtPeriodEnd: false };
const tenant = { organizationId: 'project', organizationGroupId: 'company', organizationGroupName: 'Wettberg', organizationRole: 'owner', userId: 'owner', onboardingCompletedAt: new Date(), projects: [{ id: 'project', organizationId: 'company' }] };
const render = async (query = {}) => renderToStaticMarkup(await BillingPage({ searchParams: Promise.resolve({ view: 'plans', ...query }) }));
beforeEach(() => { vi.clearAllMocks(); mocks.tenant.mockResolvedValue(tenant); mocks.entitlement.mockResolvedValue(base); mocks.details.mockResolvedValue({ interval: 'monthly' }); mocks.usage.mockResolvedValue({ editingMembers: 2 }); });
describe('plan management in the dashboard', () => {
  it('shows managed capacity without checkout or portal controls', async () => {
    mocks.entitlement.mockResolvedValue({ ...base, managedAnnual: true, plan: PLANS.enterprise });
    const html = await render({ plan: 'pro', billing: 'monthly' });
    expect(html).toContain('Annual billing');
    expect(html).toContain('Enterprise access');
    expect(mocks.forms).not.toHaveBeenCalled();
    expect(mocks.details).not.toHaveBeenCalled();
  });
  it('uses instance-operated capacity instead of hosted purchase controls in self-managed mode', async () => {
    vi.stubEnv('ADPORT_DEPLOYMENT_MODE', 'self-managed');
    vi.stubEnv('ADPORT_CLOUD_BASE_URL', 'https://self-managed.example.test');
    vi.stubEnv('ADPORT_SOURCE_URL', 'https://git.example.test/source');
    vi.stubEnv('STRIPE_SECRET_KEY', undefined);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', undefined);
    mocks.entitlement.mockResolvedValue({ ...base, plan: PLANS.enterprise, providerCustomerId: null, providerSubscriptionId: null });
    try {
      const html = await render();
      expect(html).toContain('Self-managed instance');
      expect(html).toContain('Corresponding source');
      expect(html).not.toContain('Compare plans');
      expect(mocks.forms).not.toHaveBeenCalled();
      expect(mocks.details).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  it('offers specific paid upgrades, downgrades, and Free cancellation', async () => {
    const html = await render();
    for (const text of ['Downgrade to Pro', 'Upgrade to Business', 'Downgrade to Free', 'Current plan', 'Choose your plan', 'Compare all features']) expect(html).toContain(text);
    expect(html).not.toContain('One organization. Your whole team in control.');
    for (const [label, plan] of [['Downgrade to Pro', 'pro'], ['Upgrade to Business', 'business'], ['Downgrade to Free', 'free']]) {
      const form = mocks.forms.mock.calls.find(([props]) => props.label === label)![0];
      if (plan === 'business') expect(form.analytics).toMatchObject({ event: 'upgrade_clicked', source: 'billing_page', target_plan: 'business', interval: 'monthly', action: 'change_plan' });
      else expect(form.analytics).toBeUndefined();
      await form.action({}, new FormData());
      expect(mocks.change).toHaveBeenLastCalledWith('project', plan, 'monthly', {}, expect.any(FormData));
    }
    expect(mocks.checkout).not.toHaveBeenCalled();
  });
  it('defaults to the actual yearly cycle and allows changing the current plan billing cycle', async () => {
    mocks.details.mockResolvedValue({ interval: 'annual' });
    expect(await render()).toContain('€390 billed yearly');
    const html = await render({ billing: 'monthly' });
    expect(html).toContain('Switch to monthly billing');
    await mocks.forms.mock.calls.find(([props]) => props.label === 'Switch to monthly billing')![0].action({}, new FormData());
    expect(mocks.change).toHaveBeenLastCalledWith('project', 'growth', 'monthly', {}, expect.any(FormData));
  });
  it('shows a pending downgrade without changing current access or offering it twice', async () => {
    mocks.details.mockResolvedValue({ interval: 'monthly', scheduled: { planId: 'pro', name: 'Pro', interval: 'monthly', startsAt: new Date('2026-12-01T00:00:00Z') } });
    const html = await render();
    expect(html).toContain('Change scheduled'); expect(html).toContain('Your Growth access stays active until then');
    expect(html).not.toContain('Downgrade to Pro');
    expect(html).not.toContain('Upgrade to Business'); expect(html).toContain('Remove the scheduled change in Manage billing first.');
  });
  it.each(['unpaid', 'paused', 'incomplete'])('points to Manage billing instead of offering plans while the subscription is %s', async status => {
    mocks.entitlement.mockResolvedValue({ ...base, plan: PLANS.free, status });
    const html = await render();
    expect(html).toContain('Resolve your subscription in Manage billing first.');
    expect(mocks.forms.mock.calls.map(([props]) => props.label)).toEqual(['Manage billing']);
  });
  it('says that billing details are missing instead of showing a normal state when Stripe fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.details.mockRejectedValue(new Error('Stripe down'));
    const html = await render();
    expect(html).toContain('Your billing cycle and scheduled plan changes could not be loaded.');
    expect(html).toContain('Billing cycle unknown'); expect(html).not.toContain('pricing-action-current">Current plan');
    expect(html).toContain('Manage billing');
    expect(console.error).toHaveBeenCalledExactlyOnceWith('Billing details could not be loaded:', 'Stripe down');
  });
  it('labels complimentary access and starts a chosen paid plan', async () => {
    mocks.entitlement.mockResolvedValue({ ...base, billingProvider: null, providerCustomerId: null, providerSubscriptionId: null });
    const html = await render();
    expect(html).toContain('Complimentary'); expect(html).toContain('Downgrade to Pro'); expect(html).toContain('Upgrade to Business');
    await mocks.forms.mock.calls.find(([props]) => props.label === 'Downgrade to Pro')![0].action({}, new FormData());
    expect(mocks.checkout).toHaveBeenCalledWith('project', 'pro', 'monthly', {}, expect.any(FormData));
    const free = mocks.forms.mock.calls.find(([props]) => props.label === 'Switch to Free')![0];
    expect(free.confirmation.description).toContain('complimentary access will end');
    expect(mocks.details).not.toHaveBeenCalled();
  });
  it.each(['member', 'admin'])('keeps billing changes owner-only for %s', async role => {
    mocks.tenant.mockResolvedValue({ ...tenant, organizationRole: role });
    const html = await render();
    expect(html).toContain('Only your organization owner can change plans');
    expect(html).toContain('Owner approval needed'); expect(html).not.toContain('Upgrade to Business'); expect(html).not.toContain('Downgrade to Free');
    expect(mocks.forms).not.toHaveBeenCalled(); expect(mocks.details).not.toHaveBeenCalled();
  });
});
