import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, DEFAULT_POLICY, PendingStore } from '@adport/core';
import { catalogGrant } from '@adport/provider-reddit';
const mocks = vi.hoisted(() => ({ policy: vi.fn(), inventory: vi.fn(), enabled: vi.fn(), credentials: vi.fn(), native: vi.fn(), storeGet: vi.fn(), storeList: vi.fn(), storeSet: vi.fn(), rotate: vi.fn(), pending: undefined as unknown, audit: undefined as unknown }));
vi.mock('@/lib/repository', () => ({ getOrganizationPolicy: mocks.policy, listOrganizationAdAccounts: mocks.inventory, loadEnabledAccountIds: mocks.enabled, loadProviderCredentials: mocks.credentials,
  PostgresPendingStore: class { constructor() { return mocks.pending as object; } }, PostgresAuditStore: class { constructor() { return mocks.audit as object; } } }));
vi.mock('@/lib/connections/platforms/reddit-catalog-access', () => ({ PostgresRedditCatalogAccessStore: class { canManage = true;canWrite = false;get = mocks.storeGet;list = mocks.storeList;compareAndSet = mocks.storeSet;authorize = mocks.storeGet; } }));
vi.mock('@/lib/connections/credential-rotation', () => ({ rotateProviderTokens: mocks.rotate }));
vi.mock('@/lib/connections/provider-oauth', () => ({ hydrateReddit: () => ({ accessToken: 'inert' }) }));
vi.mock('@adport/provider-reddit', async load => {
  const actual = await load<typeof import('@adport/provider-reddit')>();return { ...actual, RedditAdsClient: class { constructor(private options: { onRefreshToken(token: string): Promise<void> }) {} get = () => mocks.native(this.options); } };
});
import { createCatalogAccessRuntime } from '@/lib/connections/catalog-access-runtime';

const scope = { accountId: '123', businessId: '11111111-1111-1111-1111-111111111111', resourceId: '789', kind: 'catalog' as const }, principal = { organizationId: 'b310e750-d001-4427-8184-09bd05920e01', userId: 'owner', role: 'owner' as const, scopes: ['tools:read', 'connections:manage'] };
const directories: string[] = [];let current = catalogGrant(scope, 'write', 1);
beforeEach(async () => {
  vi.clearAllMocks();current = catalogGrant(scope, 'write', 1);const dir = await mkdtemp(join(tmpdir(), 'reddit-catalog-control-runtime-'));directories.push(dir);mocks.pending = new PendingStore(join(dir, 'pending'));mocks.audit = new AuditLog(join(dir, 'audit'));
  mocks.policy.mockResolvedValue(DEFAULT_POLICY);mocks.inventory.mockResolvedValue([{ provider: 'reddit', accountId: '123', enabled: false }]);mocks.enabled.mockResolvedValue({});mocks.credentials.mockResolvedValue({});mocks.storeGet.mockImplementation(async () => current);mocks.storeList.mockImplementation(async () => current.mode === 'none' ? [] : [current]);mocks.storeSet.mockImplementation(async (_scope, hash, mode) => { if (current.hash !== hash) throw new Error('stale');current = catalogGrant(scope, mode, current.revision + 1);return current; });
});
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });
describe('owner permission runtime stays separate from native operation runtimes', () => {
  it('lists and revokes on a disconnected advertiser without loading native credentials or calling Reddit', async () => {
    const runtime = await createCatalogAccessRuntime(principal, '123', 'reddit');expect(await runtime.registry.call('reddit_catalog_access', { account_id: '123' }, runtime.ctx)).toHaveProperty('grants.0.mode', 'write');
    const args = { account_id: '123', business_id: '11111111-1111-1111-1111-111111111111', catalog_id: '789', mode: 'none', expected_access_hash: current.hash }, preview = await runtime.registry.call('reddit_set_catalog_access', args, runtime.ctx) as { pending_operation_id: string };expect(current.mode).toBe('write');expect(await runtime.registry.call('reddit_set_catalog_access', { ...args, pending_operation_id: preview.pending_operation_id }, runtime.ctx)).toHaveProperty('result.applied', true);expect(current.mode).toBe('none');expect(mocks.credentials).not.toHaveBeenCalled();expect(mocks.native).not.toHaveBeenCalled();expect(mocks.enabled).not.toHaveBeenCalled();
  });
  it('stores a refreshed token only for the connection and the sign-in it was read from', async () => {
    const stored = { connectionId: 'connection', refreshToken: 'old' };
    mocks.enabled.mockResolvedValue({ reddit: new Set(['123']) });
    mocks.credentials.mockResolvedValue({ reddit: stored });
    mocks.native.mockImplementation(async options => { await options.onRefreshToken('rotated'); throw new Error('stop after the refresh'); });
    const runtime = await createCatalogAccessRuntime(principal, '123', 'reddit');
    await expect(runtime.registry.call('reddit_set_catalog_access', { account_id: '123', business_id: scope.businessId, catalog_id: '789', mode: 'read', expected_access_hash: current.hash }, runtime.ctx)).rejects.toThrow('catalog read failed');
    expect(mocks.rotate).toHaveBeenCalledWith({ organizationId: principal.organizationId, provider: 'reddit', connectionId: 'connection', expected: stored, tokens: { refreshToken: 'rotated' } });
  });
  it('cannot register native mutation tools and refuses enabling an inactive advertiser before credential lookup', async () => {
    const runtime = await createCatalogAccessRuntime(principal, '123', 'reddit');for (const name of ['reddit_update_catalog', 'reddit_create_campaign', 'reddit_api_read']) await expect(runtime.registry.call(name, {}, runtime.ctx)).rejects.toMatchObject({ code: 'UNKNOWN_TOOL' });
    await expect(runtime.registry.call('reddit_set_catalog_access', { account_id: '123', business_id: '11111111-1111-1111-1111-111111111111', catalog_id: '789', mode: 'read', expected_access_hash: current.hash }, runtime.ctx)).rejects.toThrow('Enable the advertiser');expect(mocks.credentials).not.toHaveBeenCalled();expect(mocks.native).not.toHaveBeenCalled();expect(mocks.storeSet).not.toHaveBeenCalled();
    await expect(runtime.registry.call('reddit_catalog_access', { account_id: '999' }, runtime.ctx)).rejects.toThrow('not active');
  });
  it.each([{ apiKeyId: 'owner-key' }, { clientId: 'owner-oauth' }, { role: 'member' as const }, { scopes: ['tools:read', 'tools:write'] }])('rejects non-session control authority %o before project reads', async patch => {
    await expect(createCatalogAccessRuntime({ ...principal, ...patch }, '123', 'reddit')).rejects.toThrow('signed-in project owner');expect(mocks.policy).not.toHaveBeenCalled();expect(mocks.inventory).not.toHaveBeenCalled();expect(mocks.credentials).not.toHaveBeenCalled();
  });
});
