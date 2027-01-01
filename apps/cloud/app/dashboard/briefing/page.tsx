import { dashboardPage } from '../load';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { type DashboardTenant, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { db } from '@/lib/db';
import { DashboardPageHeader, Empty, formatMoney, formatNumber } from '@/components/ui/ui';
import { readReport } from '@/lib/runtime/reads';
import { readableRecord } from '@/lib/dashboard/readable-summary';
import { comparisonWindows, compareChange, compareCurrencies, percentChange } from '@/lib/dashboard/comparison';
import { DataTable, DataCell } from '@/components/ui/data-table';
import { Comparison, metrics } from './comparison';

export const metadata = { title: 'Compare results' };

export default dashboardPage('/dashboard/briefing', metadata.title, Briefing);

async function Briefing({ searchParams }: { searchParams: Promise<{ change?: string; agency?: string }> }) {
  const { change, agency } = await searchParams;
  if (agency === undefined && change === undefined) redirect('/dashboard');
  const tenant = await requireDashboardTenant();
  if (agency !== undefined) return Portfolio({ tenant, page: Number(agency) });
  if (typeof change !== 'string' || !/^[1-9]\d{0,18}$/.test(change) || BigInt(change) > 9223372036854775807n) notFound();
  const [event] = await db()<Array<{ createdAt: Date; provider: string; accountId: string; campaignId: string | null; summary: string }>>`
    select created_at, provider, account_id, summary,
      case when details #> '{budgetDeltas,1}' is null
        then details #>> '{budgetDeltas,0,campaignId}' end as campaign_id
    from public.audit_events
    where organization_id = ${tenant.organizationId} and id = ${change}::text::bigint and event = 'applied'
  `;
  if (!event) notFound();
  const windows = comparisonWindows(new Date(), event.createdAt);
  const header = <DashboardPageHeader title="Compare results"
    description={readableRecord(event.summary)}
    action={<Link className="button secondary small" href="/dashboard/audit">History</Link>} />;
  if (!windows.ready) return <main className="page">{header}<Empty title="Waiting for a full week" copy={`Available ${windows.available} UTC.`} /></main>;
  const principal = { organizationId: tenant.organizationId, userId: tenant.userId, role: tenant.role, scopes: ['tools:read'] };
  const scope = { provider: event.provider, account: event.accountId };
  const data = await loadComparison(principal, windows, scope);
  if (!data) return <main className="page">{header}<Empty title="Incomplete report" copy="Some campaign data is missing." href="/dashboard/reports" action="Open report" /></main>;
  const { groups, campaign } = compareChange(data.before, data.after, event.campaignId);
  return <main className="page">{header}{groups.length ? <Comparison groups={groups} windows={windows} campaign={campaign} />
    : <Empty title="No campaign data" copy="Check your connected accounts." href="/dashboard/accounts" action="Check accounts" />}</main>;
}

async function loadComparison(principal: Parameters<typeof readReport>[0], windows: ReturnType<typeof comparisonWindows>, scope?: Parameters<typeof readReport>[2]) {
  const before = await readReport(principal, windows.before, scope);
  const after = await readReport(principal, windows.after, scope);
  if (!before.ok || !after.ok || before.warnings.length || after.warnings.length || before.data.truncated || after.data.truncated
    || before.data.summary?.complete === false || after.data.summary?.complete === false) {
    return null;
  }
  return { before: before.data.rows, after: after.data.rows };
}

async function Portfolio({ tenant, page }: { tenant: DashboardTenant; page: number }) {
  const projects = tenant.projects.filter(p => p.organizationId === tenant.organizationGroupId && !p.archivedAt);
  const size = 3;
  if (!['owner', 'admin'].includes(tenant.organizationRole) || !Number.isSafeInteger(page) || page < 1 || (page - 1) * size >= projects.length) notFound();
  const windows = comparisonWindows(new Date());
  const columns = ['Project', ...Object.values(metrics).map(label => ({ label, align: 'end' as const }))];
  const reports = await Promise.all(projects.slice((page - 1) * size, page * size).map(async project => {
    const principal = { organizationId: project.id, role: project.role, userId: tenant.userId, scopes: ['tools:read'] };
    const data = await loadComparison(principal, windows);
    const totals = data && compareCurrencies(data.before, data.after);
    if (!totals?.length) return <tr key={project.id}><DataCell label="Project">{project.name}</DataCell>
      <td colSpan={4}>{data ? 'No data this week.' : 'Incomplete report.'}</td></tr>;
    return totals.map(({ key, currency, current, previous }) => <tr key={JSON.stringify([project.id, key])}>
      <DataCell label="Project"><strong>{project.name}</strong><div className="cell-sub">{currency ?? 'Currency unavailable'}</div></DataCell>
      {(Object.keys(metrics) as (keyof typeof metrics)[]).map(metric => {
        const value = current[metric], money = metric === 'spend' || metric === 'cpa';
        const delta = money && !currency ? null : percentChange(value, previous[metric]);
        return <DataCell key={metric} numeric label={metrics[metric]}>
          {value == null ? 'N/A' : money && currency ? formatMoney(value, currency) : formatNumber(value)}
          {delta && <div className="cell-sub">{delta}</div>}
        </DataCell>;
      })}
    </tr>);
  }));
  return <main className="page">
    <DashboardPageHeader title="Project comparison" note="Last 7 days vs. previous week"
      action={<Link href="/dashboard/projects" className="button secondary small">Projects</Link>} />
    <section className="card"><DataTable label="Project comparison" responsive className="project-comparison" columns={columns}>{reports}</DataTable></section>
    <nav className="row-actions" aria-label="Project comparison pages">
      {page > 1 && <Link prefetch={false} href={`?agency=${page - 1}`}>Previous projects</Link>}
      {page * size < projects.length && <Link prefetch={false} href={`?agency=${page + 1}`}>Next projects →</Link>}
    </nav>
  </main>;
}
