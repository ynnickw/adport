import { SkeletonRows } from './feedback';
import { DashboardPageHeader } from './ui';

export function RouteLoading({ title, label, layout = 'list' }: { title?: string; label: string; layout?: 'list' | 'grid' | 'overview' }) {
  return <main className="page">
    {title ? <DashboardPageHeader title={title} /> : null}
    <span className="sr-only" role="status">{label}</span>
    {layout === 'overview' ? <div className="overview-performance" aria-hidden="true">
      <div className="overview-performance-head"><div><h2>Performance</h2><p>Campaign results for the selected period</p></div><span className="skeleton-line overview-filter-skeleton" /></div>
      <div className="metrics overview-metrics">{Array.from({ length: 4 }, (_, index) => <div className="metric" key={index}>
        <div className="metric-top"><span className="skeleton-line overview-icon-skeleton" /></div>
        <span className="skeleton-line overview-label-skeleton" /><span className="skeleton-line overview-value-skeleton" /><span className="skeleton-line overview-caption-skeleton" />
      </div>)}</div>
      <div className="card"><div className="card-head"><h2>Campaign activity</h2></div><SkeletonRows className="route-loading-rows" secondary /></div>
    </div> : layout === 'grid' ? <div className="route-loading-grid" aria-hidden="true">
      {[0, 1, 2, 3].map(index => <div className="skeleton-line" key={index} />)}
    </div> : <SkeletonRows className="skeleton-card route-loading-rows" secondary />}
  </main>;
}
