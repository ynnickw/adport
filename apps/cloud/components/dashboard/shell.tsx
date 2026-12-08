import { Button, Chevron } from '@/components/ui/controls';
import { PiCode, PiGithubLogo, PiSignOut } from 'react-icons/pi';
import { DashboardContent, DashboardLink, DashboardNavigation } from '@/components/dashboard/dashboard-navigation';
import { signOut } from '@/app/dashboard/actions';
import { BrandLockup } from '@/components/connections/logos';
import { ContextNav, Nav, SidebarFrame, UtilityNav } from '@/components/dashboard/nav';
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
        brand={<DashboardLink className="brand-lockup" href="/dashboard" aria-label="Adport overview"><BrandLockup /></DashboardLink>}
        workspace={tenant.projectSwitcher ?? tenant.organizationName}
      >
        <Nav pendingApprovals={pendingApprovals} />
        <div className="sidebar-lower">{tenant.planUsage}<UtilityNav canManageOrganization={canManageOrganization} /></div>
        <div className="sidebar-foot">
          <DashboardLink className="user sidebar-account" href="/dashboard/preferences" aria-label="Account settings">
            <ProfileAvatar name={tenant.userName} avatarUrl={tenant.avatarUrl} />
            <span className="user-text">
              <span className="user-name">{tenant.userName}</span>
              <span className="user-sub">Account settings</span>
            </span>
            <Chevron direction="right" />
          </DashboardLink>
          <div className="nav sidebar-foot-actions">
            <a href="/source"><SourceIcon aria-hidden="true" />Source code</a>
            <form action={signOut}>
              <Button className="sidebar-sign-out" type="submit"><PiSignOut aria-hidden="true" />Sign out</Button>
            </form>
          </div>
        </div>
      </SidebarFrame>
      <div className="main"><ContextNav canManage={['owner', 'admin'].includes(tenant.role)} /><DashboardContent>{children}</DashboardContent></div>
      {deployment.mode !== 'self-managed' ? <SupportWidget /> : null}
    </div></DashboardNavigation>
  );
}
