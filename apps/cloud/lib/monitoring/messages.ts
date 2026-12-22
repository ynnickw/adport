import type { DateRange, ReportFrequency } from '@adport/core';
import type { compareAccounts } from '../dashboard/comparison';
import { escapeEmailHtml as escape, renderEmail } from '../email/layout';
import { providerLabel } from '../connections/providers';
import { describeCondition, formatMetric, METRIC_LABELS } from './options';
import type { AlertRule } from './store';

export interface MonitoringMessage { subject: string; html: string; text: string; unsubscribeUrl?: string }
export interface MessageLinks { manage: string; unsubscribe?: string }

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
const date = (value: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z'));
export const formatRange = (range: DateRange) => range.start === range.end ? date(range.start) : `${date(range.start)} to ${date(range.end)}`;

/** The same lines in both formats, so plain-text readers lose nothing. */
function compose(input: { subject: string; heading: string; preheader: string; blocks: string[][]; links: MessageLinks; action: string; about: string; off: string }): MonitoringMessage {
  const { links } = input;
  const html = renderEmail({
    preheader: escape(input.preheader), heading: escape(input.heading),
    body: input.blocks.map((lines, index) => `<div${index ? ' style="margin-top:16px"' : ''}>${lines.map(line => {
      const label = /^\*\*(.+)\*\*$/.exec(line)?.[1];
      return label === undefined ? escape(line) : `<strong>${escape(label)}</strong>`;
    }).join('<br>')}</div>`).join(''),
    action: { label: input.action, href: escape(links.manage) },
    detail: `${escape(input.about)}<br><a href="${escape(links.manage)}">Manage or turn off</a>${links.unsubscribe ? ` &middot; <a href="${escape(links.unsubscribe)}">${escape(input.off)}</a>` : ''}`,
  });
  const text = [input.heading, ...input.blocks.map(lines => lines.map(line => line.replace(/^\*\*(.+)\*\*$/, '$1')).join('\n')), input.about,
    `Manage or turn off: ${links.manage}`, ...(links.unsubscribe ? [`${input.off}: ${links.unsubscribe}`] : [])].join('\n\n');
  return { subject: oneLine(input.subject).slice(0, 200), html, text, ...(links.unsubscribe ? { unsubscribeUrl: links.unsubscribe } : {}) };
}

type AlertMessageRule = Pick<AlertRule, 'name' | 'provider' | 'accountId' | 'campaignId' | 'campaignName' | 'metric' | 'condition' | 'threshold' | 'timeWindow' | 'conversionDelayDays' | 'timeZone'>;

function windowLines(rule: AlertMessageRule, range: DateRange): string[] {
  return [
    `Dates checked: ${formatRange(range)} (${rule.timeZone})`,
    rule.timeWindow === 'today' ? 'Today is still in progress, so this value can keep rising.'
      : rule.conversionDelayDays ? `Only complete days are included. The latest ${rule.conversionDelayDays === 1 ? 'complete day is' : `${rule.conversionDelayDays} complete days are`} skipped because conversions can arrive late.`
        : 'Only complete days are included.',
  ];
}

export function alertMessage(kind: 'triggered' | 'recovered', input: {
  rule: AlertMessageRule; projectName: string; accountName: string; currency: string | null; value: number | null; detail?: string; range: DateRange; links: MessageLinks;
}): MonitoringMessage {
  const { rule, range } = input;
  const condition = describeCondition({ ...rule, currency: input.currency });
  const target = [`Platform: ${providerLabel(rule.provider)}`, `Account: ${input.accountName}${input.accountName === rule.accountId ? '' : ` (${rule.accountId})`}`,
    ...(rule.campaignId ? [`Campaign: ${rule.campaignName ?? rule.campaignId}`] : [])];
  const value = `${METRIC_LABELS[rule.metric]}: ${formatMetric(rule.metric, input.value, input.currency)}`;
  const triggered = kind === 'triggered';
  return compose({
    subject: `${triggered ? 'Alert' : 'Recovered'}: ${rule.name}`,
    heading: triggered ? rule.name : `${rule.name} has recovered`,
    preheader: triggered ? `${value}. Alert set for ${condition}.` : `${value}. The alert condition is no longer met.`,
    blocks: [
      [`**${value}**`, `Alert condition: ${condition}`, ...(input.detail ? [input.detail] : [])],
      target, windowLines(rule, range),
      [triggered ? 'You will not get another email while this continues. We will tell you when it recovers.' : 'The condition is no longer met. We will email you if it triggers again.',
        ...(triggered ? ['Adport has not changed your campaigns.'] : [])],
    ],
    links: input.links, action: 'View alert', about: `You receive this alert as a member of ${input.projectName}.`, off: 'Stop these emails',
  });
}

export function failingMessage(input: { projectName: string; provider: string; reason: string; alerts: string[]; links: MessageLinks }): MonitoringMessage {
  const label = providerLabel(input.provider);
  const names = input.alerts.slice(0, 10), rest = input.alerts.length - names.length;
  return compose({
    subject: `Alerts cannot check ${label}`, heading: `Alerts cannot check ${label}`,
    preheader: `No data for over 24 hours in ${input.projectName}.`,
    blocks: [
      ['For more than 24 hours, Adport could not read data for these alerts. They cannot trigger or recover until this works again.'],
      [...names, ...(rest > 0 ? [`and ${rest} more`] : [])], [input.reason],
    ],
    links: input.links, action: 'View alerts', about: `You receive these alerts as a member of ${input.projectName}. We send this once until checks work again.`, off: '',
  });
}

export interface ReportAccountResult { provider: string; accountId: string; name: string; error?: string }

const number = (value: number) => new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(value);

export function reportMessage(input: {
  name: string; projectName: string; frequency: ReportFrequency; timeZone: string; periods: { before: DateRange; after: DateRange };
  groups: ReturnType<typeof compareAccounts>; accounts: ReportAccountResult[]; ongoing: string[]; links: MessageLinks;
}): MonitoringMessage {
  const { periods, groups, accounts } = input;
  const failed = accounts.filter(account => account.error);
  const shown = groups.slice(0, 40);
  const blocks = shown.map(({ provider, account, currency, previous, current, flags }) => {
    const name = accounts.find(item => item.provider === provider && item.accountId === account)?.name ?? account;
    const line = (key: 'spend' | 'conversions' | 'cpa' | 'clicks') => {
      const now = current[key], before = previous[key], money = key === 'spend' || key === 'cpa';
      const format = (value: number | null) => formatMetric(key, value, currency);
      // A percentage between amounts is only valid in one known currency.
      const change = now !== null && before !== null && before > 0 && (!money || currency) ? (now / before - 1) * 100 : null;
      return `${METRIC_LABELS[key]}: ${format(now)} (before: ${format(before)}${change === null ? '' : `, ${change > 0 ? '+' : ''}${number(change)}%`})`;
    };
    return [`**${providerLabel(provider)}: ${name}${currency ? ` (${currency})` : ''}**`, line('spend'), line('conversions'), line('cpa'), line('clicks'),
      ...flags.slice(0, 3).map(flag => `${flag.name}: ${formatMetric('spend', flag.spend, currency)} spent, 0 tracked conversions`)];
  });
  const complete = accounts.length - failed.length;
  return compose({
    subject: `${input.name}: ${formatRange(periods.after)}${failed.length ? ' (incomplete)' : ''}`,
    heading: input.name, preheader: `${input.projectName}, ${formatRange(periods.after)}.`,
    blocks: [
      [`Period: ${formatRange(periods.after)}`, `Compared with: ${formatRange(periods.before)}`],
      ...(failed.length ? [[`**Incomplete: ${complete} of ${accounts.length} accounts could be read**`,
        ...failed.slice(0, 10).map(account => `${providerLabel(account.provider)}, ${account.name}: ${account.error}`),
        ...(failed.length > 10 ? [`and ${failed.length - 10} more`] : [])]] : []),
      ...(blocks.length ? blocks : complete ? [['No campaign activity was reported for this period.']] : []),
      ...(groups.length > shown.length ? [[`${groups.length - shown.length} more accounts are in the dashboard.`]] : []),
      ...(input.ongoing.length ? [['**Ongoing alerts**', ...input.ongoing.slice(0, 5), ...(input.ongoing.length > 5 ? [`and ${input.ongoing.length - 5} more`] : [])]] : []),
      ['Only complete days are included. Each platform reports in its account time zone. Recent conversions can still arrive. N/A means the platform did not report a value. Accounts and currencies are never added together.'],
    ],
    links: input.links, action: 'Manage report', about: `You receive this ${input.frequency} report as a member of ${input.projectName}. Scheduled in ${input.timeZone}.`, off: 'Stop these emails',
  });
}
