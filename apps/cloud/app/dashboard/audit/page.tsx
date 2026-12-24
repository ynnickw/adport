import { ReviewActivity } from '../review-activity';
import { dashboardPage } from '../load';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { AUDIT_FILTERS, decodeAuditCursor, listAuditEventPage } from '@/lib/runtime/audit-history';
import { AuditHistory } from './history-view';

export const metadata = { title: 'History' };

export default dashboardPage('/dashboard/audit', metadata.title, AuditPage);

async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [tenant, params] = await Promise.all([requireDashboardTenant(), searchParams]);
  const filter = AUDIT_FILTERS.find(item => item.id === params.show) ?? AUDIT_FILTERS[0];
  const direction = params.older !== undefined && params.newer === undefined ? 'older' : params.newer !== undefined && params.older === undefined ? 'newer' : undefined;
  const position = direction && decodeAuditCursor(params[direction], tenant.organizationId, filter.id);
  const boundary = direction && position ? { direction, position } as const : undefined;
  const result = await listAuditEventPage(tenant.organizationId, filter.id, boundary);
  return <><ReviewActivity projectId={tenant.organizationId} /><AuditHistory filter={filter} result={result} paged={Boolean(boundary)} currentUserId={tenant.userId} /></>;
}
