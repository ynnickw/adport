'use client';

import { dashboardReadSignal } from '@/lib/dashboard/read-signal';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import type { AlertSaveInput, AlertWindow, MetricName, ReportFrequency, ScheduledReportSaveInput } from '@adport/core';
import { PiBellRinging, PiCalendarDots, PiEnvelopeSimple, PiStack } from 'react-icons/pi';
import { Button, Checkbox, Disclosure, Input } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { LoadingStatus, Notice } from '@/components/ui/feedback';
import { Select } from '@/components/ui/select';
import { Field, Provider } from '@/components/ui/ui';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import { dependsOnConversions, describeCondition, describeSchedule, FREQUENCY_LABELS, isMoney, isRatio, METRIC_LABELS, supportsToday, WEEKDAYS, WINDOW_LABELS } from '@/lib/monitoring/options';
import { alertRange, isTimeZone, nextRun, reportPeriod } from '@/lib/monitoring/timing';
import { SetupButton, SetupDialog } from './monitoring-setup';
import type { AlertItem, MonitoringAccount, Mutate, ScheduleItem } from './monitoring-manager';

const METRICS = Object.keys(METRIC_LABELS) as MetricName[], ALERT_WINDOWS = Object.keys(WINDOW_LABELS) as AlertWindow[], REPORT_FREQUENCIES = Object.keys(FREQUENCY_LABELS) as ReportFrequency[];
const accountKey = (provider: string, id: string) => JSON.stringify([provider, id]);
function accountBrand(provider: string) {
  return { icon: <span className="provider-logo"><ProviderLogo name={provider} /></span>, description: providerLabel(provider) };
}
function accountOptions(accounts: MonitoringAccount[]) {
  const counts = new Map<string, number>();
  for (const { name } of accounts) counts.set(name, (counts.get(name) ?? 0) + 1);
  return accounts.map(({ provider, name, accountId }) => ({
    value: accountKey(provider, accountId),
    label: counts.get(name) === 1 ? name : `${name} (${accountId})`,
    ...accountBrand(provider),
  }));
}

function TimeZoneInput({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const list = useId();
  // Browser and server time zone lists can use different aliases on an email deep link.
  const [zones, setZones] = useState(['UTC']);
  useEffect(() => {
    if (typeof Intl.supportedValuesOf === 'function') setZones(['UTC', ...Intl.supportedValuesOf('timeZone').filter(zone => zone !== 'UTC')]);
  }, []);
  return <><Input id={id} list={list} value={value} required autoComplete="off" spellCheck={false} onChange={event => onChange(event.target.value)} />
    <datalist id={list}>{zones.map(zone => <option key={zone} value={zone} />)}</datalist></>;
}

function Recipients({ members, value, onChange }: { members: string[]; value: string[]; onChange: (value: string[]) => void }) {
  const summary = value.length === 0 ? 'Choose at least one recipient' : value.length === 1 ? value[0] : `${value.length} recipients`;
  return <Disclosure className="monitoring-recipients" label={<><PiEnvelopeSimple aria-hidden="true" /> Send to <strong>{summary}</strong></>}>
    <fieldset><legend className="sr-only">Project members</legend>
      {members.map(email => <label key={email}><Checkbox checked={value.includes(email)} onChange={event => onChange(event.target.checked ? [...value, email] : value.filter(item => item !== email))} /><span>{email}</span></label>)}
    </fieldset>
    <p className="field-hint">Only current project members can receive emails.</p>
  </Disclosure>;
}

function usePreviewTime() {
  const [now, setNow] = useState<Date>();
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function dates(range: { start: string; end: string }) {
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return day.formatRange(new Date(range.start), new Date(range.end));
}

function useSubmit(mutate: Mutate, onClose: () => void) {
  const [error, setError] = useState<string>(), [saving, setSaving] = useState(false);
  return { error, saving, async submit(event: FormEvent, body: Record<string, unknown>) {
    event.preventDefault();
    setSaving(true); setError(undefined);
    const failure = await mutate(body);
    setSaving(false);
    if (failure) setError(failure); else onClose();
  } };
}

function Actions({ error, saving, disabled, label, onClose }: { error?: string; saving: boolean; disabled: boolean; label: string; onClose: () => void }): ReactNode {
  return <footer>{error ? <Notice tone="error">{error}</Notice> : null}
    <div className="modal-actions"><Button type="button" className="button secondary" onClick={onClose}>Cancel</Button><Button type="submit" className="button" pending={saving} pendingLabel="Saving…" disabled={disabled}>{label}</Button></div></footer>;
}

export function AlertDialog({ alert, preset, projectId, accounts, members, userEmail, mutate, onClose }: {
  alert?: AlertItem; preset?: 'spend' | 'roas' | 'cpa'; projectId: string; accounts: MonitoringAccount[]; members: string[]; userEmail: string; mutate: Mutate; onClose: () => void;
}) {
  const id = useId();
  const { error, saving, submit } = useSubmit(mutate, onClose);
  const [assistant, setAssistant] = useState(false);
  const saved = alert ? accountKey(alert.provider, alert.ad_account_id) : undefined;
  const first = accounts[0];
  const [account, setAccount] = useState(saved ?? (first ? accountKey(first.provider, first.accountId) : ''));
  const [campaign, setCampaign] = useState<{ id: string; name: string } | null>(alert?.campaign_id ? { id: alert.campaign_id, name: alert.campaign_name ?? alert.campaign_id } : null);
  const [scope, setScope] = useState<'account' | 'campaign'>(campaign ? 'campaign' : 'account');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [campaigns, setCampaigns] = useState<{ account: string; items?: Array<{ id: string; name: string }>; truncated?: boolean; error?: string }>();
  const [name, setName] = useState(alert?.name ?? '');
  const [metric, setMetric] = useState<MetricName>(alert?.metric ?? preset ?? 'spend');
  const [condition, setCondition] = useState<'above' | 'below'>(alert?.condition ?? (preset === 'roas' ? 'below' : 'above'));
  const [threshold, setThreshold] = useState(alert ? String(alert.threshold) : '');
  const [window, setWindow] = useState<AlertWindow>(alert?.window ?? (preset === 'spend' ? 'today' : '7_days'));
  const [delay, setDelay] = useState(String(alert?.conversion_delay_days ?? 1));
  const [minimum, setMinimum] = useState(alert?.minimum_spend ? String(alert.minimum_spend) : '');
  const [timeZone, setTimeZone] = useState(() => alert?.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [recipients, setRecipients] = useState(alert?.recipients ?? members.filter(email => email === userEmail));
  const selected = accounts.find(item => accountKey(item.provider, item.accountId) === account);
  const currency = selected ? selected.currency : alert?.currency;
  const unit = isMoney(metric) ? currency ?? 'account currency' : metric === 'ctr' ? '%' : metric === 'roas' ? '×' : undefined;
  const todayAllowed = supportsToday(metric, condition), activeWindow = window === 'today' && !todayAllowed ? '1_day' : window;
  const delayed = dependsOnConversions(metric) && activeWindow !== 'today';
  const options = accountOptions(accounts);
  if (saved && !accounts.some(item => accountKey(item.provider, item.accountId) === saved)) options.unshift({ value: saved, label: `${alert!.ad_account_id} (not enabled)`, ...accountBrand(alert!.provider) });

  useEffect(() => {
    if (scope !== 'campaign' || !selected) return;
    const controller = new AbortController();
    setCampaigns({ account });
    fetch('/api/dashboard/monitoring?' + new URLSearchParams({ projectId }), {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: dashboardReadSignal(controller.signal, 20_000),
      body: JSON.stringify({ action: 'campaigns', provider: selected.provider, ad_account_id: selected.accountId }),
    }).then(async response => {
      const data = await response.json() as { campaigns?: Array<{ id: string; name: string }>; truncated?: boolean; error?: string };
      if (controller.signal.aborted) return;
      setCampaigns({ account, items: data.campaigns, truncated: data.truncated, error: response.ok ? undefined : data.error ?? 'Campaigns could not be loaded.' });
    }).catch(() => { if (!controller.signal.aborted) setCampaigns({ account, error: 'Campaigns could not be loaded.' }); });
    return () => controller.abort();
  }, [scope, account, projectId, selected?.provider, selected?.accountId, loadAttempt]);

  const loaded = campaigns?.account === account ? campaigns : undefined;
  const campaignOptions = [...(campaign && !loaded?.items?.some(item => item.id === campaign.id) ? [campaign] : []), ...(loaded?.items ?? [])].map(item => ({ value: item.id, label: item.name }));
  const now = usePreviewTime();
  const validZone = isTimeZone(timeZone.trim());
  const validDelay = !delayed || (delay !== '' && Number(delay) >= 0 && Number(delay) <= 14 && Number.isInteger(Number(delay)));
  const validMinimum = !isRatio(metric) || (Number(minimum) >= 0 && Number(minimum) <= 1e12);
  const range = now && validZone && validDelay
    ? alertRange(activeWindow, delayed ? Number(delay) : 0, now, timeZone.trim()) : null;
  const amount = Number(threshold);
  const invalidZero = condition === 'below' && threshold !== '' && amount === 0;
  const validAmount = threshold.trim() !== '' && Number.isFinite(amount) && amount >= 0 && amount <= 1e12 && !invalidZero;
  const defaultName = validAmount ? `${scope === 'campaign' && campaign ? campaign.name : selected?.name ?? ''}: ${describeCondition({ metric, condition, threshold: amount, currency })}`.slice(0, 120) : 'Automatically named after the condition';
  const valid = validZone && validDelay && validMinimum && validAmount && recipients.length > 0 && (scope === 'account' || campaign !== null);
  const target = scope === 'campaign' ? campaign : null;
  const draft: AlertSaveInput = {
    ...(alert ? { alert_id: alert.id } : {}), ...(name.trim() ? { name: name.trim() } : {}),
    provider: selected?.provider ?? alert?.provider, ad_account_id: selected?.accountId ?? alert?.ad_account_id,
    ...(scope === 'account' ? { campaign_id: null } : target ? { campaign_id: target.id, campaign_name: target.name.slice(0, 300) } : {}),
    metric, condition, ...(validAmount ? { threshold: amount } : {}), window: activeWindow,
    ...(validDelay ? { conversion_delay_days: delayed ? Number(delay) : 0 } : {}),
    ...(validMinimum ? { minimum_spend: isRatio(metric) && Number(minimum) > 0 ? Number(minimum) : null } : {}),
    ...(validZone ? { time_zone: timeZone.trim() } : {}), recipients,
  };
  if (assistant) {
    const missing = [
      ...(!selected ? ['an enabled ad account'] : []), ...(scope === 'campaign' && !target ? ['the campaign ID'] : []),
      ...(!validAmount ? ['the threshold'] : []), ...(!validZone ? ['the account time zone'] : []),
      ...(!validDelay ? ['the conversion delay'] : []), ...(!validMinimum ? ['the minimum spend'] : []), ...(!recipients.length ? ['recipient emails'] : []),
    ];
    return <SetupDialog kind="alert" projectId={projectId} draft={draft} currency={currency} missing={missing} onBack={() => setAssistant(false)}>
      <strong>{validAmount ? describeCondition({ metric, condition, threshold: amount, currency }) : METRIC_LABELS[metric]}</strong>
      <p>{selected ? <><Provider name={selected.provider} /> · {selected.name} · </> : null}{target ? target.name + ' · ' : ''}{WINDOW_LABELS[activeWindow]}</p>
    </SetupDialog>;
  }
  return <Dialog title={alert ? 'Edit alert' : 'New alert'} onClose={onClose} className="monitoring-dialog"
    headerAction={<SetupButton saving={saving} onClick={() => setAssistant(true)} />}>
    <form className="form" onSubmit={event => void submit(event, { action: 'save_alert', alert: draft })}>
      <div className="monitoring-fields">
        <div className="field-grid">
          <Field label="Ad account" htmlFor={`${id}-account`}><Select id={`${id}-account`} aria-label="Ad account" options={options} value={account} onValueChange={value => { setAccount(value); setCampaign(null); }} /></Field>
          <Field label="Applies to" htmlFor={`${id}-scope`}><Select id={`${id}-scope`} aria-label="Applies to" options={[{ value: 'account', label: 'Whole account' }, { value: 'campaign', label: 'One campaign' }]} value={scope} onValueChange={value => setScope(value as typeof scope)} /></Field>
        </div>
        {scope === 'campaign' ? <Field label="Campaign" help="Campaigns with activity in the last 30 days." htmlFor={`${id}-campaign`}>
          {campaignOptions.length ? <Select id={`${id}-campaign`} aria-label="Campaign" options={campaign ? campaignOptions : [{ value: '', label: 'Choose a campaign' }, ...campaignOptions]} value={campaign?.id ?? ''} onValueChange={value => setCampaign(loaded?.items?.find(item => item.id === value) ?? campaign)} />
            : loaded?.error ? null : loaded?.items ? <p className="field-hint">No campaign had activity in the last 30 days.</p> : <LoadingStatus>Loading campaigns…</LoadingStatus>}
          {loaded?.error ? <Notice tone="error" className="monitoring-load-error">
            {loaded.error}
            <Button type="button" className="button secondary small" onClick={() => setLoadAttempt(attempt => attempt + 1)}>Retry</Button>
          </Notice> : null}
          {loaded?.truncated ? <p className="field-hint">Only the first {loaded.items?.length} campaigns are listed. Use your assistant to choose another one by ID.</p> : null}
        </Field> : null}
        <div className="field-grid monitoring-condition">
          <Field label="Metric" htmlFor={`${id}-metric`}><Select id={`${id}-metric`} aria-label="Metric" options={METRICS.map(value => ({ value, label: METRIC_LABELS[value] }))} value={metric} onValueChange={value => setMetric(value as MetricName)} /></Field>
          <Field label="Condition" htmlFor={`${id}-condition`}><Select id={`${id}-condition`} aria-label="Condition" options={[{ value: 'above', label: 'Above' }, { value: 'below', label: 'Below' }]} value={condition} onValueChange={value => setCondition(value as typeof condition)} /></Field>
          <Field label={unit ? `Threshold (${unit})` : 'Threshold'} htmlFor={`${id}-threshold`}><Input id={`${id}-threshold`} type="number" inputMode="decimal" min="0" step="any" required placeholder="Enter value" aria-invalid={invalidZero} value={threshold} onChange={event => setThreshold(event.target.value)} /></Field>
        </div>
        {invalidZero ? <Notice tone="error">Enter a threshold above zero for this condition.</Notice> : null}
        <div className="field-grid">
          <Field label="Time window" help="Complete days avoid false alerts from data that is still coming in. “Today so far” only works for totals going above a threshold." htmlFor={`${id}-window`}>
            <Select id={`${id}-window`} aria-label="Time window" options={ALERT_WINDOWS.map(value => ({ value, label: WINDOW_LABELS[value], disabled: value === 'today' && !todayAllowed }))} value={activeWindow} onValueChange={value => setWindow(value as AlertWindow)} /></Field>
          <Field label="Time zone" help="Use the ad account’s time zone, so that days match the platform." htmlFor={`${id}-zone`}><TimeZoneInput id={`${id}-zone`} value={timeZone} onChange={setTimeZone} /></Field>
        </div>
        {delayed || isRatio(metric) ? <div className="field-grid">
          {delayed ? <Field label="Conversion delay (days)" help="Conversions are often reported days later. Skipping the latest complete days avoids judging unfinished results." htmlFor={`${id}-delay`}><Input id={`${id}-delay`} type="number" inputMode="numeric" min="0" max="14" step="1" required value={delay} onChange={event => setDelay(event.target.value)} /></Field> : null}
          {isRatio(metric) ? <Field label={`Minimum spend${currency ? ` (${currency})` : ''}`} help="Optional. The alert waits until this much was spent in the window." htmlFor={`${id}-minimum`}><Input id={`${id}-minimum`} type="number" inputMode="decimal" min="0" step="any" placeholder="None" value={minimum} onChange={event => setMinimum(event.target.value)} /></Field> : null}
        </div> : null}
        <Field label="Name (optional)" htmlFor={`${id}-name`}><Input id={`${id}-name`} maxLength={120} placeholder={alert?.name ?? defaultName} value={name} onChange={event => setName(event.target.value)} /></Field>
        <Recipients members={members} value={recipients} onChange={setRecipients} />
        <div className="monitoring-preview" aria-live="polite"><PiBellRinging aria-hidden="true" /><div>
          <strong>{!validZone ? 'Choose a valid time zone' : range ? `If checked now · ${dates(range)}` : 'Evaluation window'}</strong>
          <p>{activeWindow === 'today' ? 'Today’s results are still changing. ' : ''}Email on trigger and recovery. No campaign changes.</p>
        </div></div>
      </div>
      <Actions error={error} saving={saving} disabled={!valid} label={alert ? 'Save alert' : 'Create alert'} onClose={onClose} />
    </form>
  </Dialog>;
}

export function ReportDialog({ schedule, projectId, accounts, members, userEmail, mutate, onClose }: {
  schedule?: ScheduleItem; projectId: string; accounts: MonitoringAccount[]; members: string[]; userEmail: string; mutate: Mutate; onClose: () => void;
}) {
  const id = useId();
  const { error, saving, submit } = useSubmit(mutate, onClose);
  const [assistant, setAssistant] = useState(false);
  const saved = schedule?.provider && schedule.ad_account_id ? accountKey(schedule.provider, schedule.ad_account_id) : 'all';
  const [account, setAccount] = useState(saved);
  const [name, setName] = useState(schedule?.name ?? '');
  const [frequency, setFrequency] = useState<ReportFrequency>(schedule?.frequency ?? 'weekly');
  const [weekday, setWeekday] = useState(String(schedule?.weekday ?? 1)), [monthDay, setMonthDay] = useState(String(schedule?.day_of_month ?? 1));
  const [hour, setHour] = useState(String(schedule?.hour ?? 8));
  const [timeZone, setTimeZone] = useState(() => schedule?.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [recipients, setRecipients] = useState(schedule?.recipients ?? members.filter(email => email === userEmail));
  const options = [{ value: 'all', label: 'All enabled ad accounts', icon: <PiStack /> }, ...accountOptions(accounts)];
  if (!options.some(option => option.value === saved)) options.push({ value: saved, label: `${schedule!.ad_account_id} (not enabled)`, ...accountBrand(schedule!.provider!) });
  const now = usePreviewTime();
  const zone = timeZone.trim(), validZone = isTimeZone(zone);
  const next = now && validZone ? nextRun({ frequency, timeZone: zone, weekday: Number(weekday), dayOfMonth: Number(monthDay), hour: Number(hour) }, now) : null;
  const period = next ? reportPeriod(frequency, next, zone) : null;
  const nextLabel = next ? new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: zone, timeZoneName: 'short' }).format(next) : '';
  const [provider, ad_account_id] = account === 'all' ? [null, null] : JSON.parse(account) as [string, string];
  const draft: ScheduledReportSaveInput = {
    ...(schedule ? { schedule_id: schedule.id } : {}), ...(name.trim() ? { name: name.trim() } : {}), frequency,
    ...(frequency === 'weekly' ? { weekday: Number(weekday) } : frequency === 'monthly' ? { day_of_month: Number(monthDay) } : {}),
    hour: Number(hour), ...(validZone ? { time_zone: zone } : {}), provider, ad_account_id, recipients,
  };
  if (assistant) {
    const selected = accounts.find(item => item.provider === provider && item.accountId === ad_account_id);
    const missing = [
      ...(provider && !selected ? ['an enabled ad account'] : []), ...(!validZone ? ['the delivery time zone'] : []),
      ...(!recipients.length ? ['recipient emails'] : []),
    ];
    return <SetupDialog kind="report" projectId={projectId} draft={draft} missing={missing} onBack={() => setAssistant(false)}>
      <strong>{validZone ? describeSchedule({ frequency, weekday: draft.weekday ?? null, day_of_month: draft.day_of_month ?? null, hour: Number(hour), time_zone: zone }) : FREQUENCY_LABELS[frequency]}</strong>
      <p>{provider ? <><Provider name={provider} /> · {selected?.name ?? ad_account_id}</> : 'All enabled ad accounts'}</p>
      {schedule && !schedule.enabled ? <p>This schedule will stay paused.</p> : null}
    </SetupDialog>;
  }
  return <Dialog title={schedule ? 'Edit report' : 'New report'} onClose={onClose} className="monitoring-dialog"
    headerAction={<SetupButton saving={saving} onClick={() => setAssistant(true)} />}>
    <form className="form" onSubmit={event => void submit(event, { action: 'save_report', report: draft })}>
      <div className="monitoring-fields">
        <Field label="Ad accounts" htmlFor={`${id}-account`}><Select id={`${id}-account`} aria-label="Ad accounts" options={options} value={account} onValueChange={setAccount} /></Field>
        <fieldset className="monitoring-frequency"><legend>Frequency</legend>
          <div>{REPORT_FREQUENCIES.map(value => <label key={value}>
            <input type="radio" className="sr-only" name="frequency" value={value} checked={frequency === value} onChange={() => setFrequency(value)} />
            {FREQUENCY_LABELS[value]}
          </label>)}</div>
        </fieldset>
        <div className={frequency === 'daily' ? 'field-grid' : 'field-grid monitoring-time'}>
          {frequency === 'weekly' ? <Field label="Day" htmlFor={`${id}-day`}><Select id={`${id}-day`} aria-label="Day" options={WEEKDAYS.map((label, index) => ({ value: String(index + 1), label }))} value={weekday} onValueChange={setWeekday} /></Field>
            : frequency === 'monthly' ? <Field label="Day of month" htmlFor={`${id}-day`}><Select id={`${id}-day`} aria-label="Day of month" options={Array.from({ length: 28 }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))} value={monthDay} onValueChange={setMonthDay} /></Field> : null}
          <Field label="Time" help="Reports are built at the start of the hour and usually arrive a few minutes later." htmlFor={`${id}-hour`}><Select id={`${id}-hour`} aria-label="Time" options={Array.from({ length: 24 }, (_, index) => ({ value: String(index), label: `${String(index).padStart(2, '0')}:00` }))} value={hour} onValueChange={setHour} /></Field>
          <Field label="Time zone" htmlFor={`${id}-zone`}><TimeZoneInput id={`${id}-zone`} value={timeZone} onChange={setTimeZone} /></Field>
        </div>
        <Field label="Name (optional)" htmlFor={`${id}-name`}><Input id={`${id}-name`} maxLength={120} placeholder={schedule?.name ?? `${FREQUENCY_LABELS[frequency]} performance report`} value={name} onChange={event => setName(event.target.value)} /></Field>
        <Recipients members={members} value={recipients} onChange={setRecipients} />
        <div className="monitoring-preview" aria-live="polite"><PiCalendarDots aria-hidden="true" /><div>
          <strong>{!validZone ? 'Choose a valid time zone' : schedule && !schedule.enabled ? 'Schedule paused' : `Next report · ${nextLabel}`}</strong>
          {period ? <p>{schedule && !schedule.enabled ? 'Resume this schedule to send reports.' : `Compares ${dates(period.after)} with ${dates(period.before)}.`}</p> : null}
        </div></div>
      </div>
      <Actions error={error} saving={saving} disabled={!recipients.length || !validZone} label={schedule ? 'Save report' : 'Create report'} onClose={onClose} />
    </form>
  </Dialog>;
}
