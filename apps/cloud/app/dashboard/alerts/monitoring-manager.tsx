'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PiPlus } from 'react-icons/pi';
import type { AlertView, ScheduledReportView } from '@adport/core';
import { PlanLimitModal } from '@/components/billing/plan-limit-modal';
import { UpgradeButton } from '@/components/billing/upgrade-button';
import { Button } from '@/components/ui/controls';
import { DataCell, DataTable } from '@/components/ui/data-table';
import { Notice } from '@/components/ui/feedback';
import { useToast } from '@/components/ui/toast';
import { Empty, Provider } from '@/components/ui/ui';
import { useConfirm } from '@/components/ui/use-confirm';
import { planLimitFromResponse, type PlanLimitDetails } from '@/lib/billing/plan-limit';
import { describeCondition, describeSchedule, formatMetric, WINDOW_LABELS } from '@/lib/monitoring/options';
import { AlertDialog, ReportDialog } from './monitoring-dialogs';

export type AlertItem = AlertView & { recipientIds: string[] };
export type ScheduleItem = ScheduledReportView & { recipientIds: string[] };
export interface MonitoringAccount { provider: string; accountId: string; name: string; currency: string | null }
export type Mutate = (body: Record<string, unknown>) => Promise<string | undefined>;

const ALERT_STATUS: Record<AlertView['status'], [string, string]> = {
  pending: ['First check pending', 'neutral'], ok: ['OK', ''], triggered: ['Triggered', 'critical'], no_data: ['No data', 'neutral'], error: ['Check failed', 'warn'],
  plan_limit: ['Over plan limit', 'warn'], account_unavailable: ['Account unavailable', 'warn'], no_recipients: ['No recipients', 'warn'], paused: ['Paused', 'neutral'],
};
const REPORT_STATUS: Record<ScheduledReportView['status'], [string, string]> = {
  pending: ['Scheduled', 'neutral'], sent: ['On schedule', ''], partial: ['Last report incomplete', 'warn'], error: ['Last run failed', 'warn'],
  plan_limit: ['Over plan limit', 'warn'], account_unavailable: ['Account unavailable', 'warn'], no_recipients: ['No recipients', 'warn'], paused: ['Paused', 'neutral'],
};
const HELP: Partial<Record<AlertView['status'], string>> = {
  plan_limit: 'Not checked. Pause another one or upgrade.', account_unavailable: 'Enable the account or reconnect its platform.', no_recipients: 'Choose a current project member.',
};

/** Rendered in the item's own time zone, so server and browser agree and the hour matches the schedule. */
function when(value: string, timeZone: string) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: 'short' }).format(new Date(value));
}
const day = (value: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z'));

export function MonitoringManager({ projectId, userId, userEmail, canEdit, alerts, alertLimit, schedules, scheduleLimit, planName, accounts, members, linked }: {
  projectId: string; userId: string; userEmail: string; canEdit: boolean; alerts: AlertItem[]; alertLimit: { used: number; max: number | null; everyHours: number };
  schedules: ScheduleItem[]; scheduleLimit: { used: number; max: number | null }; planName: string; accounts: MonitoringAccount[]; members: string[];
  linked?: { kind: 'alert' | 'report'; id: string };
}) {
  const router = useRouter(), toast = useToast();
  const [confirm, confirmation] = useConfirm();
  const linkedAlert = linked?.kind === 'alert' ? alerts.find(item => item.id === linked.id) : undefined;
  const linkedReport = linked?.kind === 'report' ? schedules.find(item => item.id === linked.id) : undefined;
  const [alertForm, setAlertForm] = useState<AlertItem | 'new' | undefined>(canEdit ? linkedAlert : undefined);
  const [reportForm, setReportForm] = useState<ScheduleItem | 'new' | undefined>(canEdit ? linkedReport : undefined);
  const [planLimit, setPlanLimit] = useState<PlanLimitDetails>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const linkedRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => { linkedRow.current?.scrollIntoView?.({ block: 'center' }); }, []);

  /** Returns an error to show next to the action, or nothing after success. */
  const mutate: Mutate = async body => {
    try {
      const response = await fetch('/api/dashboard/monitoring?' + new URLSearchParams({ projectId }), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await response.json() as { message?: string; error?: string };
      if (!response.ok) {
        const limit = planLimitFromResponse(data);
        if (limit) { setPlanLimit(limit); return limit.message; }
        return data.error ?? 'The change was not saved. Try again.';
      }
      toast(data.message ?? 'Saved.');
      router.refresh();
      return undefined;
    } catch { return 'The connection was interrupted. Refresh the page to see whether the change was saved.'; }
  };
  async function rowAction(id: string, body: Record<string, unknown>) {
    setBusy(id); setError(undefined);
    setError(await mutate(body));
    setBusy(undefined);
  }
  async function remove(kind: 'alert' | 'report', id: string, name: string) {
    const confirmed = await confirm(kind === 'alert'
      ? { title: 'Delete alert?', description: `“${name}” and its history are deleted. Your campaigns do not change.`, confirmLabel: 'Delete alert' }
      : { title: 'Delete scheduled report?', description: `“${name}” will no longer be sent.`, confirmLabel: 'Delete report' });
    if (confirmed) await rowAction(id, kind === 'alert' ? { action: 'delete_alert', alert_id: id } : { action: 'delete_report', schedule_id: id });
  }

  const allowance = (limit: { used: number; max: number | null }) => limit.max === null ? `${limit.used} active` : `${limit.used} of ${limit.max} active`;
  const create = (kind: 'alerts' | 'scheduled_reports', limit: { used: number; max: number | null }, label: string, open: () => void) =>
    limit.max !== null && limit.used >= limit.max
      ? <UpgradeButton kind={kind} className="button small" required={limit.used + 1} label={label}
        message={`${planName} includes ${limit.max} active ${kind === 'alerts' ? 'alert' : 'scheduled report'}${limit.max === 1 ? '' : 's'} across your organization. Pause one, or choose a plan with more.`} />
      : <Button type="button" className="button small" onClick={event => { event.currentTarget.focus({ preventScroll: true }); open(); }}><PiPlus aria-hidden="true" /> {label}</Button>;
  const canCreate = canEdit && accounts.length > 0;
  const cadence = alertLimit.everyHours === 1 ? 'Checked every hour' : alertLimit.everyHours === 24 ? 'Checked once a day' : `Checked every ${alertLimit.everyHours} hours`;
  const actions = (kind: 'alert' | 'report', item: AlertItem | ScheduleItem, edit: () => void) => <div className="row-actions monitoring-actions">
    {canEdit ? <>
      <Button type="button" className="button secondary small" disabled={busy === item.id} aria-label={`Edit ${item.name}`} onClick={event => { event.currentTarget.focus({ preventScroll: true }); edit(); }}>Edit</Button>
      <Button type="button" className="link-button" disabled={busy === item.id} aria-label={`${item.enabled ? 'Pause' : 'Resume'} ${item.name}`}
        onClick={() => void rowAction(item.id, kind === 'alert' ? { action: 'save_alert', alert: { alert_id: item.id, enabled: !item.enabled } } : { action: 'save_report', report: { schedule_id: item.id, enabled: !item.enabled } })}>{item.enabled ? 'Pause' : 'Resume'}</Button>
      <Button type="button" className="link-button" disabled={busy === item.id} aria-label={`Delete ${item.name}`} onClick={() => void remove(kind, item.id, item.name)}>Delete</Button>
    </> : item.recipientIds.includes(userId) ? <Button type="button" className="link-button" disabled={busy === item.id} aria-label={`Stop emails for ${item.name}`} onClick={() => void rowAction(item.id, { action: 'leave', kind, id: item.id })}>Stop my emails</Button> : null}
  </div>;

  return <>
    {confirmation}
    {linked && !linkedAlert && !linkedReport ? <Notice className="monitoring-notice">This {linked.kind === 'alert' ? 'alert' : 'scheduled report'} no longer exists.</Notice> : null}
    {error ? <Notice tone="error" className="monitoring-notice">{error}</Notice> : null}
    <section className="card monitoring-card" aria-labelledby="alerts-heading">
      <div className="card-head"><div><h2 id="alerts-heading">Alerts</h2><span className="card-note">{allowance(alertLimit)} · {cadence}</span></div>
        {canCreate ? create('alerts', alertLimit, 'New alert', () => setAlertForm('new')) : null}</div>
      {alerts.length ? <DataTable responsive label="Alerts" className="monitoring-table" columns={['Alert', 'Account', 'Status', 'Last value', { label: <span className="sr-only">Actions</span>, id: 'actions' }]}>
        {alerts.map(alert => {
          const [label, tone] = ALERT_STATUS[alert.status];
          return <tr key={alert.id} ref={alert.id === linkedAlert?.id ? linkedRow : undefined}>
            <DataCell label="Alert"><strong>{alert.name}</strong><div className="cell-sub">{describeCondition(alert)}</div><div className="cell-sub">{WINDOW_LABELS[alert.window]}</div></DataCell>
            <DataCell label="Account"><Provider name={alert.provider} /><div className="cell-sub">{accounts.find(account => account.provider === alert.provider && account.accountId === alert.ad_account_id)?.name ?? alert.ad_account_id}</div>
              {alert.campaign_id ? <div className="cell-sub">{alert.campaign_name ?? alert.campaign_id}</div> : null}</DataCell>
            <DataCell label="Status"><span className={`status ${tone}`}>{label}</span>
              {alert.triggered_since ? <div className="cell-sub">Since {when(alert.triggered_since, alert.time_zone)}</div>
                : alert.status === 'ok' && alert.last_recovered_at ? <div className="cell-sub">Recovered {when(alert.last_recovered_at, alert.time_zone)}</div> : null}
              {alert.status_detail ?? HELP[alert.status] ? <div className="cell-sub">{alert.status_detail ?? HELP[alert.status]}</div> : null}</DataCell>
            <DataCell label="Last value"><span className="monitoring-value">{alert.last_checked_at ? formatMetric(alert.metric, alert.last_value, alert.currency) : 'Not checked yet'}</span>
              {alert.evaluated_range ? <div className="cell-sub">{alert.evaluated_range.start === alert.evaluated_range.end ? day(alert.evaluated_range.start) : `${day(alert.evaluated_range.start)} to ${day(alert.evaluated_range.end)}`}</div> : null}
              {alert.last_checked_at ? <div className="cell-sub">Checked {when(alert.last_checked_at, alert.time_zone)}</div> : null}</DataCell>
            <DataCell label="Actions">{actions('alert', alert, () => setAlertForm(alert))}</DataCell>
          </tr>;
        })}
      </DataTable> : accounts.length ? <Empty title="No alerts yet" copy="Get an email when spend, CPA, ROAS or another metric passes your limit. Alerts never change a campaign." />
        : <Empty title="Enable an ad account first" copy="Alerts and reports use the ad accounts enabled in this project." href="/dashboard/accounts" action="View accounts" />}
    </section>
    <section className="card monitoring-card" id="scheduled-reports" aria-labelledby="reports-heading">
      <div className="card-head"><div><h2 id="reports-heading">Scheduled reports</h2><span className="card-note">{allowance(scheduleLimit)}</span></div>
        {canCreate ? create('scheduled_reports', scheduleLimit, 'New report', () => setReportForm('new')) : null}</div>
      {schedules.length ? <DataTable responsive label="Scheduled reports" className="monitoring-table" columns={['Report', 'Accounts', 'Status', 'Next email', { label: <span className="sr-only">Actions</span>, id: 'actions' }]}>
        {schedules.map(schedule => {
          const [label, tone] = REPORT_STATUS[schedule.status];
          return <tr key={schedule.id} ref={schedule.id === linkedReport?.id ? linkedRow : undefined}>
            <DataCell label="Report"><strong>{schedule.name}</strong><div className="cell-sub">{describeSchedule(schedule)}</div></DataCell>
            <DataCell label="Accounts">{schedule.provider ? <><Provider name={schedule.provider} /><div className="cell-sub">{accounts.find(account => account.provider === schedule.provider && account.accountId === schedule.ad_account_id)?.name ?? schedule.ad_account_id}</div></> : 'All enabled ad accounts'}</DataCell>
            <DataCell label="Status"><span className={`status ${tone}`}>{label}</span>
              {schedule.status_detail ?? HELP[schedule.status as AlertView['status']] ? <div className="cell-sub">{schedule.status_detail ?? HELP[schedule.status as AlertView['status']]}</div> : null}
              {schedule.last_run_at ? <div className="cell-sub">Last built {when(schedule.last_run_at, schedule.time_zone)}</div> : null}</DataCell>
            <DataCell label="Next email">{schedule.next_run_at ? when(schedule.next_run_at, schedule.time_zone) : 'None'}<div className="cell-sub">{schedule.recipients.length} {schedule.recipients.length === 1 ? 'recipient' : 'recipients'}</div></DataCell>
            <DataCell label="Actions">{actions('report', schedule, () => setReportForm(schedule))}</DataCell>
          </tr>;
        })}
      </DataTable> : <Empty title="No scheduled reports yet" copy="Email a daily, weekly or monthly performance summary to members of this project." />}
    </section>
    {alertForm ? <AlertDialog key={alertForm === 'new' ? 'new' : alertForm.id} alert={alertForm === 'new' ? undefined : alertForm} {...{ projectId, accounts, members, userEmail, mutate }} onClose={() => setAlertForm(undefined)} /> : null}
    {reportForm ? <ReportDialog key={reportForm === 'new' ? 'new' : reportForm.id} schedule={reportForm === 'new' ? undefined : reportForm} {...{ accounts, members, userEmail, mutate }} onClose={() => setReportForm(undefined)} /> : null}
    <PlanLimitModal limit={planLimit} onClose={() => setPlanLimit(undefined)} />
  </>;
}
