import { AdportError } from '@adport/core';
import { REDDIT_TOKEN_URL } from './client.js';

const AUTHORIZE_URL = 'https://www.reddit.com/api/v1/authorize';
export const REDDIT_ADS_SCOPES = 'adsread,adsedit,adsdatadeletion';
export const REDDIT_CONVERSIONS_SCOPE = 'adsconversions';

export function buildRedditAuthUrl(clientId: string, redirectUri: string, state: string, conversions = false): string {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    state,
    redirect_uri: redirectUri,
    duration: 'permanent',
    scope: conversions ? `${REDDIT_ADS_SCOPES},${REDDIT_CONVERSIONS_SCOPE}` : REDDIT_ADS_SCOPES,
  });
  return `${AUTHORIZE_URL}?${params}`;
}

export async function exchangeRedditCode(
  input: { clientId: string; clientSecret: string; code: string; redirectUri: string; userAgent: string; conversions?: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<{ refreshToken: string }> {
  const response = await fetchImpl(REDDIT_TOKEN_URL, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${input.clientId}:${input.clientSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': input.userAgent,
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code.replace(/#_$/, ''),
      redirect_uri: input.redirectUri,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  const data = (await response.json().catch(() => ({}))) as { refresh_token?: string; error?: string; scope?: string };
  if (!response.ok || !data.refresh_token) {
    // Reddit can answer HTTP 200 with only an error code, so name both.
    throw new AdportError(
      'PROVIDER_ERROR',
      `Reddit OAuth exchange failed (HTTP ${response.status}${data.error ? `, ${data.error}` : ''}): no usable refresh token. The previous connection was kept.`,
    );
  }
  if (input.conversions && !String(data.scope ?? '').split(/[\s,]+/).includes(REDDIT_CONVERSIONS_SCOPE)) {
    throw new AdportError('PROVIDER_ERROR', 'Reddit did not grant adsconversions. Check that your Reddit app may request it; the previous connection was kept.');
  }
  return { refreshToken: data.refresh_token };
}
