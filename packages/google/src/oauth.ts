import { AdportError, GOOGLE_TOKEN_URL } from '@adport/core';

export const GOOGLE_ADS_SCOPE = 'https://www.googleapis.com/auth/adwords';
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

export function buildGoogleAuthUrl(
  clientId: string,
  redirectUri: string,
  codeChallenge: string,
  state: string,
  scopes: readonly string[],
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });
  return `${AUTHORIZE_URL}?${params}`;
}

export async function exchangeGoogleCode(
  input: { clientId: string; clientSecret: string; code: string; redirectUri: string; codeVerifier: string; tokenUrl?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ refreshToken: string; accessToken: string; scopes: string[] }> {
  const response = await fetchImpl(input.tokenUrl ?? GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: input.codeVerifier,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  const data = (await response.json()) as { refresh_token?: string; access_token?: string; scope?: string; error?: string };
  if (!response.ok || !data.refresh_token || !data.access_token) {
    throw new AdportError(
      'PROVIDER_ERROR',
      `OAuth code exchange failed${data.error ? ` (${data.error})` : ''}. ` +
        'If no refresh_token was returned, revoke the app at myaccount.google.com/permissions and retry.',
    );
  }
  return { refreshToken: data.refresh_token, accessToken: data.access_token, scopes: data.scope?.split(/\s+/).filter(Boolean) ?? [] };
}
