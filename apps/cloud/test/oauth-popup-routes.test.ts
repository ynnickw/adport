import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as start } from '@/app/api/oauth/[provider]/start/route';
import { GET as callback } from '@/app/api/oauth/[provider]/callback/route';
import { OAUTH_PROVIDERS } from '@/lib/types';
import { popupReturnPath } from '@/lib/connections/oauth-popup';
import { resetEnvForTests } from '@/lib/env';
import { PINTEREST_PIN_SCOPES, PINTEREST_SECRET_PIN_SCOPES, pinterestAuthorizationScopes } from '@adport/provider-pinterest';

const mocks = vi.hoisted(() => ({ session: vi.fn(), create: vi.fn(), consume: vi.fn(), exchange: vi.fn(), stage: vi.fn(), list: vi.fn(), adapter: vi.fn(), share: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/connections/provider-rollout', () => ({ providerAllowedForOrganization: () => true }));
vi.mock('@/lib/connections/provider-oauth', () => ({ oauthAdapter: mocks.adapter }));
vi.mock('@/lib/connections/account-selection', () => ({ stageAccountSelection: mocks.stage, getConnectionRevision: async () => undefined }));
vi.mock('@/lib/connections/platforms/apple-shared-login', () => ({ shareAppleGrant: mocks.share }));
vi.mock('@/lib/repository', () => ({ createOAuthTransaction: mocks.create, consumeOAuthTransaction: mocks.consume,
  recordAudit: vi.fn() }));
vi.mock('@/lib/runtime/runtime', () => ({ discoverProviderAccounts: async (_principal: unknown, _provider: unknown, credential: unknown) => ({ accounts: await mocks.list(), credential }) }));
const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv('ADPORT_CLOUD_BASE_URL', 'https://app.adport.test'); resetEnvForTests();
  mocks.session.mockResolvedValue({ userId: 'user', organizationId: 'org', role: 'owner' });
  mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: popupReturnPath(id, '/onboarding') });
  mocks.exchange.mockResolvedValue({ accessToken: 'secret' }); mocks.list.mockResolvedValue([]);
  mocks.adapter.mockImplementation((_provider, options) => ({ configured: () => true, codeParam: 'code', scopes: options?.redditConversions ? ['adsread', 'adsedit', 'adsdatadeletion', 'adsconversions'] : options?.googleDataManager ? ['https://www.googleapis.com/auth/adwords', 'https://www.googleapis.com/auth/datamanager'] : options?.pinterestSecretPins || options?.pinterestPinManagement || options?.pinterestCatalogManagement ? [...pinterestAuthorizationScopes({ secretPins: options?.pinterestSecretPins, pinManagement: options?.pinterestPinManagement, catalogManagement: options?.pinterestCatalogManagement })] : [], authorizationUrl: () => 'https://provider.test/authorize', exchange: mocks.exchange }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); resetEnvForTests(); });

describe('shared popup OAuth routes', () => {
  it('returns a same-tab TikTok reconnect to account selection and recovers start errors on Ad platforms', async () => {
    const context = { params: Promise.resolve({ provider: 'tiktok' }) };
    const request = new Request('https://app.adport.test/api/oauth/tiktok/start?organization_id=org&return_to=%2Fdashboard%2Fconnections');
    const response = await start(request, context);
    expect(response.headers.get('location')).toBe('https://provider.test/authorize');
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org', returnPath: '/dashboard/connections' }));

    mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections' });
    const result = await callback(new Request('https://app.adport.test/api/oauth/tiktok/callback?code=code&state=state'), context);
    expect(new URL(result.headers.get('location')!).pathname).toBe('/account-selection');
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ returnPath: '/dashboard/connections' }));

    mocks.session.mockRejectedValueOnce(new Error('private failure detail'));
    const failure = new URL((await start(request, context)).headers.get('location')!);
    expect(failure.pathname).toBe('/dashboard/connections');
    expect(failure.searchParams.get('error')).toBe('start');
  });

  it('binds Pinterest Pin permissions to the one-use transaction and ignores forged callback options', async () => {
    const context = { params: Promise.resolve({ provider: 'pinterest' }) };
    await start(new Request('https://app.adport.test/api/oauth/pinterest/start?pin_management=1'), context);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ provider: 'pinterest', pinterestPinManagement: true }));
    mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections', pinterestPinManagement: true });
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=verified'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: ['ads:read', 'ads:write', 'boards:read', 'boards:write', 'pins:read', 'pins:write', 'user_accounts:read'] }) }));
    mocks.stage.mockClear(); mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections' });
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=verified&pin_management=1'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: [] }) }));
    mocks.stage.mockClear(); mocks.exchange.mockRejectedValue(new Error('Scope not granted'));
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=verified'), context);
    expect(mocks.stage).not.toHaveBeenCalled();
  });
  it.each(['pinterest/start?pin_management=0', 'pinterest/start?pin_management=1&pin_management=1', 'meta/start?pin_management=1'])('rejects ambiguous or non-Pinterest Pin opt-in: %s', async suffix => {
    const response = await start(new Request(`https://app.adport.test/api/oauth/${suffix}`), { params: Promise.resolve({ provider: suffix.startsWith('meta') ? 'meta' : 'pinterest' }) });
    expect(response.status).toBe(400); expect(mocks.create).not.toHaveBeenCalled();
  });
  it('binds secret-content consent to the encrypted transaction and ignores callback scope escalation', async () => {
    const context = { params: Promise.resolve({ provider: 'pinterest' }) };
    await start(new Request('https://app.adport.test/api/oauth/pinterest/start?secret_pins=1'), context);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ provider: 'pinterest', pinterestSecretPins: true }));
    mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections', pinterestSecretPins: true });
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=bound'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: [...PINTEREST_SECRET_PIN_SCOPES] }) }));
    mocks.stage.mockClear();
    mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections', pinterestPinManagement: true });
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=bound&secret_pins=1'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: [...PINTEREST_PIN_SCOPES] }) }));
    mocks.stage.mockClear(); mocks.exchange.mockRejectedValue(new Error('Secret scope not confirmed'));
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=bound'), context);
    expect(mocks.stage).not.toHaveBeenCalled();
  });
  it.each(['pinterest/start?secret_pins=0', 'pinterest/start?secret_pins=1&secret_pins=1', 'meta/start?secret_pins=1'])('rejects ambiguous or foreign secret-content opt-in: %s', async suffix => {
    const response = await start(new Request(`https://app.adport.test/api/oauth/${suffix}`), { params: Promise.resolve({ provider: suffix.startsWith('meta') ? 'meta' : 'pinterest' }) });
    expect(response.status).toBe(400); expect(mocks.create).not.toHaveBeenCalled();
  });
  it('binds catalog permission to the one-use transaction, preserving secret Pin scopes and rejecting callback escalation', async () => {
    const context = { params: Promise.resolve({ provider: 'pinterest' }) };
    await start(new Request('https://app.adport.test/api/oauth/pinterest/start?catalog_management=1&secret_pins=1'), context);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ provider: 'pinterest', pinterestCatalogManagement: true, pinterestSecretPins: true }));
    mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections', pinterestCatalogManagement: true, pinterestSecretPins: true });
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=bound'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: [...PINTEREST_SECRET_PIN_SCOPES, 'catalogs:read', 'catalogs:write'] }) }));
    mocks.stage.mockClear(); mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections', pinterestSecretPins: true });
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=bound&catalog_management=1'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: [...PINTEREST_SECRET_PIN_SCOPES] }) }));
    mocks.stage.mockClear(); mocks.exchange.mockRejectedValue(new Error('Catalog scope missing'));
    await callback(new Request('https://app.adport.test/api/oauth/pinterest/callback?code=code&state=bound'), context);
    expect(mocks.stage).not.toHaveBeenCalled();
  });
  it.each(['pinterest/start?catalog_management=0', 'pinterest/start?catalog_management=1&catalog_management=1', 'meta/start?catalog_management=1'])('rejects ambiguous or foreign catalog opt-in: %s', async suffix => {
    const response = await start(new Request(`https://app.adport.test/api/oauth/${suffix}`), { params: Promise.resolve({ provider: suffix.startsWith('meta') ? 'meta' : 'pinterest' }) });
    expect(response.status).toBe(400); expect(mocks.create).not.toHaveBeenCalled();
  });
  it('binds the Google Data Manager opt-in to the server-side transaction and uses it on callback', async () => {
    const context = { params: Promise.resolve({ provider: 'google' }) };
    await start(new Request('https://app.adport.test/api/oauth/google/start?data_manager=1'), context);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google', googleDataManager: true }));
    mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections', googleDataManager: true });
    await callback(new Request('https://app.adport.test/api/oauth/google/callback?code=code&state=verified'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: ['https://www.googleapis.com/auth/adwords', 'https://www.googleapis.com/auth/datamanager'] }) }));
  });
  it('binds the Reddit conversion-events opt-in to the server-side transaction and uses it on callback', async () => {
    const context = { params: Promise.resolve({ provider: 'reddit' }) };
    await start(new Request('https://app.adport.test/api/oauth/reddit/start?conversions=1'), context);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ provider: 'reddit', redditConversions: true }));
    mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'secret', returnPath: '/dashboard/connections', redditConversions: true });
    await callback(new Request('https://app.adport.test/api/oauth/reddit/callback?code=code&state=verified'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: expect.arrayContaining(['adsconversions']) }) }));
  });
  it.each(['reddit/start?conversions=0', 'reddit/start?conversions=1&conversions=1', 'meta/start?conversions=1'])('rejects an ambiguous or non-Reddit conversion-events request: %s', async suffix => {
    const response = await start(new Request(`https://app.adport.test/api/oauth/${suffix}`), { params: Promise.resolve({ provider: suffix.startsWith('meta') ? 'meta' : 'reddit' }) });
    expect(response.status).toBe(400); expect(mocks.create).not.toHaveBeenCalled();
  });
  it('ignores forged callback scope options and preserves the old connection when exchange fails', async () => {
    const context = { params: Promise.resolve({ provider: 'google' }) };
    await callback(new Request('https://app.adport.test/api/oauth/google/callback?code=code&state=verified&data_manager=1'), context);
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: expect.objectContaining({ scopes: [] }) }));
    mocks.stage.mockClear(); mocks.exchange.mockRejectedValue(new Error('Scope not granted'));
    await callback(new Request('https://app.adport.test/api/oauth/google/callback?code=code&state=verified'), context);
    expect(mocks.stage).not.toHaveBeenCalled();
  });
  it.each(['google/start?data_manager=0', 'google/start?data_manager=1&data_manager=1', 'meta/start?data_manager=1'])('rejects an ambiguous or non-Google scope request: %s', async suffix => {
    const response = await start(new Request(`https://app.adport.test/api/oauth/${suffix}`), { params: Promise.resolve({ provider: suffix.startsWith('meta') ? 'meta' : 'google' }) });
    expect(response.status).toBe(400); expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(['', '&iss=https%3A%2F%2Fother.example', '&iss=https%3A%2F%2Fplatform.trygravity.ai&iss=other'])('rejects a missing, foreign or ambiguous Gravity issuer before token exchange', async suffix => {
    await callback(new Request('https://app.adport.test/api/oauth/gravity/callback?code=c&state=s' + suffix), { params: Promise.resolve({ provider: 'gravity' }) });
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(mocks.stage).not.toHaveBeenCalled();
  });
  it('rejects a callback for a different Matomo instance before exchanging any code', async () => {
    const context = { params: Promise.resolve({ provider: 'matomo' }) };
    mocks.consume.mockResolvedValue({ organizationId: 'org', verifier: 'v', returnPath: '/dashboard/analytics',
      matomoApplication: { url: 'https://analytics.example.test/shop', clientId: 'c', clientSecret: 's' } });
    const response = await callback(new Request('https://app.adport.test/api/oauth/matomo/callback?code=c&state=s&instance=another'), context);
    expect(new URL(response.headers.get('location')!).searchParams.has('error')).toBe(true);
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(mocks.stage).not.toHaveBeenCalled();
  });
  it.each(OAUTH_PROVIDERS.filter(provider => provider !== 'matomo'))('binds %s popup delivery to the server-side transaction', async provider => {
    const context = { params: Promise.resolve({ provider }) };
    const response = await start(new Request(`https://untrusted.test/api/oauth/${provider}/start?popup_id=${id}&return_to=%2Fonboarding${provider === 'posthog' ? '&posthog_region=eu' : ''}`), context);
    expect(response.headers.get('location')).toBe('https://provider.test/authorize');
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ returnPath: popupReturnPath(id, '/onboarding') }));
    const result = await callback(new Request(`https://untrusted.test/api/oauth/${provider}/callback?code=code&state=state${provider === 'gravity' ? '&iss=https%3A%2F%2Fplatform.trygravity.ai' : ''}`), context);
    const location = new URL(result.headers.get('location')!);
    expect(location.origin).toBe('https://app.adport.test'); expect(location.pathname).toBe('/oauth/provider-complete');
    expect(location.searchParams.get('popup_id')).toBe(id);
    expect(location.searchParams.get('next')).toMatch(/^\/account-selection\?selection_id=/);
    expect(location.toString()).not.toContain('secret');
    expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ returnPath: '/onboarding' }));
  });
  it('returns start failures to the popup without leaking exception details', async () => {
    mocks.session.mockRejectedValue(new Error('secret'));
    const result = await start(new Request(`https://app.adport.test/api/oauth/x/start?popup_id=${id}`), { params: Promise.resolve({ provider: 'x' }) });
    expect(result.headers.get('location')).toContain('/oauth/provider-complete?');
    expect(result.headers.get('location')).not.toContain('secret');
  });
  it.each([true, false])('keeps Analytics as the start-failure destination (popup: %s)', async popup => {
    mocks.session.mockRejectedValue(new Error('private failure detail'));
    const result = await start(new Request(`https://app.adport.test/api/oauth/ga4/start?return_to=%2Fdashboard%2Fanalytics${popup ? '&popup_id=' + id : ''}`), { params: Promise.resolve({ provider: 'ga4' }) });
    const location = new URL(result.headers.get('location')!);
    const destination = new URL(popup ? location.searchParams.get('next')! : location.href, location.origin);
    expect(destination.pathname).toBe('/dashboard/analytics');
    expect(destination.searchParams.get('error')).toBe('start');
    expect(location.toString()).not.toContain('private failure detail');
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('returns verification errors to the same popup and original screen', async () => {
    mocks.list.mockRejectedValue(new Error('Account verification failed'));
    const result = await callback(new Request('https://app.adport.test/api/oauth/x/callback?code=code&state=state'), { params: Promise.resolve({ provider: 'x' }) });
    const location = new URL(result.headers.get('location')!);
    expect(location.pathname).toBe('/oauth/provider-complete');
    expect(location.searchParams.get('next')).toBe('/onboarding?error=verify.x.read');
    expect(mocks.stage).not.toHaveBeenCalled();
  });
  it('hands a new Apple sign-in to the other projects even when account discovery fails', async () => {
    const credential = { refreshToken: 'secret', userDigest: 'digest' };
    mocks.exchange.mockResolvedValue(credential);
    mocks.list.mockRejectedValue(new Error('Apple Ads API error (HTTP 429)'));
    await callback(new Request('https://app.adport.test/api/oauth/apple/callback?code=code&state=state'), { params: Promise.resolve({ provider: 'apple' }) });
    expect(mocks.share).toHaveBeenCalledExactlyOnceWith('user', credential);
    expect(mocks.stage).not.toHaveBeenCalled();
  });
  it('ignores invalid popup IDs and retains same-tab redirects', async () => {
    await start(new Request('https://app.adport.test/api/oauth/x/start?popup_id=invalid'), { params: Promise.resolve({ provider: 'x' }) });
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ returnPath: '/dashboard/accounts?select_provider=x' }));
  });
});
