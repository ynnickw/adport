import { PiCaretRight } from 'react-icons/pi';
import { dashboardPage } from './load';
import { usesAdAccountSlot, providerConnectionsPath } from '@/lib/connections/providers';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { AskAssistant } from '@/components/assistants/ask-assistant';
import { Empty, formatRelative, DashboardPageHeader, Provider, StatusPill } from '@/components/ui/ui';
import { type DashboardTenant, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { Suspense, type ReactNode } from 'react';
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
  if (isSyntheticReviewer(tenant.organizationId)) return <SyntheticReviewer />;
  const [connections, pending, accounts] = await Promise.all([
    listConnections(tenant.organizationId, tenant.userId),
    pendingCount(tenant.organizationId),
    overviewAccounts(tenant.organizationId),
  ]);
  const broken = connections.filter((connection) => connection.status === 'error' || (connection.status === 'connected' && connection.readRejected));
  const hasAccounts = accounts.providers.some(usesAdAccountSlot);
  const selectionPending = connections.some(connection => connection.status === 'connected' && usesAdAccountSlot(connection.provider) && connection.accountSelectionId);
  const canManage = ['owner', 'admin'].includes(tenant.role);
  if (connections.length === 0) return (
    <main className="page overview-page">
      <DashboardPageHeader title="Overview" />
      <div className="card">
        <Empty
          title="Connect your first platform"
          copy={canManage ? 'Bring your ad accounts into this project to see campaign performance and use them with your AI assistant.' : 'A project owner or admin needs to connect the first ad platform.'}
          href={canManage ? '/dashboard/connections' : undefined}
          action={canManage ? 'Connect a platform' : undefined}
        />
      </div>
    </main>
  );
  const memberCopy = 'Ask a project owner or admin to make accounts available.';
  const setup = !connections.some(connection => usesAdAccountSlot(connection.provider))
    ? { title: 'Connect an ad platform', copy: 'Add your ad accounts to see campaign performance here.', memberCopy: 'Ask a project owner or admin to connect an ad platform.', href: '/dashboard/connections', action: 'Connect a platform' }
    : accounts.hasInventory
      ? { title: 'Enable account access to get started', copy: 'Your platforms are connected. Choose which accounts Adport can use.', memberCopy, href: '/dashboard/accounts', action: 'Open accounts' }
      : { title: 'Choose your ad accounts', copy: 'The connection is ready. Add the accounts you want to use in this project.', memberCopy, href: '/dashboard/connections', action: 'Choose accounts' };
  const nextSteps = <>
    {pending || broken.length ? (
      <section className="attention" aria-label="Needs your attention">
        {pending ? (
          <div className="attention-item row-link">
            <span className="attention-dot" aria-hidden="true" />
            <p><strong>{`${pending} ${pending === 1 ? 'change' : 'changes'}`} waiting for approval.</strong></p>
            <RowAction className="button small" href="/dashboard/approvals">Review approvals</RowAction>
          </div>
        ) : null}
        {broken.map((connection) => (
          <div className="attention-item critical row-link" key={connection.provider}>
            <span className="attention-dot" aria-hidden="true" />
            <p><strong><Provider name={connection.provider} /> {connection.status === 'error' ? 'needs reconnecting.' : 'needs attention.'}</strong> {connection.status === 'error' ? connection.lastError ?? 'Verification failed.' : 'The platform rejected a recent read. Check access before reconnecting.'}</p>
            <RowAction className="button small secondary" href={providerConnectionsPath(connection.provider)}>Open connections</RowAction>
          </div>
        ))}
      </section>
    ) : null}
    <PendingAccountSelections connections={connections} canManage={canManage} />
    {!hasAccounts && !selectionPending ? <section className="setup-next-step row-link">
      <div><strong>{setup.title}</strong><p>{canManage ? setup.copy : setup.memberCopy}</p></div>
      <RowAction className="button secondary small" href={setup.href}>{setup.action}</RowAction>
    </section> : null}
    {hasAccounts ? <Suspense fallback={null}><AssistantSummary tenant={tenant} providers={accounts.providers} canManage={canManage} /></Suspense> : null}
    <Suspense fallback={null}><FindingSummary projectId={tenant.organizationId} /></Suspense>
  </>;
  return (
    <main className="page overview-page">
      {hasAccounts ? <LiveData key={tenant.organizationId} organizationId={tenant.organizationId} initialRange={initialRange}>{nextSteps}</LiveData>
        : <><DashboardPageHeader title="Overview" />{nextSteps}</>}
      {(['advertising', 'analytics'] as const).map(category => {
        const categoryConnections = connections.filter(connection => usesAdAccountSlot(connection.provider) === (category === 'advertising'));
        return categoryConnections.length ? <section className="card overview-platforms" key={category}>
          <div className="card-head"><h2>{category === 'advertising' ? 'Ad platforms' : 'Analytics & tracking'}</h2><Link className="card-note" href={category === 'advertising' ? '/dashboard/connections' : '/dashboard/analytics'}>Manage</Link></div>
          <div className="card-body stack">{categoryConnections.map(connection => <div key={connection.provider} className="connection-top"><Provider name={connection.provider} /><StatusPill status={connection.status} /></div>)}</div>
        </section> : null;
      })}
    </main>
  );
}

/** The button of a notice. On phones the whole notice is the button, and an arrow takes the place of the label. */
function RowAction({ children, ...props }: { href: string; className: string; children: ReactNode }) {
  return <Link {...props}><span>{children}</span><PiCaretRight aria-hidden="true" /></Link>;
}

async function AssistantSummary({ tenant, providers, canManage }: { tenant: DashboardTenant; providers: string[]; canManage: boolean }) {
  const assistantStatus = await withinReadDeadline(getAssistantConnectionStatus({ ...tenant, scopes: [] }, undefined, providers), 5_000)
    .catch(() => undefined);
  return <>
    {canManage && tenant.onboardingStep !== 'complete' && assistantStatus && !assistantStatus.authorized ? <SetupChecklist key={`${tenant.userId}:${tenant.organizationId}`} userId={tenant.userId} projectId={tenant.organizationId} projectName={tenant.organizationName} /> : null}
    {assistantStatus?.authorized ? <AskAssistant projectId={tenant.organizationId} userId={tenant.userId} projectName={tenant.organizationName} clientName={assistantStatus.clientName}
      providers={assistantStatus.providers} verified={assistantStatus.verified} lastRead={assistantStatus.lastReadAt && formatRelative(assistantStatus.lastReadAt)} />
    : (!canManage || tenant.onboardingStep === 'complete' || !assistantStatus) ? <section className="setup-next-step row-link">
      <strong>{assistantStatus ? 'Ask your assistant about campaign performance' : 'Assistant status unavailable'}</strong>
      <RowAction className="button secondary small" href="/dashboard/agents">{assistantStatus ? 'Connect assistant' : 'Check connection'}</RowAction>
    </section> : null}
  </>;
}

async function FindingSummary({ projectId }: { projectId: string }) {
  const result = await withinReadDeadline(firstOpenFinding(projectId), 5_000).catch(() => undefined);
  if (!result) return null;
  const { finding: topFinding, total } = result;
  return <section className="setup-next-step row-link">
    <div><strong><Provider name={topFinding.provider} /> · {topFinding.title}</strong><p>{topFinding.recommendation}</p></div>
    <RowAction className="button secondary small" href="/dashboard/findings">Review findings ({total})</RowAction>
  </section>;
}
