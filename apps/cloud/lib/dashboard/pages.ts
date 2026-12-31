type Layout = 'grid' | 'list' | 'overview';

/** Every page with its own entry in the sidebar. The sidebar, the header and the loading state share one name. */
export const DASHBOARD_PAGES = {
  '': 'Overview', '/reports': 'Campaign report', '/findings': 'Findings', '/alerts': 'Alerts & reports',
  '/approvals': 'Approvals', '/audit': 'History', '/policies': 'Policies',
  '/agents': 'AI assistants', '/brief': 'Project brief', '/assets': 'Creative library',
  '/accounts': 'Ad accounts', '/connections': 'Ad platforms', '/analytics': 'Analytics & tracking',
  '/projects': 'Projects', '/organization': 'Organization', '/team': 'Project team', '/billing': 'Plan & billing', '/integrations': 'Integrations', '/developer': 'Developer', '/preferences': 'Account',
} as const;
export type DashboardPagePath = keyof typeof DASHBOARD_PAGES;

const names = new Set<string>(Object.values(DASHBOARD_PAGES));
export const isDashboardPage = (title: string) => names.has(title);

const layouts: Partial<Record<DashboardPagePath, Layout>> = { '': 'overview', '/assets': 'grid', '/billing': 'grid' };
/** The loading state of each route that a link can open right away. */
export const DASHBOARD_ROUTES: Record<string, [string, Layout]> = {
  ...Object.fromEntries((Object.entries(DASHBOARD_PAGES) as Array<[DashboardPagePath, string]>).map(([path, title]) => ['/dashboard' + path, [title, layouts[path] ?? 'list']])),
  '/dashboard/briefing': ['Compare results', 'list'],
  '/account-selection': ['Choose accounts', 'list'],
};
