import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@adport/core';
import { oauthAdapter, oauthAvailability, oauthRedirectUri } from '@/lib/connections/provider-oauth';
import { cloudProviderApp } from '@/lib/connections/provider-oauth-extra';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { describeProviderError } from '@/lib/connections/provider-errors';
import { platformOptions } from '@/app/dashboard/connections/connection-view';
import { GET as startOAuth } from '@/app/api/oauth/[provider]/start/route';
import { resetEnvForTests } from '@/lib/env';

const { createOAuthTransaction } = vi.hoisted(() => ({ createOAuthTransaction: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: async () => ({ organizationId: '11111111-1111-4111-8111-111111111111', userId: 'user', role: 'owner', scopes: [] }) }));

// Login with Amazon wire format verified 2026-12 against
// https://advertising.amazon.com/API/docs/en-us/guides/account-management/authorization/authorization-grants.
vi.mock('@/lib/connections/credential-rotation', () => ({ rotateProviderTokens: vi.fn(async () => {}) }));
vi.mock('@/lib/repository', () => {
  const repository = {
    getOrganizationPolicy: async () => DEFAULT_POLICY,
    listOrganizationAdAccounts: async () => [{ provider: 'amazon', accountId: '999999999', name: 'Acme US (US)', enabled: true, currency: 'USD' }],
    loadEnabledAccountIds: async () => ({ amazon: new Set(['999999999']) }),
    loadProviderCredentials: async () => ({ amazon: { connectionId: 'amazon-connection', refreshToken: 'Atzr|tenant' } }),
    PostgresAuditStore: class {}, PostgresPendingStore: class {}, PostgresFindingsStore: class {},
  };
  return { ...repository, createOAuthTransaction, loadProviderRuntimeState: async () => ({
    credentials: await repository.loadProviderCredentials(),
    enabledAccountIds: await repository.loadEnabledAccountIds(),
    inventory: await repository.listOrganizationAdAccounts(),
  }) };
});

beforeEach(() => {
  vi.stubEnv('ADPORT_CLOUD_BASE_URL', 'https://app.adport.test');
  vi.stubEnv('AMAZON_ADS_CLIENT_ID', 'amzn1.application-oa2-client.adport');
  vi.stubEnv('AMAZON_ADS_CLIENT_SECRET', 'amazon-app-secret');
  vi.stubEnv('AMAZON_ADS_OAUTH_ENABLED', 'false');
  resetEnvForTests();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); resetEnvForTests(); });

describe('Amazon Ads hosted OAuth', () => {
  it('requires the rollout switch and app credentials before any consent or exchange', async () => {
    const adapter = oauthAdapter('amazon');
    expect(adapter.configured()).toBe(false);
    expect(oauthAvailability().amazon).toBe(false);
    expect(() => adapter.authorizationUrl({ state: 'state', challenge: 'unused' })).toThrow(/not enabled/);
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    await expect(adapter.exchange({ code: 'code', verifier: 'unused' })).rejects.toThrow(/not enabled/);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubEnv('AMAZON_ADS_OAUTH_ENABLED', 'true'); resetEnvForTests();
    expect(adapter.configured()).toBe(true);
  });

  it('sends the campaign-management scope, state and hosted callback to the configured LwA region', () => {
    vi.stubEnv('AMAZON_ADS_OAUTH_ENABLED', 'true'); vi.stubEnv('AMAZON_ADS_OAUTH_REGION', 'eu'); resetEnvForTests();
    const url = new URL(oauthAdapter('amazon').authorizationUrl({ state: 'one-time-state', challenge: 'unused' }));
    expect(url.origin + url.pathname).toBe('https://eu.account.amazon.com/ap/oa');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'amzn1.application-oa2-client.adport', scope: 'advertising::campaign_management', response_type: 'code',
      redirect_uri: oauthRedirectUri('amazon'), state: 'one-time-state',
    });
    expect(url.href).not.toContain('amazon-app-secret');
  });

  it('stores only the tenant refresh token from the regional token exchange', async () => {
    vi.stubEnv('AMAZON_ADS_OAUTH_ENABLED', 'true'); resetEnvForTests();
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ access_token: 'Atza|access', token_type: 'bearer', expires_in: 3600, refresh_token: 'Atzr|tenant' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(oauthAdapter('amazon').exchange({ code: 'one-use-code', verifier: 'unused' })).resolves.toEqual({ refreshToken: 'Atzr|tenant' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.amazon.com/auth/o2/token');
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      grant_type: 'authorization_code', code: 'one-use-code', redirect_uri: oauthRedirectUri('amazon'),
      client_id: 'amzn1.application-oa2-client.adport', client_secret: 'amazon-app-secret',
    });
    expect(cloudProviderApp('amazon')).toEqual({ clientId: 'amzn1.application-oa2-client.adport', clientSecret: 'amazon-app-secret' });
    expect(await oauthAdapter('amazon').revoke({ refreshToken: 'Atzr|tenant' })).toBe(false);
  });

  it('reports a revoked grant as a reconnect error without exposing upstream text', async () => {
    vi.stubEnv('AMAZON_ADS_OAUTH_ENABLED', 'true'); resetEnvForTests();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'invalid_grant', error_description: 'secret-token-value' }, { status: 400 })));
    const error = await oauthAdapter('amazon').exchange({ code: 'one-use-code', verifier: 'unused' }).catch(error => error);
    expect(error.message).toMatch(/invalid_grant/);
    expect(error.message).not.toContain('secret-token-value');
    expect(describeProviderError(error)).not.toContain('secret-token-value');
  });
});

describe('Amazon Ads before approval', () => {
  it('is hidden from connections and refuses a direct authorization link while unconfigured', async () => {
    for (const [id, secret, enabled] of [[undefined, undefined, 'true'], ['client', undefined, 'true'], ['client', 'app-secret', 'false']] as const) {
      vi.stubEnv('AMAZON_ADS_CLIENT_ID', id); vi.stubEnv('AMAZON_ADS_CLIENT_SECRET', secret); vi.stubEnv('AMAZON_ADS_OAUTH_ENABLED', enabled); resetEnvForTests();
      expect(platformOptions('11111111-1111-4111-8111-111111111111', 'advertising').find(option => option.id === 'amazon')).toEqual({ id: 'amazon', available: false });
      const response = await startOAuth(new Request('https://app.adport.test/api/oauth/amazon/start') as never, { params: Promise.resolve({ provider: 'amazon' }) });
      expect(createOAuthTransaction).not.toHaveBeenCalled();
      expect(response.status).toBe(503);
    }
  });
});

describe('Amazon Ads tenant runtime', () => {
  it('registers the guarded Amazon module under active-account controls with the server-held app identity', async () => {
    const profile = { profileId: 999999999, countryCode: 'US', currencyCode: 'USD', timezone: 'America/Los_Angeles', accountInfo: { marketplaceStringId: 'ATVPDKIKX0DER', id: 'A3SELLER', type: 'seller', name: 'Acme US' } };
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://api.amazon.com/auth/o2/token') return Response.json({ access_token: 'Atza|access', expires_in: 3600, refresh_token: 'Atzr|tenant' });
      if (url === 'https://advertising-api.amazon.com/v2/profiles') return Response.json([profile]);
      if (url.endsWith('/v2/profiles')) return Response.json([]);
      throw new Error('Unexpected provider request');
    });
    vi.stubGlobal('fetch', fetchMock);
    const runtime = await createTenantRuntime({ organizationId: 'org', scopes: [] });
    const provider = runtime.ctx.providers.get('amazon');
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(provider.listAccounts()).resolves.toEqual([{ provider: 'amazon', id: '999999999', name: 'Acme US (US)', currency: 'USD', timezone: 'America/Los_Angeles', status: undefined }]);
    const refresh = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/auth/o2/token')) as unknown as [string, RequestInit];
    expect(new URLSearchParams(String(refresh[1].body)).get('client_secret')).toBe('amazon-app-secret');
    const names = runtime.registry.list().filter(tool => tool.namespace === 'amazon').map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining(['amazon_list_campaigns', 'amazon_report', 'amazon_set_campaign_status', 'amazon_set_budget', 'amazon_set_targeting_bids']));
    const operation = { provider: 'amazon', accountId: '123', tool: 'amazon_set_budget', kind: 'update' as const, payload: {} };
    await expect(provider.previewWrite(operation, { forcePausedCreation: true })).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    expect(() => runtime.ctx.authorizeToolCall!(runtime.registry.get('amazon_targeting'), { account_id: '123' })).toThrow(/not active/);
  });

  it('keeps Amazon behind the provider test allowlist', async () => {
    vi.stubEnv('ADPORT_PROVIDER_TEST_ORGANIZATION_IDS', 'owner-org'); resetEnvForTests();
    const runtime = await createTenantRuntime({ organizationId: 'other-org', scopes: [] });
    expect(runtime.ctx.providers.list()).toEqual([]);
  });
});
