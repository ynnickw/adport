import { SlackReports } from './slack';
import { dashboardPage } from '../load';
import { PiArrowRight } from 'react-icons/pi';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { DashboardPageHeader } from '@/components/ui/ui';
import { canAdminister, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { connectedCatalogProviders } from '@/lib/assistants/tool-catalog';
import { hostedToolCatalogCounts } from '@/lib/runtime/runtime';
import { env } from '@/lib/env';
import { ApiKeyManager } from '../agents/api-key-manager';
import { DeveloperReference } from './developer-reference';

export const metadata = { title: 'Developer' };

export default dashboardPage('/dashboard/developer', metadata.title, DeveloperPage);

async function DeveloperPage({ searchParams }: { searchParams?: Promise<Record<string, unknown>> } = {}) {
  const tenant = await requireDashboardTenant();
  if (!canAdminister(tenant)) return <main className="page">
    <DashboardPageHeader title="Developer" />
    <p>Only project owners and admins can manage API keys.</p>
    <Link href="/dashboard/agents">Back to AI assistants</Link>
  </main>;
  const providers = await connectedCatalogProviders([tenant.organizationId]);
  return <main className="page settings-page">
    <DashboardPageHeader title="Developer"
      action={<Link className="link-button settings-link" href="/dashboard/agents">AI assistants <PiArrowRight aria-hidden="true" /></Link>} />
    <ApiKeyManager key={tenant.organizationId} organizationId={tenant.organizationId} suggestedProviders={providers[tenant.organizationId] ?? []}
      catalogCounts={hostedToolCatalogCounts([tenant.organizationId])} />
    <SlackReports project={tenant.organizationId} status={(await searchParams)?.slack} />
    <DeveloperReference baseUrl={env().ADPORT_CLOUD_BASE_URL.replace(/\/$/, '')} />
  </main>;
}
