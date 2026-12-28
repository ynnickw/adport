import { connectionErrorText } from '@/lib/connections/connection-error';
import { assistantAccess } from '@/lib/connections/assistant-access';
import { dashboardPage } from '../load';
import { PiArrowLeft } from 'react-icons/pi';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { getAccountSelection } from '@/lib/connections/account-selection';
import { ProviderAccountPicker } from '@/app/account-selection/provider-account-picker';
import { getDashboardEntitlement, getOrganizationUsage } from '@/lib/billing/usage';
import { DashboardPageHeader } from '@/components/ui/ui';
import { SuccessToast } from '@/components/ui/toast';
import { Disclosure } from '@/components/ui/controls';
import { PendingAccountSelections } from '@/components/connections/pending-account-selections';
import { SupportLauncher } from '@/components/support/support-widget';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { listConnections, listOrganizationAdAccounts } from '@/lib/repository';
import { providerLabel, usesAdAccountSlot } from '@/lib/connections/providers';
import { isCloudProvider } from '@/lib/types';
import { AddProviderDialog } from '../connections/add-provider-dialog';
import { connectionView, platformOptions } from '../connections/connection-view';
import { AccountAccessManager } from './account-access-manager';
import { isSyntheticReviewer } from '@/lib/assistants/synthetic-reviewer';
import { SyntheticReviewer } from '@/components/assistants/synthetic-reviewer';
import { CatalogAccessManager } from './catalog-access-manager';

export const metadata = { title: 'Accounts' };

export default dashboardPage('/dashboard/accounts', metadata.title, AccountsPage);

async function AccountsPage({ searchParams }: { searchParams: Promise<{ connected?: string; accounts_saved?: string; access_enabled?: string; error?: string; select_provider?: string; selection_id?: string; selection_unavailable?: string }> }) {
  const tenant = await requireDashboardTenant();
  if (isSyntheticReviewer(tenant.organizationId)) return <SyntheticReviewer tenant={tenant} />;
  const [connections, inventory, entitlement, params, usage] = await Promise.all([
    listConnections(tenant.organizationId, tenant.userId),
    listOrganizationAdAccounts(tenant.organizationId),
    getDashboardEntitlement(tenant.organizationId),
    searchParams,
    getOrganizationUsage(tenant.organizationId),
  ]);
  const requestedProvider = params.select_provider ?? params.accounts_saved ?? params.connected;
  const providerFilter = requestedProvider && isCloudProvider(requestedProvider) ? requestedProvider : undefined;
  if (providerFilter && !usesAdAccountSlot(providerFilter)) {
    redirect('/dashboard/analytics?' + new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string')));
  }
  const adAccounts = inventory.filter(account => usesAdAccountSlot(account.provider));
  const pendingConnections = connections.filter(connection => usesAdAccountSlot(connection.provider) && connection.accountSelectionId && connection.status === 'connected' && (!providerFilter || connection.provider === providerFilter));
  const canManage = ['owner', 'admin'].includes(tenant.role);
  const selectionId = z.string().uuid().safeParse(params.selection_id);
  const selection = canManage && selectionId.success ? await getAccountSelection({ ...tenant, scopes: [] }, selectionId.data) : undefined;
  if (selection && !usesAdAccountSlot(selection.provider)) redirect('/dashboard/analytics?selection_id=' + selection.id);
  if (selection) return <main className="page">
    <div className="selection-back-row"><Link className="selection-back" href="/dashboard/accounts"><PiArrowLeft aria-hidden="true" />Accounts</Link><SupportLauncher className="support-inline" /></div>
    <DashboardPageHeader title={`Add ${providerLabel(selection.provider)} accounts`} note={`Project: ${tenant.organizationName}`} />
    <ProviderAccountPicker key={selection.id} draft={selection.draft} initialPageIds={selection.initialPageIds} organizationId={tenant.organizationId} selectionId={selection.id} provider={selection.provider}
      accounts={selection.accounts} pages={selection.pages} backHref="/dashboard/accounts" nextPath={'/dashboard/accounts?select_provider=' + selection.provider}
      initialSelectedIds={inventory.filter(account => account.provider === selection.provider).map(account => account.accountId)} initialEnabledIds={inventory.filter(account => account.provider === selection.provider && account.enabled).map(account => account.accountId)} maxActiveAccounts={entitlement.plan.maxActiveAccounts} organizationActiveCount={usage.enabledAccounts} />
  </main>;
  const activated = params.access_enabled === '1' && params.accounts_saved === providerFilter && providerFilter &&
    adAccounts.some(account => account.provider === providerFilter && account.enabled);
  const assistants = activated ? await assistantAccess(tenant.organizationId, tenant.userId) : undefined;
  const hasAccounts = adAccounts.some(account => !providerFilter || account.provider === providerFilter);
  const addAccounts = canManage ? <AddProviderDialog projectId={tenant.organizationId} projectName={tenant.organizationName}
    providers={platformOptions(tenant.organizationId, 'advertising')} connections={connections.filter(connection => usesAdAccountSlot(connection.provider)).map(connectionView)} category="advertising" /> : undefined;
  return (
    <main className="page">
      <DashboardPageHeader title={providerFilter ? `${providerLabel(providerFilter)} accounts` : 'Ad accounts'} action={hasAccounts || pendingConnections.length ? addAccounts : undefined} />
      {providerFilter ? <Link className="button secondary small" href="/dashboard/accounts" style={{ marginBottom: '1rem' }}>View all providers’ accounts</Link> : null}
      <SuccessToast message={params.connected ? `${providerLabel(params.connected)} connected.` : undefined} />
      {params.selection_id || params.selection_unavailable ? <div className="error-callout" role="alert">This account selection is no longer available. It may have expired, been saved, or belong to another admin. {canManage ? <Link href="/dashboard/connections">Reconnect the platform to choose accounts again.</Link> : 'Ask a project owner or admin to restart the connection.'}</div> : null}
      {activated && providerFilter ? <section className="card selection-success">
        <div><h2>{providerLabel(providerFilter)} connected</h2><p>{adAccounts.filter(account => account.provider === providerFilter && account.enabled).map(account => account.name).slice(0, 3).join(' · ')}</p></div>
        <div className="selection-options">
          <Link className={assistants?.[providerFilter] ? 'button' : 'button secondary'} href="/dashboard">Analyze the last 7 days</Link>
          {!assistants?.[providerFilter] ? <Link className="button" href="/dashboard/agents">Connect your assistant</Link> : null}
          <a className="link-button" href="#account-access">Manage access</a>
        </div>
      </section> : <SuccessToast message={params.accounts_saved ? 'Selection saved.' : undefined} />}
      {params.error ? <div className="error-callout" role="alert">{connectionErrorText(params.error)}</div> : null}
      <PendingAccountSelections connections={pendingConnections} canManage={['owner', 'admin'].includes(tenant.role)} />
      {!hasAccounts && pendingConnections.length ? null : !hasAccounts ? <section className="card">
        <div className="empty"><h2>{providerFilter ? `No ${providerLabel(providerFilter)} accounts added` : 'No ad accounts yet'}</h2>
          <p>{canManage ? 'Choose a platform to add accounts to this project.' : 'Ask a project owner or admin to add accounts.'}</p>{addAccounts}</div>
      </section> : (
        <div id="account-access"><AccountAccessManager key={tenant.organizationId}
          organizationId={tenant.organizationId}
          accounts={adAccounts.map(account => ({ ...account, connectionStatus: connections.find(connection => connection.provider === account.provider)?.status ?? 'revoked', accountSelectionId: connections.find(connection => connection.provider === account.provider)?.accountSelectionId, accountSelectionUnavailable: connections.find(connection => connection.provider === account.provider)?.accountSelectionUnavailable }))}
          canManage={['owner', 'admin'].includes(tenant.role)}
          maxActiveAccounts={entitlement.plan.maxActiveAccounts}
          organizationActiveCount={usage.enabledAccounts}
          providerFilter={providerFilter}
        /></div>
      )}
      {(['tiktok', 'reddit'] as const).map(provider => canManage && providerFilter === provider ? <Disclosure key={tenant.organizationId + ':' + provider} label={`${providerLabel(provider)} catalog access`} className="account-catalog-disclosure"><CatalogAccessManager provider={provider} organizationId={tenant.organizationId} projectName={tenant.organizationName}
        accounts={inventory.filter(account => account.provider === provider).map(account => ({ accountId: account.accountId, name: account.name, ready: account.enabled && connections.some(connection => connection.provider === provider && connection.status === 'connected' && !connection.accountSelectionId) }))} /></Disclosure> : null)}
    </main>
  );
}
