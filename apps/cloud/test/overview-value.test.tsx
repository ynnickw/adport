import { renderToReadableStream } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import OverviewPage from '@/app/dashboard/page';

const mocks = vi.hoisted(() => ({ skipped: false, connections: vi.fn(), rows: vi.fn() }));
vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: async () => ({
  onboardingSkippedAt: mocks.skipped ? new Date() : null, role: 'owner', organizationId: 'project', userId: 'owner', organizationName: 'Northstar',
}) }));
vi.mock('@/app/dashboard/live-data', () => ({ LiveData: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/lib/assistants/assistant-connection', () => ({
  getAssistantConnectionStatus: async () => ({ authorized: true, verified: true, clientName: 'Claude', providers: ['google'], lastReadAt: new Date(Date.now() - 300000).toISOString() }),
}));
vi.mock('@/components/assistants/ask-assistant', () => ({ AskAssistant: (props: { clientName: string; lastRead: string }) => <p>{props.clientName} read {props.lastRead}</p> }));
vi.mock('@/lib/repository', () => ({
  listConnections: mocks.connections,
  countPendingOperations: async () => 8,
}));
vi.mock('@/lib/db', () => ({ db: () => mocks.rows }));
vi.mock('@/app/dashboard/overview-data', async original => ({
  ...await original<typeof import('@/app/dashboard/overview-data')>(),
  firstOpenFinding: async () => ({ total: 2, finding: { provider: 'google', title: 'Spend without conversions', recommendation: 'Review search terms for the Winter sale campaign before increasing its budget.' } }),
}));

async function renderOverview(provider: string, account: { provider: string; usable: boolean }) {
  mocks.connections.mockResolvedValue([{ provider, status: 'connected' }]);
  mocks.rows.mockResolvedValue([account]);
  const stream = await renderToReadableStream(await OverviewPage());
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll('<!-- -->', '');
}

it('shows the last confirmed connection read and a recommendation from open findings', async () => {
  const html = await renderOverview('google', { provider: 'google', usable: true });
  expect(html).toContain('8 changes waiting for approval');
  expect(html).toContain('Review findings (2)');
  expect(html).toContain('Claude read 5 minutes ago');
  expect(html).toContain('Spend without conversions');
  expect(html).toContain('Review search terms');
  expect(html).toContain('href="/dashboard/findings"');
});

it.each([
  { provider: 'gsc', account: { provider: 'gsc', usable: true }, title: 'Connect an ad platform', href: '/dashboard/connections' },
  { provider: 'google', account: { provider: 'gsc', usable: true }, title: 'Choose your ad accounts', href: '/dashboard/connections' },
  { provider: 'google', account: { provider: 'google', usable: false }, title: 'Enable account access to get started', href: '/dashboard/accounts' },
])('names the next step for a $provider connection with the account $account', async ({ provider, account, title, href }) => {
  const html = await renderOverview(provider, account);
  const step = html.slice(html.indexOf(title)).split('</section>')[0];
  expect(html).toContain(title);
  expect(step).toContain(`href="${href}"`);
});

it('resumes skipped onboarding at account selection for imported accounts', async () => {
  mocks.skipped = true;
  try {
    const html = await renderOverview('google', { provider: 'google', usable: false });
    expect(html).toContain('/onboarding?resume=1&amp;step=accounts');
  } finally { mocks.skipped = false; }
});
