import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ principal: vi.fn(), preference: vi.fn(), set: vi.fn(), capture: vi.fn(), limit: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: () => ({ ADPORT_CLOUD_BASE_URL: 'https://app.adport.test' }) }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.principal }));
vi.mock('@/lib/repository', () => ({ enforceRateLimit: mocks.limit }));
vi.mock('@/lib/product-analytics/product-analytics', () => ({ analyticsConfig: () => ({}), analyticsPreference: mocks.preference, setAnalyticsPreference: mocks.set, captureProductEvent: mocks.capture }));
import { GET, POST } from '@/app/api/analytics/route';

describe('analytics preferences endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.principal.mockResolvedValue({ userId: 'real-session-user', organizationId: 'authorized-project' });
    mocks.preference.mockResolvedValue(null); mocks.limit.mockResolvedValue(true);
  });
  const request = (body: unknown, origin = 'https://app.adport.test') => new Request('https://app.adport.test/api/analytics', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('requires a session to read or change preferences', async () => {
    mocks.principal.mockRejectedValue(new Error('Authentication required'));
    expect((await GET()).status).toBe(401);
    expect((await POST(request({ action: 'preference', enabled: true }))).status).toBe(401);
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it('rejects cross-site requests, arbitrary events, and spoofed identities', async () => {
    expect((await POST(request({ action: 'preference', enabled: true }, 'https://other.test'))).status).toBe(403);
    expect((await POST(request({ action: 'page', page: 'secret-campaign' }))).status).toBe(400);
    expect((await POST(request({ action: 'preference', enabled: true, userId: 'victim' }))).status).toBe(400);
    expect(mocks.set).not.toHaveBeenCalled(); expect(mocks.capture).not.toHaveBeenCalled();
  });
  it('persists the session user choice and emits no withdrawal event', async () => {
    expect((await POST(request({ action: 'preference', enabled: false }))).status).toBe(200);
    expect(mocks.set).toHaveBeenCalledWith('real-session-user', false);
    expect(mocks.capture).not.toHaveBeenCalled();
    await POST(request({ action: 'preference', enabled: true }));
    expect(mocks.capture).toHaveBeenCalledWith({ userId: 'real-session-user', organizationId: 'authorized-project' }, { event: 'analytics_enabled' });
  });

  const projectId = '11111111-1111-4111-8111-111111111111';
  const interaction = { event: 'paywall_shown', limit_kind: 'active_accounts', recommended_plan: 'operator', source: 'compare_modal' };
  const billing = { action: 'billing', projectId, interaction };

  it('accepts only opted-in, project-authorized billing interactions', async () => {
    await POST(request(billing));
    mocks.preference.mockResolvedValue(false);
    await POST(request(billing));
    expect(mocks.capture).not.toHaveBeenCalled();
    mocks.preference.mockResolvedValue(true);
    expect((await POST(request(billing))).status).toBe(200);
    expect(mocks.principal).toHaveBeenLastCalledWith(projectId);
    expect(mocks.capture).toHaveBeenCalledExactlyOnceWith({ userId: 'real-session-user', organizationId: 'authorized-project' }, interaction);
    mocks.principal.mockRejectedValueOnce(new Error('No access to project'));
    expect((await POST(request(billing))).status).toBe(401);
    expect(mocks.capture).toHaveBeenCalledTimes(1);
  });

  it('rejects raw paywall data, arbitrary billing actions and client-spoofed server denials', async () => {
    mocks.preference.mockResolvedValue(true);
    for (const invalid of [
      { ...interaction, message: 'private account information' },
      { ...interaction, recommended_plan: 'unknown' },
      { event: 'plan_limit_reached', limit_kind: 'active_accounts', recommended_plan: 'operator', surface: 'mcp' },
      { event: 'upgrade_clicked', target_plan: 'operator', source: 'billing_page', interval: 'monthly', action: 'checkout', url: 'https://private.example' },
    ]) expect((await POST(request({ ...billing, interaction: invalid }))).status).toBe(400);
    expect((await POST(request({ ...billing, userId: 'spoofed' }))).status).toBe(400);
    expect(mocks.capture).not.toHaveBeenCalled();
  });
});
