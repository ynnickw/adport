import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { Button } from '@/components/ui/controls';
import { DashboardPageHeader } from '@/components/ui/ui';
import type { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { selectProjectAction } from './projects/actions';

/** An email link opens the project it was sent for. Switching stays an explicit step. */
export function OtherProject({ tenant, projectId, path, query = {} }: { tenant: Pick<Awaited<ReturnType<typeof requireDashboardTenant>>, 'projects'>; projectId: string; path: string; query?: Record<string, string> }) {
  const target = tenant.projects.find(project => project.id === projectId && !project.archivedAt);
  const search = new URLSearchParams(query).toString();
  return <main className="page"><DashboardPageHeader title="Open the right project" description={target ? `This link is for ${target.name}.` : 'You no longer have access to the project in this link. Its emails stop automatically.'} />
    {target ? <form action={selectProjectAction}><input type="hidden" name="projectId" value={target.id} /><input type="hidden" name="return_to" value={search ? `${path}?${search}` : path} /><Button type="submit" className="button">Open {target.name}</Button></form>
      : <Link className="button secondary" href={path}>View your current project</Link>}
  </main>;
}
