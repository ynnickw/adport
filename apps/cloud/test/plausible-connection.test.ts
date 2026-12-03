import { beforeEach, expect, it, vi } from 'vitest';
import { createHostedPlausibleProvider } from '@/lib/cloud/plausible';

const mocks = vi.hoisted(() => ({ session: vi.fn(), stage: vi.fn(), audit: vi.fn(), request: vi.fn() }));
vi.mock('undici', async importOriginal => ({ ...await importOriginal<typeof import('undici')>(), fetch: mocks.request }));
vi.mock('@/lib/cloud/auth', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/cloud/repository', () => ({ recordAudit: mocks.audit }));
vi.mock('@/lib/cloud/account-selection', () => ({ stageAccountSelection: mocks.stage, getConnectionRevision: async () => undefined }));
import { POST } from '@/app/api/connections/[provider]/route';

const project = '11111111-1111-4111-8111-111111111111';
const input = { organization_id: project, api_key: 'test-plausible-key' };
const post = (body: unknown, origin = 'https://app.adport.test') => POST(new Request('https://app.adport.test/api/connections/plausible', {
  method: 'POST', headers: { origin }, body: JSON.stringify(body),
}), { params: Promise.resolve({ provider: 'plausible' }) });
const sites = (domains: string[]) => Response.json({ sites: domains.map(domain => ({ domain, timezone: 'UTC' })), meta: { after: null, before: null, limit: 100 } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ organizationId: project, userId: 'user', role: 'owner' });
  mocks.request.mockImplementation(async () => sites(['example.com']));
});

it('verifies the Stats API key against Plausible Cloud and stages sites for analytics selection', async () => {
  const response = await post(input);
  expect(response.status).toBe(200);
  expect(mocks.request).toHaveBeenCalledWith('https://plausible.io/api/v1/sites?limit=100', expect.objectContaining({
    method: 'GET', redirect: 'error', dispatcher: expect.anything(), headers: expect.objectContaining({ authorization: 'Bearer test-plausible-key' }) }));
  expect(mocks.request.mock.invocationCallOrder[0]).toBeLessThan(mocks.stage.mock.invocationCallOrder[0]!);
  expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ provider: 'plausible', returnPath: '/dashboard/analytics',
    grant: { credential: { url: 'https://plausible.io', apiKey: input.api_key }, scopes: [] },
    accounts: [{ provider: 'plausible', id: 'example.com', name: 'example.com', timezone: 'UTC' }] }));
  expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(input.api_key);
});

it('accepts a public self-hosted instance URL', async () => {
  expect((await post({ ...input, url: 'https://stats.example.org/' })).status).toBe(200);
  expect(mocks.request.mock.calls[0]![0]).toBe('https://stats.example.org/api/v1/sites?limit=100');
  expect(mocks.stage).toHaveBeenCalledWith(expect.objectContaining({ grant: { credential: { url: 'https://stats.example.org', apiKey: input.api_key }, scopes: [] } }));
});

it('preserves existing access on rejected, failed or empty discovery', async () => {
  mocks.request.mockResolvedValueOnce(sites([]));
  expect((await post(input)).status).toBe(422);
  mocks.request.mockResolvedValueOnce(Response.json({ error: 'Invalid API key.' }, { status: 401 }));
  const rejected = await post(input);
  expect(rejected.status).toBe(502); expect(await rejected.text()).not.toContain(input.api_key);
  expect((await post({ ...input, url: 'http://stats.example.org' })).status).toBe(400);
  expect(mocks.stage).not.toHaveBeenCalled();
});

it('requires a same-origin owner or admin before contacting Plausible', async () => {
  expect((await post(input, 'https://another.example')).status).toBe(403);
  mocks.session.mockResolvedValueOnce({ organizationId: project, role: 'viewer' });
  expect((await post(input)).status).toBe(403);
  expect(mocks.request).not.toHaveBeenCalled();
});

it('requires a DNS domain for hosted instances', () => {
  for (const url of ['https://localhost', 'https://127.0.0.1', 'https://[::1]']) {
    expect(() => createHostedPlausibleProvider({ url, apiKey: 'sample' })).toThrow(/publicly reachable/);
  }
});
