import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { db, closeDbForTests } from '@/lib/db';
import { admin, createTestUser, describeDatabase } from './fixtures/supabase';
import { resolveMembership } from '@/lib/repository';
import { createProject } from '@/lib/organizations/workspaces';
import { analyticsPreference, setAnalyticsPreference, deliverProductEvent } from '@/lib/product-analytics/product-analytics';

describeDatabase('analytics consent with real database permissions', () => {
  let userId: string; let projectId: string; let clientProjectId: string;
  beforeAll(async () => {
    userId = (await createTestUser('analytics')).id; projectId = (await resolveMembership(userId)).organizationId;
    clientProjectId = await createProject(userId, projectId, 'Local analytics client');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  afterAll(async () => {
    if (clientProjectId) await db()`delete from public.organizations where id = ${clientProjectId}`;
    if (projectId) await db()`delete from public.organizations where id = ${projectId}`;
    if (userId) {
      await admin.auth.admin.deleteUser(userId);
      expect(await analyticsPreference(userId)).toBeNull();
    }
    await closeDbForTests();
  });

  it('defaults to no consent, persists a choice, and keeps preferences private', async () => {
    expect(await analyticsPreference(userId)).toBeNull();
    const [permissions] = await db()<Array<{ anon: boolean; authenticated: boolean }>>`select
      has_table_privilege('anon', 'private.product_analytics_preferences', 'select') as anon,
      has_table_privilege('authenticated', 'private.product_analytics_preferences', 'select') as authenticated`;
    expect(permissions).toEqual({ anon: false, authenticated: false });
    await setAnalyticsPreference(userId, true);
    expect(await analyticsPreference(userId)).toBe(true);
  });

  it('links company activity across projects and stops immediately after withdrawal', async () => {
    vi.stubEnv('POSTHOG_ENABLED', 'true'); vi.stubEnv('POSTHOG_PROJECT_TOKEN', 'phc_local_test');
    vi.stubEnv('POSTHOG_HOST', 'https://us.i.posthog.com'); vi.stubEnv('POSTHOG_ID_SALT', 'test-only-salt-with-at-least-32-characters');
    vi.stubEnv('POSTHOG_ENVIRONMENT', 'local'); vi.stubEnv('VERCEL_ENV', '');
    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await deliverProductEvent({ userId, organizationId: projectId }, { event: 'analytics_enabled' });
    await deliverProductEvent({ userId, organizationId: clientProjectId }, { event: 'project_created' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [first, second] = fetchMock.mock.calls.map(call => JSON.parse(call[1].body));
    expect(first.properties.organization_key).toBe(second.properties.organization_key);
    expect(first.properties.project_key).not.toBe(second.properties.project_key);
    expect(first.distinct_id).toBe(second.distinct_id);
    await setAnalyticsPreference(userId, false);
    await deliverProductEvent({ userId, organizationId: projectId }, { event: 'analytics_enabled' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await setAnalyticsPreference(userId, true);
    await deliverProductEvent({ userId, organizationId: randomUUID() }, { event: 'analytics_enabled' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
