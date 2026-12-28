import { DEFAULT_POLICY } from '@adport/core';

/** Replaces `@/lib/repository` for `createTenantRuntime`. Every account in the inventory is enabled. */
export function runtimeRepository(
  inventory: Array<{ provider: string; accountId: string; name: string; enabled?: boolean }>,
  loadProviderCredentials: (organizationId: string, includePendingSelection: boolean) => Promise<unknown>,
) {
  const enabledAccountIds: Record<string, Set<string>> = {};
  for (const { provider, accountId } of inventory) (enabledAccountIds[provider] ??= new Set()).add(accountId);
  return {
    getOrganizationPolicy: async () => DEFAULT_POLICY,
    loadProviderCredentials,
    loadProviderRuntimeState: async (organizationId: string) => ({
      credentials: await loadProviderCredentials(organizationId, false),
      enabledAccountIds,
      inventory,
    }),
    PostgresAuditStore: class {},
    PostgresPendingStore: class { async sweep() {} },
    PostgresFindingsStore: class {},
  };
}
