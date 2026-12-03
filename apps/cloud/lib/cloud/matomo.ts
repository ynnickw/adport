import 'server-only';
import { fetch as fetchPublic } from 'undici';
import { AdportError } from '@adport/core';
import { MatomoClient, MatomoProvider, normalizeMatomoUrl, type MatomoCredentials, type MatomoBearerCredentials } from '@adport/provider-matomo';
import { hasPublicDnsName, publicDispatcher } from './public-network';

const dispatcher = publicDispatcher('Matomo');

export function hostedMatomoUrl(value: string): string {
  const url = new URL(normalizeMatomoUrl(value));
  if (!hasPublicDnsName(url)) {
    throw new AdportError('INVALID_INPUT', 'Enter the HTTPS domain of a publicly reachable Matomo instance.');
  }
  return normalizeMatomoUrl(url.href);
}

export function matomoFetch(input: string, init: { body: URLSearchParams; headers: Record<string, string>; method: 'POST'; redirect: 'error'; signal: AbortSignal }) {
  return fetchPublic(input, { ...init, dispatcher, headers: { ...init.headers, 'accept-encoding': 'identity' } });
}

export function createHostedMatomoProvider(credentials: MatomoCredentials | MatomoBearerCredentials) {
  hostedMatomoUrl(credentials.url);
  return new MatomoProvider(new MatomoClient(credentials, matomoFetch));
}
