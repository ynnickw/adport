import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { workspace } from '@/lib/brief/workspace';
import { briefDashboard } from '@/lib/brief/store';
import { withDashboardDeadline } from '../load';
import { OtherProject } from '../other-project';
import { BriefManager } from './brief-manager';

export const metadata = { title: 'Project brief' };

export default async function BriefPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { projectId: value } = await searchParams;
  const projectId = typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
  return withDashboardDeadline(renderBrief(projectId), '/dashboard/brief', { projectId }, metadata.title);
}

async function renderBrief(projectId?: string) {
  const tenant = await requireDashboardTenant();
  if (projectId && projectId !== tenant.organizationId) return <OtherProject tenant={tenant} projectId={projectId} path="/dashboard/brief" />;
  const { brief, accounts, members, ...access } = await briefDashboard(tenant);
  return <main className="page">
    <BriefManager key={tenant.organizationId} projectId={tenant.organizationId} userEmail={tenant.email} userId={tenant.userId} workspace={await workspace(tenant, brief, accounts)} brief={brief}
      accounts={accounts.map(({ provider, accountId, name, currency }) => ({ provider, accountId, name, currency }))} members={members.map(member => member.email)} {...access} />
  </main>;
}
