import { Suspense } from 'react';
import { BudgetSummary } from '@/components/dashboard/budget-summary';
import { projectBudgetSummary } from '@/lib/brief/store';
import { withinReadDeadline } from '@/lib/read-deadline';
import { withDashboardDeadline } from './load';
import { Shell } from '@/components/dashboard/shell';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { pendingCount } from './overview-data';
import { redirect } from 'next/navigation';
import { ProjectSwitcher } from '@/components/organizations/project-switcher';
import { ProductAnalytics } from '@/components/product-analytics/product-analytics';
import { getDashboardEntitlement, getOrganizationUsage } from '@/lib/billing/usage';
import { SidebarPlanUsage } from '@/components/billing/plan-usage';
import { headers } from 'next/headers';
import { REQUEST_PATH_HEADER, safeDashboardReturnPath } from '@/lib/auth/return-path';
import { UpgradeProvider } from '@/components/billing/upgrade-context';
import { upgradeBillingOptions } from '@/lib/billing/billing-options';
import { isSelfManaged } from '@/lib/deployment';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const destination = safeDashboardReturnPath((await headers()).get(REQUEST_PATH_HEADER));
  const url = new URL(destination, 'https://adport.invalid');
  const layout = renderLayout(children, destination, url.pathname);
  // Bound the sidebar as well as the page, since either can stall navigation.
  return withDashboardDeadline(layout, url.pathname, Object.fromEntries(url.searchParams));
}

async function renderLayout(children: React.ReactNode, destination: string, pathname: string) {
  const tenant = await requireDashboardTenant();
  if (!tenant.onboardingCompletedAt && !tenant.onboardingSkippedAt && ['owner', 'admin'].includes(tenant.role)) {
    if (!['/dashboard/billing', '/dashboard/preferences', '/dashboard/policies', '/dashboard/projects', '/dashboard/organization', '/dashboard/developer', '/dashboard/integrations'].includes(pathname)) {
      redirect('/onboarding?return_to=' + encodeURIComponent(destination));
    }
  }
  const [pendingApprovals, entitlement, usage] = await Promise.all([
    pendingCount(tenant.organizationId),
    getDashboardEntitlement(tenant.organizationId),
    getOrganizationUsage(tenant.organizationId),
  ]);
  return (
    <UpgradeProvider value={{ planId: entitlement.plan.id, canManageBilling: tenant.organizationRole === 'owner', projectId: tenant.organizationId, billingOptions: upgradeBillingOptions(entitlement) }}>
    <Shell tenant={{ organizationName: tenant.organizationName, userName: tenant.userName, avatarUrl: tenant.userAvatarUrl,
      role: tenant.role, organizationRole: tenant.organizationRole,
      projectSwitcher: <ProjectSwitcher projects={tenant.projects} currentProjectId={tenant.organizationId} />,
      budget: <Suspense fallback={null}><ProjectBudget projectId={tenant.organizationId} /></Suspense>,
      planUsage: <SidebarPlanUsage plan={entitlement.plan} usage={usage} /> }} pendingApprovals={pendingApprovals}>
      {isSelfManaged() ? children : <ProductAnalytics key={tenant.userId} projectId={tenant.organizationId}>{children}</ProductAnalytics>}
    </Shell>
    </UpgradeProvider>
  );
}

async function ProjectBudget({ projectId }: { projectId: string }) {
  const budgets = await withinReadDeadline(projectBudgetSummary(projectId), 3000).catch(() => []);
  return <BudgetSummary budgets={budgets} />;
}
