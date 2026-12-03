import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UNITY_API_ORIGIN } from '@adport/provider-unity';

const mocks = vi.hoisted(() => ({ session: vi.fn(), stage: vi.fn(), audit: vi.fn(), request: vi.fn() }));
vi.mock('@/lib/cloud/auth', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/cloud/repository', () => ({ recordAudit: mocks.audit }));
vi.mock('@/lib/cloud/account-selection', () => ({ stageAccountSelection: mocks.stage, getConnectionRevision: async () => undefined }));
import { POST } from '@/app/api/connections/[provider]/route';

const project = '11111111-1111-4111-8111-111111111111', organization = '5772916123937';
const keyId = 'fixture-key-id', secretKey = 'fixture-secret-key';
const post = (fields: Record<string, unknown> = {}, origin = 'https://app.adport.test') => POST(new Request('https://app.adport.test/api/connections/unity', {
  method: 'POST', headers: { origin },
  body: JSON.stringify({ organization_id: project, unity_organization_id: organization, key_id: keyId, secret_key: secretKey, ...fields }),
}), { params: Promise.resolve({ provider: 'unity' }) });
beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal('fetch', mocks.request);
  mocks.session.mockResolvedValue({ organizationId: project, userId: 'owner', role: 'owner' });
  // The statistics probe returns 204 (no data) and the applications read succeeds.
  mocks.request.mockImplementation(async (url: string) => url.includes('/advertise/stats/') ? new Response(null, { status: 204 }) : Response.json([]));
});
afterEach(() => vi.unstubAllGlobals());

it('verifies the service account against both Unity APIs before staging the organization for selection', async () => {
  const result = await post();
  expect(result.status).toBe(200);
  const urls = mocks.request.mock.calls.map(call => String(call[0]));
  expect(urls[0]).toMatch(new RegExp(`^${UNITY_API_ORIGIN}/advertise/stats/v2/organizations/${organization}/reports/acquisitions\\?`));
  expect(urls[1]).toBe(`${UNITY_API_ORIGIN}/ads/advertiser/public/v1/organizations/${organization}/applications`);
  expect(mocks.request.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'error',
    headers: { authorization: 'Basic ' + Buffer.from(`${keyId}:${secretKey}`).toString('base64') } });
  expect(mocks.request.mock.invocationCallOrder[1]).toBeLessThan(mocks.stage.mock.invocationCallOrder[0]!);
  expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ provider: 'unity', returnPath: '/dashboard/connections',
    grant: { credential: { keyId, secretKey, organizationId: organization }, scopes: [] },
    accounts: [{ provider: 'unity', id: organization, name: `Unity organization ${organization}`, currency: 'USD', timezone: 'UTC' }] }));
  expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(secretKey);
});

it('rejects malformed input, foreign origins and rejected keys without storing anything', async () => {
  expect((await post({ unity_organization_id: 'acme' })).status).toBe(400);
  expect((await post({ api_key: 'extra' })).status).toBe(400);
  expect((await post({}, 'https://other.example')).status).toBe(403);
  expect(mocks.request).not.toHaveBeenCalled();
  mocks.request.mockResolvedValue(Response.json({ title: 'Unauthorized', status: 401, code: 51, detail: secretKey }, { status: 401 }));
  const failed = await post();
  expect(failed.status).toBe(502); expect(await failed.text()).not.toContain(secretKey);
  mocks.request.mockResolvedValue(Response.json({ title: 'Forbidden', status: 403, code: 53 }, { status: 403 }));
  expect((await post()).status).toBe(502);
  expect(mocks.stage).not.toHaveBeenCalled();
});
