import { dashboardPage } from '../load';
import { DashboardPageHeader } from '@/components/ui/ui';
import { canAdminister, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { listOrganizationMembers } from '@/lib/organizations/tenant-admin';
import { TeamMembers } from './team-members';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { PendingMemberInvitations } from '@/components/organizations/pending-member-invitations';
import { listPendingInvitations } from '@/lib/organizations/member-invitations';

export const metadata = { title: 'Team' };

export default dashboardPage('/dashboard/team', metadata.title, TeamPage);

async function TeamPage() {
  const tenant = await requireDashboardTenant();
  const [members, invitations] = await Promise.all([
    listOrganizationMembers(tenant.organizationId),
    canAdminister(tenant) ? listPendingInvitations(tenant.userId, { scope: 'project', targetId: tenant.organizationId }) : [],
  ]);
  return (
    <main className="page settings-page">
      <DashboardPageHeader title="Project team"
        action={['owner', 'admin'].includes(tenant.organizationRole) ? <Link className="button secondary" href="/dashboard/organization">Organization access</Link> : undefined} />
      <TeamMembers key={tenant.organizationId} organizationId={tenant.organizationId} currentUserId={tenant.userId} currentRole={tenant.role} members={members} />
      <PendingMemberInvitations invitations={invitations} />
    </main>
  );
}
