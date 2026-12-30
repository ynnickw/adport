'use client';

import type { BriefObjective, BriefView } from '@adport/core';

export const outcomes: Record<BriefObjective['outcome'], string> = {
  paying_customers: 'New paying customers', qualified_leads: 'Qualified leads', profitable_revenue: 'Profitable revenue',
  market_validation: 'Market validation', acquisition_payback: 'Acquisition payback', custom: 'Other outcome',
};

export function firstQuestion(brief: BriefView) {
  const next = brief.in_scope?.find(item => item.review_on);
  if (next) return 'What should we check for the review on ' + next.review_on + '?';
  const outcome = brief.objective?.outcome;
  if (outcome === 'paying_customers') return 'Which campaigns brought in new paying customers in the last 7 complete days?';
  if (outcome === 'qualified_leads') return 'Which campaigns generated qualified leads in the last 7 complete days?';
  const target = outcome && outcome !== 'custom' ? outcomes[outcome].toLowerCase() : 'the goals in our brief';
  return 'How did campaigns perform against ' + target + ' in the last 7 complete days?';
}

export async function requestBrief<T>(projectId: string, body: object) {
  const response = await fetch('/api/dashboard/brief?' + new URLSearchParams({ projectId }), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw Error(value.error || 'Could not load the brief. Try again.');
  return value as T;
}

const plain = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return 'None';
  if (Array.isArray(value)) return value.length ? value.map(plain).join('\n') : 'None';
  if (typeof value === 'object') return Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).filter(([, item]) => item != null && item !== '')
    .map(([key, item]) => key === 'outcome' ? outcomes[item as BriefObjective['outcome']] : key.replaceAll('_', ' ') + ' · ' + plain(item)).join(' · ');
  return value === 'None' ? '“None”' : String(value);
};
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, comparable(item)]));
  return value === '' ? null : value ?? null;
}
export function changes(before: object, after: object) {
  return Object.entries(after).filter(([key, value]) => key !== 'revision' && JSON.stringify(comparable(value)) !== JSON.stringify(comparable(Reflect.get(before, key))))
    .map(([key, value]) => ({ label: key.replaceAll('_', ' '), before: plain(Reflect.get(before, key)), after: plain(value) }));
}

export function Diff({ rows }: { rows: ReturnType<typeof changes> }) {
  if (!rows.length) return <p className="field-hint">No changes to save.</p>;
  return <dl className="brief-diff">{rows.map(row => <div key={row.label}><dt>{row.label}</dt>
    <dd><span>Current</span>{row.before}</dd><dd><span>Proposed</span>{row.after}</dd></div>)}</dl>;
}
