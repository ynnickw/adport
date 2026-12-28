import { z } from 'zod';
import { AdportError, ConnectionError, noAnswer, unansweredBy } from '../errors.js';
import { asRecord } from '../json.js';
import type { CredentialStore } from './store.js';

export interface OAuthCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  onRefreshToken?: (refreshToken: string) => Promise<void>;
}

/** Saves renewed tokens to a stored connection. A connection that was removed or replaced after this process read it stays as it is. */
export function renewedTokenWriter(provider: string, store: CredentialStore, read: Record<string, string>): (tokens: Record<string, string>) => Promise<void> {
  let refreshToken = read.refresh_token;
  return async tokens => {
    const latest = await store.get(provider);
    if (!latest || latest.data.client_id !== read.client_id || latest.data.refresh_token !== refreshToken) return;
    await store.set({ provider, source: latest.source, data: { ...latest.data, ...tokens } });
    refreshToken = tokens.refresh_token ?? refreshToken;
  };
}

/** Complete stored credentials, otherwise <PROVIDER>_CLIENT_ID, _CLIENT_SECRET and _REFRESH_TOKEN. A renewed refresh token is saved only to stored credentials. */
export async function resolveOAuthCredentials(provider: string, store: CredentialStore): Promise<OAuthCredentials | undefined> {
  const data = (await store.get(provider))?.data;
  if (data?.client_id && data.client_secret && data.refresh_token) {
    const save = renewedTokenWriter(provider, store, data);
    return {
      clientId: data.client_id, clientSecret: data.client_secret, refreshToken: data.refresh_token,
      onRefreshToken: refreshToken => save({ refresh_token: refreshToken }),
    };
  }
  const prefix = provider.toUpperCase();
  const clientId = process.env[`${prefix}_CLIENT_ID`], clientSecret = process.env[`${prefix}_CLIENT_SECRET`], refreshToken = process.env[`${prefix}_REFRESH_TOKEN`];
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : undefined;
}

export const oauthTokenSchema = z.object({
  access_token: z.string().min(1), expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
});
export type OAuthToken = z.infer<typeof oauthTokenSchema>;

/**
 * What a token endpoint answered, or an error that says what to do. Only a refused grant needs a new sign-in. The rest of
 * the request never changes, so 400 with invalid_request or without an OAuth code also refuses the grant. A wrong app secret is 401:
 * https://learn.microsoft.com/linkedin/shared/authentication/programmatic-refresh-tokens
 * https://github.com/reddit-archive/reddit/wiki/OAuth2
 */
export async function oauthAnswer(
  platform: string,
  grantType: string,
  request: Promise<Pick<Response, 'ok' | 'status' | 'json'>>,
  appAdvice = `Check the client ID and client secret of the ${platform} app.`,
): Promise<unknown> {
  const response = await request.catch(unansweredBy(platform));
  const answer: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    if (answer === undefined) throw noAnswer(platform);
    return answer;
  }
  const { status } = response, { error } = asRecord(answer);
  const code = typeof error === 'string' && /^[a-z_]{1,64}$/.test(error) ? error : undefined;
  const busy = status === 429 || status >= 500;
  const ended = !busy && grantType !== 'client_credentials' && (code === 'invalid_grant' || code === 'interaction_required'
    || status === 400 && (typeof error !== 'string' || code === 'invalid_request'));
  const advice = busy ? 'Try again later.' : ended ? `The sign-in has expired or was revoked. Connect ${platform} again.` : appAdvice;
  throw new ConnectionError(`${platform} OAuth ${grantType} failed (HTTP ${status}${code ? `, ${code}` : ''}). ${advice}`,
    { http_status: status, ...(code ? { provider_code: code } : {}), ...(busy ? {} : { sign_in_ended: ended }) });
}

/** Token request of a platform that takes the app credentials in a Basic header. */
export async function requestOAuthToken<T extends OAuthToken>(
  platform: string,
  url: string,
  schema: z.ZodType<T>,
  credentials: { clientId: string; clientSecret: string },
  body: URLSearchParams,
  fetchImpl: typeof fetch,
): Promise<T> {
  const parsed = schema.safeParse(await oauthAnswer(platform, body.get('grant_type')!, fetchImpl(url, {
    method: 'POST', headers: {
      authorization: `Basic ${Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    }, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
  })));
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', `${platform}: malformed OAuth response`);
  return parsed.data;
}

/** Keeps the access token until a minute before it expires, shares a running refresh and saves a rotated refresh token. */
export class OAuthGrant<T extends OAuthToken = OAuthToken> {
  token?: T & { expiresAt: number };
  private refreshing?: Promise<string>;
  private unsaved = false;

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
      this.unsaved = true;
    }
    if (this.unsaved) {
      await this.onRefreshToken?.(this.refreshToken);
      this.unsaved = false;
    }
    this.token = { ...token, expiresAt: Date.now() + token.expires_in * 1000 };
    return token.access_token;
  }
}

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

const googleAccessSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().default(3600), scope: z.string().optional() });

/** Access token for a Google API, until a minute before it expires. */
export async function renewGoogleAccess(platform: string, credentials: Pick<OAuthCredentials, 'clientId' | 'clientSecret' | 'refreshToken'>, fetchImpl: typeof fetch): Promise<{ token: string; expiresAt: number; scopes?: string[] }> {
  const parsed = googleAccessSchema.safeParse(await oauthAnswer(platform, 'refresh_token', fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: 'refresh_token',
    }),
  })));
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', `${platform}: malformed OAuth response`);
  const { access_token: token, expires_in: seconds, scope } = parsed.data;
  return { token, expiresAt: Date.now() + (seconds - 60) * 1000, ...(scope !== undefined ? { scopes: scope.split(/\s+/).filter(Boolean) } : {}) };
}
