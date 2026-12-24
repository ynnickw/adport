'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PiBellRinging, PiCalendarDots, PiDotsThreeBold, PiPause, PiPencilSimple, PiPlay, PiPlus, PiStack, PiTrash } from 'react-icons/pi';
import type { AlertView, ScheduledReportView } from '@adport/core';
import { PlanLimitModal } from '@/components/billing/plan-limit-modal';
import { UpgradeButton } from '@/components/billing/upgrade-button';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import type { Mutate, ProjectAccount } from '@/components/dashboard/project-form';
import { ActionPopover } from '@/components/ui/action-popover';
import { InfoTooltip } from '@/components/ui/info-tooltip';
import { Button, Spinner } from '@/components/ui/controls';
import { DataCell, DataTable } from '@/components/ui/data-table';
import { Notice } from '@/components/ui/feedback';
import { useToast } from '@/components/ui/toast';
import { Empty } from '@/components/ui/ui';
import { useConfirm } from '@/components/ui/use-confirm';
import { planLimitFromResponse, type PlanLimitDetails } from '@/lib/billing/plan-limit';
import { formatMetric, metricShortName, WEEKDAYS, WINDOW_LABELS } from '@/lib/monitoring/options';
import { AlertDialog, ReportDialog } from './monitoring-dialogs';

export type AlertItem = AlertView & { recipientIds: string[] };
export type ScheduleItem = ScheduledReportView & { recipientIds: string[] };
export type MonitoringAccount = ProjectAccount;

const ALERT_STATUS: Record<AlertView['status'], [string, string]> = {
  pending: ['Awaiting check', 'neutral'], ok: ['In range', ''], triggered: ['Triggered', 'critical'], no_data: ['No data', 'neutral'], error: ['Check failed', 'warn'],
  plan_limit: ['Over plan limit', 'warn'], account_unavailable: ['Account unavailable', 'warn'], no_recipients: ['No recipients', 'warn'], paused: ['Paused', 'neutral'],
};
const REPORT_STATUS: Record<ScheduledReportView['status'], [string, string]> = {
  pending: ['Scheduled', 'neutral'], sent: ['On schedule', ''], partial: ['Incomplete', 'warn'], error: ['Last run failed', 'warn'],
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

export function MonitoringManager({ projectId, userId, userEmail, canEdit, alerts, alertLimit, schedules, scheduleLimit, planName, accounts, members, linked, newReport }: {
  newReport?: boolean;
  projectId: string; userId: string; userEmail: string; canEdit: boolean; alerts: AlertItem[]; alertLimit: { used: number; max: number | null; everyHours: number };
  schedules: ScheduleItem[]; scheduleLimit: { used: number; max: number | null }; planName: string; accounts: MonitoringAccount[]; members: string[];
  linked?: { kind: 'alert' | 'report'; id: string };
}) {
  const router = useRouter(), toast = useToast();
  const [confirm, confirmation] = useConfirm();
  const linkedAlert = linked?.kind === 'alert' ? alerts.find(item => item.id === linked.id) : undefined;
  const linkedReport = linked?.kind === 'report' ? schedules.find(item => item.id === linked.id) : undefined;
  const [alertForm, setAlertForm] = useState<AlertItem | 'new' | 'cpa' | 'roas' | 'spend' | undefined>(canEdit ? linkedAlert : undefined);
  const [reportForm, setReportForm] = useState<ScheduleItem | 'new' | undefined>(canEdit ?
    newReport && accounts.length && (scheduleLimit.max === null || scheduleLimit.used < scheduleLimit.max) ? 'new' : linkedReport : undefined);
  const [planLimit, setPlanLimit] = useState<PlanLimitDetails>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const linkedRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => { linkedRow.current?.scrollIntoView?.({ block: 'center' }); }, []);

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
      ? <UpgradeButton kind={kind} className="button secondary small" required={limit.used + 1} label="Compare plans"
        message={`${planName} includes ${limit.max} active ${kind === 'alerts' ? 'alert' : 'scheduled report'}${limit.max === 1 ? '' : 's'} across your organization. Pause one, or choose a plan with more.`} />
      : <Button type="button" className="button small" onClick={event => { event.currentTarget.focus({ preventScroll: true }); open(); }}><PiPlus aria-hidden="true" /> {label}</Button>;
  const canCreate = canEdit && accounts.length > 0;
  const cadence = alertLimit.everyHours === 1 ? 'Checked every hour' : alertLimit.everyHours === 24 ? 'Checked once a day' : `Checked every ${alertLimit.everyHours} hours`;
  const identity = (item: AlertItem | ScheduleItem, edit: () => void) => {
    const account = accounts.find(a => a.provider === item.provider && a.accountId === item.ad_account_id);
    return <div className="monitoring-identity">
      {item.provider ? <span className="provider-logo" role="img" aria-label={providerLabel(item.provider)} title={providerLabel(item.provider)}><ProviderLogo name={item.provider} /></span>
        : <span className="provider-logo"><PiStack aria-hidden="true" /></span>}
      <div>
        {canEdit ? <Button type="button" className="monitoring-name" disabled={busy === item.id} aria-label={`Edit ${item.name}`}
          onClick={event => { event.currentTarget.focus({ preventScroll: true }); edit(); }}>{item.name}</Button> : <strong>{item.name}</strong>}
        <div className="cell-sub">{item.provider ? account?.name ?? item.ad_account_id : 'All enabled ad accounts'}
          {'campaign_id' in item && item.campaign_id ? <> · {item.campaign_name ?? item.campaign_id}</> : null}</div>
      </div>
    </div>;
  };
  const actions = (kind: 'alert' | 'report', item: AlertItem | ScheduleItem, edit: () => void) => {
    if (busy === item.id) return <span role="status"><Spinner /><span className="sr-only">Saving…</span></span>;
    if (!canEdit) return item.recipientIds.includes(userId)
      ? <Button type="button" className="link-button" aria-label={`Stop emails for ${item.name}`} onClick={() => void rowAction(item.id, { action: 'leave', kind, id: item.id })}>Stop my emails</Button> : null;
    return <ActionPopover label={`Actions for ${item.name}`} triggerLabel={<PiDotsThreeBold aria-hidden="true" />} iconOnly
      triggerClassName="icon-button" panelClassName="row-action-panel" width={176}>
      {close => <>
        <Button type="button" className="button secondary" data-autofocus onClick={() => { close(); edit(); }}><PiPencilSimple aria-hidden="true" /> Edit</Button>
        <Button type="button" className="button secondary" onClick={() => {
          close();
          void rowAction(item.id, kind === 'alert' ? { action: 'save_alert', alert: { alert_id: item.id, enabled: !item.enabled } }
            : { action: 'save_report', report: { schedule_id: item.id, enabled: !item.enabled } });
        }}>{item.enabled ? <><PiPause aria-hidden="true" /> Pause</> : <><PiPlay aria-hidden="true" /> Resume</>}</Button>
        <Button type="button" className="button danger" onClick={() => { close(); void remove(kind, item.id, item.name); }}><PiTrash aria-hidden="true" /> Delete</Button>
      </>}
    </ActionPopover>;
  };
  const actionsHeader = { label: <span className="sr-only">Actions</span>, id: 'actions' };
  const tableClass = canEdit ? 'monitoring-table' : 'monitoring-table monitoring-viewer';

  return <>
    {confirmation}
    {linked && !linkedAlert && !linkedReport ? <Notice className="monitoring-notice">This {linked.kind === 'alert' ? 'alert' : 'scheduled report'} no longer exists.</Notice> : null}
    {error ? <Notice tone="error" className="monitoring-notice">{error}</Notice> : null}
    {!accounts.length && !alerts.length && !schedules.length ? <section className="card">
      <Empty title="Enable an ad account first" copy="Alerts and reports use the ad accounts enabled in this project." href="/dashboard/accounts" action="View accounts" />
    </section> : <>
    <section className="card monitoring-card" aria-labelledby="alerts-heading">
      <div className="card-head">
        <div className="monitoring-heading"><PiBellRinging aria-hidden="true" /><h2 id="alerts-heading">Alerts</h2></div>
        <span className="card-note">{allowance(alertLimit)} · {cadence}</span>
        {canCreate ? create('alerts', alertLimit, 'New alert', () => setAlertForm('new')) : null}
      </div>
      {alerts.length ? <DataTable responsive label="Alerts" className={tableClass} columns={['Alert', 'Condition', 'Last value', 'Status', actionsHeader]}>
        {alerts.map(alert => {
          const [label, tone] = ALERT_STATUS[alert.status];
          const edit = () => setAlertForm(alert);
          const range = alert.evaluated_range;
          return <tr key={alert.id} ref={alert.id === linkedAlert?.id ? linkedRow : undefined}>
            <DataCell label="Alert">{identity(alert, edit)}</DataCell>
            <DataCell label="Condition">{metricShortName(alert.metric)} {alert.condition} {formatMetric(alert.metric, alert.threshold, alert.currency)}
              <div className="cell-sub">{WINDOW_LABELS[alert.window]}</div></DataCell>
            <DataCell label="Last value">{alert.last_checked_at ? <>
              <div className="monitoring-value"><strong>{formatMetric(alert.metric, alert.last_value, alert.currency)}</strong>
                <InfoTooltip label={`Last check for ${alert.name}`}>Checked {when(alert.last_checked_at, alert.time_zone)} in {alert.time_zone}.</InfoTooltip></div>
              {range ? <div className="cell-sub">{range.start === range.end ? day(range.start) : `${day(range.start)} to ${day(range.end)}`}</div> : null}
            </> : <span className="cell-sub">Not checked yet</span>}</DataCell>
            <DataCell label="Status"><span className={`status ${tone}`}>{label}</span>
              {alert.triggered_since ? <div className="cell-sub">{alert.status === 'triggered' ? 'Since' : 'Triggered since'} {when(alert.triggered_since, alert.time_zone)}</div>
                : alert.status === 'ok' && alert.last_recovered_at ? <div className="cell-sub">Recovered {when(alert.last_recovered_at, alert.time_zone)}</div> : null}
              {alert.status_detail ?? HELP[alert.status] ? <div className="cell-sub">{alert.status_detail ?? HELP[alert.status]}</div> : null}</DataCell>
            <DataCell label="Actions">{actions('alert', alert, edit)}</DataCell>
          </tr>;
        })}
      </DataTable> : <Empty heading="h3" className="monitoring-empty" title="Catch changes early" copy="Get one email when a metric crosses your limit and another when it recovers. Alerts never change your campaigns.">
        {canCreate && (alertLimit.max === null || alertLimit.used < alertLimit.max) ? <div className="empty-actions">
          <Button type="button" className="button secondary small" onClick={() => setAlertForm('spend')}>Daily spend limit</Button>
          <Button type="button" className="button secondary small" onClick={() => setAlertForm('cpa')}>High CPA</Button>
          <Button type="button" className="button secondary small" onClick={() => setAlertForm('roas')}>Low ROAS</Button>
        </div> : null}
      </Empty>}
    </section>
    <section className="card monitoring-card" id="scheduled-reports" aria-labelledby="reports-heading">
      <div className="card-head">
        <div className="monitoring-heading"><PiCalendarDots aria-hidden="true" /><h2 id="reports-heading">Scheduled reports</h2></div>
        <span className="card-note">{allowance(scheduleLimit)}</span>
        {canCreate ? create('scheduled_reports', scheduleLimit, 'New report', () => setReportForm('new')) : null}
      </div>
      {schedules.length ? <DataTable responsive label="Scheduled reports" className={tableClass} columns={['Report', 'Schedule', 'Next email', 'Status', actionsHeader]}>
        {schedules.map(schedule => {
          const [label, tone] = REPORT_STATUS[schedule.status];
          const edit = () => setReportForm(schedule);
          const repeat = schedule.frequency === 'weekly' ? `Every ${WEEKDAYS[schedule.weekday! - 1]}`
            : schedule.frequency === 'monthly' ? `Monthly on day ${schedule.day_of_month}` : 'Daily';
          return <tr key={schedule.id} ref={schedule.id === linkedReport?.id ? linkedRow : undefined}>
            <DataCell label="Report">{identity(schedule, edit)}</DataCell>
            <DataCell label="Schedule">{repeat}<div className="cell-sub">{String(schedule.hour).padStart(2, '0')}:00 · {schedule.time_zone}</div></DataCell>
            <DataCell label="Next email">{schedule.next_run_at && schedule.status !== 'no_recipients' ? when(schedule.next_run_at, schedule.time_zone) : 'None'}
              <div className="cell-sub">{schedule.recipients.length} {schedule.recipients.length === 1 ? 'recipient' : 'recipients'}</div></DataCell>
            <DataCell label="Status"><span className={`status ${tone}`}>{label}</span>
              {schedule.status_detail ?? HELP[schedule.status as AlertView['status']] ? <div className="cell-sub">{schedule.status_detail ?? HELP[schedule.status as AlertView['status']]}</div> : null}
              {schedule.last_run_at ? <div className="cell-sub">Last run {when(schedule.last_run_at, schedule.time_zone)}</div> : null}</DataCell>
            <DataCell label="Actions">{actions('report', schedule, edit)}</DataCell>
          </tr>;
        })}
      </DataTable> : <Empty heading="h3" className="monitoring-empty" title="Keep your team up to date" copy="Send a daily, weekly or monthly summary with results for each account and a comparison with the previous period." />}
    </section>
    </>}
    {alertForm ? <AlertDialog key={typeof alertForm === 'string' ? alertForm : alertForm.id}
      alert={typeof alertForm === 'string' ? undefined : alertForm} preset={typeof alertForm === 'string' && alertForm !== 'new' ? alertForm : undefined}
      {...{ projectId, accounts, members, userEmail, mutate }} onClose={() => setAlertForm(undefined)} /> : null}
    {reportForm ? <ReportDialog key={reportForm === 'new' ? 'new' : reportForm.id} schedule={reportForm === 'new' ? undefined : reportForm} {...{ projectId, accounts, members, userEmail, mutate }} onClose={() => setReportForm(undefined)} /> : null}
    <PlanLimitModal limit={planLimit} onClose={() => setPlanLimit(undefined)} />
  </>;
}
