import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import Briefing from '@/app/dashboard/briefing/page';
const mocks = vi.hoisted(() => ({ tenant: vi.fn(), report: vi.fn(), sql: vi.fn() }));
vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: mocks.tenant }));
vi.mock('@/lib/runtime/reads', () => ({ readReport: mocks.report }));
vi.mock('@/lib/db', () => ({ db: () => mocks.sql }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error('redirect ' + path); }, notFound: () => { throw new Error('not found'); } }));
const tenant = { userId: 'user', organizationId: 'project', organizationGroupId: 'company', organizationRole: 'owner', projects: [
  { id: 'project', organizationId: 'company', role: 'owner', name: 'Allowed' },
  { id: 'hidden', organizationId: 'company', archivedAt: new Date() },
  { id: 'foreign', organizationId: 'other' },
] };
it('blocks unauthorized comparisons and only loads active accessible projects in this organization', async () => {
  mocks.tenant.mockResolvedValueOnce({ ...tenant, organizationRole: 'viewer' }).mockResolvedValue(tenant);
  const searchParams = Promise.resolve({ agency: '1' });
  await expect(Briefing({ searchParams })).rejects.toThrow('not found');
  expect(mocks.report).not.toHaveBeenCalled();
  mocks.report.mockResolvedValue({ ok: true, warnings: [], data: { rows: [], truncated: false } });
  const element = await Briefing({ searchParams });
  const html = renderToStaticMarkup(element);
  expect(html).toContain('Allowed');
  expect(mocks.report).toHaveBeenCalledTimes(2);
  expect(mocks.report.mock.calls.every(([principal]) => principal.organizationId === 'project')).toBe(true);
});
it('only compares a retained project change and waits for complete dates', async () => {
  mocks.tenant.mockResolvedValue(tenant);
  mocks.report.mockClear();
  mocks.sql.mockResolvedValueOnce([]).mockResolvedValueOnce([{ createdAt: new Date(), summary: 'Test' }]);
  const searchParams = Promise.resolve({ change: '42' });
  await expect(Briefing({ searchParams })).rejects.toThrow('not found');
  expect(renderToStaticMarkup(await Briefing({ searchParams }))).toContain('Waiting for a full week');
  expect(mocks.report).not.toHaveBeenCalled();
});

it('redirects the old standalone briefing without running a report', async () => {
  mocks.report.mockClear();
  await expect(Briefing({ searchParams: Promise.resolve({}) })).rejects.toThrow('redirect /dashboard');
  expect(mocks.report).not.toHaveBeenCalled();
});
