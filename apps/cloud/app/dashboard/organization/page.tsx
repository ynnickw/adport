import { dashboardPage } from '../load';
import { SamlSetup } from '@/components/organizations/saml-setup';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { Input } from '@/components/ui/controls';
import { DialogTrigger } from '@/components/ui/dialog';
import { MemberAccessFields } from '@/components/organizations/member-access-fields';
import { TeamRolesTooltip } from '@/components/organizations/team-access-guide';
import { InviteProfileField } from '@/components/organizations/invite-profile-field';
import { getDashboardEntitlement, getOrganizationUsage } from '@/lib/billing/usage';
import { DashboardPageHeader, sentenceCase } from '@/components/ui/ui';
import { WorkspaceForm } from '@/components/organizations/workspace-form';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { listOrganizationProjects, listOrganizationTeam } from '@/lib/organizations/workspaces';
import { leaveOrganizationAction, renameCompanyAction, saveMemberAction, removeMemberAction } from '../projects/actions';
import { WorkspaceLogoEditor } from '@/components/organizations/workspace-logo-editor';
import { workspaceLogoUrl } from '@/lib/organizations/workspace-logos';
import { PeopleTable } from '@/components/organizations/people-table';
import { PendingMemberInvitations } from '@/components/organizations/pending-member-invitations';
import { listPendingInvitations } from '@/lib/organizations/member-invitations';

export const metadata = { title: 'Organization' };

function OrganizationMembership({ id, name, canLeave }: { id: string; name: string; canLeave: boolean }) {
  return <section className="settings-section" aria-labelledby="organization-membership">
    <div className="settings-section-head">
      <h2 id="organization-membership">Your membership</h2>
      <p className="card-note">{name}</p>
    </div>
    {canLeave ? <WorkspaceForm action={leaveOrganizationAction} label="Leave organization" danger pendingLabel="Leaving…" confirmation={{
      title: `Leave ${name}?`,
      description: 'You’ll lose access to every project in this organization. Personal assistant connections that include it will be disconnected, and API keys you created will stop working. The organization and its data will stay intact.',
      confirmLabel: 'Leave organization',
    }}>
      <input type="hidden" name="organizationId" value={id} />
    </WorkspaceForm> : <p className="settings-note">You’re the only owner. Add another owner before leaving.</p>}
  </section>;
}

export default dashboardPage('/dashboard/organization', metadata.title, OrganizationPage);

async function OrganizationPage() {
  const tenant = await requireDashboardTenant();
  const canManage = ['owner', 'admin'].includes(tenant.organizationRole);
  const membership = { id: tenant.organizationGroupId, name: tenant.organizationGroupName };
  if (!canManage) return <main className="page settings-page">
    <DashboardPageHeader title="Organization" />
    <OrganizationMembership {...membership} canLeave />
  </main>;
  const [members, projects, usage, entitlement, invitations] = await Promise.all([
    listOrganizationTeam(tenant.userId, tenant.organizationGroupId),
    listOrganizationProjects(tenant.userId, tenant.organizationGroupId),
    getOrganizationUsage(tenant.organizationId),
    getDashboardEntitlement(tenant.organizationId),
    listPendingInvitations(tenant.userId, { scope: 'organization', targetId: tenant.organizationGroupId }),
  ]);
  const connections = entitlement.plan.samlSso ? await db()<Array<{ domain: string }>>`
    select domain from private.saml_connections where organization_group_id = ${tenant.organizationGroupId} order by domain
  ` : [];
  const activeProjects = projects.filter(project => !project.archivedAt);
  const seatAvailable = entitlement.plan.maxMembers === null || usage.editingMembers < entitlement.plan.maxMembers;
  const isOwner = tenant.organizationRole === 'owner';
  const roles = [
    { value: 'member', label: 'Member' },
    { value: 'viewer', label: 'Viewer' },
    ...(isOwner ? [{ value: 'admin', label: 'Admin' }, { value: 'owner', label: 'Owner' }] : []),
  ];
  return <main className="page settings-page">
    <DashboardPageHeader title="Organization" action={<>
      <DialogTrigger label="Edit organization" title={`Edit ${tenant.organizationGroupName}`}>
        <div className="stack">
          <WorkspaceLogoEditor key={tenant.organizationGroupId} kind="organization" id={tenant.organizationGroupId} name={tenant.organizationGroupName} logoUrl={workspaceLogoUrl('organization', tenant.organizationGroupId, tenant.organizationGroupLogoPath)} />
          <WorkspaceForm action={renameCompanyAction}>
            <input type="hidden" name="organizationId" value={tenant.organizationGroupId} />
            <label>Organization name<Input name="name" defaultValue={tenant.organizationGroupName} required maxLength={120} /></label>
          </WorkspaceForm>
        </div>
      </DialogTrigger>
      <DialogTrigger label="Invite member" title="Invite a teammate" className="button">
        <WorkspaceForm action={saveMemberAction} label="Send invitation" resetOnSuccess>
          <p className="field-hint">Access starts when the recipient accepts the email invitation.</p>
          <input type="hidden" name="organizationId" value={tenant.organizationGroupId} />
          <InviteProfileField key={tenant.organizationGroupId} scope="organization" targetId={tenant.organizationGroupId} />
          <MemberAccessFields key={String(seatAvailable)} roles={roles} projects={activeProjects} initialRole={seatAvailable ? 'member' : 'viewer'} initialProjectIds={[tenant.organizationId]} seatAvailable={seatAvailable} requiredSeats={usage.editingMembers + 1} />
        </WorkspaceForm>
      </DialogTrigger>
    </>} />
    <section className="settings-section people-settings" aria-labelledby="organization-people">
      <div className="settings-section-head">
        <h2 id="organization-people">People <TeamRolesTooltip scope="organization" /></h2>
        <p className="card-note people-counts">
          <span>{usage.editingMembers}{entitlement.plan.maxMembers === null ? '' : ` / ${entitlement.plan.maxMembers}`} team seats</span>
          <span>{usage.viewers} free {usage.viewers === 1 ? 'viewer' : 'viewers'}</span>
        </p>
      </div>
      <PeopleTable rows={members.map(member => {
        const allProjects = member.role === 'owner' || member.role === 'admin';
        const isSelf = member.userId === tenant.userId;
        const access = allProjects ? 'All current and future projects' : projects
          .filter(project => member.projectRoles[project.id])
          .map(project => {
            const role = member.projectRoles[project.id];
            const notes = [...(role !== member.role ? [role] : []), ...(project.archivedAt ? ['archived'] : [])];
            return project.name + (notes.length ? ` (${notes.join(', ')})` : '');
          })
          .join(', ') || 'No assigned projects';
        return {
          id: member.userId, name: member.displayName, email: member.email, avatarUrl: member.avatarUrl, isSelf,
          role: <span className="status neutral">{sentenceCase(member.role)}</span>,
          access,
          action: isOwner || !allProjects ? <DialogTrigger label="Edit access" title={`Access for ${member.displayName}`} className="button secondary small">
            <div className="stack">
              <WorkspaceForm action={saveMemberAction} label="Save access">
                <input type="hidden" name="organizationId" value={tenant.organizationGroupId} />
                <input type="hidden" name="userId" value={member.userId} />
                <MemberAccessFields roles={roles} projects={activeProjects} initialRole={member.role} initialProjectIds={Object.keys(member.projectRoles)} projectRoles={member.projectRoles} editing
                  seatAvailable={seatAvailable || member.role !== 'viewer'} requiredSeats={usage.editingMembers + 1} />
              </WorkspaceForm>
              {!isSelf ? <WorkspaceForm action={removeMemberAction} label="Remove from organization" danger confirmation={{
                title: 'Remove ' + member.displayName + '?',
                description: 'They will lose access to every project in this organization. Their connected agents will also lose access, and API keys they created will stop working.',
                confirmLabel: 'Remove member',
              }}>
                <input type="hidden" name="organizationId" value={tenant.organizationGroupId} />
                <input type="hidden" name="userId" value={member.userId} />
              </WorkspaceForm> : null}
            </div>
          </DialogTrigger> : null,
        };
      })} />
    </section>
    <PendingMemberInvitations invitations={invitations} />
    {entitlement.plan.samlSso ? <SamlSetup domains={connections.map(row => row.domain)} organization={tenant.organizationGroupName}
      serviceUrl={new URL('/auth/v1/sso/saml', env().NEXT_PUBLIC_SUPABASE_URL).href} /> : null}
    <OrganizationMembership {...membership} canLeave={!isOwner || members.some(member => member.userId !== tenant.userId && member.role === 'owner')} />
  </main>;
}
