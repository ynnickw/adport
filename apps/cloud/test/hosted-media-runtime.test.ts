import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { resetEnvForTests } from '@/lib/env';

vi.mock('@/lib/repository', async () => (await import('./fixtures/runtime-repository')).runtimeRepository(
  [
    { provider: 'google', accountId: '1234567890', name: 'Selected', enabled: true },
    { provider: 'microsoft', accountId: '777', name: 'Selected', enabled: true },
  ],
  async () => ({
    google: { refreshToken: 'not-a-real-token', loginCustomerIds: {} },
    microsoft: { connectionId: 'fixture', refreshToken: 'not-a-real-token' },
  }),
));

beforeEach(() => {
  vi.stubEnv('GOOGLE_ADS_CLIENT_ID', 'test-client');
  vi.stubEnv('GOOGLE_ADS_CLIENT_SECRET', 'test-secret');
  vi.stubEnv('MICROSOFT_ADS_CLIENT_ID', 'test-client');
  vi.stubEnv('MICROSOFT_ADS_DEVELOPER_TOKEN', 'test-developer-token');
  resetEnvForTests();
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected provider request'); }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvForTests(); });

describe('hosted media boundary', () => {
  it.each([
    { provider: 'google', accountId: '1234567890', tool: 'google_upload_image_asset' },
    { provider: 'microsoft', accountId: '777', tool: 'microsoft_upload_image' },
  ])('injects the project resolver into $provider and rejects server file paths before any OAuth or upload request', async ({ provider, accountId, tool }) => {
    const runtime = await createTenantRuntime({ organizationId: 'org', scopes: ['tools:read', 'tools:write'] });
    await expect(runtime.ctx.providers.get(provider).previewWrite({ provider, accountId, tool, kind: 'create', payload: {
      file_path: '/tmp/not-a-hosted-upload.png', expected_sha256: 'a'.repeat(64),
    } }, { forcePausedCreation: true })).rejects.toThrow('Hosted uploads require a project media_id');
    expect(fetch).not.toHaveBeenCalled();
  });
});
