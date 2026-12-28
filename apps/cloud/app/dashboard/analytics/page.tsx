import { connectionErrorText } from '@/lib/connections/connection-error';
import { assistantAccess } from '@/lib/connections/assistant-access';
import { dashboardPage } from '../load';
import { PiArrowLeft } from 'react-icons/pi';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { isSyntheticReviewer } from '@/lib/assistants/synthetic-reviewer';
import { SyntheticReviewer } from '@/components/assistants/synthetic-reviewer';
import { DashboardPageHeader } from '@/components/ui/ui';
import { SuccessToast } from '@/components/ui/toast';
import { ProviderConnections } from '@/app/dashboard/connections/provider-connections';
import { AddProviderDialog } from '@/app/dashboard/connections/add-provider-dialog';
import { connectionView, platformOptions } from '@/app/dashboard/connections/connection-view';
import { PendingAccountSelections } from '@/components/connections/pending-account-selections';
import { AccountAccessManager } from '@/app/dashboard/accounts/account-access-manager';
import { ProviderAccountPicker } from '@/app/account-selection/provider-account-picker';
import { getAccountSelection } from '@/lib/connections/account-selection';
import { canAdminister, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { providerLabel, providerResourceName, usesAdAccountSlot } from '@/lib/connections/providers';
import { listConnections, listOrganizationAdAccounts } from '@/lib/repository';
import { isCloudProvider } from '@/lib/types';

export const metadata = { title: 'Analytics & tracking' };

export default dashboardPage('/dashboard/analytics', metadata.title, AnalyticsPage);

async function AnalyticsPage({ searchParams }: { searchParams: Promise<{
  connected?: string; accounts_saved?: string; access_enabled?: string; error?: string;
  select_provider?: string; selection_id?: string; selection_unavailable?: string;
}> }) {
  const tenant = await requireDashboardTenant();
  if (isSyntheticReviewer(tenant.organizationId)) return <SyntheticReviewer tenant={tenant} />;
  const [connections, inventory, params, assistants] = await Promise.all([
    listConnections(tenant.organizationId, tenant.userId), listOrganizationAdAccounts(tenant.organizationId), searchParams, assistantAccess(tenant.organizationId, tenant.userId),
  ]);
  const canManage = canAdminister(tenant);
  const analyticsConnections = connections.filter(connection => !usesAdAccountSlot(connection.provider));
  const accounts = inventory.filter(account => !usesAdAccountSlot(account.provider));
  const selectionId = z.string().uuid().safeParse(params.selection_id);
  const selection = canManage && selectionId.success ? await getAccountSelection({ ...tenant, scopes: [] }, selectionId.data) : undefined;
  if (selection && usesAdAccountSlot(selection.provider)) redirect('/dashboard/accounts?selection_id=' + selection.id);
  const selectionInventory = selection?.replacesInventory ? [] : accounts.filter(account => account.provider === selection?.provider);
  if (selection) return <main className="page">
    <Link className="selection-back" href="/dashboard/analytics"><PiArrowLeft aria-hidden="true" />Analytics & tracking</Link>
    <DashboardPageHeader title={`Add ${providerLabel(selection.provider)} ${providerResourceName(selection.provider)}`} note={`Project: ${tenant.organizationName}`} />
    <ProviderAccountPicker key={selection.id} draft={selection.draft} initialPageIds={selection.initialPageIds} organizationId={tenant.organizationId} selectionId={selection.id} provider={selection.provider}
      accounts={selection.accounts} initialSelectedIds={selectionInventory.map(account => account.accountId)}
      initialEnabledIds={selectionInventory.filter(account => account.enabled).map(account => account.accountId)}
      backHref="/dashboard/analytics" nextPath="/dashboard/analytics" />
  </main>;
  const providers = platformOptions(tenant.organizationId, 'analytics');
  const views = analyticsConnections.map(connection => ({ ...connectionView(connection), assistantCount: assistants?.[connection.provider] }));
  const pending = analyticsConnections.filter(connection => connection.accountSelectionId && connection.status === 'connected');
  const addSource = canManage ? <AddProviderDialog projectId={tenant.organizationId} projectName={tenant.organizationName}
    providers={providers} connections={views} category="analytics" /> : undefined;
  const requestedProvider = params.select_provider ?? params.accounts_saved;
  const providerFilter = requestedProvider && isCloudProvider(requestedProvider) && !usesAdAccountSlot(requestedProvider) ? requestedProvider : undefined;
  return <main className="page">
    <DashboardPageHeader title="Analytics & tracking" action={accounts.length || pending.length ? addSource : undefined} />
    <div className="stack">
    {params.error ? <div className="error-callout" role="alert">{connectionErrorText(params.error)}</div> : null}
    {providerFilter && params.accounts_saved === providerFilter && params.access_enabled === '1' && accounts.some(account => account.provider === providerFilter && account.enabled)
      ? <section className="card selection-success">
        <div><h2>{providerLabel(providerFilter)} connected</h2><p>Sources use no ad-account slots.</p></div>
        <div className="selection-options"><Link className="button" href="/dashboard/agents">{assistants?.[providerFilter] ? 'Open assistant setup' : 'Connect your assistant'}</Link>
          <a className="link-button" href="#account-access">Manage access</a></div>
      </section> : <SuccessToast message={params.accounts_saved ? 'Sources saved.' : undefined} />}
    {params.selection_id || params.selection_unavailable ? <div className="error-callout" role="alert">This selection is no longer available. {canManage ? 'Choose the platform again to restart.' : 'Ask an owner or admin to restart it.'}</div> : null}
    <section className="dashboard-section">
      <h2>Analytics platforms</h2>
      <ProviderConnections organizationId={tenant.organizationId} projectName={tenant.organizationName} canManage={canManage}
        returnTo="/dashboard/analytics" oauthProviders={providers} connections={views} />
    </section>
    <PendingAccountSelections connections={pending} canManage={canManage} noun="sources" />
    {accounts.length > 0 || !pending.length || providerFilter ? <div id="account-access" className="stack">
      {providerFilter ? <div><Link className="button secondary small" href="/dashboard/analytics#account-access">View all sources</Link></div> : null}
      {accounts.length ? <AccountAccessManager key={tenant.organizationId} category="analytics"
        organizationId={tenant.organizationId} canManage={canManage} maxActiveAccounts={null} providerFilter={providerFilter}
        accounts={accounts.map(account => ({ ...account, connectionStatus: analyticsConnections.find(connection => connection.provider === account.provider)?.status ?? 'revoked',
          accountSelectionId: analyticsConnections.find(connection => connection.provider === account.provider)?.accountSelectionId,
          accountSelectionUnavailable: analyticsConnections.find(connection => connection.provider === account.provider)?.accountSelectionUnavailable }))} />
        : !pending.length ? <section className="card"><div className="empty"><h2>No sources yet</h2><p>{canManage ? 'Connect an analytics or tracking platform to choose sources.' : 'Ask a project owner or admin to add a source.'}</p>{addSource}</div></section> : null}
    </div> : null}
    </div>
  </main>;
}
