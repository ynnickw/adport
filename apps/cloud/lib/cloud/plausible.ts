import 'server-only';
import { fetch as fetchPublic } from 'undici';
import { AdportError } from '@adport/core';
import { PlausibleClient, PlausibleProvider, normalizePlausibleUrl, type PlausibleFetch } from '@adport/provider-plausible';
import { hasPublicDnsName, publicDispatcher } from './public-network';

const dispatcher = publicDispatcher('Plausible');

export function hostedPlausibleUrl(value: string | undefined): string {
  const url = normalizePlausibleUrl(value);
  if (!hasPublicDnsName(new URL(url))) throw new AdportError('INVALID_INPUT', 'Enter the HTTPS domain of a publicly reachable Plausible instance.');
  return url;
}

const plausibleFetch: PlausibleFetch = (input, init) =>
  fetchPublic(input, { ...init, dispatcher, headers: { ...init.headers, 'accept-encoding': 'identity' } });

/** Self-hosted instances are reached only through public addresses; Plausible Cloud uses the same guard. */
export function createHostedPlausibleProvider(credentials: { url: string; apiKey: string }) {
  return new PlausibleProvider(new PlausibleClient({ apiKey: credentials.apiKey, url: hostedPlausibleUrl(credentials.url) }, plausibleFetch));
}
