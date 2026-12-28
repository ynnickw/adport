import { ReviewActivity } from '../review-activity';
import { dashboardPage } from '../load';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { getOrganizationPolicy, listPendingOperations } from '@/lib/repository';
import { applyPlanToPrincipal } from '@/lib/billing/plans';
import { OtherProject } from '../other-project';
import { ApprovalQueue } from './approval-queue';

export const metadata = { title: 'Approvals' };

export default dashboardPage('/dashboard/approvals', metadata.title, ApprovalsPage);

async function ApprovalsPage({ searchParams }: { searchParams: Promise<{ projectId?: string; review?: string }> }) {
  const [tenant, query] = await Promise.all([requireDashboardTenant(), searchParams]);
  const projectId = tenant.organizationId;
  if (query.projectId && query.projectId !== projectId) return <OtherProject tenant={tenant} projectId={query.projectId} path="/dashboard/approvals" query={query.review ? { review: query.review } : {}} />;
  const policy = await getOrganizationPolicy(projectId);
  const pending = await listPendingOperations(projectId, 50, { policy });
  const principal = pending.some(operation => operation.dashboardApproval) ? await applyPlanToPrincipal({ ...tenant, scopes: ['tools:write'] }) : undefined;
  const queue = pending.map(({ id, provider, preview, expiresAt }) => ({ id, provider, summary: preview?.summary ?? 'Review change', expiresAt }))
    .sort((a,b) => a.expiresAt.getTime() - b.expiresAt.getTime());
  const selected = typeof query.review === 'string' ? query.review : queue[0]?.id;
  return <><ReviewActivity projectId={projectId} pending={queue} selected={selected} />
    <ApprovalQueue selected={selected} pending={pending} projectId={projectId} policy={policy} role={tenant.role} canApprove={principal?.scopes.includes('tools:write') === true} /></>;
}
