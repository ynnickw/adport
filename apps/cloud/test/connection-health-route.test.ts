import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/connections/health/route';
import { HttpError } from '@/lib/http';

const mocks = vi.hoisted(() => ({ session: vi.fn(), limit: vi.fn(), runtime: vi.fn(), check: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session, requireScope: vi.fn() }));
vi.mock('@/lib/repository', () => ({ enforceRateLimit: mocks.limit }));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: mocks.runtime }));
vi.mock('@/lib/connections/health', () => ({ checkConnections: mocks.check }));

const project = '11111111-1111-4111-8111-111111111111';
const request = (origin = 'https://app.adport.test') => new Request('http://0.0.0.0:3000/api/connections/health', {
  method: 'POST', headers: { origin }, body: JSON.stringify({ organization_id: project, category: 'advertising' }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ organizationId: project, scopes: ['tools:read', 'tools:write'] });
  mocks.limit.mockResolvedValue(true);
});

it('requires the same origin, project access and available quota before any probe', async () => {
  expect((await POST(request('https://unrelated.example'))).status).toBe(403);
  expect(mocks.session).not.toHaveBeenCalled();
  mocks.session.mockRejectedValueOnce(new HttpError('Denied', 403));
  expect((await POST(request())).status).toBe(403);
  mocks.limit.mockResolvedValueOnce(false);
  expect((await POST(request())).status).toBe(429);
  expect(mocks.runtime).not.toHaveBeenCalled();
});

it('uses only the selected project and read scope and returns uncached statuses', async () => {
  mocks.check.mockResolvedValue({ linkedin: 'reconnect' });
  const response = await POST(request());
  expect(mocks.session).toHaveBeenCalledWith(project);
  expect(mocks.runtime).toHaveBeenCalledWith({ organizationId: project, scopes: ['tools:read'] }, { surface: 'dashboard' });
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ linkedin: 'reconnect' });
});

it('passes a single platform through for retries', async () => {
  mocks.runtime.mockResolvedValue({});
  const retry = new Request(request(), { body: JSON.stringify({ organization_id: project, category: 'advertising', provider: 'apple' }) });
  mocks.check.mockResolvedValue({ apple: 'connected' });
  expect((await POST(retry)).status).toBe(200);
  expect(mocks.check).toHaveBeenCalledWith(expect.anything(), 'advertising', 'apple', []);
});
