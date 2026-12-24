import { renderToReadableStream } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import OverviewPage from '@/app/dashboard/page';

vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: async () => ({
  role: 'owner', organizationId: 'project', userId: 'owner', organizationName: 'Northstar',
}) }));
vi.mock('@/lib/assistants/synthetic-reviewer', () => ({ isSyntheticReviewer: () => false }));
vi.mock('@/components/assistants/synthetic-reviewer', () => ({ SyntheticReviewer: () => null }));
vi.mock('@/components/dashboard/dashboard-navigation', () => ({ DashboardLink: 'a' }));
vi.mock('@/components/connections/pending-account-selections', () => ({ PendingAccountSelections: () => null }));
vi.mock('@/app/dashboard/live-data', () => ({ LiveData: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/lib/assistants/assistant-connection', () => ({
  getAssistantConnectionStatus: async () => ({ authorized: true, verified: true, clientName: 'Claude', providers: ['google'], lastReadAt: new Date(Date.now() - 300000).toISOString() }),
}));
vi.mock('@/components/assistants/ask-assistant', () => ({ AskAssistant: (props: { clientName: string; lastRead: string }) => <p>{props.clientName} read {props.lastRead}</p> }));
vi.mock('@/lib/repository', () => ({
  listConnections: async () => [{ provider: 'google', status: 'connected' }],
}));
vi.mock('@/app/dashboard/overview-data', () => ({
  overviewAccounts: async () => ({ hasInventory: true, providers: ['google'] }),
  pendingCount: async () => 8,
  firstOpenFinding: async () => ({ total: 2, finding: { provider: 'google', title: 'Spend without conversions', recommendation: 'Review search terms for the Winter sale campaign before increasing its budget.' } }),
}));

it('shows the last confirmed connection read and a recommendation from open findings', async () => {
  const stream = await renderToReadableStream(await OverviewPage());
  await stream.allReady;
  const html = (await new Response(stream).text()).replaceAll('<!-- -->', '');
  expect(html).toContain('8 changes waiting for approval');
  expect(html).toContain('Review findings (2)');
  expect(html).toContain('Claude read 5 minutes ago');
  expect(html).toContain('Spend without conversions');
  expect(html).toContain('Review search terms');
  expect(html).toContain('href="/dashboard/findings"');
});
