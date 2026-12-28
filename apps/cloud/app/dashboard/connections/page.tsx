import { connectionErrorText } from '@/lib/connections/connection-error';
import { assistantAccess } from '@/lib/connections/assistant-access';
import { dashboardPage } from '../load';
import { DashboardPageHeader } from '@/components/ui/ui';
import { SuccessToast } from '@/components/ui/toast';
import { canAdminister, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { providerLabel, usesAdAccountSlot } from '@/lib/connections/providers';
import { listConnections } from '@/lib/repository';
import { ProviderConnections } from './provider-connections';
import { connectionView, platformOptions } from './connection-view';
import { isSyntheticReviewer } from '@/lib/assistants/synthetic-reviewer';
import { SyntheticReviewer } from '@/components/assistants/synthetic-reviewer';

export const metadata = { title: 'Platforms' };

export default dashboardPage('/dashboard/connections', metadata.title, ConnectionsPage);

async function ConnectionsPage({ searchParams }: { searchParams: Promise<{ connected?: string; error?: string }> }) {
  const tenant = await requireDashboardTenant();
  if (isSyntheticReviewer(tenant.organizationId)) return <SyntheticReviewer tenant={tenant} />;
  const [connections, params, assistants] = await Promise.all([listConnections(tenant.organizationId, tenant.userId), searchParams, assistantAccess(tenant.organizationId, tenant.userId)]);
  return (
    <main className="page">
      <DashboardPageHeader title="Ad platforms" />
      <SuccessToast message={params.connected ? `${providerLabel(params.connected)} connected.` : undefined} />
      {params.error ? <div className="error-callout" role="alert">{connectionErrorText(params.error)}</div> : null}
      <ProviderConnections
        organizationId={tenant.organizationId}
        projectName={tenant.organizationName}
        canManage={canAdminister(tenant)}
        connections={connections.filter(connection => usesAdAccountSlot(connection.provider)).map(connection => ({ ...connectionView(connection), assistantCount: assistants?.[connection.provider] }))}
        oauthProviders={platformOptions(tenant.organizationId, 'advertising')}
      />
    </main>
  );
}
