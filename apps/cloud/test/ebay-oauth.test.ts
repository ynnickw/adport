import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetEnvForTests } from '@/lib/env';
import { oauthAdapter, oauthAvailability, revokeGrant } from '@/lib/cloud/provider-oauth';

// eBay consent and token wire format verified 2026-12 against
// https://developer.ebay.com/api-docs/static/oauth-consent-request.html and
// https://developer.ebay.com/api-docs/static/oauth-auth-code-grant-request.html.
const EBAY_ENV = { EBAY_CLIENT_ID: 'Adport-App-PRD', EBAY_CLIENT_SECRET: 'PRD-cert-secret', EBAY_RU_NAME: 'Adport-Adport-App-PRD-runame', EBAY_OAUTH_ENABLED: 'true', ADPORT_PROVIDER_TEST_ORGANIZATION_IDS: 'org-allowed' };
beforeEach(() => { for (const [key, value] of Object.entries(EBAY_ENV)) vi.stubEnv(key, value); resetEnvForTests(); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvForTests(); });

it('requires the enable switch, keyset and RuName and stays gated to allowlisted projects', () => {
  expect(oauthAvailability('org-allowed').ebay).toBe(true);
  expect(oauthAvailability('org-other').ebay).toBe(false);
  vi.stubEnv('EBAY_RU_NAME', undefined); resetEnvForTests();
  expect(oauthAvailability('org-allowed').ebay).toBe(false);
  vi.stubEnv('EBAY_RU_NAME', EBAY_ENV.EBAY_RU_NAME); vi.stubEnv('EBAY_OAUTH_ENABLED', 'false'); resetEnvForTests();
  expect(oauthAvailability('org-allowed').ebay).toBe(false);
  expect(() => oauthAdapter('ebay').authorizationUrl({ state: 's', challenge: 'c' })).toThrow(/not enabled/);
});

it('sends the seller to eBay consent with the RuName and Promoted Listings scopes', () => {
  const url = new URL(oauthAdapter('ebay').authorizationUrl({ state: 'state-value', challenge: 'unused' }));
  expect(url.origin + url.pathname).toBe('https://auth.ebay.com/oauth2/authorize');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: 'Adport-App-PRD', redirect_uri: 'Adport-Adport-App-PRD-runame', response_type: 'code', state: 'state-value',
    scope: 'https://api.ebay.com/oauth/api_scope/sell.marketing https://api.ebay.com/oauth/api_scope/sell.marketing.readonly https://api.ebay.com/oauth/api_scope/sell.account.readonly',
  });
  vi.stubEnv('EBAY_ENVIRONMENT', 'sandbox'); resetEnvForTests();
  expect(new URL(oauthAdapter('ebay').authorizationUrl({ state: 's', challenge: 'c' })).origin).toBe('https://auth.sandbox.ebay.com');
});

it('exchanges the code server-side and stores only the seller grant', async () => {
  const wire = vi.fn(async () => Response.json({ access_token: 'v^1.1#a', expires_in: 7200, refresh_token: 'v^1.1#r', refresh_token_expires_in: 47304000, token_type: 'User Access Token' }));
  vi.stubGlobal('fetch', wire);
  const grant = await oauthAdapter('ebay').exchange({ code: 'v^1.1#code', verifier: 'unused' });
  expect(grant).toEqual({ refreshToken: 'v^1.1#r', refreshTokenExpiresAt: expect.any(Number) });
  const [url, init] = wire.mock.calls[0]! as unknown as [string, RequestInit];
  expect(url).toBe('https://api.ebay.com/identity/v1/oauth2/token');
  expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ grant_type: 'authorization_code', code: 'v^1.1#code', redirect_uri: 'Adport-Adport-App-PRD-runame' });
  expect(JSON.stringify(grant)).not.toContain('cert-secret');
  await expect(revokeGrant('ebay', grant)).resolves.toBe(false);
});
