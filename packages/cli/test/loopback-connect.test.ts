import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore } from '@adport/core';
import { Ga4Provider, SearchConsoleProvider } from '@adport/provider-analytics';
import { GtmProvider } from '@adport/provider-gtm';
import { PinterestAdsProvider } from '@adport/provider-pinterest';
import { SnapchatAdsProvider } from '@adport/provider-snapchat';
import { SpotifyAdsProvider } from '@adport/provider-spotify';
import { connectAnalytics } from '../src/connect/analytics.js';
import { connectGtm } from '../src/connect/gtm.js';
import { connectPinterest } from '../src/connect/pinterest.js';
import { connectSnapchat } from '../src/connect/snapchat.js';
import { connectSpotify } from '../src/connect/spotify.js';

const mocks = vi.hoisted(() => ({ question: vi.fn(), closePrompt: vi.fn(), closeServer: vi.fn(), startServer: vi.fn(), openBrowser: vi.fn(), exchange: vi.fn() }));
vi.mock('node:readline/promises', () => ({ default: { createInterface: () => ({ question: mocks.question, close: mocks.closePrompt }) } }));
vi.mock('../src/connect/oauth.js', () => ({ generateOAuthState: () => 'state-fixture', generatePkce: () => ({ challenge: 'challenge', verifier: 'verifier' }), startLoopbackServer: mocks.startServer, openInBrowser: mocks.openBrowser }));
vi.mock('@adport/provider-google', async importOriginal => ({ ...await importOriginal<typeof import('@adport/provider-google')>(), exchangeGoogleCode: async (input: unknown) => ({ refreshToken: await mocks.exchange(input) }) }));
vi.mock('@adport/provider-pinterest', async importOriginal => ({ ...await importOriginal<typeof import('@adport/provider-pinterest')>(), exchangePinterestCode: mocks.exchange }));
vi.mock('@adport/provider-snapchat', async importOriginal => ({ ...await importOriginal<typeof import('@adport/provider-snapchat')>(), exchangeSnapchatCode: mocks.exchange }));
vi.mock('@adport/provider-spotify', async importOriginal => ({ ...await importOriginal<typeof import('@adport/provider-spotify')>(), exchangeSpotifyCode: mocks.exchange }));

const providers = [
  { provider: 'pinterest', connect: connectPinterest, Provider: PinterestAdsProvider, host: 'localhost', port: 53686, callbackError: 'callback registered', refused: ['http://[::1]:53686/callback'] },
  { provider: 'snapchat', connect: connectSnapchat, Provider: SnapchatAdsProvider, host: '127.0.0.1', port: 53684, callbackError: 'loopback callback', refused: [] },
  { provider: 'spotify', connect: connectSpotify, Provider: SpotifyAdsProvider, host: '127.0.0.1', port: 53685, callbackError: 'loopback callback', refused: ['http://localhost:53685/callback'] },
];
const googleProviders = [
  { provider: 'ga4', connect: (input: Parameters<typeof connectGtm>[0]) => connectAnalytics('ga4', input), Provider: Ga4Provider },
  { provider: 'gsc', connect: (input: Parameters<typeof connectGtm>[0]) => connectAnalytics('gsc', input), Provider: SearchConsoleProvider },
  { provider: 'gtm', connect: connectGtm, Provider: GtmProvider },
];
const unsafeCallbacks = ['https://app.adport.dev/callback', 'http://evil.example:53699/callback', 'http://127.0.0.1/callback', 'http://127.0.0.1:53699/callback?extra=1', 'http://user:pass@127.0.0.1:53699/callback', 'http://127.0.0.1:53699/callback#fragment'];
let dir: string;
let lines: string[];
const io = { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line) };
beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(path.join(tmpdir(), 'adport-loopback-connect-'));
  vi.stubEnv('ADPORT_HOME', dir);
  mocks.question.mockReset().mockResolvedValueOnce('synthetic-client').mockResolvedValueOnce('');
  mocks.startServer.mockReset().mockResolvedValue({ waitForCode: Promise.resolve('synthetic-code'), close: mocks.closeServer });
  mocks.exchange.mockReset().mockResolvedValue('synthetic-refresh');
  for (const { provider, Provider } of [...providers, ...googleProviders]) {
    vi.stubEnv(`${provider.toUpperCase()}_CLIENT_ID`, '');
    vi.stubEnv(`${provider.toUpperCase()}_CLIENT_SECRET`, 'synthetic-secret');
    vi.stubEnv(`${provider.toUpperCase()}_REFRESH_TOKEN`, '');
    vi.spyOn(Provider.prototype, 'listAccounts').mockResolvedValue([{ provider, id: '7f4c1cc9-9a1d-4b65-b05c-46e5e33b6705', name: 'Test account', currency: 'EUR' }]);
  }
  lines = [];
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(dir, { recursive: true }); });

describe.each(providers)('$provider local connect wizard', ({ provider, connect, Provider, host, port, callbackError, refused }) => {
  const secretVariable = `${provider.toUpperCase()}_CLIENT_SECRET`;
  it('verifies accounts before storing, binds loopback with state, and never prints secrets', async () => {
    const redirectUri = `http://${host}:${port}/callback`;
    await connect({ openBrowser: true, io });
    expect(mocks.startServer).toHaveBeenCalledWith(host, 'state-fixture', port);
    expect(mocks.exchange).toHaveBeenCalledWith({ clientId: 'synthetic-client', clientSecret: 'synthetic-secret', code: 'synthetic-code', redirectUri });
    expect(new URL(mocks.openBrowser.mock.calls[0]![0]).searchParams.get('state')).toBe('state-fixture');
    expect((await new CredentialStore().get(provider))?.data).toMatchObject({ refresh_token: 'synthetic-refresh', redirect_uri: redirectUri });
    expect((await stat(path.join(dir, 'credentials.json'))).mode & 0o777).toBe(0o600);
    expect(lines.join('\n')).not.toMatch(/synthetic-secret|synthetic-refresh|synthetic-code/);
    expect(lines.join('\n')).toContain('Adport Cloud and its hosted OAuth broker are not used');
    expect(mocks.closeServer).toHaveBeenCalledOnce();
    expect(mocks.closePrompt).toHaveBeenCalledOnce();
  });
  it('honors --no-browser and a custom registered loopback port/path', async () => {
    mocks.question.mockReset().mockResolvedValueOnce('client').mockResolvedValueOnce('http://127.0.0.1:53699/custom');
    await connect({ openBrowser: false, io });
    expect(mocks.openBrowser).not.toHaveBeenCalled();
    expect(mocks.startServer).toHaveBeenCalledWith('127.0.0.1', 'state-fixture', 53699);
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ redirectUri: 'http://127.0.0.1:53699/custom' }));
  });
  it('reuses stored credentials without requesting an echoed secret', async () => {
    vi.stubEnv(secretVariable, '');
    await new CredentialStore().set({ provider, source: 'byo', data: { client_id: 'stored-id', client_secret: 'stored-secret', refresh_token: 'old-refresh' } });
    mocks.question.mockReset().mockResolvedValue('');
    await connect({ openBrowser: false, io });
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'stored-id', clientSecret: 'stored-secret' }));
    expect(mocks.question.mock.calls.every(([prompt]) => !String(prompt).toLowerCase().includes('secret'))).toBe(true);
  });
  it.each([...unsafeCallbacks, ...refused])('rejects non-local or unmatchable callback %s', async callback => {
    mocks.question.mockReset().mockResolvedValueOnce('client').mockResolvedValueOnce(callback);
    await expect(connect({ openBrowser: false, io })).rejects.toThrow(callbackError);
    expect(mocks.startServer).not.toHaveBeenCalled();
    expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it('does not overwrite a working connection if the fresh grant fails verification', async () => {
    const store = new CredentialStore();
    await store.set({ provider, source: 'byo', data: { client_id: 'old-id', client_secret: 'old-secret', refresh_token: 'working-refresh' } });
    vi.mocked(Provider.prototype.listAccounts).mockRejectedValue(new Error('403 allowlisting'));
    await expect(connect({ openBrowser: false, io })).rejects.toThrow('403');
    expect((await store.get(provider))?.data.refresh_token).toBe('working-refresh');
    expect(mocks.closeServer).toHaveBeenCalledOnce();
  });
  it('closes the listener after a failed exchange without persisting credentials', async () => {
    mocks.exchange.mockRejectedValue(new Error('OAuth failed'));
    await expect(connect({ openBrowser: false, io })).rejects.toThrow('OAuth failed');
    expect(mocks.closeServer).toHaveBeenCalledOnce();
    expect(mocks.closePrompt).toHaveBeenCalledOnce();
    expect(await new CredentialStore().get(provider)).toBeUndefined();
  });
  it('rejects missing client secret before starting authorization', async () => {
    vi.stubEnv(secretVariable, '');
    await expect(connect({ openBrowser: false, io })).rejects.toThrow(secretVariable);
    expect(mocks.startServer).not.toHaveBeenCalled();
  });
});

describe.each([...providers, ...googleProviders])('$provider app pairing', ({ provider, connect }) => {
  const prefix = provider.toUpperCase();
  beforeEach(() => new CredentialStore().set({ provider, source: 'byo', data: { client_id: 'stored-client', client_secret: 'stored-secret', refresh_token: 'old' } }));
  it('does not pair a new client id with the secret of the stored app', async () => {
    vi.stubEnv(`${prefix}_CLIENT_SECRET`, '');
    await expect(connect({ openBrowser: false, io })).rejects.toThrow(`${prefix}_CLIENT_SECRET`);
    expect(mocks.startServer).not.toHaveBeenCalled();
  });
  it('uses the environment app instead of mixing it with the stored one', async () => {
    vi.stubEnv(`${prefix}_CLIENT_ID`, 'environment-client');
    mocks.question.mockReset().mockResolvedValue('');
    await connect({ openBrowser: false, io });
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'environment-client', clientSecret: 'synthetic-secret' }));
  });
  it('uses the stored secret when the stored client id is typed and the environment holds another app', async () => {
    vi.stubEnv(`${prefix}_CLIENT_ID`, 'environment-client');
    mocks.question.mockReset().mockResolvedValueOnce('stored-client').mockResolvedValue('');
    await connect({ openBrowser: false, io });
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'stored-client', clientSecret: 'stored-secret' }));
  });
  it('uses a renewed environment secret for the stored app', async () => {
    mocks.question.mockReset().mockResolvedValue('');
    await connect({ openBrowser: false, io });
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'stored-client', clientSecret: 'synthetic-secret' }));
  });
});

describe('Pinterest scope choices', () => {
  it.each([false, true])('binds the explicit public/secret content choice to both OAuth steps (secret=%s)', async secretPins => {
    await connectPinterest({ openBrowser: true, pinManagement: true, secretPins, io });
    const scopes = new URL(mocks.openBrowser.mock.calls[0]![0]).searchParams.get('scope')!.split(',');
    expect(scopes).toHaveLength(secretPins ? 11 : 7);
    expect(scopes.includes('pins:write_secret')).toBe(secretPins);
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ pinManagement: true, secretPins }));
    expect(lines.join('\n')).toContain(secretPins ? 'permits access to private content' : 'Secret content requires --secret-pins separately');
  });
  it('keeps explicit catalog and secret Pin choices in both OAuth steps', async () => {
    await connectPinterest({ openBrowser: true, secretPins: true, catalogManagement: true, io });
    const scopes = new URL(mocks.openBrowser.mock.calls[0]![0]).searchParams.get('scope')!.split(',');
    expect(scopes).toHaveLength(13); expect(scopes).toContain('catalogs:write'); expect(scopes).toContain('pins:write_secret');
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ secretPins: true, catalogManagement: true }));
    expect(lines.join(' ')).toContain('Connecting does not create catalogs');
  });
});

describe('Pinterest stored permissions', () => {
  it('asks again for the permissions of the stored connection', async () => {
    await connectPinterest({ openBrowser: true, pinManagement: true, io });
    mocks.question.mockReset().mockResolvedValue('');
    await connectPinterest({ openBrowser: true, catalogManagement: true, io });
    await connectPinterest({ openBrowser: true, io });
    const scopes = new URL(mocks.openBrowser.mock.lastCall![0]).searchParams.get('scope')!;
    expect(scopes.split(',')).toEqual(['ads:read', 'ads:write', 'boards:read', 'boards:write', 'pins:read', 'pins:write', 'user_accounts:read', 'catalogs:read', 'catalogs:write']);
    expect(mocks.exchange).toHaveBeenLastCalledWith(expect.objectContaining({ pinManagement: true, catalogManagement: true }));
    expect((await new CredentialStore().get('pinterest'))?.data.scopes).toBe(scopes);
    expect(lines.join('\n')).toContain('asked for again');
  });
  it('names the options for an older connection without stored permissions', async () => {
    await new CredentialStore().set({ provider: 'pinterest', source: 'byo', data: { client_id: 'stored-client', client_secret: 'stored-secret', refresh_token: 'old' } });
    await connectPinterest({ openBrowser: true, io });
    expect(lines.join('\n')).toContain('does not say which permissions it has');
  });
});

describe('Snapchat scope and callback', () => {
  it('requests the marketing and offline conversion scopes', async () => {
    await connectSnapchat({ openBrowser: true, io });
    expect(new URL(mocks.openBrowser.mock.calls[0]![0]).searchParams.get('scope')).toBe('snapchat-marketing-api snapchat-offline-conversions-api');
  });
  it('reuses the custom callback of the matching stored app', async () => {
    await new CredentialStore().set({ provider: 'snapchat', source: 'byo', data: { client_id: 'stored-client', client_secret: 'stored-secret', refresh_token: 'old', redirect_uri: 'http://localhost:53698/snap' } });
    mocks.question.mockReset().mockResolvedValue('');
    await connectSnapchat({ openBrowser: false, io });
    expect(mocks.startServer).toHaveBeenCalledWith('localhost', 'state-fixture', 53698);
  });
});
