import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore } from '@adport/core';
import { EbayProvider } from '@adport/provider-ebay';
import { connectEbay } from '../src/connect/ebay.js';

const mocks = vi.hoisted(() => ({ question: vi.fn(), closePrompt: vi.fn(), openBrowser: vi.fn(), exchange: vi.fn() }));
vi.mock('node:readline/promises', () => ({ default: { createInterface: () => ({ question: mocks.question, close: mocks.closePrompt }) } }));
vi.mock('../src/connect/oauth.js', () => ({ generateOAuthState: () => 'state-fixture', openInBrowser: mocks.openBrowser }));
vi.mock('@adport/provider-ebay', async importOriginal => ({ ...await importOriginal<typeof import('@adport/provider-ebay')>(), exchangeEbayCode: mocks.exchange }));
let dir: string;
let lines: string[];
const io = { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line) };
const accepted = 'https://seller.example/ebay/accepted?state=state-fixture&code=v%5E1.1%23i%5E1%23code%3D&expires_in=299';
const answers = (...values: string[]) => { mocks.question.mockReset(); for (const value of values) mocks.question.mockResolvedValueOnce(value); };
beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(path.join(tmpdir(), 'adport-ebay-connect-'));
  vi.stubEnv('ADPORT_HOME', dir);
  for (const name of ['EBAY_CLIENT_ID', 'EBAY_RU_NAME', 'EBAY_ENVIRONMENT', 'EBAY_MARKETPLACE_IDS', 'EBAY_REFRESH_TOKEN']) vi.stubEnv(name, '');
  vi.stubEnv('EBAY_CLIENT_SECRET', 'synthetic-cert');
  answers('Seller-App-SBX', 'Seller-Seller-App-SBX-runame', 'sandbox', 'EBAY_US,ebay_de', accepted);
  mocks.exchange.mockReset().mockResolvedValue({ refreshToken: 'synthetic-refresh', refreshTokenExpiresAt: 1_900_000_000 });
  vi.spyOn(EbayProvider.prototype, 'listAccounts').mockResolvedValue([{ provider: 'ebay', id: 'EBAY_US', name: 'eBay US Promoted Listings', currency: 'USD' }]);
  lines = [];
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(dir, { recursive: true }); });

describe('eBay local connect wizard', () => {
  it('requests consent with the RuName and state, exchanges the decoded code and stores only after eligibility', async () => {
    await connectEbay({ openBrowser: true, io });
    const authUrl = new URL(mocks.openBrowser.mock.calls[0]![0]);
    expect(authUrl.origin).toBe('https://auth.sandbox.ebay.com');
    expect(Object.fromEntries(authUrl.searchParams)).toMatchObject({ client_id: 'Seller-App-SBX', redirect_uri: 'Seller-Seller-App-SBX-runame', state: 'state-fixture', response_type: 'code' });
    expect(mocks.exchange).toHaveBeenCalledWith({ clientId: 'Seller-App-SBX', clientSecret: 'synthetic-cert', ruName: 'Seller-Seller-App-SBX-runame', code: 'v^1.1#i^1#code=', environment: 'sandbox' });
    expect((await new CredentialStore().get('ebay'))?.data).toEqual({
      client_id: 'Seller-App-SBX', client_secret: 'synthetic-cert', refresh_token: 'synthetic-refresh', ru_name: 'Seller-Seller-App-SBX-runame',
      environment: 'sandbox', marketplaces: 'EBAY_US,EBAY_DE', refresh_token_expires_at: '1900000000',
    });
    expect((await stat(path.join(dir, 'credentials.json'))).mode & 0o777).toBe(0o600);
    expect(lines.join('\n')).not.toMatch(/synthetic-cert|synthetic-refresh|code%3D/);
    expect(lines.join('\n')).toContain('Adport Cloud and its hosted OAuth broker are not used');
    expect(mocks.closePrompt).toHaveBeenCalledOnce();
  });

  it.each([
    ['a bare code', 'v^1.1#code', /complete address/],
    ['a foreign state', accepted.replace('state-fixture', 'other'), /state mismatch/],
    ['a declined consent', 'https://seller.example/ebay/declined?state=state-fixture&error=access_denied', /did not return an authorization code/],
  ])('rejects %s before exchanging anything', async (_label, pasted, message) => {
    answers('Seller-App-SBX', 'Seller-Seller-App-SBX-runame', 'sandbox', '', pasted);
    await expect(connectEbay({ openBrowser: false, io })).rejects.toThrow(message);
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(await new CredentialStore().get('ebay')).toBeUndefined();
  });

  it('does not mix the stored keyset with another one', async () => {
    await new CredentialStore().set({ provider: 'ebay', source: 'byo', data: { client_id: 'old', client_secret: 'old-cert', refresh_token: 'working', ru_name: 'Old-runame', environment: 'production' } });
    vi.stubEnv('EBAY_CLIENT_ID', 'Seller-App-SBX');
    vi.stubEnv('EBAY_RU_NAME', 'Seller-Seller-App-SBX-runame');
    vi.stubEnv('EBAY_ENVIRONMENT', 'sandbox');
    answers('', '', '', '', accepted);
    await connectEbay({ openBrowser: false, io });
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'Seller-App-SBX', clientSecret: 'synthetic-cert', ruName: 'Seller-Seller-App-SBX-runame', environment: 'sandbox' }));

    vi.stubEnv('EBAY_CLIENT_SECRET', '');
    answers('Another-App');
    await expect(connectEbay({ openBrowser: false, io })).rejects.toThrow('EBAY_CLIENT_SECRET');
    expect(mocks.exchange).toHaveBeenCalledOnce();
  });

  it('never prompts for the client secret and keeps a working connection when the new grant is ineligible', async () => {
    const store = new CredentialStore();
    await store.set({ provider: 'ebay', source: 'byo', data: { client_id: 'old', client_secret: 'old-cert', refresh_token: 'working', ru_name: 'Old-runame', environment: 'production' } });
    vi.stubEnv('EBAY_CLIENT_SECRET', '');
    answers('', '', '', '', accepted);
    vi.mocked(EbayProvider.prototype.listAccounts).mockRejectedValue(new Error('ebay: the seller is not eligible for Promoted Listings'));
    await expect(connectEbay({ openBrowser: false, io })).rejects.toThrow(/not eligible/);
    expect(mocks.exchange).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'old', clientSecret: 'old-cert', ruName: 'Old-runame', environment: 'production' }));
    expect(mocks.question.mock.calls.every(([prompt]) => !/secret|cert/i.test(String(prompt)))).toBe(true);
    expect((await store.get('ebay'))?.data.refresh_token).toBe('working');
  });
});
