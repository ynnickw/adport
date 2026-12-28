import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@adport/core';

const mocks = vi.hoisted(() => ({ user: vi.fn(), query: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
vi.mock('@/lib/auth/saml', () => ({ verifiedUser: mocks.user }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/db', () => ({ db: () => Object.assign(mocks.query, { begin: async (run: (sql: unknown) => Promise<unknown>) => run(mocks.query) }) }));

import * as accountAccess from '@/app/api/account-access/route';
import * as accountSelection from '@/app/api/account-selection/route';
import * as analytics from '@/app/api/analytics/route';
import * as apiKeys from '@/app/api/api-keys/route';
import * as assistants from '@/app/api/assistant-connections/route';
import * as catalog from '@/app/api/assistant-connections/catalog/route';
import * as deletion from '@/app/api/deletion/route';
import * as health from '@/app/api/connections/health/route';
import * as findings from '@/app/api/dashboard/findings/route';
import * as members from '@/app/api/members/route';
import * as mediaPreview from '@/app/api/media/preview/route';
import * as onboarding from '@/app/api/onboarding/route';
import * as settings from '@/app/api/settings/route';
import * as start from '@/app/api/oauth/[provider]/start/route';
import * as summary from '@/app/api/dashboard/summary/route';
import * as support from '@/app/api/support/route';

const id = '11111111-1111-4111-8111-111111111111';
const origin = 'https://app.adport.test';
const send = (path: string, method: string, body: unknown) => new Request(`${origin}/api/${path}`, {
  method, headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const connection = { client_id: 'client', user_id: id, resource: `${origin}/mcp`, organization_group_id: null, organization_grant_id: null };
const routes: Array<[string, () => Promise<Response>]> = [
  ['account access', () => accountAccess.POST(send('account-access', 'POST', { organizationId: id, provider: 'google', accountId: '1', enabled: true }))],
  ['account selection', () => accountSelection.POST(send('account-selection', 'POST', { organizationId: id, selectionId: id, accountIds: [] }))],
  ['analytics', () => analytics.GET()],
  ['API keys', () => apiKeys.GET(new Request(`${origin}/api/api-keys?organization_id=${id}`))],
  ['assistants', () => assistants.DELETE(send('assistant-connections', 'DELETE', { organization_id: id, connection }))],
  ['assistant tools', () => catalog.PATCH(send('assistant-connections/catalog', 'PATCH', { organization_id: id, connection: { type: 'oauth', ...connection }, selection: { profile: 'standard', providers: [] } }))],
  ['connection health', () => health.POST(send('connections/health', 'POST', { organization_id: id, category: 'advertising' }))],
  ['deletion', () => deletion.POST(send('deletion', 'POST', { organization_id: id, confirmation: 'DELETE' }))],
  ['findings', () => findings.POST(send(`dashboard/findings?projectId=${id}`, 'POST', { action: 'audit' }))],
  ['members', () => members.GET(new Request(`${origin}/api/members?organization_id=${id}`))],
  ['onboarding', () => onboarding.POST(send('onboarding', 'POST', { organizationId: id, currentStep: 'accounts' }))],
  ['settings', () => settings.PATCH(send('settings', 'PATCH', { organizationId: id, policy: DEFAULT_POLICY }))],
  ['OAuth start', () => start.GET(new Request(`${origin}/api/oauth/google/start`), { params: Promise.resolve({ provider: 'google' }) })],
  ['dashboard summary', () => summary.GET(new Request(`${origin}/api/dashboard/summary?organization_id=${id}`))],
  ['support', () => support.POST(send('support', 'POST', { kind: 'support', subject: 'Report', message: 'The report does not load.' }))],
];

const withoutProject: Array<[string, () => Promise<Response>]> = [
  ['API keys', () => apiKeys.GET(new Request(`${origin}/api/api-keys?organization_id=none`))],
  ['members', () => members.GET(new Request(`${origin}/api/members?organization_id=none`))],
  ['media preview', () => mediaPreview.GET(new Request(`${origin}/api/media/preview?project_id=none&media_id=${id}`))],
  ['OAuth start', () => start.GET(new Request(`${origin}/api/oauth/google/start?organization_id=none`), { params: Promise.resolve({ provider: 'google' }) })],
  ['dashboard summary', () => summary.GET(new Request(`${origin}/api/dashboard/summary?organization_id=none`))],
];

describe('API failures', () => {
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.mockResolvedValue({ data: { user: { id } }, error: null });
    log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => { log.mockRestore(); });

  it.each(routes)('reports a database outage as a server failure: %s', async (_, call) => {
    mocks.query.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:6543'), { code: 'ECONNREFUSED' }));
    const response = await call();
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.text()).not.toContain('ECONNREFUSED');
    expect(log).toHaveBeenCalled();
  });

  it.each(withoutProject)('refuses a project ID that is not one before it reaches the database: %s', async (_, call) => {
    expect((await call()).status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it.each(routes)('asks for a new sign-in when the session ended: %s', async (_, call) => {
    mocks.user.mockResolvedValue({ data: { user: null }, error: new Error('expired') });
    expect((await call()).status).toBe(401);
    expect(log).not.toHaveBeenCalled();
  });

  it.each(routes)('refuses a person who lost access to the project: %s', async (_, call) => {
    mocks.query.mockResolvedValue([]);
    expect((await call()).status).toBe(403);
    expect(log).not.toHaveBeenCalled();
  });
});
