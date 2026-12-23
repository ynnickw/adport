import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PLANS } from '@/lib/billing/plans';

const mocks = vi.hoisted(() => ({ tenant: vi.fn(), entitlement: vi.fn(), pricing: vi.fn() }));
vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: mocks.tenant }));
vi.mock('@/lib/billing/plans', async original => ({ ...await original<typeof import('@/lib/billing/plans')>(), getOrganizationEntitlement: mocks.entitlement }));
vi.mock('@/lib/billing/usage', async original => ({ ...await original<typeof import('@/lib/billing/usage')>(), getOrganizationUsage: async () => ({ activeAccounts: 3, editingMembers: 1 }) }));
vi.mock('@/lib/organizations/workspaces', () => ({ listOrganizationProjects: async () => [] }));
vi.mock('@/lib/billing/billing', () => ({ billingConfigured: () => true, billingPlanConfigured: () => true }));
vi.mock('@/app/dashboard/billing/actions', () => ({ startProjectSubscriptionForm: () => undefined, openProjectBillingPortalForm: () => undefined, changeProjectSubscriptionForm: () => undefined }));
vi.mock('@/app/dashboard/projects/actions', () => ({ selectProjectAction: () => undefined }));
vi.mock('@/app/dashboard/billing/billing-form', () => ({ BillingForm: ({ label }: { label: string }) => <button>{label}</button> }));
vi.mock('@/components/billing/plan-usage', () => ({ PlanUsage: () => <div>Plan usage</div> }));
vi.mock('@/components/billing/dashboard-pricing', async original => {
  const { DashboardPricing } = await original<typeof import('@/components/billing/dashboard-pricing')>();
  return { DashboardPricing: (props: React.ComponentProps<typeof DashboardPricing>) => { mocks.pricing(props); return <DashboardPricing {...props} />; } };
});
import BillingPage from '@/app/dashboard/billing/page';

const tenant = { organizationId: 'project-a', organizationGroupId: 'company-a', organizationGroupName: 'Acme', organizationRole: 'owner', userId: 'owner', onboardingCompletedAt: new Date(), projects: [
  { id: 'project-a', organizationId: 'company-a', organizationName: 'Acme' },
  { id: 'project-b', organizationId: 'company-b', organizationName: 'Northstar' },
] };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.tenant.mockResolvedValue(tenant);
  mocks.entitlement.mockResolvedValue({ plan: PLANS.reader, status: 'active', providerSubscriptionId: null, providerCustomerId: null, cancelAtPeriodEnd: false, currentPeriodEnd: null });
});
const render = async (query: { plan?: string; intent?: string; billing?: string; projectId?: string; checkout?: string; view?: string } = {}) => renderToStaticMarkup(await BillingPage({ searchParams: Promise.resolve(query) }));

describe('dashboard pricing presentation', () => {
  it.each(['monthly', 'annual'])('highlights Growth by default for %s billing without selecting a plan', async billing => {
    const html = await render({ view: 'plans', billing });
    expect(html).toContain('class="pricing-card pricing-card-featured" aria-label="Growth plan"');
    expect(html).toContain('Subscribe to Growth');
    const props = mocks.pricing.mock.calls.at(-1)![0];
    expect(props.actions[billing].premium.props.className).toContain('pricing-action-primary');
    expect(props.actions[billing].operator.props.className).not.toContain('pricing-action-primary');
    expect(props.billingLinks.annual).not.toContain('plan=');
  });
  it('shows dashboard cards with unchanged prices and contextual upgrade before usage', async () => {
    const html = await render({ intent: 'active_accounts', plan: 'operator' });
    expect(html).toContain('class="pricing-card pricing-card-featured" aria-label="Pro plan"');
    for (const price of ['€19', '€39', '€79', '€0']) expect(html).toContain(price);
    expect(html).toContain('Continue with Pro');
    expect(html.indexOf('Available plans')).toBeLessThan(html.indexOf('Plan usage'));
    expect(html).toContain('Current plan');
  });
  it('shows annual totals without changing the catalog or losing the upgrade context', async () => {
    const html = await render({ billing: 'annual', intent: 'active_accounts', plan: 'premium' });
    for (const total of [190, 390, 790]) expect(html).toContain(`€${total} billed yearly`);
    expect(html).toContain('Continue with Growth');
    expect(html).toContain('aria-label="Free plan"');
    expect(html).toContain('<strong>2</strong> active ad accounts');
    expect(html).toContain('<strong>1</strong> editor');
    expect(html).toContain('No card required');
    expect(html).not.toContain('€0 billed yearly');
    expect(html).not.toContain('Read-only access.');
    const links = mocks.pricing.mock.calls.at(-1)![0].billingLinks;
    for (const interval of ['monthly', 'annual']) {
      const params = new URL(links[interval], 'https://app.adport.test').searchParams;
      expect(params.get('intent')).toBe('active_accounts');
      expect(params.get('projectId')).toBe('project-a');
      expect(params.get('billing')).toBe(interval);
    }
  });
  it('gives teammates plan details while reserving checkout for the organization owner', async () => {
    mocks.tenant.mockResolvedValue({ ...tenant, organizationRole: 'admin' });
    const html = await render({ view: 'plans' });
    expect(html).toContain('Only your organization owner can change plans');
    expect(html).toContain('Owner approval needed');
    expect(html).not.toContain('Start 7-day free trial');
    expect(html).not.toContain('Manage billing');
  });
  it('requires an explicit switch before showing a different organization’s billing', async () => {
    const html = await render({ projectId: 'project-b', intent: 'members', plan: 'premium' });
    expect(html).toContain('View Northstar plans');
    expect(html).toContain('name="projectId" value="project-b"');
    expect(mocks.entitlement).not.toHaveBeenCalled();
    expect(html).not.toContain('Available plans');
  });
  it('never exposes billing or a switch for an inaccessible project', async () => {
    const html = await render({ projectId: 'inaccessible' });
    expect(html).toContain('You do not have access');
    expect(mocks.entitlement).not.toHaveBeenCalled();
    expect(html).not.toContain('name="projectId"');
  });
  it('puts subscription status first and makes plan comparison an explicit top-level action', async () => {
    mocks.entitlement.mockResolvedValue({ plan: PLANS.premium, status: 'active', providerSubscriptionId: 'sub_test', providerCustomerId: 'cus_test', cancelAtPeriodEnd: false, currentPeriodEnd: new Date('2027-01-01T00:00:00Z') });
    const html = await render();
    expect(html).toContain('Manage billing');
    expect(html).toContain('Current period ends Jan 1, 2027');
    expect(html).toMatch(/view=plans#plans">Compare plans/);
    expect(html).not.toContain('Available plans');
    expect(html).not.toContain('Start 7-day free trial');
  });
  it('gives first-time owners a path back to their saved setup after checkout', async () => {
    mocks.tenant.mockResolvedValue({ ...tenant, onboardingCompletedAt: null });
    const html = await render({ checkout: 'canceled' });
    expect(html).toContain('/onboarding?resume=1&amp;return_to=%2Fdashboard');
    expect(html).toContain('Continue setup');
    expect(html).not.toContain('Your current plan is unchanged');
  });
});
