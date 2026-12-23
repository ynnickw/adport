import { notFound } from 'next/navigation';
import { z } from 'zod';
import { BrandLockup } from '@/components/connections/logos';
import { Empty, PageHeader } from '@/components/ui/ui';
import { ApprovalTicket } from '@/app/dashboard/approvals/approval-queue';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { ADMIN_APPROVAL_NOTE, mayApprove, RULES_TOOL } from '@/lib/brief/access';
import { applyPlanToPrincipal } from '@/lib/billing/plans';
import { getOrganizationPolicy, listPendingOperations } from '@/lib/repository';

export const metadata = { title: 'Review change', robots: { index: false } };
const approvalLink = z.object({ id: z.string().uuid(), projectId: z.string().uuid() });

export default async function ApprovalPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ projectId?: string }>;
}) {
  const [operation, query] = await Promise.all([params, searchParams]);
  const parsed = approvalLink.safeParse({ id: operation.id, projectId: query.projectId });
  if (!parsed.success) notFound();
  const { id, projectId } = parsed.data;

  const tenant = await requireDashboardTenant();
  const project = tenant.projects.find(candidate => candidate.id === projectId);
  if (!project) notFound();

  const policy = await getOrganizationPolicy(projectId);
  const [pending, principal] = await Promise.all([
    listPendingOperations(projectId, 1, { policy, pendingId: id }),
    project.role !== 'viewer'
      ? applyPlanToPrincipal({ organizationId: projectId, userId: tenant.userId, role: project.role, scopes: ['tools:write'] })
      : undefined,
  ]);
  const proposal = pending[0];
  const rules = proposal?.operation.tool === RULES_TOOL;
  const canApprove = principal?.scopes.includes('tools:write') === true && !!proposal && mayApprove(policy, proposal.operation.tool, project.role);
  return <main className="page approval-review-page">
    <BrandLockup />
    <PageHeader title={rules ? 'Review project rules' : 'Review ad change'} description={`${project.name} · ${project.organizationName}`} showDescription />
    {proposal?.dashboardApproval ? <>
      <ApprovalTicket operation={proposal} projectId={projectId} canApprove={canApprove} focused />
      {proposal.dashboardApproval === 'ready' && !canApprove ? <p className="inline-note">{rules || policy.dashboard_approvers === 'admins' ? ADMIN_APPROVAL_NOTE : 'A project member with write access can approve this change.'}</p> : null}
    </> : <section className="card">
      <Empty title="Preview unavailable" copy="The preview may have expired, been used, or no longer match the project policy. Check Adport before requesting a new preview."
        href={`/dashboard/approvals?${new URLSearchParams({ projectId })}`} action="View approvals" />
    </section>}
  </main>;
}
