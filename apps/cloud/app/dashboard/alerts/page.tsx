import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { Button } from '@/components/ui/controls';
import { Notice } from '@/components/ui/feedback';
import { DashboardPageHeader } from '@/components/ui/ui';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { withDashboardDeadline } from '../load';
import { monitoringDashboard } from '@/lib/monitoring/store';
import { selectProjectAction } from '../projects/actions';
import { MonitoringManager } from './monitoring-manager';

export const metadata = { title: 'Alerts & reports' };
const id = (value: unknown) => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;

export default async function AlertsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const projectId = id(query.projectId), alert = id(query.alert), report = id(query.report);
  return withDashboardDeadline(renderAlerts(projectId, alert, report), '/dashboard/alerts', { projectId, alert, report }, metadata.title);
}

async function renderAlerts(projectId?: string, alert?: string, report?: string) {
  const tenant = await requireDashboardTenant();
  if (projectId && projectId !== tenant.organizationId) {
    const target = tenant.projects.find(project => project.id === projectId && !project.archivedAt);
    const destination = '/dashboard/alerts?' + new URLSearchParams({ ...(alert ? { alert } : {}), ...(report ? { report } : {}) });
    return <main className="page"><DashboardPageHeader title="Open the right project" description={target ? `This link is for ${target.name}.` : 'You no longer have access to the project in this link. Its emails stop automatically.'} />
      {target ? <form action={selectProjectAction}><input type="hidden" name="projectId" value={target.id} /><input type="hidden" name="return_to" value={destination} /><Button type="submit" className="button">Open {target.name}</Button></form>
        : <Link className="button secondary" href="/dashboard/alerts">View your current project</Link>}
    </main>;
  }
  const { alerts, schedules, accounts, members, canEdit } = await monitoringDashboard(tenant);
  return <main className="page">
    <DashboardPageHeader title="Alerts & reports" />
    {alerts.emailReady ? null : <Notice className="monitoring-notice">Email delivery is not set up on this Adport instance yet. Alerts are still checked and shown here. No emails are sent until it is ready.</Notice>}
    <MonitoringManager key={tenant.organizationId} projectId={tenant.organizationId} userId={tenant.userId}
      canEdit={canEdit}
      alerts={alerts.items} alertLimit={{ used: alerts.used, max: alerts.plan.maxAlerts, everyHours: alerts.plan.alertCheckHours }}
      schedules={schedules.items} scheduleLimit={{ used: schedules.used, max: schedules.plan.maxScheduledReports }}
      planName={alerts.plan.name} accounts={accounts} members={members.map(member => member.email)} userEmail={tenant.email}
      linked={alert ? { kind: 'alert', id: alert } : report ? { kind: 'report', id: report } : undefined} />
  </main>;
}
