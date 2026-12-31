import { generateKeyPairSync } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { sign } from 'web-bot-auth';
import { signerFromJWK } from 'web-bot-auth/crypto';
import { proxy } from '@/proxy';

const session = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/proxy', () => ({ updateSession: session }));
session.mockImplementation(() => NextResponse.next());
afterEach(() => vi.unstubAllGlobals());

const agent = 'https://cursorusercontent.com';
const url = 'https://app.adport.dev/login?mode=signup';
const marker = 'X-Adport-Verified-Agent';
const pair = generateKeyPairSync('ed25519');
const signer = await signerFromJWK(pair.privateKey.export({ format: 'jwk' }));
async function signed(value: string, age = 0) {
  const request = new NextRequest(url, { headers: { 'Signature-Agent': value } });
  const created = new Date(Date.now() - age);
  const fields = await sign(request, { signer, created, expires: new Date(created.getTime() + 60000) });
  request.headers.set('Signature', fields.signature);
  request.headers.set('Signature-Input', fields.signatureInput);
  return request;
}

it('does not trust a user agent, an unsigned claim, an arbitrary directory or a client marker', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const spoof = new NextRequest(url, { headers: { 'User-Agent': 'GrokBot', 'Signature-Agent': `"${agent}"`, [marker]: 'grok-shopping' } });
  for (const request of [spoof, await signed('"https://example.org"')]) {
    expect((await proxy(request)).headers.has(marker)).toBe(false);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('recognizes signed agents on shopping routes while retaining normal session checks', async () => {
  const now = Math.floor(Date.now() / 1000);
  const key = { ...pair.publicKey.export({ format: 'jwk' }), kid: signer.keyid, nbf: now - 3600, exp: now + 3600 };
  const fetch = vi.fn(async () => Response.json({ keys: [key] }));
  vi.stubGlobal('fetch', fetch);
  for (const header of [`"${agent}"`, `sig1="${agent}"`]) {
    const request = await signed(header);
    const response = await proxy(request);
    expect(session).toHaveBeenCalledWith(request);
    expect(response.headers.get(marker)).toBe('grok-shopping');
    expect(response.headers.get('cache-control')).toContain('no-store');
    for (const target of ['https://app.adport.dev/api/support', 'https://example.org/login']) {
      expect((await proxy(new NextRequest(target, { headers: request.headers }))).headers.has(marker)).toBe(false);
    }
    request.headers.set('Signature', 'sig1=:' + Buffer.alloc(64).toString('base64') + ':');
    expect((await proxy(request)).headers.has(marker)).toBe(false);
  }
  expect((await proxy(await signed(`"${agent}"`, 120000))).headers.has(marker)).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(agent + '/.well-known/http-message-signatures-directory', expect.objectContaining({ redirect: 'error' }));
});
