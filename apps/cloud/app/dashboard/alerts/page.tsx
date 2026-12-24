import { Notice } from '@/components/ui/feedback';
import { DashboardPageHeader } from '@/components/ui/ui';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { withDashboardDeadline } from '../load';
import { monitoringDashboard } from '@/lib/monitoring/store';
import { OtherProject } from '../other-project';
import { MonitoringManager } from './monitoring-manager';

export const metadata = { title: 'Alerts & reports' };
const id = (value: unknown) => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;

export default async function AlertsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const projectId = id(query.projectId), alert = id(query.alert), report = query.report === 'new' ? 'new' : id(query.report);
  return withDashboardDeadline(renderAlerts(projectId, alert, report), '/dashboard/alerts', { projectId, alert, report }, metadata.title);
}

async function renderAlerts(projectId?: string, alert?: string, report?: string) {
  const tenant = await requireDashboardTenant();
  if (projectId && projectId !== tenant.organizationId) return <OtherProject tenant={tenant} projectId={projectId} path="/dashboard/alerts" query={{ ...(alert ? { alert } : {}), ...(report ? { report } : {}) }} />;
  const { alerts, schedules, accounts, members, canEdit } = await monitoringDashboard(tenant);
  return <main className="page">
    <DashboardPageHeader title="Alerts & reports" />
    {alerts.emailReady ? null : <Notice className="monitoring-notice">Email delivery is not set up on this Adport instance yet. Alerts are still checked and shown here. No emails are sent until it is ready.</Notice>}
    <MonitoringManager key={tenant.organizationId} projectId={tenant.organizationId} userId={tenant.userId}
      canEdit={canEdit} newReport={report === 'new'}
      alerts={alerts.items} alertLimit={{ used: alerts.used, max: alerts.plan.maxAlerts, everyHours: alerts.plan.alertCheckHours }}
      schedules={schedules.items} scheduleLimit={{ used: schedules.used, max: schedules.plan.maxScheduledReports }}
      planName={alerts.plan.name} accounts={accounts} members={members.map(member => member.email)} userEmail={tenant.email}
      linked={alert ? { kind: 'alert', id: alert } : report && report !== 'new' ? { kind: 'report', id: report } : undefined} />
  </main>;
}
