import { dashboardPage } from '../load';
import { DashboardPageHeader } from '@/components/ui/ui';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { listOrganizationProjects } from '@/lib/organizations/workspaces';
import { NewProjectButton } from '@/components/organizations/new-project-dialog';
import { ProjectManager } from '@/components/organizations/project-manager';
import { SuccessToast } from '@/components/ui/toast';
import { DangerZone } from '../team/danger-zone';

export const metadata = { title: 'Projects' };

export default dashboardPage('/dashboard/projects', metadata.title, ProjectsPage);

async function ProjectsPage({ searchParams }: { searchParams: Promise<{ transferred?: string }> }) {
  const [tenant, params] = await Promise.all([requireDashboardTenant(), searchParams]);
  const isOwner = tenant.organizationRole === 'owner';
  const canManage = ['owner', 'admin'].includes(tenant.organizationRole);
  const projects = canManage ? await listOrganizationProjects(tenant.userId, tenant.organizationGroupId)
    : tenant.projects.filter(project => project.organizationId === tenant.organizationGroupId);
  const defaultProjectId = tenant.projects.find(project => project.id === tenant.organizationId)!.defaultProjectId;
  const destinations = isOwner ? [...new Map(tenant.projects
    .filter(project => project.organizationRole === 'owner' && project.organizationId !== tenant.organizationGroupId)
    .map(project => [project.organizationId, { id: project.organizationId, name: project.organizationName }])).values()]
    .sort((left, right) => left.name.localeCompare(right.name)) : undefined;
  const transferred = projects.find(project => project.id === params.transferred);
  return <main className="page settings-page">
    <SuccessToast message={transferred ? `${transferred.name} moved to ${tenant.organizationGroupName}.` : undefined} />
    <DashboardPageHeader title="Projects"
      action={canManage ? <NewProjectButton organizationId={tenant.organizationGroupId} organizationName={tenant.organizationGroupName} /> : undefined} />
    <ProjectManager key={tenant.organizationGroupId} projects={projects} accessibleIds={tenant.projects.filter(p => p.organizationId === tenant.organizationGroupId && !p.archivedAt).map(p => p.id)} currentProjectId={tenant.organizationId} defaultProjectId={defaultProjectId} organizationName={tenant.organizationGroupName} canManage={canManage}
      initialStatus={transferred?.archivedAt ? 'archived' : 'active'}
      defaultProjectOrganizationId={isOwner ? tenant.organizationGroupId : undefined}
      transfer={destinations ? { sourceId: tenant.organizationGroupId, destinations } : undefined}
      dangerZone={tenant.role === 'owner' ? <DangerZone organizationId={tenant.organizationId} isDefaultProject={tenant.organizationId === defaultProjectId} /> : undefined} />
  </main>;
}
