import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Fake database: rows are matched on the digest the route computes, so the test also proves the matching works.
const state = vi.hoisted(() => ({
  credentials: [] as Array<{ connectionId: string; organizationId: string; digest: string }>,
  selections: [] as Array<{ id: string; connectionId: string; organizationId: string; digest: string }>,
  queries: [] as string[],
}));
vi.mock('@/lib/db', () => {
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?').trim();
    state.queries.push(text);
    if (text.startsWith('select connection_id, organization_id from private.provider_credentials')) {
      return Promise.resolve(state.credentials.filter(row => row.digest === values[0]).map(({ digest: _digest, ...row }) => row));
    }
    if (text.startsWith('delete from private.provider_account_selections')) {
      const matched = state.selections.filter(row => row.digest === values[0]);
      state.selections = state.selections.filter(row => row.digest !== values[0]);
      return Promise.resolve(matched.map(({ digest: _digest, ...row }) => row));
    }
    return Promise.resolve([]);
  };
  sql.begin = async (callback: (tx: typeof sql) => unknown) => callback(sql);
  return { db: () => sql };
});
const repository = vi.hoisted(() => ({
  enforceRateLimit: vi.fn(async () => true),
  recordAudit: vi.fn(async () => {}),
  removeProviderConnection: vi.fn(async () => true),
}));
vi.mock('@/lib/repository', () => repository);

import { GET, POST } from '@/app/api/ebay/account-deletion/route';
import { ebayChallengeResponse, ebayUserDigest, resetEbayNotificationCacheForTests } from '@/lib/connections/platforms/ebay-account-deletion';
import { resetEnvForTests } from '@/lib/env';

// Wire shapes verified 2026-12 against https://developer.ebay.com/marketplace-account-deletion (challenge, notice
// payload, X-EBAY-SIGNATURE, acknowledgement codes, 412 on a failed signature), the Notification API contract
// https://developer.ebay.com/api-docs/master/commerce/notification/openapi/3/commerce_notification_v1_oas3.json
// (GET /public_key/{public_key_id}, client credentials scope https://api.ebay.com/oauth/api_scope, PublicKey
// {algorithm, digest, key}, error 195001) and eBay's event-notification SDKs, which verify SHA1withECDSA over the
// JSON payload with the X.509 key that getPublicKey returns between PEM markers.
const TOKEN = 'adport_test-verification-token-0123456789';
const ENDPOINT = 'https://app.adport.test/api/ebay/account-deletion';
const KID = '99345dd8-7c58-4bd8-9a55-a2f7b4ae2b1b';
const USER_ID = 'ebay-immutable-user-1';

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const der = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  return { privateKey, pem: `-----BEGIN PUBLIC KEY-----${der}-----END PUBLIC KEY-----` };
}
const ebayKey = keyPair();

function notice(topic = 'MARKETPLACE_ACCOUNT_DELETION', userId = USER_ID) {
  return JSON.stringify({
    metadata: { topic, schemaVersion: '1.0', deprecated: false },
    notification: {
      notificationId: '49feeaeb-4982-42d9-a377-9645b8479411_33f7e043-fb1e-4cd3-9f4e-6c1d9ce1d6a7',
      eventDate: '2026-12-04T10:43:59.462Z', publishDate: '2026-12-04T10:43:59.679Z', publishAttemptCount: 1,
      data: { username: 'seller_handle', userId, eiasToken: 'nY+sHZ2PrBmdj6wVnY+sEZ2PrA2dj6wFk4GlCZaLpg+dj6x9nY+seQ==' },
    },
  });
}
function signatureHeader(body: string, key: KeyObject = ebayKey.privateKey, kid = KID) {
  const signature = sign('sha1', Buffer.from(body), key).toString('base64');
  return Buffer.from(JSON.stringify({ alg: 'ecdsa', kid, signature, digest: 'SHA1' })).toString('base64');
}
function post(body: string, header?: string) {
  return POST(new Request(ENDPOINT, { method: 'POST', body, headers: { 'content-type': 'application/json', ...(header ? { 'x-ebay-signature': header } : {}) } }));
}

type Reply = { status?: number; json?: unknown };
function ebay(publicKeyReply: Reply = { json: { algorithm: 'ECDSA', digest: 'SHA1', key: ebayKey.pem } }) {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (init.method === 'POST' && url.pathname === '/identity/v1/oauth2/token') {
      return Response.json({ access_token: 'v^1.1#app-token', expires_in: 7200, token_type: 'Application Access Token' });
    }
    if (url.pathname.startsWith('/commerce/notification/v1/public_key/')) {
      return publicKeyReply.json === undefined ? new Response(null, { status: publicKeyReply.status ?? 500 })
        : Response.json(publicKeyReply.json, { status: publicKeyReply.status ?? 200 });
    }
    throw new Error(`Unexpected request ${url.href}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    calls,
    tokens: () => calls.filter(call => call.url.pathname === '/identity/v1/oauth2/token'),
    keys: () => calls.filter(call => call.url.pathname.startsWith('/commerce/notification/v1/public_key/')),
  };
}

beforeEach(() => {
  vi.stubEnv('EBAY_CLIENT_ID', 'Adport-App-PRD');
  vi.stubEnv('EBAY_CLIENT_SECRET', 'PRD-cert-secret');
  vi.stubEnv('EBAY_DELETION_VERIFICATION_TOKEN', TOKEN);
  vi.stubEnv('EBAY_ENVIRONMENT', 'production');
  resetEnvForTests();
  resetEbayNotificationCacheForTests();
  state.credentials = [];
  state.selections = [];
  state.queries = [];
  vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvForTests(); });

describe('eBay endpoint challenge', () => {
  it('hashes challengeCode + verificationToken + endpoint in that order (known vector)', () => {
    expect(ebayChallengeResponse('a8628072-3d33-4a8c-9ed6-3b6c4c7b8e4f', TOKEN, ENDPOINT))
      .toBe('d47822d0af432b1fe306a896fad1c04fd91a036edba9d58236ecec15369ac052');
  });

  it('answers with JSON, no byte order mark, against the configured endpoint URL', async () => {
    const response = GET(new Request(`${ENDPOINT}?challenge_code=a8628072-3d33-4a8c-9ed6-3b6c4c7b8e4f`));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    const text = await response.text();
    expect(text).toBe('{"challengeResponse":"d47822d0af432b1fe306a896fad1c04fd91a036edba9d58236ecec15369ac052"}');
  });

  it('fails closed without a token and rejects missing or repeated challenge codes', () => {
    expect(GET(new Request(ENDPOINT)).status).toBe(400);
    expect(GET(new Request(`${ENDPOINT}?challenge_code=a&challenge_code=b`)).status).toBe(400);
    vi.stubEnv('EBAY_DELETION_VERIFICATION_TOKEN', undefined); resetEnvForTests();
    expect(GET(new Request(`${ENDPOINT}?challenge_code=a`)).status).toBe(404);
  });
});

describe('eBay account deletion notices', () => {
  it('verifies the signature with the getPublicKey key and deletes the seller\'s connections', async () => {
    const wire = ebay();
    state.credentials = [
      { connectionId: 'conn-1', organizationId: 'org-1', digest: ebayUserDigest(USER_ID) },
      { connectionId: 'conn-2', organizationId: 'org-2', digest: ebayUserDigest('someone-else') },
    ];
    state.selections = [{ id: 'sel-1', connectionId: 'conn-3', organizationId: 'org-3', digest: ebayUserDigest(USER_ID) }];
    const body = notice();
    const response = await post(body, signatureHeader(body));
    expect(response.status).toBe(204);
    expect(repository.removeProviderConnection).toHaveBeenCalledTimes(1);
    expect(repository.removeProviderConnection).toHaveBeenCalledWith('org-1', 'ebay', 'conn-1');
    expect(state.selections).toEqual([]);
    expect(state.queries.some(query => query.startsWith('delete from public.connections connection'))).toBe(true);
    expect(repository.recordAudit).toHaveBeenCalledTimes(2);
    expect(repository.recordAudit).toHaveBeenCalledWith({ organizationId: 'org-1', scopes: [] }, expect.objectContaining({
      event: 'revoked', provider: 'ebay', tool: 'ebay_account_deletion', accountId: '*',
      details: { ebayNotificationId: '49feeaeb-4982-42d9-a377-9645b8479411_33f7e043-fb1e-4cd3-9f4e-6c1d9ce1d6a7' },
    }));
    const audited = JSON.stringify(repository.recordAudit.mock.calls);
    expect(audited).not.toContain(USER_ID);
    expect(audited).not.toContain('seller_handle');

    const [token] = wire.tokens();
    expect(token!.url.href).toBe('https://api.ebay.com/identity/v1/oauth2/token');
    expect((token!.init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from('Adport-App-PRD:PRD-cert-secret').toString('base64')}`);
    expect(Object.fromEntries(token!.init.body as URLSearchParams)).toEqual({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' });
    const [key] = wire.keys();
    expect(key!.url.href).toBe(`https://api.ebay.com/commerce/notification/v1/public_key/${KID}`);
    expect((key!.init.headers as Record<string, string>).authorization).toBe('Bearer v^1.1#app-token');
  });

  it('accepts a signature over the compact payload when the delivered body is pretty-printed', async () => {
    ebay();
    state.credentials = [{ connectionId: 'conn-1', organizationId: 'org-1', digest: ebayUserDigest(USER_ID) }];
    const compact = notice();
    const response = await post(JSON.stringify(JSON.parse(compact), null, 2), signatureHeader(compact));
    expect(response.status).toBe(204);
    expect(repository.removeProviderConnection).toHaveBeenCalledOnce();
  });

  it('rejects a bad signature, a tampered body, an unknown key ID or a missing header with 412 and deletes nothing', async () => {
    ebay();
    state.credentials = [{ connectionId: 'conn-1', organizationId: 'org-1', digest: ebayUserDigest(USER_ID) }];
    const body = notice();
    expect((await post(body, signatureHeader(body, keyPair().privateKey))).status).toBe(412);
    expect((await post(notice('MARKETPLACE_ACCOUNT_DELETION', 'another-user'), signatureHeader(body))).status).toBe(412);
    expect((await post(body)).status).toBe(412);
    expect((await post(body, 'not-base64-json')).status).toBe(412);
    ebay({ status: 404, json: { errors: [{ errorId: 195001, domain: 'API_NOTIFICATION', category: 'REQUEST', message: 'The specified key id is invalid.' }] } });
    expect((await post(body, signatureHeader(body, ebayKey.privateKey, 'unknown-kid'))).status).toBe(412);
    expect(repository.removeProviderConnection).not.toHaveBeenCalled();
    expect(state.queries).toEqual([]);
  });

  it('acknowledges notices for sellers without an Adport connection with no side effects', async () => {
    ebay();
    state.credentials = [{ connectionId: 'conn-1', organizationId: 'org-1', digest: ebayUserDigest('a-connected-seller') }];
    const body = notice();
    expect((await post(body, signatureHeader(body))).status).toBe(204);
    expect(repository.removeProviderConnection).not.toHaveBeenCalled();
    expect(repository.recordAudit).not.toHaveBeenCalled();
  });

  it('acknowledges another topic without acting on it', async () => {
    ebay();
    state.credentials = [{ connectionId: 'conn-1', organizationId: 'org-1', digest: ebayUserDigest(USER_ID) }];
    const body = notice('PRIORITY_LISTING_REVISION');
    expect((await post(body, signatureHeader(body))).status).toBe(204);
    expect(state.queries).toEqual([]);
    expect(repository.removeProviderConnection).not.toHaveBeenCalled();
  });

  it('caches the public key and application token by key ID', async () => {
    const wire = ebay();
    for (const userId of ['user-a', 'user-b', 'user-c']) {
      const body = notice('MARKETPLACE_ACCOUNT_DELETION', userId);
      expect((await post(body, signatureHeader(body))).status).toBe(204);
    }
    expect(wire.keys()).toHaveLength(1);
    expect(wire.tokens()).toHaveLength(1);
    expect(repository.enforceRateLimit).toHaveBeenCalledTimes(1);
    const other = keyPair();
    const body = notice();
    ebay({ json: { algorithm: 'ECDSA', digest: 'SHA1', key: other.pem } });
    expect((await post(body, signatureHeader(body, other.privateKey, 'rotated-kid'))).status).toBe(204);
  });

  it('uses the sandbox Notification API host for a sandbox keyset', async () => {
    vi.stubEnv('EBAY_ENVIRONMENT', 'sandbox'); resetEnvForTests();
    const wire = ebay();
    const body = notice();
    expect((await post(body, signatureHeader(body))).status).toBe(204);
    expect(wire.calls.every(call => call.url.origin === 'https://api.sandbox.ebay.com')).toBe(true);
  });

  it('does not acknowledge when the key is temporarily unavailable, so eBay redelivers', async () => {
    ebay({ status: 500 });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const body = notice();
    expect((await post(body, signatureHeader(body))).status).toBe(503);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(USER_ID);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(TOKEN);
    errors.mockRestore();
  });

  it('is disabled until the verification token and keyset are configured', async () => {
    vi.stubEnv('EBAY_CLIENT_SECRET', undefined); resetEnvForTests();
    const body = notice();
    expect((await post(body, signatureHeader(body))).status).toBe(404);
  });
});

it('returns a retryable response for a verified callback when the database stalls', async () => {
  ebay();
  const body = notice();
  state.credentials.push({ digest: ebayUserDigest(USER_ID), connectionId: 'c', organizationId: 'o' });
  repository.removeProviderConnection.mockRejectedValueOnce(Object.assign(new Error('private'), { code: 'QUERY_TIMEOUT' }));
  const response = await post(body, signatureHeader(body));
  expect(response.status).toBe(503);
  expect(await response.text()).toBe('');
  expect(repository.recordAudit).not.toHaveBeenCalled();
});
