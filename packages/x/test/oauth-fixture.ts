import { createHmac } from 'node:crypto';
import { expect } from 'vitest';

type Call = { url: URL; init: RequestInit };
const percent = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export function auth(call: Call): Record<string, string> {
  return Object.fromEntries(new Headers(call.init.headers).get('authorization')!.replace(/^OAuth /, '').split(', ').map(pair => {
    const split = pair.indexOf('='); return [decodeURIComponent(pair.slice(0, split)), decodeURIComponent(pair.slice(split + 2, -1))];
  }));
}
export function verifySignature(call: Call, secrets: { consumerSecret: string; accessTokenSecret: string }) {
  const { oauth_signature: signature, ...oauth } = auth(call);
  const params = [...call.url.searchParams, ...Object.entries(oauth)].map(([k, v]) => [percent(k), percent(v)].join('=')).sort().join('&');
  const base = [call.init.method!, call.url.origin + call.url.pathname, params].map(percent).join('&');
  expect(signature).toBe(createHmac('sha1', `${percent(secrets.consumerSecret)}&${percent(secrets.accessTokenSecret)}`).update(base).digest('base64'));
  return oauth;
}
