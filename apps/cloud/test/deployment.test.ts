import { describe, expect, it, vi } from 'vitest';
import { resolveDeployment } from '@/lib/deployment';
import { GET } from '@/app/source/route';

const selfManaged = {
  ADPORT_DEPLOYMENT_MODE: 'self-managed',
  ADPORT_CLOUD_BASE_URL: 'https://ads.example.test',
  ADPORT_SOURCE_URL: 'https://git.example.test/operator/adport/tree/current',
};

describe('deployment separation and corresponding source', () => {
  it('defaults to the managed deployment and resolves deployed git source', () => {
    const sha = 'a'.repeat(40);
    expect(resolveDeployment({ VERCEL_GIT_COMMIT_SHA: sha })).toEqual({ mode: 'hosted', sourceUrl: 'https://github.com/ynnickw/adport/tree/' + sha });
    expect(resolveDeployment({})).toMatchObject({ mode: 'hosted' });
  });

  it('requires an explicit corresponding-source URL for a self-managed instance', () => {
    expect(resolveDeployment(selfManaged)).toEqual({ mode: 'self-managed', sourceUrl: selfManaged.ADPORT_SOURCE_URL });
    expect(() => resolveDeployment({ ...selfManaged, ADPORT_SOURCE_URL: undefined })).toThrow('ADPORT_SOURCE_URL');
    expect(() => resolveDeployment({ ...selfManaged, ADPORT_SOURCE_URL: 'javascript:void(0)' })).toThrow('HTTP(S)');
  });

  it('rejects selecting self-managed mode on official or managed deployments', () => {
    expect(() => resolveDeployment({ ...selfManaged, ADPORT_CLOUD_BASE_URL: 'https://app.adport.dev' })).toThrow('managed Adport deployment');
    expect(() => resolveDeployment({ ...selfManaged, VERCEL: '1' })).toThrow('managed Adport deployment');
    expect(() => resolveDeployment({ ...selfManaged, STRIPE_SECRET_KEY: 'fixture' })).toThrow('hosted billing credentials');
  });

  it('offers the configured source without a login or request-controlled redirect', () => {
    vi.stubEnv('ADPORT_DEPLOYMENT_MODE', 'hosted');
    vi.stubEnv('ADPORT_SOURCE_URL', 'https://git.example.test/source');
    try {
      const response = GET();
      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toBe('https://git.example.test/source');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
