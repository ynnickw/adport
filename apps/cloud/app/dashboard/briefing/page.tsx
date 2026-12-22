import { dashboardPage } from '../load';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { type DashboardTenant, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { db } from '@/lib/db';
import { DashboardPageHeader, Empty } from '@/components/ui/ui';
import { readReport } from '@/lib/runtime/reads';
import { comparisonWindows, compareAccounts } from '@/lib/dashboard/comparison';
import { Comparison } from './comparison';

export const metadata = { title: 'Weekly briefing' };

export default dashboardPage('/dashboard/briefing', metadata.title, Briefing);

async function Briefing({ searchParams }: { searchParams: Promise<{ change?: string; agency?: string }> }) {
  const tenant = await requireDashboardTenant();
  const { change, agency } = await searchParams;
  if (agency !== undefined) return Portfolio({ tenant, page: Number(agency) });
  if (change !== undefined && (typeof change !== 'string' || !/^[1-9]\d{0,18}$/.test(change) || BigInt(change) > 9223372036854775807n)) notFound();
  const [event] = change ? await db()<Array<{ createdAt: Date; provider: string; accountId: string; summary: string }>>`
    select created_at, provider, account_id, summary from public.audit_events
    where organization_id = ${tenant.organizationId} and id = ${change}::text::bigint and event = 'applied'
  ` : [];
  if (change && !event) notFound();
  const windows = comparisonWindows(new Date(), event?.createdAt);
  const header = <DashboardPageHeader title={event ? 'Change impact' : 'Weekly briefing'}
    description={event ? event.summary : 'Last 7 days vs. previous week'}
    action={<Link className="button secondary small" href={event ? '/dashboard/audit' : '/dashboard/findings'}>{event ? 'History' : 'Findings'}</Link>} />;
  if (!windows.ready) return <main className="page">{header}<Empty title="Waiting for a full week" copy={`Available ${windows.available} UTC.`} /></main>;
  const principal = { organizationId: tenant.organizationId, userId: tenant.userId, role: tenant.role, scopes: ['tools:read'] };
  const scope = event && { provider: event.provider, account: event.accountId };
  const groups = await loadComparison(principal, windows, scope);
  if (!groups) return <main className="page">{header}<Empty title="Incomplete report" copy="Some campaign data is missing." href="/dashboard/reports" action="Open report" /></main>;
  return <main className="page">{header}{groups.length ? <Comparison groups={groups} windows={windows} impact={!!event} />
    : <Empty title="No campaign data" copy="Check your connected accounts." href="/dashboard/accounts" action="Check accounts" />}</main>;
}

async function loadComparison(principal: Parameters<typeof readReport>[0], windows: ReturnType<typeof comparisonWindows>, scope?: Parameters<typeof readReport>[2]) {
  const before = await readReport(principal, windows.before, scope);
  const after = await readReport(principal, windows.after, scope);
  if (!before.ok || !after.ok || before.warnings.length || after.warnings.length || before.data.truncated || after.data.truncated
    || before.data.summary?.complete === false || after.data.summary?.complete === false) {
    return null;
  }
  return compareAccounts(before.data.rows, after.data.rows);
}

async function Portfolio({ tenant, page }: { tenant: DashboardTenant; page: number }) {
  const projects = tenant.projects.filter(p => p.organizationId === tenant.organizationGroupId && !p.archivedAt);
  const size = 3;
  if (!['owner', 'admin'].includes(tenant.organizationRole) || !Number.isSafeInteger(page) || page < 1 || (page - 1) * size >= projects.length) notFound();
  const windows = comparisonWindows(new Date());
  const reports = await Promise.all(projects.slice((page - 1) * size, page * size).map(async project => {
    const principal = { organizationId: project.id, role: project.role, userId: tenant.userId, scopes: ['tools:read'] };
    const groups = await loadComparison(principal, windows);
    return <section key={project.id}><h2>{project.name}</h2>
      {groups?.length ? <Comparison groups={groups} windows={windows} impact={false} />
        : <p className="review-dates">{groups ? 'No data this week.' : 'Incomplete report.'}</p>}
    </section>;
  }));
  return <main className="page">
    <DashboardPageHeader title="Project comparison" description="Last 7 days vs. previous week"
      action={<Link href="/dashboard/projects" className="button secondary small">Projects</Link>} />
    {reports}
    <nav className="row-actions" aria-label="Project comparison pages">
      {page > 1 && <Link prefetch={false} href={`?agency=${page - 1}`}>Previous projects</Link>}
      {page * size < projects.length && <Link prefetch={false} href={`?agency=${page + 1}`}>Next projects →</Link>}
    </nav>
  </main>;
}
