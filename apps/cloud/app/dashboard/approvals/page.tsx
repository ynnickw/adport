import { ReviewActivity } from '../review-activity';
import { dashboardPage } from '../load';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { getOrganizationPolicy, listPendingOperations } from '@/lib/repository';
import { applyPlanToPrincipal } from '@/lib/billing/plans';
import { Button } from '@/components/ui/controls';
import { DashboardPageHeader } from '@/components/ui/ui';
import { selectProjectAction } from '../projects/actions';
import { ApprovalQueue } from './approval-queue';

export const metadata = { title: 'Approvals' };

export default dashboardPage('/dashboard/approvals', metadata.title, ApprovalsPage);

async function ApprovalsPage({ searchParams }: { searchParams: Promise<{ projectId?: string; review?: string }> }) {
  const [tenant, query] = await Promise.all([requireDashboardTenant(), searchParams]);
  const projectId = tenant.organizationId;
  if (query.projectId && query.projectId !== projectId) {
    const target = tenant.projects.find(project => project.id === query.projectId);
    return <main className="page">
      <DashboardPageHeader title="Approvals" showDescription description={target
        ? `Switch to ${target.name} to review this change.` : 'You do not have access to the project for this preview.'} />
      {target ? <form action={selectProjectAction}>
        <input type="hidden" name="projectId" value={target.id} />
        <input type="hidden" name="return_to" value="/dashboard/approvals" />
        <Button type="submit" className="button">Open {target.name}</Button>
      </form> : null}
    </main>;
  }
  const policy = await getOrganizationPolicy(projectId);
  const pending = await listPendingOperations(projectId, 50, { policy });
  const principal = pending.some(operation => operation.dashboardApproval) ? await applyPlanToPrincipal({ ...tenant, scopes: ['tools:write'] }) : undefined;
  const queue = pending.map(({ id, provider, preview, expiresAt }) => ({ id, provider, summary: preview?.summary ?? 'Review change', expiresAt }))
    .sort((a,b) => a.expiresAt.getTime() - b.expiresAt.getTime());
  const selected = typeof query.review === 'string' ? query.review : queue[0]?.id;
  return <><ReviewActivity projectId={projectId} pending={queue} selected={selected} />
    <ApprovalQueue selected={selected} pending={pending} projectId={projectId} policy={policy} role={tenant.role} canApprove={principal?.scopes.includes('tools:write') === true} /></>;
}
