import 'server-only';
import { randomUUID } from 'node:crypto';
import { POSTHOG_CLOUD_HOSTS, POSTHOG_READ_SCOPES, PostHogClient, PostHogProvider, type PostHogRegion } from '@adport/provider-posthog';
import { env } from '@/lib/env';
import { requestGrantTokens } from '../hosted-grant';
import type { OAuthAdapter } from '../provider-oauth';

export const POSTHOG_SCOPES: readonly string[] = POSTHOG_READ_SCOPES;
export function isPostHogRegion(value: unknown): value is PostHogRegion {
  return value === 'us' || value === 'eu';
}

/** Client ID Metadata Document. PostHog fetches it from the client_id URL; no client secret exists. */
export function posthogClientMetadata() {
  const origin = env().ADPORT_CLOUD_BASE_URL;
  return { client_id: new URL('/oauth/clients/posthog', origin).href, client_name: 'Adport', client_uri: new URL('/', origin).href,
    logo_uri: new URL('/icon.svg', origin).href,
    redirect_uris: [new URL('/api/oauth/posthog/callback', origin).href], grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], token_endpoint_auth_method: 'none', 'com.posthog': { scopes: [...POSTHOG_SCOPES] } };
}

const endpoint = (region: PostHogRegion, path: 'authorize' | 'token' | 'revoke') => `${POSTHOG_CLOUD_HOSTS[region]}/oauth/${path}/`;

/** Token endpoint for one region. PostHog may or may not rotate the refresh token; the caller persists the returned pair under a lock. */
export async function posthogTokens(region: PostHogRegion, values: Record<string, string>) {
  const { scopes, ...tokens } = await requestGrantTokens(endpoint(region, 'token'),
    new URLSearchParams({ ...values, client_id: posthogClientMetadata().client_id }), fetch, 'PostHog');
  // Read access is all Adport asks for. A grant without it, or with more, is refused.
  if (scopes && (POSTHOG_SCOPES.some(scope => !scopes.includes(scope)) || scopes.some(scope => !POSTHOG_SCOPES.includes(scope) && scope !== 'openid')))
    throw new Error('PostHog did not grant the requested read-only access. Reconnect and approve every read permission.');
  return { ...tokens, scopes: scopes ?? [...POSTHOG_SCOPES] };
}

export function posthogOAuth(region?: PostHogRegion): OAuthAdapter<'posthog'> {
  return { codeParam: 'code', scopes: [...POSTHOG_SCOPES],
    configured: () => env().POSTHOG_OAUTH_ENABLED === 'true',
    authorizationUrl({ state, challenge }) {
      if (!region) throw new Error('Choose the PostHog Cloud region before connecting.');
      const client = posthogClientMetadata();
      const url = new URL(endpoint(region, 'authorize'));
      // required_access_level=project makes the user pick projects; the token is limited to them (scoped_teams).
      url.search = new URLSearchParams({ client_id: client.client_id, redirect_uri: client.redirect_uris[0]!, response_type: 'code',
        scope: POSTHOG_SCOPES.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256', required_access_level: 'project' }).toString();
      return url.href;
    },
    async exchange({ code, verifier }) {
      if (!region) throw new Error('The PostHog region is missing. Restart the connection.');
      const client = posthogClientMetadata();
      const { projectIds, ...tokens } = await posthogTokens(region, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: client.redirect_uris[0]! });
      if (!projectIds?.length) throw new Error('Choose at least one PostHog project when approving Adport.');
      // Read each granted project once so a token that cannot reach them fails before it is stored.
      await new PostHogProvider(new PostHogClient({ host: region, accessToken: async () => tokens.accessToken, projectIds })).listAccounts();
      return { ...tokens, region, projectIds, grantId: randomUUID() };
    },
    async revoke(grant) {
      for (const [type, token] of [['refresh_token', grant.refreshToken], ['access_token', grant.accessToken]] as const) {
        const response = await fetch(endpoint(grant.region, 'revoke'), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token, token_type_hint: type, client_id: posthogClientMetadata().client_id }) });
        if (!response.ok) throw new Error('PostHog did not confirm revocation. Retry disconnecting.');
      }
      return true;
    },
  };
}
