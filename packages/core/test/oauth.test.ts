import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { oauthAnswer, OAuthGrant, resolveOAuthCredentials } from '../src/credentials/oauth.js';
import { CredentialStore } from '../src/credentials/store.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('renewed refresh tokens', () => {
  it('saves a renewed token again until it is stored', async () => {
    const answers = [{ access_token: 'first', expires_in: 3600, refresh_token: 'renewed' }, { access_token: 'second', expires_in: 3600 }];
    const request = vi.fn(async () => answers.shift()!);
    const save = vi.fn<(token: string) => Promise<void>>().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue();
    const grant = new OAuthGrant('old', request, save);
    await expect(grant.accessToken()).rejects.toThrow('disk full');
    expect(await grant.accessToken()).toBe('second');
    expect(await grant.accessToken()).toBe('second');
    expect(request.mock.calls).toEqual([['old'], ['renewed']]);
    expect(save.mock.calls).toEqual([['renewed'], ['renewed']]);
  });

  const connection = { client_id: 'app', client_secret: 'secret', refresh_token: 'old', redirect_uri: 'callback' };
  async function connected() {
    const root = await mkdtemp(path.join(tmpdir(), 'adport-oauth-'));
    roots.push(root);
    const store = new CredentialStore(root);
    await store.set({ provider: 'spotify', source: 'byo', data: connection });
    return { store, credentials: (await resolveOAuthCredentials('spotify', store))! };
  }

  it('stores every renewed token of a connection that is still in use', async () => {
    const { store, credentials } = await connected();
    await credentials.onRefreshToken!('second');
    await credentials.onRefreshToken!('third');
    expect((await store.get('spotify'))!.data).toEqual({ ...connection, refresh_token: 'third' });
  });

  it.each([
    ['another app', { ...connection, client_id: 'new-app' }],
    ['another sign-in with the same app', { ...connection, refresh_token: 'new-sign-in' }],
  ])('keeps a connection that was replaced by %s', async (_name, data) => {
    const { store, credentials } = await connected();
    await store.set({ provider: 'spotify', source: 'byo', data });
    await credentials.onRefreshToken!('renewed');
    expect((await store.get('spotify'))!.data).toEqual(data);
  });

  it('does not bring back a connection that was removed', async () => {
    const { store, credentials } = await connected();
    await store.delete('spotify');
    await credentials.onRefreshToken!('renewed');
    expect(await store.get('spotify')).toBeUndefined();
  });
});

describe('refused sign-in requests', () => {
  const answer = (grantType: string, status: number, body: unknown) => oauthAnswer('Example', grantType, Promise.resolve(Response.json(body, { status })));
  it.each<[string, number, unknown, string, Record<string, unknown>]>([
    // https://learn.microsoft.com/linkedin/shared/authentication/programmatic-refresh-tokens
    ['refresh_token', 400, { error: 'invalid_request' }, ' (HTTP 400, invalid_request). The sign-in has expired or was revoked. Connect Example again.', { provider_code: 'invalid_request', sign_in_ended: true }],
    ['refresh_token', 400, { code: 283, message: 'private value' }, ' (HTTP 400). The sign-in has expired or was revoked. Connect Example again.', { sign_in_ended: true }],
    ['refresh_token', 400, { error: 'invalid_client' }, ' (HTTP 400, invalid_client). Check the client ID and client secret of the Example app.', { provider_code: 'invalid_client', sign_in_ended: false }],
    ['client_credentials', 400, { error: 'invalid_grant' }, ' (HTTP 400, invalid_grant). Check the client ID and client secret of the Example app.', { provider_code: 'invalid_grant', sign_in_ended: false }],
    ['refresh_token', 429, { error: 'invalid_grant' }, ' (HTTP 429, invalid_grant). Try again later.', { provider_code: 'invalid_grant' }],
    ['refresh_token', 400, { error: 'Private value 1' }, ' (HTTP 400). Check the client ID and client secret of the Example app.', { sign_in_ended: false }],
  ])('explains a refused %s request with HTTP %i and %j', async (grantType, status, body, message, details) => {
    await expect(answer(grantType, status, body)).rejects.toMatchObject({ message: `Example OAuth ${grantType} failed${message}`, details: { http_status: status, ...details } });
  });
});
