import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import OverviewPage from '@/app/dashboard/page';

vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: async () => ({
  role: 'owner', organizationId: 'project', userId: 'owner', organizationName: 'Northstar',
}) }));
vi.mock('@/lib/organizations/onboarding', () => ({ getOnboardingState: async () => ({ currentStep: 'complete' }) }));
vi.mock('@/lib/assistants/synthetic-reviewer', () => ({ isSyntheticReviewer: () => false }));
vi.mock('@/components/assistants/synthetic-reviewer', () => ({ SyntheticReviewer: () => null }));
vi.mock('@/components/dashboard/dashboard-navigation', () => ({ DashboardLink: 'a' }));
vi.mock('@/components/connections/pending-account-selections', () => ({ PendingAccountSelections: () => null }));
vi.mock('@/app/dashboard/live-data', () => ({ LiveData: () => null }));
vi.mock('@/lib/assistants/assistant-connection', () => ({
  getAssistantConnectionStatus: async () => ({ authorized: true, verified: true, clientName: 'Claude', providers: ['google'], lastReadAt: new Date(Date.now() - 300000).toISOString() }),
}));
vi.mock('@/lib/repository', () => ({
  listConnections: async () => [{ provider: 'google', status: 'connected' }],
  listOrganizationAdAccounts: async () => [{ provider: 'google', enabled: true }],
  listPendingOperations: async () => [],
  PostgresFindingsStore: class {
    async list({ status }: { status: string }) {
      return status === 'open' ? [{ provider: 'google', title: 'Spend without conversions', recommendation: 'Review search terms for the Winter sale campaign before increasing its budget.' }] : [];
    }
  },
}));

it('shows the last confirmed connection read and a recommendation from open findings', async () => {
  const html = renderToStaticMarkup(await OverviewPage());
  expect(html).toContain('Last read on this connection 5 minutes ago');
  expect(html).toContain('Spend without conversions');
  expect(html).toContain('Review search terms');
  expect(html).toContain('href="/dashboard/findings"');
  expect(html).toContain('What changed this week?');
});
