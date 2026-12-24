import { Suspense } from 'react';
import { db } from '@/lib/db';
import { withinReadDeadline } from '@/lib/read-deadline';
import { ReviewDock, type QueueEntry, type RecentEntry } from '@/components/dashboard/review-dock';

type ActivityProps = { projectId: string; pending?: QueueEntry[]; selected?: string };

export function ReviewActivity(props: ActivityProps) {
  return <Suspense fallback={null}><Activity {...props} /></Suspense>;
}

async function Activity({ projectId, pending, selected }: ActivityProps) {
  // Match History's applied filter. Per-item confirmations are not separate approvals.
  const sql = db();
  const [queue, recent] = await Promise.all([
    pending ?? withinReadDeadline(sql<QueueEntry[]>`
      select id, provider, coalesce(preview->>'summary', 'Review change') as summary, expires_at
      from public.pending_operations where organization_id = ${projectId}
        and consumed_at is null and expires_at > now()
      order by created_at desc limit 50`, 3000).catch(() => []),
    withinReadDeadline(sql<RecentEntry[]>`
      select provider, summary, created_at, count(*) over ()::int as count
      from public.audit_events where organization_id = ${projectId} and event = 'applied'
        and not coalesce(details ? 'change', false)
        and created_at >= date_trunc('day', now(), 'UTC')
      order by created_at desc, id desc limit 3`, 3000).catch(() => []),
  ]);
  return <ReviewDock pending={queue.slice().sort((a,b) => a.expiresAt.getTime() - b.expiresAt.getTime())} recent={recent} selected={selected} />;
}
