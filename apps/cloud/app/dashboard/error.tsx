'use client';

import { Button } from '@/components/ui/controls';

export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>We could not load this view</h1>
          <p className="subhead">No provider operation was applied. Retry, or check the connections for this organization.</p>
        </div>
      </div>
      <div className="error-callout" role="alert">{error.message}</div>
      <Button className="button" onClick={reset}>Try again</Button>
    </main>
  );
}
