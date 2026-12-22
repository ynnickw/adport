import type { ReactElement } from 'react';
import { Button } from '@/components/ui/controls';
import { Notice } from '@/components/ui/feedback';
import { DashboardPageHeader } from '@/components/ui/ui';
import { transientDatabaseCode } from '@/lib/database-errors';

const views = {
  '/dashboard/alerts': { title: 'Alerts & reports', message: 'We couldn’t load your alerts and reports.', keys: ['projectId', 'alert', 'report'] },
  '/dashboard/agents': { title: 'AI assistants', message: 'We couldn’t load your assistant connections.', keys: ['projectId', 'connection', 'kind', 'scope'] },
};

// A streamed request can already have sent HTTP 200 when a database read stalls.
// Bound the user-visible wait independently of the driver's cancellation timeout.
export async function withDashboardDeadline(render: Promise<ReactElement>, path: keyof typeof views, query: Record<string, unknown>) {
  const view = views[path];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), 8_000);
    });
    const result = await Promise.race([render, deadline]);
    if (result) return result;
    console.warn('Dashboard load timed out', path);
  } catch (error) {
    const code = transientDatabaseCode(error);
    if (!code) throw error;
    console.warn('Dashboard database unavailable', path, code);
  } finally {
    clearTimeout(timer);
  }
  return <main className="page">
    <DashboardPageHeader title={view.title} />
    <Notice tone="error" className="monitoring-notice">{view.message}</Notice>
    <form action={path} method="get">
      {Object.entries(query).map(([key, value]) => view.keys.includes(key) && typeof value === 'string' && value
        ? <input key={key} type="hidden" name={key} value={value} /> : null)}
      <Button type="submit" className="button">Try again</Button>
    </form>
  </main>;
}
