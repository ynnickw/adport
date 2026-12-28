import { z } from 'zod';
import { AdportError } from '../errors.js';
import type { CredentialStore } from './store.js';

export interface OAuthCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  onRefreshToken?: (refreshToken: string) => Promise<void>;
}

/** Complete stored credentials, otherwise <PROVIDER>_CLIENT_ID, _CLIENT_SECRET and _REFRESH_TOKEN. A renewed refresh token is saved only to stored credentials. */
export async function resolveOAuthCredentials(provider: string, store: CredentialStore): Promise<OAuthCredentials | undefined> {
  const data = (await store.get(provider))?.data;
  if (data?.client_id && data.client_secret && data.refresh_token) return {
    clientId: data.client_id, clientSecret: data.client_secret, refreshToken: data.refresh_token,
    onRefreshToken: async refreshToken => {
      const latest = await store.get(provider);
      if (latest) await store.set({ provider, source: latest.source, data: { ...latest.data, refresh_token: refreshToken } });
    },
  };
  const prefix = provider.toUpperCase();
  const clientId = process.env[`${prefix}_CLIENT_ID`], clientSecret = process.env[`${prefix}_CLIENT_SECRET`], refreshToken = process.env[`${prefix}_REFRESH_TOKEN`];
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : undefined;
}

export const oauthTokenSchema = z.object({
  access_token: z.string().min(1), expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
});
export type OAuthToken = z.infer<typeof oauthTokenSchema>;

/** Token request of a platform that takes the app credentials in a Basic header. */
export async function requestOAuthToken<T extends OAuthToken>(
  provider: string,
  url: string,
  schema: z.ZodType<T>,
  credentials: { clientId: string; clientSecret: string },
  body: URLSearchParams,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(url, {
    method: 'POST', headers: {
      authorization: `Basic ${Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    }, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new AdportError('PROVIDER_ERROR', `${provider}: OAuth ${body.get('grant_type')} failed (HTTP ${response.status})`);
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', `${provider}: malformed OAuth response`);
  return parsed.data;
}

/** Keeps the access token until a minute before it expires, shares a running refresh and saves a rotated refresh token. */
export class OAuthGrant<T extends OAuthToken = OAuthToken> {
  token?: T & { expiresAt: number };
  private refreshing?: Promise<string>;

  constructor(
    public refreshToken: string,
    private readonly request: (refreshToken: string) => Promise<T>,
    private readonly onRefreshToken?: (refreshToken: string) => Promise<void>,
  ) {}

  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.access_token;
    this.refreshing ??= this.refresh().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    const token = await this.request(this.refreshToken);
    if (token.refresh_token && token.refresh_token !== this.refreshToken) {
      this.refreshToken = token.refresh_token;
      await this.onRefreshToken?.(token.refresh_token);
    }
    this.token = { ...token, expiresAt: Date.now() + token.expires_in * 1000 };
    return token.access_token;
  }
}

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Token refresh for every Google API. Each provider reads the answer itself, because their errors differ. */
export function refreshGoogleToken(credentials: Pick<OAuthCredentials, 'clientId' | 'clientSecret' | 'refreshToken'>, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
}
