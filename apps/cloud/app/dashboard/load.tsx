import type { ReactElement } from 'react';
import { Button } from '@/components/ui/controls';
import { Notice } from '@/components/ui/feedback';
import { DashboardPageHeader } from '@/components/ui/ui';
import { transientDatabaseCode } from '@/lib/database-errors';
import { ReadTimeout, withinReadDeadline } from '@/lib/read-deadline';

const reportDeadlines: Record<string, number> = {
  '/dashboard/briefing': 45_000, // Two consecutive reporting windows.
  '/dashboard/reports': 25_000,
};
const range = ['range', 'from', 'to'];
const selection = ['select_provider', 'selection_id'];
const retryKeys: Record<string, string[]> = {
  '/dashboard': range,
  '/dashboard/reports': range,
  '/dashboard/accounts': selection,
  '/dashboard/analytics': selection,
  '/dashboard/alerts': ['projectId', 'alert', 'report'],
  '/dashboard/agents': ['projectId', 'connection', 'kind', 'scope'],
  '/dashboard/approvals': ['projectId', 'review'],
  '/dashboard/assets': ['project_id'],
  '/dashboard/audit': ['show', 'older', 'newer'],
  '/dashboard/billing': ['projectId', 'plan', 'intent', 'billing', 'view', 'checkout'],
  '/dashboard/brief': ['projectId'],
  '/dashboard/briefing': ['change', 'agency'],
  '/dashboard/integrations': ['slack'],
  '/dashboard/policies': ['setup', 'return_to'],
};

// Layouts persist on client navigation, so the page needs its own deadline.
// Provider-backed reports get longer than database-only dashboard reads.
export function dashboardPage<Args extends [props?: { searchParams?: Promise<Record<string, unknown>> }]>(path: string, title: string, render: (...args: Args) => Promise<ReactElement>) {
  return async function Page(...args: Args) {
    return withDashboardDeadline(render(...args), path, args[0]?.searchParams, title);
  };
}

export async function withDashboardDeadline(render: Promise<ReactElement>, path: string,
  query?: Record<string, unknown> | Promise<Record<string, unknown>>, title?: string) {
  const timeout = title ? reportDeadlines[path] ?? 8_000 : 8_000;
  try {
    return await withinReadDeadline(render, timeout);
  } catch (error) {
    const code = error instanceof ReadTimeout ? 'deadline' : transientDatabaseCode(error);
    if (!code) throw error;
    console.warn('Dashboard load failed', title ? 'page' : 'layout', path, code);
  }
  const keys = retryKeys[path] ?? [];
  return <main className="page">
    <DashboardPageHeader title={title ?? 'Dashboard'} />
    <Notice tone="error" className="monitoring-notice">This is taking longer than expected. Try loading the page again.</Notice>
    <form action={path} method="get">
      {Object.entries(await query ?? {}).map(([key, value]) => keys.includes(key) && typeof value === 'string' && value
        ? <input key={key} type="hidden" name={key} value={value} /> : null)}
      <Button type="submit" className="button">Try again</Button>
    </form>
  </main>;
}
