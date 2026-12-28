import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionPrincipal } from '@/lib/auth/principal';
import { apiError, HttpError } from '@/lib/http';
import { cookies } from 'next/headers';

const mocks = vi.hoisted(() => ({ user: vi.fn(), membership: vi.fn(), plan: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.user } }) }));
vi.mock('@/lib/repository', () => ({ resolveMembership: mocks.membership, authenticateApiKey: vi.fn(), enforceRateLimit: vi.fn() }));
vi.mock('@/lib/mcp/oauth-repository', () => ({ authenticateMcpOAuthAccessToken: vi.fn(), listMcpProjects: vi.fn() }));
vi.mock('@/lib/billing/plans', () => ({ applyPlanToPrincipal: mocks.plan }));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
beforeEach(() => { vi.resetAllMocks(); mocks.plan.mockImplementation(value => value); });

describe('session authentication at API boundaries', () => {
  it.each([
    { data: { user: null }, error: null },
    { data: { user: null }, error: { message: 'Private authentication detail', status: 400 } },
    { data: { user: { id: 'invalid' } }, error: { message: 'Invalid session', status: 401 } },
  ])('returns 401 for an absent or rejected session without reading project membership %#', async response => {
    mocks.user.mockResolvedValue(response);
    const error = await sessionPrincipal('project').catch(value => value);
    const result = apiError(error);
    expect(result.status).toBe(401); expect(await result.json()).toEqual({ error: 'Authentication required.' });
    expect(mocks.membership).not.toHaveBeenCalled(); expect(mocks.plan).not.toHaveBeenCalled();
  });

  it('still resolves the verified user against the requested project before applying its plan', async () => {
    mocks.user.mockResolvedValue({ data: { user: { id: 'verified' } }, error: null });
    mocks.membership.mockResolvedValue({ organizationId: 'project', role: 'member' });
    const result = await sessionPrincipal('project');
    expect(mocks.membership).toHaveBeenCalledExactlyOnceWith('verified', 'project');
    expect(result).toMatchObject({ userId: 'verified', organizationId: 'project', role: 'member' });
    expect(mocks.plan).toHaveBeenCalledWith(result);
  });

  describe('with a project selected in the cookie', () => {
    const selected = '11111111-1111-4111-8111-111111111111';
    const select = (value: string) => vi.mocked(cookies).mockResolvedValue({ get: () => ({ value }) } as never);
    beforeEach(() => { mocks.user.mockResolvedValue({ data: { user: { id: 'verified' } }, error: null }); });

    it('opens the default project only when the user has no access to the selected one', async () => {
      select(selected);
      mocks.membership.mockRejectedValueOnce(new HttpError('You do not have access to this organization.', 403)).mockResolvedValueOnce({ organizationId: 'default', role: 'owner' });
      expect((await sessionPrincipal()).organizationId).toBe('default');
      expect(mocks.membership.mock.calls).toEqual([['verified', selected], ['verified']]);
    });

    it('does not change the project when the lookup fails', async () => {
      select(selected);
      mocks.membership.mockRejectedValueOnce(Object.assign(new Error('write CONNECT_TIMEOUT'), { code: 'CONNECT_TIMEOUT' })).mockResolvedValueOnce({ organizationId: 'default', role: 'owner' });
      await expect(sessionPrincipal()).rejects.toThrow('CONNECT_TIMEOUT');
    });

    it('treats a value that is not a project ID as no selection', async () => {
      select('not-a-project');
      mocks.membership.mockResolvedValue({ organizationId: 'default', role: 'owner' });
      await sessionPrincipal();
      expect(mocks.membership).toHaveBeenCalledExactlyOnceWith('verified', undefined);
    });
  });
});
