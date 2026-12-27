import 'server-only';
import {
  AdportError,
  additionalAccountIds,
  toolProvider,
  type AcquisitionAnalytics,
  type AdProvider,
  type CopyTarget,
  type CustomerListTarget,
  type Account,
  type AnyToolDefinition,
  type NormalizedQuery,
  type WriteGuard,
  type WriteOperation,
} from '@adport/core';
import { usesAdAccountSlot } from './providers';
import type { CloudProvider } from '../types';

export function canonicalAccountId(provider: string, accountId: string): string {
  if (provider === 'google') return accountId.replaceAll('-', '');
  if (provider === 'meta') return accountId.replace(/^act_/, '');
  return accountId;
}

/** One key for an account, however the platform or the assistant writes its ID. */
export const accountKey = (provider: string, accountId: string) => `${provider}:${canonicalAccountId(provider, accountId)}`;

function assertAllowed(providerId: string, allowed: ReadonlySet<string>, accountId: string): void {
  const normalized = canonicalAccountId(providerId, accountId);
  if (![...allowed].some((value) => canonicalAccountId(providerId, value) === normalized)) {
    throw new AdportError(
      'POLICY_VIOLATION',
      `Account ${accountId} is not active for this Adport Cloud workspace. Enable it in ${usesAdAccountSlot(providerId) ? 'Accounts' : 'Analytics & tracking'} before using it.`,
      { provider: providerId, accountId },
    );
  }
}

/**
 * Provider-specific read tools keep their concrete provider type, so this
 * registry guard validates every explicit account argument before the tool's
 * handler can reach that provider. Broad core reads are additionally filtered
 * by AccountScopedProvider below.
 */
export function createAccountScopeAuthorizer(accountIds: Partial<Record<CloudProvider, Set<string>>>) {
  return (tool: AnyToolDefinition, input: Record<string, unknown>): void => {
    if (tool.namespace === 'core' || tool.namespace === 'mock') {
      const requested = Array.isArray(input.account_ids) ? input.account_ids.filter((value): value is string => typeof value === 'string') : [];
      for (const accountId of requested) {
        const allowedSomewhere = Object.entries(accountIds).some(([provider, allowed]) =>
          [...(allowed ?? [])].some((value) => canonicalAccountId(provider, value) === canonicalAccountId(provider, accountId)),
        );
        if (!allowedSomewhere) assertAllowed('cloud', new Set(), accountId);
      }
      return;
    }
    const platform = toolProvider(tool, input);
    const allowed = accountIds[platform as CloudProvider] ?? new Set<string>();
    const explicit = typeof input.account_id === 'string'
      ? input.account_id
      : typeof input.customer_id === 'string'
        ? input.customer_id
        : undefined;
    if (explicit) assertAllowed(platform, allowed, explicit);
    for (const id of additionalAccountIds(tool, input)) assertAllowed(platform, allowed, id);
  };
}

/** Restricts a real provider to the tenant's persisted active-account set. */
export class AccountScopedProvider implements AdProvider {
  readonly id: string;
  readonly acquisitionAnalytics?: AcquisitionAnalytics;
  readonly customerLists?: (accountId: string) => CustomerListTarget;
  readonly copies?: (accountId: string) => CopyTarget;

  constructor(private readonly provider: AdProvider, private readonly allowed: ReadonlySet<string>, private readonly accounts: readonly Account[] = [],
    private readonly reportingOnly: readonly string[] = []) {
    this.id = provider.id;
    const analytics = provider.acquisitionAnalytics;
    if (analytics) this.acquisitionAnalytics = {
      listGoals: accountId => { assertAllowed(this.id, this.allowed, accountId); return analytics.listGoals(accountId); },
      acquisitionReport: query => { assertAllowed(this.id, this.allowed, query.account_id); return analytics.acquisitionReport(query); },
    };
    if (provider.copies) this.copies = accountId => { this.assertWritable({ accountId }); return provider.copies!(accountId); };
    if (provider.customerLists) this.customerLists = accountId => { this.assertWritable({ accountId }); return provider.customerLists!(accountId); };
  }

  capabilities() { return this.provider.capabilities(); }

  firstEnabledId() { return this.allowed.values().next().value; }

  async listAccounts() {
    // Discovery is an OAuth-only operation. Never enumerate an entire grant
    // just to service a routine dashboard or MCP account-list request.
    const accounts = this.accounts.filter(account => this.allowed.has(account.id));
    return Promise.all(accounts.map(async account => ({
      ...account,
      ...(this.provider.accountMetadata ? await this.provider.accountMetadata(account.id) : {}),
    })));
  }

  async report(query: NormalizedQuery) {
    const accountIds = query.accountIds ?? [...this.allowed];
    for (const accountId of accountIds) assertAllowed(this.id, this.allowed, accountId);
    if (accountIds.length === 0) return { rows: [], truncated: false };
    return this.provider.report({ ...query, accountIds });
  }

  private assertWritable(operation: Pick<WriteOperation, 'accountId' | 'affectedAccountIds'>) {
    for (const id of [operation.accountId, ...operation.affectedAccountIds ?? []]) {
      assertAllowed(this.id, this.allowed, id);
      if (this.reportingOnly.some(value => canonicalAccountId(this.id, value) === canonicalAccountId(this.id, id))) {
        throw new AdportError('POLICY_VIOLATION', 'This account uses a legacy reporting-only slot. Free supports changes on two ad accounts. Disable another account or upgrade to edit all three.');
      }
    }
  }

  async previewWrite(operation: WriteOperation, guard: WriteGuard) {
    this.assertWritable(operation);
    return this.provider.previewWrite(operation, guard);
  }

  async applyWrite(operation: WriteOperation, guard: WriteGuard) {
    this.assertWritable(operation);
    return this.provider.applyWrite(operation, guard);
  }

  standardActions() { return this.provider.standardActions?.() ?? {}; }
}
