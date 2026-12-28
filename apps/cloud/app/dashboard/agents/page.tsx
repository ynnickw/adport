import { DashboardPageHeader } from '@/components/ui/ui';
import { redirect } from 'next/navigation';
import { canAdminister, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { env } from '@/lib/env';
import { ConnectAssistantButton } from '@/components/assistants/assistant-connect';
import { getAssistantListings } from '@/lib/assistants/assistant-listings.server';
import { AssistantConnections } from './assistant-connections';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { listAssistantGrants } from '@/lib/assistants/assistant-tool-catalog';
import { withDashboardDeadline } from '../load';
import { selectProjectAction } from '../projects/actions';
import { Button } from '@/components/ui/controls';

export const metadata = { title: 'AI assistants' };

type AgentQuery = { projectId?: string; connection?: string; kind?: string; scope?: string };

export default async function AgentsPage({ searchParams }: { searchParams?: Promise<AgentQuery> } = {}) {
  const query = await searchParams ?? {};
  return withDashboardDeadline(renderAgents(query), '/dashboard/agents', query, metadata.title);
}

async function renderAgents(query: AgentQuery) {
  const tenant = await requireDashboardTenant();
  if (query.projectId && query.projectId !== tenant.organizationId) {
    const target = tenant.projects?.find(project => project.id === query.projectId);
    const destination = '/dashboard/agents?' + new URLSearchParams({ ...(query.connection ? { connection: query.connection } : {}), ...(query.kind ? { kind: query.kind } : {}), ...(query.scope ? { scope: query.scope } : {}) }) + '#connected-assistants';
    return <main className="page"><DashboardPageHeader title="Manage tool access" description={target ? `This assistant connection is in ${target.name}. Switch projects to review its tool access.` : 'This connection belongs to a project you cannot access. Ask its owner to review tool access.'} />
      {target ? <form action={selectProjectAction}><input type="hidden" name="projectId" value={target.id} /><input type="hidden" name="return_to" value={destination} /><Button type="submit" className="button">Open {target.name}</Button></form> : <Link className="button secondary" href="/dashboard/agents">View your assistants</Link>}
    </main>;
  }
  if (query.kind === 'key') redirect('/dashboard/developer?' + new URLSearchParams({ kind: 'key', ...(query.connection ? { connection: query.connection } : {}) }));
  const baseUrl = env().ADPORT_CLOUD_BASE_URL.replace(/\/$/, '');
  const canManage = canAdminister(tenant);
  const grants = await listAssistantGrants(tenant.organizationId, tenant.userId, !canManage);
  const initialGrants = grants.map(grant => ({ ...grant, createdAt: grant.createdAt.toISOString(), expiresAt: grant.expiresAt.toISOString(), lastUsedAt: grant.lastUsedAt?.toISOString() ?? null }));
  const connect = <ConnectAssistantButton key={tenant.organizationId} organizationId={tenant.organizationId} baseUrl={baseUrl} projectName={tenant.organizationName} listings={getAssistantListings()} canManageAccounts={canManage} />;
  // With nothing connected yet, the empty list carries the one action instead of repeating it in the header.
  const showEmptyAction = !initialGrants.some(grant => grant.status === 'active');
  return (
    <main className="page">
      <DashboardPageHeader title="AI assistants" action={showEmptyAction ? undefined : connect} />
      <AssistantConnections key={tenant.organizationId} organizationId={tenant.organizationId} currentUserId={tenant.userId}
        manages={['owner', 'admin'].includes(tenant.organizationRole) ? 'organization' : canManage ? 'project' : undefined} initialGrants={initialGrants} initialCheckedAt={Date.now()} emptyAction={showEmptyAction ? connect : undefined}
        requestedConnection={query.kind === 'oauth' && query.connection ? { clientId: query.connection, scope: query.scope } : undefined} />
    </main>
  );
}
