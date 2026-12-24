import { Button } from '@/components/ui/controls';
import { PiCode, PiGithubLogo, PiSignOut } from 'react-icons/pi';
import { DashboardContent, DashboardLink, DashboardNavigation } from '@/components/dashboard/dashboard-navigation';
import { signOut } from '@/app/dashboard/actions';
import { SidebarFrame } from '@/components/dashboard/nav';
import { SupportWidget } from '@/components/support/support-widget';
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
  const deployment = resolveDeployment();
  const SourceIcon = new URL(deployment.sourceUrl).hostname === 'github.com' ? PiGithubLogo : PiCode;
  return (
    <DashboardNavigation><div className="app-shell">
      <a className="skip-link" href="#content">Skip to content</a>
      <SidebarFrame
        workspace={tenant.projectSwitcher ?? tenant.organizationName} usage={tenant.planUsage} budget={tenant.budget}
        pending={pendingApprovals} canManage={['owner', 'admin'].includes(tenant.role)} admin={canManageOrganization}
        profile={<DashboardLink className="rail-profile" href="/dashboard/preferences" aria-label="Account settings" title={tenant.userName}>
          <ProfileAvatar name={tenant.userName} avatarUrl={tenant.avatarUrl} />
        </DashboardLink>}>
          <div className="nav sidebar-foot-actions">
            <a href="/source"><SourceIcon aria-hidden="true" />Source code</a>
            <form action={signOut}>
              <Button className="sidebar-sign-out" type="submit"><PiSignOut aria-hidden="true" />Sign out</Button>
            </form>
          </div>
      </SidebarFrame>
      <div className="main"><DashboardContent>{children}</DashboardContent></div>
      {deployment.mode !== 'self-managed' ? <SupportWidget /> : null}
    </div></DashboardNavigation>
  );
}
