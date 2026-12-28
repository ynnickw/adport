import { DashboardPageHeader } from '@/components/ui/ui';

/** Keep retired reviewer sessions isolated without serving any demo data or tools. */
export function SyntheticReviewer() {
  return <main className="page">
    <DashboardPageHeader title="Workspace retired" description="This demo workspace is no longer available. Sign out and sign in with your real Adport account, then reconnect your agent." />
  </main>;
}
