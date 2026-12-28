import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { WorkspaceLogo } from '@/components/organizations/workspace-logo';
import { PendingButton } from '@/components/ui/pending-button';
import { DashboardPageHeader } from '@/components/ui/ui';
import type { DashboardTenant } from '@/lib/auth/dashboard-tenant';
import { workspaceLogoUrl } from '@/lib/organizations/workspace-logos';
import { selectProjectAction } from './projects/actions';
import styles from './other-project.module.css';

type Props = {
  tenant: Pick<DashboardTenant, 'projects' | 'organizationName'>;
  projectId: string;
  path: '/dashboard/brief' | '/dashboard/alerts' | '/dashboard/approvals';
  query?: { alert?: string; report?: string; review?: string };
};

/** A link opens the project it was sent for. Switching stays an explicit step. */
export function OtherProject({ tenant, projectId, path, query = {} }: Props) {
  const target = tenant.projects.find(project => project.id === projectId && !project.archivedAt);
  const search = new URLSearchParams(query).toString();
  const destination = path === '/dashboard/brief' ? 'this project brief'
    : path === '/dashboard/approvals' ? query.review ? 'this change' : 'its approvals'
    : query.alert ? 'this alert' : query.report ? 'this report' : 'alerts and reports';

  return <main className="page">
    <div className={`card ${styles.prompt}`}>
      {target ? <>
        <WorkspaceLogo name={target.name} logoUrl={workspaceLogoUrl('project', target.id, target.logoPath)}
          className="workspace-project-icon workspace-logo-preview" />
        <DashboardPageHeader title={target.name} description={target.organizationName} />
        <p>Switch projects to view {destination}.</p>
        <form action={selectProjectAction}>
          <input type="hidden" name="projectId" value={target.id} />
          <input type="hidden" name="return_to" value={search ? `${path}?${search}` : path} />
          <PendingButton className="button full" pendingLabel="Switching…">Switch project</PendingButton>
        </form>
      </> : <DashboardPageHeader title="Project unavailable" description="You do not have access to the project in this link. If it came from an email, those emails stop automatically." />}
      <Link className={`button full secondary ${styles.stay}`} href={path}>Stay in {tenant.organizationName}</Link>
    </div>
  </main>;
}
