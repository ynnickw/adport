import { connectionErrorText } from '@/lib/connections/connection-error';
import { readBrief } from '@/lib/brief/store';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { getAccountSelection } from '@/lib/connections/account-selection';
import { canAdminister, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { getOnboardingState } from '@/lib/organizations/onboarding';
import { getAssistantConnectionStatus } from '@/lib/assistants/assistant-connection';
import { canWriteOnPlan, getOrganizationEntitlement } from '@/lib/billing/plans';
import { oauthAvailability } from '@/lib/connections/provider-oauth';
import { listConnections, listOrganizationAdAccounts } from '@/lib/repository';
import { CLOUD_PROVIDERS, isOAuthProvider } from '@/lib/types';
import { env } from '@/lib/env';
import { isSelfManaged } from '@/lib/deployment';
import type { OAuthProviderView } from '../dashboard/connections/provider-connections';
import { connectionView } from '../dashboard/connections/connection-view';
import { OnboardingFlow } from './onboarding-flow';
import { WorkspaceNamesForm } from './workspace-names-form';
import { ProjectSwitcher } from '@/components/organizations/project-switcher';
import { ProductAnalytics } from '@/components/product-analytics/product-analytics';
import { getOrganizationUsage } from '@/lib/billing/usage';
import { safeDashboardReturnPath } from '@/lib/auth/return-path';
import { SupportWidget } from '@/components/support/support-widget';
import { getAssistantListings } from '@/lib/assistants/assistant-listings.server';
import { UpgradeProvider } from '@/components/billing/upgrade-context';
import { upgradeBillingOptions } from '@/lib/billing/billing-options';

export const metadata = { title: 'Set up Adport' };
export const dynamic = 'force-dynamic';

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ connected?: string; accounts_saved?: string; access_enabled?: string; error?: string; return_to?: string; step?: string; resume?: string; selection_id?: string; selection_unavailable?: string }> }) {
  const tenant = await requireDashboardTenant();
  const [state, connections, accounts, entitlement, params, usage] = await Promise.all([
    getOnboardingState(tenant.organizationId),
    listConnections(tenant.organizationId, tenant.userId),
    listOrganizationAdAccounts(tenant.organizationId),
    getOrganizationEntitlement(tenant.organizationId),
    searchParams,
    getOrganizationUsage(tenant.organizationId),
  ]);
  const returnTo = safeDashboardReturnPath(params.return_to ?? null);
  if (((state.completedAt || state.skippedAt) && params.resume !== '1') || !canAdminister(tenant)) redirect(returnTo);
  const selectionId = z.string().uuid().safeParse(params.selection_id);
  const selection = selectionId.success ? await getAccountSelection({ ...tenant, scopes: [] }, selectionId.data) : undefined;
  const selectionUnavailable = params.selection_unavailable || (params.selection_id && !selection);
  const usableProviders = new Set(connections.filter(connection => connection.status === 'connected' && !connection.accountSelectionId).map(connection => connection.provider));
  const enabledAccounts = accounts.filter(account => account.enabled && usableProviders.has(account.provider));
  const requestedStep = params.step === 'connect' || params.step === 'accounts' || params.step === 'agent' ? params.step : undefined;
  const resumeStep = state.currentStep !== 'welcome' ? state.currentStep : enabledAccounts.length ? 'agent'
    : accounts.length || connections.some(connection => connection.status === 'connected' && connection.accountSelectionId) ? 'accounts' : 'connect';
  const currentProject = tenant.projects.find(project => project.id === tenant.organizationId);
  const workspace = currentProject?.defaultProjectId === tenant.organizationId && ['owner', 'admin'].includes(tenant.organizationRole)
    ? { organizationName: tenant.organizationGroupName, projectName: tenant.organizationName } : undefined;
  const initialStep = selection ? 'accounts' : requestedStep ?? resumeStep;
  const accountsEnabled = params.access_enabled === '1' && enabledAccounts.some(account => account.provider === params.accounts_saved);
  const initialAssistantStatus = !selection && (accountsEnabled || (!params.accounts_saved && !params.connected && (initialStep === 'agent' || initialStep === 'complete')))
    ? await getAssistantConnectionStatus({ ...tenant, scopes: [] }, state.selectedAgent ?? 'chatgpt').catch(() => undefined) : undefined;
  // An optional brief must never prevent finishing setup or reconnecting an account.
  const [brief, canEditBrief] = enabledAccounts.length ? await Promise.all([
    readBrief(tenant.organizationId).catch(() => undefined),
    canWriteOnPlan(entitlement.plan, tenant.organizationId, tenant.userId, tenant.role).catch(() => false),
  ]) : [];
  const availability = oauthAvailability(tenant.organizationId);
  const providers: OAuthProviderView[] = CLOUD_PROVIDERS.map(id => ({ id, available: isOAuthProvider(id) ? availability[id] : true }));
  return (
    <UpgradeProvider value={{ planId: entitlement.plan.id, canManageBilling: tenant.organizationRole === 'owner', projectId: tenant.organizationId, billingOptions: upgradeBillingOptions(entitlement) }}>
    <main className="onboarding-page">
      <ProductAnalytics key={tenant.userId} projectId={tenant.organizationId} noticeFirst>
      <OnboardingFlow key={JSON.stringify([tenant.organizationId, selection?.id, params.accounts_saved, params.access_enabled, params.connected, params.step === 'connect'])}
        organizationId={tenant.organizationId}
        projectName={tenant.organizationName}
        brief={brief} canEditBrief={canEditBrief} userId={tenant.userId}
        setupKind={usage.projects > 1 ? 'new_project' : 'first_project'}
        projectSwitcher={<ProjectSwitcher projects={tenant.projects} currentProjectId={tenant.organizationId}
          editNames={workspace ? <WorkspaceNamesForm {...workspace} projectId={tenant.organizationId} /> : undefined} />}
        resuming={params.resume === '1'}
        initialStep={initialStep}
        initialAgent={state.selectedAgent}
        initialAssistantStatus={initialAssistantStatus}
        baseUrl={env().ADPORT_CLOUD_BASE_URL.replace(/\/$/, '')}
        listings={getAssistantListings()}
        connectedProvider={selection?.provider ?? params.accounts_saved ?? params.connected}
        pendingSelection={selection ? { id: selection.id, provider: selection.provider, accounts: selection.accounts, pages: selection.pages, draft: selection.draft, initialPageIds: selection.initialPageIds, replacesInventory: selection.replacesInventory } : undefined}
        accountsSaved={Boolean(params.accounts_saved)}
        accountsEnabled={accountsEnabled}
        oauthError={connectionErrorText(params.error) ?? (selectionUnavailable ? 'This account selection is no longer available. Reconnect the platform to choose accounts again.' : undefined)}
        providers={providers}
        connections={connections.map(connectionView)}
        accounts={accounts.map((account) => ({
          provider: account.provider, accountId: account.accountId, name: account.name,
          currency: account.currency, status: account.status, enabled: account.enabled, reportingOnly: account.reportingOnly,
        }))}
        maxActiveAccounts={entitlement.plan.maxActiveAccounts}
        organizationActiveCount={usage.enabledAccounts}
        returnTo={returnTo}
      />
      {!isSelfManaged() ? <SupportWidget /> : null}
      </ProductAnalytics>
    </main>
    </UpgradeProvider>
  );
}
