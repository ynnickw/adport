import type { ReportRow } from '@adport/core';

const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function comparisonWindows(now: Date, changed?: Date) {
  const today = Date.parse(iso(now.getTime()));
  const end = changed ? Date.parse(iso(changed.getTime())) : today - 7 * day;
  const start = end + (changed ? day : 0);
  return {
    before: { start: iso(end - 7 * day), end: iso(end - day) },
    after: { start: iso(start), end: iso(start + 6 * day) },
    ready: start + 7 * day <= today,
    available: iso(start + 7 * day),
  };
}

function totals(rows: ReportRow[]) {
  function sum(metric: 'spend' | 'conversions' | 'clicks') {
    if (!rows.length || rows.some(row => !Number.isFinite(row.metrics[metric]))) return null;
    return rows.reduce((total, row) => total + row.metrics[metric]!, 0);
  }
  const spend = sum('spend');
  const conversions = sum('conversions');
  return { spend, conversions, clicks: sum('clicks'), cpa: spend !== null && conversions && conversions > 0 ? spend / conversions : null };
}

function groupPeriods(before: ReportRow[], after: ReportRow[], keyOf: (row: ReportRow, currency?: string) => string) {
  const groups = new Map<string, { provider: string; account: string; currency?: string; before: ReportRow[]; after: ReportRow[] }>();
  for (const period of ['before', 'after'] as const) {
    for (const row of period === 'before' ? before : after) {
      const currency = row.currency && /^[A-Z]{3}$/.test(row.currency) ? row.currency : undefined;
      const key = keyOf(row, currency);
      const group = groups.get(key) ?? { provider: row.provider, account: row.accountId, currency, before: [], after: [] };
      group[period].push(row);
      groups.set(key, group);
    }
  }
  return groups;
}

// Never turn absent campaigns or missing provider metrics into zero.
export function compareAccounts(before: ReportRow[], after: ReportRow[]) {
  const groups = groupPeriods(before, after, (row, currency) => JSON.stringify([row.provider, row.accountId, currency]));
  return [...groups.values()].map(group => {
    const previous = totals(group.before);
    const current = totals(group.after);
    const flags = group.after.filter(row => (row.metrics.spend ?? 0) > 0 && row.metrics.conversions === 0)
      .sort((a, b) => b.metrics.spend! - a.metrics.spend!).map(row => ({ name: row.entity.name || row.entity.id, spend: row.metrics.spend! }));
    return { provider: group.provider, account: group.account, currency: group.currency, previous, current, flags };
  });
}

export function precedingRange(range: { start: string; end: string }) {
  const start = Date.parse(range.start);
  return { start: iso(start - (Date.parse(range.end) - start + day)), end: iso(start - day) };
}

export function percentChange(current: number | null | undefined, previous: number | null | undefined) {
  if (current == null || previous == null || previous <= 0) return null;
  const delta = Math.round((current / previous - 1) * 1000) / 10;
  return Number.isFinite(delta) ? (delta > 0 ? '+' : '') + delta + '%' : null;
}

// Account identifiers are only unique within a provider. Exclude ambiguous matches.
const campaignKey = (row: ReportRow) => JSON.stringify([row.currency, row.provider, row.accountId, row.entity.id]);

// readReport already scopes both complete windows to the audit event's provider and account.
export function compareChange(before: ReportRow[], after: ReportRow[], campaignId: string | null) {
  if (campaignId) {
    const matches = (row: ReportRow) => row.entity.level === 'campaign' && row.entity.id === campaignId;
    const left = before.filter(matches), right = after.filter(matches);
    if (left.length === 1 && right.length === 1 && /^[A-Z]{3}$/.test(left[0]!.currency ?? '')
      && campaignKey(left[0]!) === campaignKey(right[0]!)) {
      return { groups: compareAccounts(left, right), campaign: right[0]!.entity };
    }
  }
  return { groups: compareAccounts(before, after), campaign: null };
}

export function campaignChanges(before: ReportRow[], after: ReportRow[]) {
  const index = new Map<string, ReportRow | null>();
  for (const row of before) {
    const key = campaignKey(row);
    index.set(key, index.has(key) ? null : row);
  }
  const total = totals(after).spend;
  if (!total || total < 0) return [];
  return after.flatMap(row => {
    const key = campaignKey(row), old = index.get(key);
    if (!old || !row.currency || old.currency !== row.currency || !/^[A-Z]{3}$/.test(row.currency)
      || /paus|disable|delet|remov|clos|archiv|inactive|ended|suspend/i.test(row.entity.status ?? '')) return [];
    const previous = totals([old]), current = totals([row]);
    if (current.spend === null || current.spend < total * .05 || !previous.spend || previous.spend < 0) return [];
    const moved = (a: number, b: number) => Math.abs(b - a) >= a * .15;
    const cost = previous.cpa !== null && current.cpa !== null && moved(previous.cpa, current.cpa);
    const lost = previous.conversions !== null && previous.conversions > 0 && current.conversions === 0;
    if (!cost && !lost && !moved(previous.spend, current.spend)) return [];
    const metric: 'cpa' | 'conversions' | 'spend' = cost ? 'cpa' : lost ? 'conversions' : 'spend';
    const impact = cost || lost ? Math.abs(current.spend - previous.cpa! * current.conversions!) : Math.abs(current.spend - previous.spend);
    return [{ key, provider: row.provider, name: row.entity.name || row.entity.id, previous, current, metric, impact }];
  }).sort((a, b) => b.impact - a.impact).slice(0, 3);
}

// Keep unlabelled amounts separate even when a project has only one currency.
export function compareCurrencies(before: ReportRow[], after: ReportRow[]) {
  const groups = groupPeriods(before, after, (row, currency) => currency ?? JSON.stringify([row.provider, row.accountId]));
  return [...groups].map(([key, group]) => ({
    key, currency: group.currency, previous: totals(group.before), current: totals(group.after),
    changes: campaignChanges(group.before, group.after),
  }));
}
