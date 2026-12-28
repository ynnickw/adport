import type { DateRange, MonthProgress, ReportFrequency } from '@adport/core';
import { percentChange, type compareAccounts, type compareCurrencies } from '../dashboard/comparison';
import { escapeEmailHtml as escape, renderEmail } from '../email/layout';
import { dailyTarget, longDate, money, monthName, type Pace } from '../brief/options';
import { providerLabel } from '../connections/providers';
import { describeCondition, formatMetric, metricShortName, METRIC_LABELS } from './options';
import type { AlertRule } from './store';

export interface MonitoringMessage { projectInitial?: string; subject: string; html: string; text: string; unsubscribeUrl?: string }
interface MessageLinks { manage: string; unsubscribe?: string }

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
export const formatRange = (range: DateRange) => range.start === range.end ? longDate(range.start) : `${longDate(range.start)} to ${longDate(range.end)}`;

type Block = string[] | { html: string; lines: string[] };
const providerMark = (provider: string) => /^[a-z0-9_]+$/.test(provider) ? `<!--logo:provider-${provider}-->` : '';
const note = (text: string) => `<div class="email-detail" style="font-size:14px;line-height:21px;color:#5e5e63">${escape(text)}</div>`;
// Keep wrapped lines aligned with the name beside the 22px icon and its 8px gap.
const providerIndent = 'padding-left:30px;text-indent:-30px';
type Detail = string | { provider: string; text: string };
const highlight = (heading: string, lines: Detail[]) => ({
  lines: [heading, ...lines.map(line => typeof line === 'string' ? line : line.text)],
  html: `<div style="border-left:3px solid #ff6b00;padding-left:13px"><strong>${escape(heading)}</strong>${lines.map(line =>
    typeof line === 'string' ? note(line) : `<div style="margin-top:6px;${providerIndent}">${providerMark(line.provider)}${escape(line.text)}</div>`).join('')}</div>`,
});

function compose(input: { projectName: string; provider?: string; subject: string; heading: string; preheader: string; blocks: Block[]; links: MessageLinks; action: string; about: string; off: string }): MonitoringMessage {
  const { links } = input;
  const html = renderEmail({
    styles: `    .report-metrics td { padding-left: 5px; }
    @media only screen and (max-width: 370px) {
      .report-metrics { font-size: 12px !important; }
      .report-metrics thead { font-size: 11px !important; }
      .report-metrics td { padding-left: 3px; }
    }
`,
    context: `<div class="email-detail" style="margin-bottom:12px;font-size:14px;line-height:24px;font-weight:bold;color:#5e5e63;overflow-wrap:anywhere"><!--logo:project-->${escape(input.projectName)}</div>`,
    preheader: escape(input.preheader), heading: (input.provider ? providerMark(input.provider) : '') + escape(input.heading),
    body: input.blocks.map((block, index) => {
      const content = Array.isArray(block) ? block.map(escape).join('<br>') : block.html;
      return `<div${index ? ' style="margin-top:20px"' : ''}>${content}</div>`;
    }).join(''),
    action: { label: input.action, href: escape(links.manage) },
    detail: `${escape(input.about)}${links.unsubscribe ? `<br><a style="color:#a83e00" href="${escape(links.unsubscribe)}">${escape(input.off)}</a>` : ''}`,
  });
  const text = [input.heading, ...input.blocks.map(block => (Array.isArray(block) ? block : block.lines).join('\n')), input.about,
    `Manage or turn off: ${links.manage}`, ...(links.unsubscribe ? [`${input.off}: ${links.unsubscribe}`] : [])].join('\n\n');
  return { subject: oneLine(input.subject).slice(0, 200), html, text, ...(links.unsubscribe ? { unsubscribeUrl: links.unsubscribe } : {}) };
}

type AlertMessageRule = Pick<AlertRule, 'name' | 'provider' | 'accountId' | 'campaignId' | 'campaignName' | 'metric' | 'condition' | 'threshold' | 'timeWindow' | 'conversionDelayDays' | 'timeZone'>;

function windowLines(rule: AlertMessageRule, range: DateRange): [string, string] {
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
  const status = triggered ? 'Alert triggered' : 'Recovered';
  const details = [`Alert condition: ${condition}`, ...(input.detail ? [input.detail] : [])];
  const [dates, explanation] = windowLines(rule, range);

  return compose({
    projectName: input.projectName,
    subject: `${triggered ? 'Alert' : 'Recovered'}: ${rule.name}`,
    heading: rule.name,
    preheader: triggered ? `${value}. Alert set for ${condition}.` : `${value}. The alert condition is no longer met.`,
    blocks: [
      {
        lines: [status, value, ...details],
        html: `<div style="border-left:3px solid ${triggered ? '#ff6b00' : '#20915a'};padding-left:14px">
          <strong style="font-size:14px">${status} · ${escape(metricShortName(rule.metric))}</strong>
          <div style="margin:3px 0;font-size:30px;line-height:36px;font-weight:bold">${escape(formatMetric(rule.metric, input.value, input.currency))}</div>
          ${details.map(note).join('')}</div>`,
      },
      { lines: target, html: `<strong>${providerMark(rule.provider)}${escape(providerLabel(rule.provider))} · ${escape(input.accountName)}</strong>${input.accountName !== rule.accountId ? note(`Account ID ${rule.accountId}`) : ''}${target.slice(2).map(note).join('')}` },
      { lines: [dates, explanation], html: `<strong>${escape(formatRange(range))}</strong>${note(rule.timeZone)}${note(explanation)}` },
      [triggered ? 'We’ll email you when this alert recovers. Your campaigns are unchanged.' : 'The condition is no longer met. We’ll email you if it triggers again.'],
    ],
    links: input.links, action: 'Manage alert', about: `You receive this alert as a member of ${input.projectName}.`, off: 'Stop emails for this alert',
  });
}

export function failingMessage(input: { projectName: string; provider: string; reason: string; alerts: string[]; links: MessageLinks }): MonitoringMessage {
  const label = providerLabel(input.provider);
  const names = input.alerts.slice(0, 10), rest = input.alerts.length - names.length;
  return compose({
    projectName: input.projectName,
    provider: input.provider,
    subject: `Alerts cannot check ${label}`, heading: `${label} checks failed`,
    preheader: `No data for over 24 hours in ${input.projectName}.`,
    blocks: [
      highlight('Checks unavailable for over 24 hours', [input.reason]),
      ['These alerts can’t trigger or recover until data is available again.'],
      [...names, ...(rest > 0 ? [`and ${rest} more`] : [])],
    ],
    links: input.links, action: 'Manage alerts', about: `You receive these alerts as a member of ${input.projectName}. We’ll only send this notice once per interruption.`, off: '',
  });
}

const BUDGET_NOTICE = {
  over_pace: ['Heading over budget', '#ff6b00'], under_pace: ['Behind budget', '#ff6b00'], exceeded: ['Over budget', '#c02a1d'],
} as const satisfies Partial<Record<Pace, readonly [string, string]>>;

export function budgetMessage(pace: keyof typeof BUDGET_NOTICE, input: {
  projectName: string; provider: string | null; target: string; amount: number; currency: string; spent: number; projected: number; dailyAverage: number;
  detail: string | null; progress: MonthProgress; timeZone: string; links: MessageLinks;
}): MonitoringMessage {
  const { amount, currency, spent, projected, progress } = input, [status, color] = BUDGET_NOTICE[pace];
  const cash = (value: number) => money(value, currency), end = longDate(`${progress.month}-${String(progress.days).padStart(2, '0')}`);
  const actual = pace === 'exceeded';
  const difference = (actual ? spent : projected) - amount;
  const label = actual ? 'Spent so far' : `Forecast for ${end}`;
  const headline = `${cash(Math.abs(difference))} ${difference < 0 ? 'under' : 'over'} budget`;
  const details = [`${cash(spent)} of ${cash(amount)} spent`,
    `Projected by ${end}: ${cash(projected)} (${Math.round(projected / amount * 100)}% of the budget)`,
    `Daily average over seven full days: ${cash(input.dailyAverage)}`];
  const next = actual ? 'The budget for this month is used up. You can pause campaigns or lower daily budgets to limit further spend.'
    : `To land on the budget, spend about ${cash(dailyTarget(amount, spent, progress))} per day until ${end}.`;
  const context = [`Includes today’s spend so far in ${input.timeZone}. This may still rise.`, ...(input.detail ? [input.detail] : []), 'Adport did not change any campaign.'];
  return compose({
    projectName: input.projectName, ...(input.provider ? { provider: input.provider } : {}),
    subject: `${status}: ${input.target}, ${monthName(progress.month)}`, heading: input.target, preheader: `${label} · ${headline}. ${details[0]}.`,
    blocks: [
      { lines: [label, headline, ...details], html: `<div style="border-left:3px solid ${color};padding-left:14px">
          <strong style="font-size:14px">${escape(label)}</strong>
          <div style="margin:3px 0 8px;font-size:24px;line-height:30px;font-weight:bold;overflow-wrap:anywhere">${escape(headline)}</div>
          ${details.map(note).join('')}</div>` },
      [next],
      { lines: context, html: context.map(note).join('') },
    ],
    links: input.links, action: 'Open project brief', about: `You receive budget emails as a member of ${input.projectName}, at most one of each kind per budget and month.`, off: 'Stop budget emails',
  });
}

export function budgetFailingMessage(input: { projectName: string; reason: string; budgets: string[]; links: MessageLinks }): MonitoringMessage {
  const names = input.budgets.slice(0, 10), rest = input.budgets.length - names.length;
  return compose({
    projectName: input.projectName, subject: 'Monthly budgets cannot be checked', heading: 'Budget checks failed', preheader: `No spend data for over 24 hours in ${input.projectName}.`,
    blocks: [highlight('Checks unavailable for over 24 hours', [input.reason]), ['Alerts for these budgets will resume when spend data is available.'],
      [...names, ...(rest > 0 ? [`and ${rest} more`] : [])]],
    links: input.links, action: 'Open project brief', about: `You receive budget emails as a member of ${input.projectName}. We’ll only send this notice once per interruption.`, off: 'Stop budget emails',
  });
}

/** `missing` says in full sentences which results of a readable account are not in the report. */
export interface ReportAccountResult { provider: string; accountId: string; name: string; error?: string; missing?: string[] }

export function reportMessage(input: {
  name: string; projectName: string; frequency: ReportFrequency; timeZone: string; periods: { before: DateRange; after: DateRange };
  totals?: ReturnType<typeof compareCurrencies>; groups: ReturnType<typeof compareAccounts>; accounts: ReportAccountResult[]; ongoing: Array<{ provider: string; name: string }>; links: MessageLinks;
}): MonitoringMessage {
  const { periods, groups, accounts } = input;
  const failed = accounts.filter(account => account.error), partial = accounts.filter(account => account.missing?.length);
  const overview = (input.totals ?? []).flatMap(({ currency, current, previous, changes }) => {
    if (!currency) return [];
    const lines = (['spend', 'conversions', 'cpa', 'clicks'] as const).map(metric =>
      METRIC_LABELS[metric] + ': ' + formatMetric(metric, previous[metric], currency) + ' → ' + formatMetric(metric, current[metric], currency));
    const moves = changes.map(change => {
      const { metric, previous, current } = change;
      const detail = metric === 'conversions' ? '' : 'Conversions ' + formatMetric('conversions', previous.conversions) + ' → ' + formatMetric('conversions', current.conversions);
      const title = providerLabel(change.provider) + ' · ' + change.name;
      const values = METRIC_LABELS[metric] + ' ' + formatMetric(metric, previous[metric], currency)
        + ' → ' + formatMetric(metric, current[metric], currency);
      return {
        text: [title, values, detail].filter(Boolean).join(' · '),
        html: `<div style="margin-top:8px;font-size:14px;line-height:22px;font-weight:bold;${providerIndent}">${providerMark(change.provider)}${escape(title)}</div>
          <div style="padding-left:30px">${note(values)}${detail ? note(detail) : ''}</div>`,
      };
    });
    const heading = (failed.length ? 'Available accounts' : 'Total') + ' · ' + currency;
    return [
      { lines: [heading, ...lines], html: '<strong>' + escape(heading) + '</strong>' + lines.map(note).join('') },
      ...(moves.length ? [{
        lines: ['What changed', ...moves.map(move => move.text)],
        html: '<strong>What changed</strong>' + moves.map(move => move.html).join(''),
      }] : []),
    ];
  });
  const shown = groups.slice(0, 40);
  const blocks = shown.map(({ provider, account, currency, previous, current, flags }) => {
    const name = accounts.find(item => item.provider === provider && item.accountId === account)?.name ?? account;
    const rows = (['spend', 'conversions', 'cpa', 'clicks'] as const).map(key => {
      const now = current[key], before = previous[key], money = key === 'spend' || key === 'cpa';
      const format = (value: number | null) => formatMetric(key, value, currency);
      // A percentage between amounts is only valid in one known currency.
      const delta = money && !currency ? null : percentChange(now, before);
      return {
        text: `${METRIC_LABELS[key]}: ${format(now)} (before: ${format(before)}${delta ? `, ${delta}` : ''})`,
        html: `<tr><th scope="row" align="left" style="font-weight:normal">${escape(metricShortName(key))}</th><td><strong>${escape(format(now))}</strong></td><td>${escape(format(before))}</td><td>${delta ?? 'N/A'}</td></tr>`,
      };
    });
    const title = `${providerLabel(provider)} · ${name}${currency ? ` (${currency})` : ''}`;
    const warnings = input.totals ? [] : flags.slice(0, 3).map(flag => `${flag.name}: ${formatMetric('spend', flag.spend, currency)} spent, 0 tracked conversions`);
    return {
      lines: [title, ...rows.map(row => row.text), ...warnings],
      html: `<table class="report-metrics" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;text-align:right;font-size:14px;line-height:24px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere">
        <caption style="text-align:left;font-size:16px;font-weight:bold;padding-bottom:8px;${providerIndent}">${providerMark(provider)}${escape(title)}</caption>
        <thead style="font-size:12px"><tr><th width="29%" align="left" scope="col">Metric</th><th width="25%" scope="col" align="right">Current</th><th width="26%" scope="col" align="right">Previous</th><th width="20%" scope="col" align="right">Change</th></tr></thead>
        <tbody>${rows.map(row => row.html).join('')}</tbody></table>${warnings.map(note).join('')}`,
    };
  });
  const complete = accounts.length - failed.length;
  const comparison = `Compared with: ${formatRange(periods.before)}`;
  const caveat = 'Only complete days in each account’s time zone are included. Recent conversions may arrive later. N/A means no value was reported.';
  const message = compose({
    projectName: input.projectName,
    subject: `${input.name}: ${formatRange(periods.after)}${failed.length ? ' (incomplete)' : ''}`,
    heading: input.name, preheader: `${input.projectName}, ${formatRange(periods.after)}.`,
    blocks: [
      { lines: [`Period: ${formatRange(periods.after)}`, comparison], html: `<strong>${escape(formatRange(periods.after))}</strong>${note(comparison)}` },
      ...(failed.length ? [highlight(`Incomplete: ${complete} of ${accounts.length} accounts could be read`, [
        ...failed.slice(0, 10).map(account => ({
          provider: account.provider, text: `${providerLabel(account.provider)}, ${account.name}: ${account.error}`,
        })),
        ...(failed.length > 10 ? [`and ${failed.length - 10} more`] : [])])] : []),
      ...(partial.length ? [highlight('Some results are missing', [
        ...partial.slice(0, 10).map(account => ({
          provider: account.provider, text: `${providerLabel(account.provider)}, ${account.name}: ${account.missing!.join(' ')}`,
        })),
        ...(partial.length > 10 ? [`and ${partial.length - 10} more`] : [])])] : []),
      ...overview,
      ...(blocks.length ? blocks : complete ? [['No campaign activity was reported for this period.']] : []),
      ...(groups.length > shown.length ? [[`${groups.length - shown.length} more accounts are in the dashboard.`]] : []),
      ...(input.ongoing.length ? [highlight('Ongoing alerts', [
        ...input.ongoing.slice(0, 5).map(rule => ({ provider: rule.provider, text: providerLabel(rule.provider) + ' · ' + rule.name })),
        ...(input.ongoing.length > 5 ? [`and ${input.ongoing.length - 5} more`] : []),
      ])] : []),
      { lines: [caveat], html: note(caveat) },
    ],
    links: input.links, action: 'Manage report', about: `You receive this ${input.frequency} report as a member of ${input.projectName}. Scheduled in ${input.timeZone}.`, off: 'Stop emails for this report',
  });
  return { ...message, projectInitial: Array.from(input.projectName.trim())[0]?.toUpperCase() };
}
