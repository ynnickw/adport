import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import AlertsPage from '@/app/dashboard/alerts/page';

const dashboard = vi.hoisted(() => vi.fn());
vi.mock('@/lib/monitoring/store', () => ({ monitoringDashboard: dashboard }));
vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: async () => ({ organizationId: 'project' }) }));
vi.mock('@/app/dashboard/projects/actions', () => ({ selectProjectAction: vi.fn() }));
vi.mock('@/app/dashboard/alerts/monitoring-manager', () => ({ MonitoringManager: () => <div>Loaded</div> }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('replaces an unresolved load with a retry that keeps the linked alert', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  dashboard.mockReturnValueOnce(new Promise(() => {}));
  const alert = '7742c851-3112-4728-882e-b25231d3cc14';
  const page = AlertsPage({ searchParams: Promise.resolve({ alert }) });
  await vi.advanceTimersByTimeAsync(8_000);
  const html = renderToStaticMarkup(await page);
  expect(html).toContain('Try again');
  expect(html).toContain(alert);
  expect(html).not.toContain('Loaded');
  expect(vi.getTimerCount()).toBe(0);
});

it('offers retry on a database timeout but propagates unexpected failures', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  dashboard.mockRejectedValueOnce(Object.assign(new Error('private details'), { code: 'QUERY_TIMEOUT' }));
  const html = renderToStaticMarkup(await AlertsPage({ searchParams: Promise.resolve({}) }));
  expect(html).toContain('Try again');
  expect(html).not.toContain('private details');
  dashboard.mockRejectedValueOnce(new Error('unexpected'));
  await expect(AlertsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('unexpected');
});

it('keeps only the requested date range on overview retry and gives provider reports more time', async () => {
  const { dashboardPage } = await import('@/app/dashboard/load');
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const stalled = (_props: { searchParams: Promise<Record<string, string>> }) => new Promise<React.ReactElement>(() => {});
  const params = { searchParams: Promise.resolve({ range: 'custom', from: '2026-11-18', to: '2026-11-20', token: 'private' }) };
  const overview = dashboardPage('/dashboard', 'Overview', stalled)(params);
  const report = dashboardPage('/dashboard/reports', 'Reports', stalled)(params);
  await vi.advanceTimersByTimeAsync(8_000);
  const html = renderToStaticMarkup(await overview);
  expect(html).toContain('2026-11-18');
  expect(html).not.toContain('private');
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(17_000);
  expect(renderToStaticMarkup(await report)).toContain('Try again');
  expect(vi.getTimerCount()).toBe(0);
});
