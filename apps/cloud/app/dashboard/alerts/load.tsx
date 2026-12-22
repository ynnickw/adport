import type { ReactElement } from 'react';
import { Button } from '@/components/ui/controls';
import { Notice } from '@/components/ui/feedback';
import { DashboardPageHeader } from '@/components/ui/ui';
import { transientDatabaseCode } from '@/lib/database-errors';

type AlertLink = { projectId?: string | null; alert?: string | null; report?: string | null };

// A streamed request can already have sent HTTP 200 when a database read stalls.
// Bound the user-visible wait independently of the driver's cancellation timeout.
export async function withAlertsDeadline(render: Promise<ReactElement>, link: AlertLink) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), 8_000);
    });
    const result = await Promise.race([render, deadline]);
    if (result) return result;
    console.warn('Alerts dashboard load timed out');
  } catch (error) {
    const code = transientDatabaseCode(error);
    if (!code) throw error;
    console.warn('Alerts dashboard database unavailable', code);
  } finally {
    clearTimeout(timer);
  }
  return <main className="page">
    <DashboardPageHeader title="Alerts & reports" />
    <Notice tone="error" className="monitoring-notice">We couldn’t load your alerts and reports.</Notice>
    <form action="/dashboard/alerts" method="get">
      {Object.entries(link).map(([key, value]) => value && /^[0-9a-f-]{36}$/i.test(value)
        ? <input key={key} type="hidden" name={key} value={value} /> : null)}
      <Button type="submit" className="button">Try again</Button>
    </form>
  </main>;
}
