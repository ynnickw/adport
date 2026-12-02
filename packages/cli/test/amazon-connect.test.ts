import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore } from '@adport/core';
import { AmazonAdsProvider } from '@adport/provider-amazon';
import { connectAmazon } from '../src/connect/amazon.js';

const mocks = vi.hoisted(() => ({ question: vi.fn(), closePrompt: vi.fn(), openBrowser: vi.fn(), exchange: vi.fn() }));
vi.mock('node:readline/promises', () => ({ default: { createInterface: () => ({ question: mocks.question, close: mocks.closePrompt }) } }));
vi.mock('../src/connect/oauth.js', () => ({ generateOAuthState: () => 'state-fixture', openInBrowser: mocks.openBrowser }));
vi.mock('@adport/provider-amazon', async importOriginal => ({ ...await importOriginal<typeof import('@adport/provider-amazon')>(), exchangeAmazonCode: mocks.exchange }));
let directory: string, lines: string[];
const io = { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line) };
const redirect = 'https://example.test/amazon/callback';
beforeEach(async () => {
  vi.clearAllMocks();
  directory = await mkdtemp(path.join(tmpdir(), 'adport-amazon-connect-'));
  for (const name of ['CLIENT_ID', 'REFRESH_TOKEN', 'REGION', 'REGIONS', 'REDIRECT_URI']) vi.stubEnv(`AMAZON_ADS_${name}`, '');
  vi.stubEnv('ADPORT_HOME', directory); vi.stubEnv('AMAZON_ADS_CLIENT_SECRET', 'synthetic-secret');
  mocks.question.mockReset().mockResolvedValueOnce('synthetic-client').mockResolvedValueOnce('eu').mockResolvedValueOnce(redirect)
    .mockResolvedValueOnce(`${redirect}?code=synthetic-code&scope=advertising%3A%3Acampaign_management&state=state-fixture`);
  mocks.exchange.mockReset().mockResolvedValue('Atzr|synthetic-refresh');
  vi.spyOn(AmazonAdsProvider.prototype, 'listAccounts').mockResolvedValue([{ provider: 'amazon', id: '999999999', name: 'Acme DE (DE)', currency: 'EUR' }]);
  lines = [];
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(directory, { recursive: true }); });

describe('Amazon Ads local onboarding', () => {
  it('binds state to the pasted HTTPS redirect and stores a verified grant with mode 0600', async () => {
    await connectAmazon({ openBrowser: true, io });
    const url = new URL(mocks.openBrowser.mock.calls[0]![0]);
    expect(url.origin + url.pathname).toBe('https://eu.account.amazon.com/ap/oa');
    expect(url.searchParams.get('state')).toBe('state-fixture');
    expect(url.searchParams.get('scope')).toBe('advertising::campaign_management');
    expect(mocks.exchange).toHaveBeenCalledWith({ clientId: 'synthetic-client', clientSecret: 'synthetic-secret', code: 'synthetic-code', redirectUri: redirect, region: 'eu' });
    expect((await new CredentialStore().get('amazon'))?.data).toEqual({ client_id: 'synthetic-client', client_secret: 'synthetic-secret', refresh_token: 'Atzr|synthetic-refresh', token_region: 'eu', redirect_uri: redirect });
    expect((await stat(path.join(directory, 'credentials.json'))).mode & 0o777).toBe(0o600);
    expect(lines.join('\n')).not.toMatch(/synthetic-secret|synthetic-code|synthetic-refresh/);
    expect(lines.join('\n')).toContain('999999999  Acme DE (DE)  EUR');
    expect(mocks.question.mock.calls.every(([prompt]) => !String(prompt).toLowerCase().includes('secret'))).toBe(true);
    expect(mocks.closePrompt).toHaveBeenCalledOnce();
  });

  it.each([
    ['a state mismatch', `${redirect}?code=c&state=other`, /state mismatch/],
    ['another return URL', 'https://evil.test/amazon/callback?code=c&state=state-fixture', /does not match/],
    ['a denied consent', `${redirect}?error=access_denied&state=state-fixture`, /not completed/],
  ])('rejects %s without exchanging the code', async (_label, pasted, message) => {
    mocks.question.mockReset().mockResolvedValueOnce('client').mockResolvedValueOnce('na').mockResolvedValueOnce(redirect).mockResolvedValueOnce(pasted);
    await expect(connectAmazon({ openBrowser: false, io })).rejects.toThrow(message);
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it('requires an HTTPS return URL and an environment secret', async () => {
    mocks.question.mockReset().mockResolvedValueOnce('client').mockResolvedValueOnce('na').mockResolvedValueOnce('http://127.0.0.1:8080/callback');
    await expect(connectAmazon({ openBrowser: false, io })).rejects.toThrow(/HTTPS/);
    vi.stubEnv('AMAZON_ADS_CLIENT_SECRET', '');
    mocks.question.mockReset().mockResolvedValue('client');
    await expect(connectAmazon({ openBrowser: false, io })).rejects.toThrow(/AMAZON_ADS_CLIENT_SECRET/);
  });

  it('imports an existing refresh token from the environment after verifying profiles', async () => {
    vi.stubEnv('AMAZON_ADS_CLIENT_ID', 'env-client'); vi.stubEnv('AMAZON_ADS_REFRESH_TOKEN', 'Atzr|env'); vi.stubEnv('AMAZON_ADS_REGIONS', 'na,eu');
    await connectAmazon({ openBrowser: false, io });
    expect(mocks.question).not.toHaveBeenCalled();
    expect((await new CredentialStore().get('amazon'))?.data).toEqual({ client_id: 'env-client', client_secret: 'synthetic-secret', refresh_token: 'Atzr|env', regions: 'na,eu' });
  });

  it('retains the previous working grant if profile discovery fails', async () => {
    const store = new CredentialStore();
    await store.set({ provider: 'amazon', source: 'byo', data: { client_id: 'old', client_secret: 'old-secret', refresh_token: 'Atzr|working' } });
    vi.mocked(AmazonAdsProvider.prototype.listAccounts).mockRejectedValue(new Error('HTTP 401'));
    await expect(connectAmazon({ openBrowser: false, io })).rejects.toThrow(/401/);
    expect((await store.get('amazon'))?.data.refresh_token).toBe('Atzr|working');
  });
});
