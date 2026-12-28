import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { env, googleEnv } from '@/lib/env';
import { buildGoogleAuthUrl, exchangeGoogleCode as exchangeCode, GOOGLE_ADS_SCOPE, GOOGLE_DATA_MANAGER_SCOPE } from '@adport/provider-google';

type GoogleOAuthProvider = 'google' | 'gtm' | 'ga4' | 'gsc';
export function googleConfigured(provider: GoogleOAuthProvider = 'google'): boolean {
  const value = env();
  if ((provider === 'ga4' || provider === 'gsc') && (value.GOOGLE_ANALYTICS_CLIENT_ID || value.GOOGLE_ANALYTICS_CLIENT_SECRET)) {
    return Boolean(value.GOOGLE_ANALYTICS_CLIENT_ID && value.GOOGLE_ANALYTICS_CLIENT_SECRET);
  }
  return Boolean(value.GOOGLE_ADS_CLIENT_ID && value.GOOGLE_ADS_CLIENT_SECRET);
}

export function googleOAuthClient(provider: GoogleOAuthProvider) {
  const value = env();
  if (!googleConfigured(provider)) throw new Error('Google OAuth application is not configured.');
  const analytics = (provider === 'ga4' || provider === 'gsc') && Boolean(value.GOOGLE_ANALYTICS_CLIENT_ID);
  return { clientId: (analytics ? value.GOOGLE_ANALYTICS_CLIENT_ID : value.GOOGLE_ADS_CLIENT_ID)!,
    clientSecret: (analytics ? value.GOOGLE_ANALYTICS_CLIENT_SECRET : value.GOOGLE_ADS_CLIENT_SECRET)! };
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function googleRedirectUri(provider: GoogleOAuthProvider = 'google'): string {
  return new URL(`/api/oauth/${provider}/callback`, env().ADPORT_CLOUD_BASE_URL).toString();
}

export function buildGoogleAuthorizationUrl(input: { state: string; challenge: string }, requested: boolean | { provider: GoogleOAuthProvider; scopes: readonly string[] } = false): string {
  const options = typeof requested === 'boolean'
    ? { provider: 'google' as const, scopes: [GOOGLE_ADS_SCOPE, ...(requested ? [GOOGLE_DATA_MANAGER_SCOPE] : [])] }
    : requested;
  return buildGoogleAuthUrl(googleOAuthClient(options.provider).clientId, googleRedirectUri(options.provider), input.challenge, input.state, options.scopes);
}

export async function exchangeGoogleCode(code: string, verifier: string, provider: GoogleOAuthProvider = 'google'): Promise<{ refreshToken: string; accessToken: string; scopes: string[] }> {
  return exchangeCode({
    ...googleOAuthClient(provider),
    code,
    redirectUri: googleRedirectUri(provider),
    codeVerifier: verifier,
    tokenUrl: env().GOOGLE_OAUTH_TOKEN_URL,
  });
}

export async function revokeGoogleToken(refreshToken: string): Promise<void> {
  const response = await fetch(googleEnv().GOOGLE_OAUTH_REVOKE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken }),
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok && response.status !== 400) throw new Error(`Google token revocation failed (${response.status}).`);
}
