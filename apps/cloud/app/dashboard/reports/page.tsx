import { dashboardPage } from '../load';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { readReport } from '@/lib/runtime/reads';
import { parseCampaignRange } from './range';
import { CampaignReport } from './report-view';

export const metadata = { title: 'Reports' };

export default dashboardPage('/dashboard/reports', metadata.title, ReportsPage);

async function ReportsPage({ searchParams }: { searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const [tenant, params] = await Promise.all([requireDashboardTenant(), searchParams]);
  const { range, warning } = parseCampaignRange(params);
  const result = await readReport({ organizationId: tenant.organizationId, userId: tenant.userId, role: tenant.role, scopes: ['tools:read'] }, range);
  return <CampaignReport key={tenant.organizationId} range={range} rangeWarning={warning}
    result={result.ok ? { ...result, data: { rows: result.data.rows, truncated: result.data.truncated } } : result} />;
}
