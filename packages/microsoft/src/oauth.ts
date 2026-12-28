import { AdportError } from '@adport/core';
import { MSADS_SCOPE, TOKEN_URL } from './client.js';

const AUTHORIZE_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';

export function buildMicrosoftAuthUrl(input: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  prompt: 'login' | 'select_account';
  scope?: string;
  responseMode?: 'query';
}): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    response_type: 'code',
    ...(input.responseMode ? { response_mode: input.responseMode } : {}),
    redirect_uri: input.redirectUri,
    scope: input.scope ?? MSADS_SCOPE,
    code_challenge: input.codeChallenge,
    code_challenge_method: 'S256',
    prompt: input.prompt,
    state: input.state,
  });
  return `${AUTHORIZE_URL}?${params}`;
}

/** Public clients (the CLI) send no secret. */
export async function exchangeMicrosoftCode(
  input: { clientId: string; clientSecret?: string; code: string; redirectUri: string; codeVerifier: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ refreshToken: string }> {
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: input.clientId,
      ...(input.clientSecret ? { client_secret: input.clientSecret } : {}),
      scope: MSADS_SCOPE,
      code: input.code,
      redirect_uri: input.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: input.codeVerifier,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  const data = (await response.json().catch(() => ({}))) as { refresh_token?: string; error?: string; error_description?: string };
  if (!response.ok || !data.refresh_token) {
    throw new AdportError(
      'PROVIDER_ERROR',
      `Microsoft OAuth exchange failed${data.error ? ` (${data.error})` : ''}: ${data.error_description ?? ''}`,
    );
  }
  return { refreshToken: data.refresh_token };
}
