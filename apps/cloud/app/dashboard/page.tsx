import { dashboardPage } from './load';
import { usesAdAccountSlot, providerConnectionsPath } from '@/lib/connections/providers';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { AssistantPrompt } from '@/components/assistants/assistant-prompt';
import { Empty, formatRelative, formatDate, DashboardPageHeader, Provider, StatusPill } from '@/components/ui/ui';
import { type DashboardTenant, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { Suspense } from 'react';
import { listConnections } from '@/lib/repository';
import { pendingCount, firstOpenFinding, overviewAccounts } from './overview-data';
import { withinReadDeadline } from '@/lib/read-deadline';
import { PendingAccountSelections } from '@/components/connections/pending-account-selections';
import { LiveData } from './live-data';
import { isSyntheticReviewer } from '@/lib/assistants/synthetic-reviewer';
import { SyntheticReviewer } from '@/components/assistants/synthetic-reviewer';
import { SetupChecklist } from '@/components/dashboard/setup-checklist';
import { getAssistantConnectionStatus } from '@/lib/assistants/assistant-connection';
import { overviewRangeFromParams, type OverviewRange } from '@/lib/dashboard/overview-range';

export const metadata = { title: 'Overview' };

export default dashboardPage('/dashboard', metadata.title, OverviewPage);

async function OverviewPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const tenant = await requireDashboardTenant();
  const query = await searchParams ?? {};
  let initialRange: OverviewRange = 'last_7_days';
  try { initialRange = overviewRangeFromParams(new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))); } catch { /* Invalid shared links use the default reporting period. */ }
  if (isSyntheticReviewer(tenant.organizationId)) return <SyntheticReviewer tenant={tenant} />;
  const [connections, pending, accounts] = await Promise.all([
    listConnections(tenant.organizationId, tenant.userId),
    pendingCount(tenant.organizationId),
    overviewAccounts(tenant.organizationId),
  ]);
  const broken = connections.filter((connection) => connection.status === 'error');
  const hasAccounts = accounts.providers.some(usesAdAccountSlot);
  const selectionPending = connections.some(connection => connection.status === 'connected' && usesAdAccountSlot(connection.provider) && connection.accountSelectionId);
  const canManage = ['owner', 'admin'].includes(tenant.role);
  return (
    <main className="page overview-page">
      <DashboardPageHeader title="Overview" action={hasAccounts ? <Link href="/dashboard/briefing" className="button secondary small">Weekly briefing →</Link> : undefined} />
      {connections.length === 0 ? (
        <div className="card">
          <Empty
            title="Connect your first platform"
            copy={canManage ? 'Bring your ad accounts into this project to see campaign performance and use them with your AI assistant.' : 'A project owner or admin needs to connect the first ad platform.'}
            href={canManage ? '/dashboard/connections' : undefined}
            action={canManage ? 'Connect a platform' : undefined}
          />
        </div>
      ) : (
        <>
          {pending || broken.length ? (
            <section className="attention" aria-label="Needs your attention">
              {pending ? (
                <div className="attention-item">
                  <span className="attention-dot" aria-hidden="true" />
                  <p><strong>{`${pending} ${pending === 1 ? 'change' : 'changes'}`} waiting for approval.</strong></p>
                  <Link className="button small" href="/dashboard/approvals">Review approvals</Link>
                </div>
              ) : null}
              {broken.map((connection) => (
                <div className="attention-item critical" key={connection.provider}>
                  <span className="attention-dot" aria-hidden="true" />
                  <p><strong><Provider name={connection.provider} /> needs reconnecting.</strong> {connection.lastError ?? 'Verification failed.'}</p>
                  <Link className="button small secondary" href={providerConnectionsPath(connection.provider)}>Open connections</Link>
                </div>
              ))}
            </section>
          ) : null}
          <PendingAccountSelections connections={connections} canManage={canManage} />
          {!hasAccounts && !selectionPending ? <section className="setup-next-step">
            <div><strong>{accounts.hasInventory ? 'Enable account access to get started' : 'Choose your ad accounts'}</strong><p>{canManage ? accounts.hasInventory ? 'Your platforms are connected. Choose which accounts Adport can use.' : 'The connection is ready. Add the accounts you want to use in this project.' : 'Ask a project owner or admin to make accounts available.'}</p></div>
            <Link className="button secondary small" href={accounts.hasInventory ? '/dashboard/accounts' : '/dashboard/connections'}>{accounts.hasInventory ? 'Open accounts' : 'Choose accounts'}</Link>
          </section> : null}
          {hasAccounts ? <Suspense fallback={null}><AssistantSummary tenant={tenant} providers={accounts.providers} canManage={canManage} /></Suspense> : null}
          <Suspense fallback={null}><FindingSummary projectId={tenant.organizationId} /></Suspense>
          {hasAccounts ? <LiveData key={tenant.organizationId} organizationId={tenant.organizationId} connected initialRange={initialRange} /> : null}
          {(['advertising', 'analytics'] as const).map(category => {
            const categoryConnections = connections.filter(connection => usesAdAccountSlot(connection.provider) === (category === 'advertising'));
            return categoryConnections.length ? <section className="card overview-platforms" key={category}>
              <div className="card-head"><h2>{category === 'advertising' ? 'Ad platforms' : 'Analytics & tracking'}</h2><Link className="card-note" href={category === 'advertising' ? '/dashboard/connections' : '/dashboard/analytics'}>Manage</Link></div>
              <div className="card-body stack">{categoryConnections.map(connection => <div key={connection.provider} className="connection-top"><Provider name={connection.provider} /><StatusPill status={connection.status} /></div>)}</div>
            </section> : null;
          })}
        </>
      )}
    </main>
  );
}

async function AssistantSummary({ tenant, providers, canManage }: { tenant: DashboardTenant; providers: string[]; canManage: boolean }) {
  const assistantStatus = await withinReadDeadline(getAssistantConnectionStatus({ ...tenant, scopes: [] }, undefined, providers), 5_000)
    .catch(() => undefined);
  return <>
    {canManage && tenant.onboardingStep !== 'complete' && assistantStatus && !assistantStatus.authorized ? <SetupChecklist key={`${tenant.userId}:${tenant.organizationId}`} userId={tenant.userId} projectId={tenant.organizationId} projectName={tenant.organizationName} connected accountsEnabled assistantAuthorized={assistantStatus.authorized} assistantVerified={assistantStatus.verified} /> : null}
    {assistantStatus?.authorized ? <section className="card assistant-overview">
      <div className="card-head"><h2>{assistantStatus.clientName || 'Assistant'}</h2>
        <Link href="/dashboard/agents">{assistantStatus.lastReadAt
          ? <time title={formatDate(assistantStatus.lastReadAt)} dateTime={assistantStatus.lastReadAt}>Last read on this connection {formatRelative(assistantStatus.lastReadAt)}</time>
          : assistantStatus.verified ? 'Read verified' : 'Connected · Awaiting first read'}</Link>
      </div>
      <div className="card-body"><AssistantPrompt projectName={tenant.organizationName} providers={assistantStatus.providers} verified={assistantStatus.verified} /></div>
    </section> : (!canManage || tenant.onboardingStep === 'complete' || !assistantStatus) ? <section className="setup-next-step">
      <strong>{assistantStatus ? 'Ask your assistant about campaign performance' : 'Assistant status unavailable'}</strong>
      <Link className="button secondary small" href="/dashboard/agents">{assistantStatus ? 'Connect assistant' : 'Check connection'}</Link>
    </section> : null}
  </>;
}

async function FindingSummary({ projectId }: { projectId: string }) {
  const result = await withinReadDeadline(firstOpenFinding(projectId), 5_000).catch(() => undefined);
  if (!result) return null;
  const { finding: topFinding, total } = result;
  return <section className="setup-next-step">
    <div><strong><Provider name={topFinding.provider} /> · {topFinding.title}</strong><p>{topFinding.recommendation}</p></div>
    <Link className="button secondary small" href="/dashboard/findings">Review findings ({total})</Link>
  </section>;
}
