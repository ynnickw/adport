import { Shell } from '@/components/dashboard/shell';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { countPendingOperations } from '@/lib/repository';
import { redirect } from 'next/navigation';
import { ProjectSwitcher } from '@/components/organizations/project-switcher';
import { ProductAnalytics } from '@/components/product-analytics/product-analytics';
import { getOrganizationEntitlement } from '@/lib/billing/plans';
import { getOrganizationUsage } from '@/lib/billing/usage';
import { SidebarPlanUsage } from '@/components/billing/plan-usage';
import { headers } from 'next/headers';
import { REQUEST_PATH_HEADER, safeDashboardReturnPath } from '@/lib/auth/return-path';
import { UpgradeProvider } from '@/components/billing/upgrade-context';
import { upgradeBillingOptions } from '@/lib/billing/billing-options';
import { isSelfManaged } from '@/lib/deployment';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const tenant = await requireDashboardTenant();
  if (!tenant.onboardingCompletedAt && !tenant.onboardingSkippedAt && ['owner', 'admin'].includes(tenant.role)) {
    const destination = safeDashboardReturnPath((await headers()).get(REQUEST_PATH_HEADER));
    if (!['/dashboard/billing', '/dashboard/preferences', '/dashboard/policies', '/dashboard/projects', '/dashboard/organization', '/dashboard/developer'].includes(new URL(destination, 'https://adport.invalid').pathname)) {
      redirect('/onboarding?return_to=' + encodeURIComponent(destination));
    }
  }
  const [pendingApprovals, entitlement, usage] = await Promise.all([
    countPendingOperations(tenant.organizationId),
    getOrganizationEntitlement(tenant.organizationId),
    getOrganizationUsage(tenant.organizationId),
  ]);
  return (
    <UpgradeProvider value={{ planId: entitlement.plan.id, canManageBilling: tenant.organizationRole === 'owner', projectId: tenant.organizationId, billingOptions: upgradeBillingOptions(entitlement) }}>
    <Shell tenant={{ organizationName: tenant.organizationName, userName: tenant.userName, avatarUrl: tenant.userAvatarUrl,
      role: tenant.role, organizationRole: tenant.organizationRole,
      projectSwitcher: <ProjectSwitcher projects={tenant.projects} currentProjectId={tenant.organizationId} />,
      planUsage: <SidebarPlanUsage plan={entitlement.plan} usage={usage} /> }} pendingApprovals={pendingApprovals}>
      {isSelfManaged() ? children : <ProductAnalytics key={tenant.userId} projectId={tenant.organizationId}>{children}</ProductAnalytics>}
    </Shell>
    </UpgradeProvider>
  );
}
