import { DashboardContent, DashboardLink, DashboardNavigation } from '@/components/dashboard/dashboard-navigation';
import { AccountLinks } from '@/components/dashboard/account-links';
import { SidebarFrame } from '@/components/dashboard/nav';
import { PiQuestion } from 'react-icons/pi';
import { SupportLauncher, SupportWidget } from '@/components/support/support-widget';
import { ProfileAvatar } from '@/components/organizations/profile-identity';
import { resolveDeployment } from '@/lib/deployment';

export interface ShellTenant {
  organizationName: string;
  userName: string;
  avatarUrl: string | null;
  role: string;
  organizationRole: string;
  projectSwitcher?: React.ReactNode;
  budget?: React.ReactNode;
  planUsage?: React.ReactNode;
}

export function Shell({ tenant, pendingApprovals = 0, children }: { tenant: ShellTenant; pendingApprovals?: number; children: React.ReactNode }) {
  const canManageOrganization = ['owner', 'admin'].includes(tenant.organizationRole);
  const support = resolveDeployment().mode !== 'self-managed';
  return (
    <DashboardNavigation><div className="app-shell">
      <a className="skip-link" href="#content">Skip to content</a>
      <SidebarFrame
        workspace={tenant.projectSwitcher ?? tenant.organizationName} usage={tenant.planUsage} budget={tenant.budget}
        pending={pendingApprovals} canManage={['owner', 'admin'].includes(tenant.role)} admin={canManageOrganization} support={support ? <SupportLauncher className="icon-button"><PiQuestion aria-hidden="true" /></SupportLauncher> : null}
        avatar={<ProfileAvatar name={tenant.userName} avatarUrl={tenant.avatarUrl} />} userName={tenant.userName}>
        <AccountLinks />
      </SidebarFrame>
      <div className="main"><DashboardContent>{children}</DashboardContent></div>
      {support ? <SupportWidget /> : null}
    </div></DashboardNavigation>
  );
}
