import { existsSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sql: vi.fn(), after: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: () => mocks.sql }));
vi.mock('next/server', () => ({ after: mocks.after }));
import { analyticsConfig, analyticsId, captureProductEvent, deliverProductEvent } from '@/lib/product-analytics/product-analytics';
import { analyticsPage } from '@/lib/product-analytics/analytics-pages';
import type { ProductEvent } from '@/lib/product-analytics/analytics-events';

describe('optional product analytics', () => {
  const principal = { userId: 'private-user-id', organizationId: 'private-project-id' };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('POSTHOG_ENABLED', 'true'); vi.stubEnv('POSTHOG_PROJECT_TOKEN', 'phc_test');
    vi.stubEnv('POSTHOG_HOST', 'https://us.i.posthog.com'); vi.stubEnv('POSTHOG_ID_SALT', 'independent-test-salt-with-at-least-32-characters');
    vi.stubEnv('POSTHOG_ENVIRONMENT', 'staging'); vi.stubEnv('VERCEL_ENV', 'preview');
    mocks.sql.mockResolvedValue([{ organizationId: 'private-company-id', role: 'owner', plan: 'business' }]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('sends only allowed properties and domain-separated pseudonymous identities', async () => {
    await deliverProductEvent(principal, { event: 'tool_completed', category: 'report', surface: 'mcp' });
    const [url, options] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe('https://us.i.posthog.com/i/v0/e/');
    const body = JSON.parse(String(options?.body));
    expect(body.event).toBe('adport_tool_completed');
    expect(body.properties).toMatchObject({ category: 'report', surface: 'mcp', role: 'owner', plan: 'business', environment: 'staging', $process_person_profile: false, $geoip_disable: true });
    expect(String(options?.body)).not.toMatch(/private-(user|project|company)-id/);
    expect(options?.headers).toEqual({ 'content-type': 'application/json' });
    expect(analyticsId('salt', 'user', 'same')).not.toBe(analyticsId('salt', 'project', 'same'));
  });

  it('rejects extra properties rather than forwarding arbitrary data', async () => {
    await deliverProductEvent(principal, { event: 'analytics_enabled', email: 'never-send@example.test' } as ProductEvent);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('delivers only enumerated paywall properties and rechecks consent for each event', async () => {
    const events: ProductEvent[] = [
      { event: 'plan_limit_reached', limit_kind: 'active_accounts', recommended_plan: 'pro', surface: 'mcp' },
      { event: 'paywall_shown', limit_kind: 'active_accounts', recommended_plan: 'growth', source: 'limit_modal' },
      { event: 'upgrade_clicked', limit_kind: 'active_accounts', target_plan: 'growth', source: 'limit_modal', interval: 'annual', action: 'checkout' },
    ];
    for (const event of events) await deliverProductEvent(principal, event);
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [index, event] of events.entries()) {
      const { event: name, ...properties } = event;
      const body = JSON.parse(String(vi.mocked(fetch).mock.calls[index]![1]?.body));
      expect(body.event).toBe(`adport_${name}`);
      expect(body.properties).toMatchObject(properties);
      expect(JSON.stringify(body)).not.toMatch(/private-(user|project|company)-id/);
    }
    await deliverProductEvent(principal, { ...events[0]!, message: 'private account details' } as unknown as ProductEvent);
    expect(fetch).toHaveBeenCalledTimes(3);
    mocks.sql.mockResolvedValue([]);
    for (const event of events) await deliverProductEvent(principal, event);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('sends nothing without current consent and membership, or for API keys without a user', async () => {
    mocks.sql.mockResolvedValue([]);
    await deliverProductEvent(principal, { event: 'analytics_enabled' });
    await deliverProductEvent({ organizationId: principal.organizationId }, { event: 'analytics_enabled' });
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.sql).toHaveBeenCalledTimes(1);
  });

  it('fails closed for incomplete config, wrong hosts, preview contamination, and excluded workspaces', async () => {
    vi.stubEnv('POSTHOG_HOST', 'https://attacker.test');
    expect(analyticsConfig()).toBeUndefined();
    vi.stubEnv('POSTHOG_HOST', 'https://us.i.posthog.com'); vi.stubEnv('POSTHOG_ENVIRONMENT', 'production');
    expect(analyticsConfig()).toBeUndefined();
    vi.stubEnv('POSTHOG_ENVIRONMENT', 'staging'); vi.stubEnv('POSTHOG_EXCLUDED_PROJECT_IDS', principal.organizationId);
    await deliverProductEvent(principal, { event: 'analytics_enabled' });
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv('POSTHOG_ENABLED', 'false');
    captureProductEvent(principal, { event: 'analytics_enabled' });
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it('checks consent at delivery and never lets analytics failures fail product work', async () => {
    captureProductEvent(principal, { event: 'analytics_enabled' });
    expect(fetch).not.toHaveBeenCalled();
    mocks.sql.mockResolvedValue([]); // Consent withdrawn while work was queued.
    await mocks.after.mock.calls[0]![0]();
    expect(fetch).not.toHaveBeenCalled();
    mocks.sql.mockRejectedValue(new Error('database detail must not leak'));
    await expect(deliverProductEvent(principal, { event: 'analytics_enabled' })).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith('Product analytics delivery unavailable');
    mocks.after.mockImplementation(() => { throw new Error('no request context'); });
    expect(() => captureProductEvent(principal, { event: 'analytics_enabled' })).not.toThrow();
  });

  it('deduplicates billing delivery without sending Stripe identifiers', async () => {
    await deliverProductEvent(principal, { event: 'subscription_status_changed', subscription_status: 'active', target_plan: 'business' }, undefined, 'evt_private');
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body));
    expect(body.properties.$insert_id).toHaveLength(64);
    expect(JSON.stringify(body)).not.toContain('evt_private');
  });

  it('knows every dashboard page', () => {
    const pages = readdirSync('app/dashboard').filter(name => existsSync(`app/dashboard/${name}/page.tsx`));
    expect(pages.filter(page => !analyticsPage(`/dashboard/${page}`))).toEqual([]);
  });

  it('only maps explicit safe dashboard routes', () => {
    expect(analyticsPage('/dashboard/projects')).toBe('projects');
    expect(analyticsPage('/dashboard/project/private-id')).toBeUndefined();
    expect(analyticsPage('/oauth/authorize?secret=value')).toBeUndefined();
  });
});
