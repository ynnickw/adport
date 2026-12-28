import { describe, expect, it, vi } from 'vitest';
import { defineTool, type AdProvider, type AnyToolDefinition, type CustomerListTarget, type NormalizedQuery } from '@adport/core';
import { z } from 'zod';
import { AccountScopedProvider, createAccountScopeAuthorizer } from '@/lib/connections/account-scope';

function provider(): AdProvider {
  return {
    id: 'google',
    capabilities: () => ({ serverDryRun: true }),
    listAccounts: vi.fn(async () => [
      { provider: 'google', id: '1234567890', name: 'Active' },
      { provider: 'google', id: '9999999999', name: 'Inactive' },
    ]),
    report: vi.fn(async (query: NormalizedQuery) => ({
      rows: (query.accountIds ?? []).map((accountId) => ({
        provider: 'google', accountId, entity: { level: 'campaign' as const, id: 'c1', name: 'Campaign' }, metrics: { spend: 1 },
      })),
    })),
    previewWrite: vi.fn(async () => ({ summary: 'preview', changes: [], coercions: [], budgetDeltas: [], serverValidated: true })),
    applyWrite: vi.fn(async () => ({ applied: true as const, resourceIds: ['c1'] })),
  };
}

describe('AccountScopedProvider', () => {
  it('enriches only authorized accounts without rediscovering the grant', async () => {
    const raw = provider();
    raw.accountMetadata = vi.fn(async () => ({ currency: 'EUR', timezone: 'Europe/Berlin' }));
    const scoped = new AccountScopedProvider(raw, new Set(['1234567890']), [
      { provider: 'google', id: '1234567890', name: 'Active' },
      { provider: 'google', id: '9999999999', name: 'Inactive' },
    ]);
    await expect(scoped.listAccounts()).resolves.toEqual([{ provider: 'google', id: '1234567890', name: 'Active', currency: 'EUR', timezone: 'Europe/Berlin' }]);
    expect(raw.accountMetadata).toHaveBeenCalledExactlyOnceWith('1234567890');
    expect(raw.listAccounts).not.toHaveBeenCalled();
  });
  it('keeps an account in the list when the platform refuses its details', async () => {
    const raw = provider();
    raw.accountMetadata = vi.fn(async id => {
      if (id === '1234567890') throw new Error('Google Ads API error (HTTP 404)');
      return { currency: 'EUR', timezone: 'Europe/Berlin' };
    });
    const accounts = [{ provider: 'google', id: '1234567890', name: 'Removed', currency: 'USD' }, { provider: 'google', id: '9999999999', name: 'Active' }];
    await expect(new AccountScopedProvider(raw, new Set(['1234567890', '9999999999']), accounts).listAccounts()).resolves.toEqual([
      accounts[0], { ...accounts[1], currency: 'EUR', timezone: 'Europe/Berlin' },
    ]);
  });
  it('filters broad reads to active accounts', async () => {
    const raw = provider();
    const scoped = new AccountScopedProvider(raw, new Set(['1234567890']), [
      { provider: 'google', id: '1234567890', name: 'Active' },
      { provider: 'google', id: '9999999999', name: 'Inactive' },
    ]);
    await expect(scoped.listAccounts()).resolves.toEqual([{ provider: 'google', id: '1234567890', name: 'Active' }]);
    expect(raw.listAccounts).not.toHaveBeenCalled();
    await scoped.report({ level: 'campaign', metrics: ['spend'], dateRange: 'last_7_days' });
    expect(raw.report).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['1234567890'] }));
  });

  it('rejects inactive account reads and writes before the provider call', async () => {
    const raw = provider();
    const scoped = new AccountScopedProvider(raw, new Set(['1234567890']));
    await expect(scoped.report({ accountIds: ['9999999999'], level: 'campaign', metrics: ['spend'], dateRange: 'last_7_days' }))
      .rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    await expect(scoped.previewWrite({ tool: 'google_set_budget', provider: 'google', accountId: '9999999999', kind: 'update', payload: {} }, { forcePausedCreation: true }))
      .rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    expect(raw.previewWrite).not.toHaveBeenCalled();
  });
  it('accepts every spelling of an active account that the policy engine accepts, and no other account', async () => {
    const scoped = new AccountScopedProvider(provider(), new Set(['1234567890']));
    const read = (accountId: string) => scoped.report({ accountIds: [accountId], level: 'campaign', metrics: ['spend'], dateRange: 'last_7_days' });
    for (const spelling of ['123-456-7890', 'customers/1234567890', ' 1234567890 ']) await expect(read(spelling)).resolves.toBeDefined();
    await expect(read('customers/9999999999')).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
  });
  it('preserves reads but rejects previews and applies involving a reporting-only account', async () => {
    const raw = provider();
    const scoped = new AccountScopedProvider(raw, new Set(['1234567890', '9999999999']), [], ['1234567890']);
    await scoped.report({ accountIds: ['1234567890'], level: 'campaign', metrics: ['spend'], dateRange: 'last_7_days' });
    expect(raw.report).toHaveBeenCalledOnce();
    for (const target of [{ accountId: '123-456-7890' }, { accountId: '9999999999', affectedAccountIds: ['1234567890'] }]) {
      const op = { tool: 'google_test_share', provider: 'google', ...target, kind: 'update' as const, payload: {} };
      await expect(scoped.previewWrite(op, { forcePausedCreation: true })).rejects.toThrow('reporting-only');
      await expect(scoped.applyWrite(op, { forcePausedCreation: true })).rejects.toThrow('reporting-only');
    }
    expect(raw.previewWrite).not.toHaveBeenCalled();
    expect(raw.applyWrite).not.toHaveBeenCalled();
  });

  it('opens customer lists only for accounts that may be changed', () => {
    const raw = provider(), customerLists = vi.fn(() => ({}) as CustomerListTarget);
    const scoped = new AccountScopedProvider({ ...raw, customerLists }, new Set(['1234567890', '5555555555']), [], ['5555555555']);
    expect(() => scoped.customerLists!('9999999999')).toThrow(/not active/);
    expect(() => scoped.customerLists!('5555555555')).toThrow('reporting-only');
    expect(customerLists).not.toHaveBeenCalled();
    scoped.customerLists!('1234567890'); expect(customerLists).toHaveBeenCalledExactlyOnceWith('1234567890');
    expect(new AccountScopedProvider(raw, new Set(['1234567890'])).customerLists).toBeUndefined();
  });

  it('checks every operation destination before provider preview and apply', async () => {
    const raw = provider(), scoped = new AccountScopedProvider(raw, new Set(['1234567890'])), operation = { tool: 'google_test_share', provider: 'google', accountId: '1234567890', affectedAccountIds: ['9999999999'], kind: 'update' as const, payload: {} };
    await expect(scoped.previewWrite(operation, { forcePausedCreation: true })).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });await expect(scoped.applyWrite(operation, { forcePausedCreation: true })).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });expect(raw.previewWrite).not.toHaveBeenCalled();expect(raw.applyWrite).not.toHaveBeenCalled();
  });
  it('rejects a preview that reaches an inactive account', async () => {
    const raw = provider(), scoped = new AccountScopedProvider(raw, new Set(['1234567890']));
    vi.mocked(raw.previewWrite).mockResolvedValue({ summary: 'Change', changes: [], coercions: [], budgetDeltas: [], serverValidated: false, affectedAccountIds: ['9999999999'] });
    await expect(scoped.previewWrite({ tool: 'google_test_share', provider: 'google', accountId: '1234567890', kind: 'update', payload: {} }, { forcePausedCreation: true })).rejects.toThrow('9999999999 is not active');
  });
});

describe('createAccountScopeAuthorizer', () => {
  const googleTool = { name: 'google_gaql', namespace: 'google' } as AnyToolDefinition;

  it('normalizes Google account ids while guarding concrete provider tools', () => {
    const authorize = createAccountScopeAuthorizer({ google: new Set(['1234567890']) });
    expect(() => authorize(googleTool, { customer_id: '123-456-7890' })).not.toThrow();
    expect(() => authorize(googleTool, { customer_id: '999-999-9999' })).toThrow(/not active/);
  });
  it('checks the selected provider for shared campaign tools even when the account is enabled elsewhere', () => {
    const authorize = createAccountScopeAuthorizer({ google: new Set(['1234567890']), meta: new Set(['999']) });
    const shared = defineTool({
      name: 'campaign_set_status', namespace: 'campaigns', sourceProviders: ['google', 'meta'],
      description: 'Shared campaign test', input: z.object({ provider: z.string(), account_id: z.string() }),
      handler: async () => ({}),
    });
    expect(() => authorize(shared, { provider: 'google', account_id: '123-456-7890' })).not.toThrow();
    expect(() => authorize(shared, { provider: 'meta', account_id: '1234567890' })).toThrow(/not active/);
  });
  it('uses shared schema metadata for read/write destination authorization', () => {
    const authorize = createAccountScopeAuthorizer({ tiktok: new Set(['111', '222']) }), tool = defineTool({ name: 'tiktok_audience_sharing_context', namespace: 'tiktok', description: 'Synthetic scope fixture', input: z.object({ account_id: z.string(), shared_advertiser_ids: z.array(z.string()).optional(), shared_advertiser_id: z.string().optional() }), additionalAccountInputs: ['shared_advertiser_ids'], annotations: { readOnly: true }, handler: async () => ({}) });
    expect(() => authorize(tool, { account_id: '111', shared_advertiser_ids: ['222'] })).not.toThrow();expect(() => authorize(tool, { account_id: '111', shared_advertiser_ids: ['333'] })).toThrow(/not active/);
    expect(() => authorize({ ...tool, additionalAccountInputs: ['shared_advertiser_id'] }, { account_id: '111', shared_advertiser_id: '333' })).toThrow(/not active/);
  });
});
