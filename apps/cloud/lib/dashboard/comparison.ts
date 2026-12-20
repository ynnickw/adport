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

// Never turn absent campaigns or missing provider metrics into zero.
export function compareAccounts(before: ReportRow[], after: ReportRow[]) {
  const groups = new Map<string, { provider: string; account: string; currency?: string; before: ReportRow[]; after: ReportRow[] }>();
  for (const period of ['before', 'after'] as const) {
    for (const row of period === 'before' ? before : after) {
      const currency = row.currency && /^[A-Z]{3}$/.test(row.currency) ? row.currency : undefined;
      const key = JSON.stringify([row.provider, row.accountId, currency]);
      const group = groups.get(key) ?? { provider: row.provider, account: row.accountId, currency, before: [], after: [] };
      group[period].push(row);
      groups.set(key, group);
    }
  }
  return [...groups.values()].map(group => {
    const previous = totals(group.before);
    const current = totals(group.after);
    const flags = group.after.filter(row => (row.metrics.spend ?? 0) > 0 && row.metrics.conversions === 0)
      .sort((a, b) => b.metrics.spend! - a.metrics.spend!).map(row => ({ name: row.entity.name || row.entity.id, spend: row.metrics.spend! }));
    return { provider: group.provider, account: group.account, currency: group.currency, previous, current, flags };
  });
}
