'use client';

import { useEffect, useState } from 'react';
import type { DateRange, ReportRow } from '@adport/core';
import type { DashboardReportSummary } from '@/lib/dashboard/report-summary';

export interface Summary {
  resolved_range?: DateRange;
  rows: ReportRow[];
  summary?: DashboardReportSummary;
  truncated?: boolean;
  warnings?: Array<{ provider: string; message: string }>;
}

export function useSummary(organizationId: string, rangeQuery: string) {
  const [result, setResult] = useState<{ query: string; data: Summary }>();
  const [failure, setFailure] = useState<{ query: string; message: string }>();
  const [attempt, setAttempt] = useState(0);
  const summary = result?.query === rangeQuery ? result.data : undefined;
  const error = failure?.query === rangeQuery ? failure.message : undefined;
  useEffect(() => {
    setFailure(undefined);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setFailure({ query: rangeQuery, message: 'Campaign data took too long to load. Retry the report or choose a shorter date range.' });
    }, 25_000);
    void fetch(`/api/dashboard/summary?organization_id=${organizationId}&${rangeQuery}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const body = await response.json() as Summary & { error?: string };
        if (!response.ok) throw new Error(body.error ?? 'Unable to load campaign data.');
        if (!controller.signal.aborted) setResult({ query: rangeQuery, data: body });
      }).catch((reason: unknown) => {
        if (!controller.signal.aborted) setFailure({ query: rangeQuery, message: reason instanceof Error ? reason.message : 'Unable to load campaign data.' });
      }).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [organizationId, rangeQuery, attempt]);

  return { summary, error, retry: () => { setFailure(undefined); setAttempt(current => current + 1); } };
}
