'use client';

import { Button } from '@/components/ui/controls';
import { DashboardPageHeader } from '@/components/ui/ui';

export default function DashboardError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <main className="page">
      <DashboardPageHeader title="We could not load this view" description="No change was sent to an ad platform. Try again, or check the connections of this project." />
      <div className="error-callout" role="alert">{error.digest ? `If this continues, contact support and mention reference ${error.digest}.` : 'If this continues, contact support.'}</div>
      <Button className="button" onClick={retry}>Try again</Button>
    </main>
  );
}
