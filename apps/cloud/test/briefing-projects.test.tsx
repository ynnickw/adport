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

it('identifies the edited campaign, labels the account fallback and withholds partial results', async () => {
  mocks.tenant.mockResolvedValue(tenant);
  const change = { createdAt: new Date('2026-06-10'), summary: 'Budget edit', provider: 'google', accountId: '123' };
  const report = (spend: number, truncated = false) => ({ ok: true, warnings: [], data: { truncated, rows: [
    { provider: 'google', accountId: '123', currency: 'EUR', entity: { level: 'campaign', id: '77', name: 'Brand Search' }, metrics: { spend, conversions: 14, clicks: 140 } },
    { provider: 'google', accountId: '123', currency: 'EUR', entity: { level: 'campaign', id: '88', name: 'Other' }, metrics: { spend: 700, conversions: 35, clicks: 350 } },
  ] } });
  async function render(campaignId: string | null, truncated = false) {
    mocks.sql.mockResolvedValueOnce([{ ...change, campaignId }]);
    mocks.report.mockResolvedValueOnce(report(280)).mockResolvedValueOnce(report(245, truncated));
    return renderToStaticMarkup(await Briefing({ searchParams: Promise.resolve({ change: '42' }) }));
  }
  const scoped = await render('77');
  expect(scoped).toContain('Brand Search');
  expect(scoped).toContain('-12.5%');
  expect(scoped).toContain('2026-06-11');
  const fallback = await render(null);
  expect(fallback).toContain('Whole account');
  expect(fallback).toContain('-3.6%');
  expect(await render('77', true)).toContain('Incomplete report');
});
