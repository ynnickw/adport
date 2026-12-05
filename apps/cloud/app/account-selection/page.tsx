import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireDashboardTenant, canAdminister } from '@/lib/auth/dashboard-tenant';
import { getAccountSelection } from '@/lib/connections/account-selection';
import { accountSelectionPath } from '@/lib/connections/account-selection-path';

export const metadata = { title: 'Add accounts' };

// Existing OAuth callbacks and bookmarked selection links keep working.
export default async function SelectAccountsPage({ searchParams }: { searchParams: Promise<{ selection_id?: string }> }) {
  const tenant = await requireDashboardTenant();
  const { selection_id } = await searchParams;
  const id = z.string().uuid().safeParse(selection_id);
  const selection = canAdminister(tenant) && id.success
    ? await getAccountSelection({ ...tenant, scopes: [] }, id.data) : undefined;
  if (!selection) redirect(tenant.onboardingCompletedAt || tenant.onboardingSkippedAt
    ? '/dashboard/accounts?selection_unavailable=1'
    : '/onboarding?step=connect&selection_unavailable=1');
  redirect(accountSelectionPath(selection.id, selection.returnPath, !tenant.onboardingCompletedAt && !tenant.onboardingSkippedAt));
}
