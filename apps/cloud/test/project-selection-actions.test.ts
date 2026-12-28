import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), resolveMembership: vi.fn(), setCookie: vi.fn(),
  getCookie: vi.fn(), deleteCookie: vi.fn(), leave: vi.fn(), rateLimit: vi.fn(),
  redirect: vi.fn((path: string): never => { throw new Error(`redirect:${path}`); }),
}));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('next/headers', () => ({ cookies: async () => ({ set: mocks.setCookie, get: mocks.getCookie, delete: mocks.deleteCookie }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }));
vi.mock('@/lib/auth/principal', () => ({ PROJECT_COOKIE: 'adport_project' }));
vi.mock('@/lib/repository', () => ({ resolveMembership: mocks.resolveMembership, enforceRateLimit: mocks.rateLimit }));
vi.mock('@/lib/organizations/workspaces', () => ({ createOrganization: vi.fn(), createProject: vi.fn(), updateProject: vi.fn(), renameCompany: vi.fn(), saveOrganizationMember: vi.fn(), removeCompanyMember: vi.fn(), leaveCompany: mocks.leave }));
vi.mock('@/lib/product-analytics/product-analytics', () => ({ captureProductEvent: vi.fn() }));

import { leaveOrganizationAction, selectProjectAction } from '@/app/dashboard/projects/actions';
import { HttpError } from '@/lib/http';

const projectId = 'aa000000-0000-4000-8000-000000000001';
function selection(returnTo = '/dashboard/projects') {
  const form = new FormData(); form.set('projectId', projectId); form.set('return_to', returnTo); return form;
}

describe('authorized project selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'actor' } }, error: null });
    mocks.resolveMembership.mockResolvedValue({ organizationId: projectId });
  });

  it('checks access before saving the selection and preserves the current page', async () => {
    await expect(selectProjectAction(selection())).rejects.toThrow('redirect:/dashboard/projects');
    expect(mocks.resolveMembership).toHaveBeenCalledWith('actor', projectId);
    expect(mocks.setCookie).toHaveBeenCalledWith('adport_project', projectId, expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/' }));
    expect(mocks.resolveMembership.mock.invocationCallOrder[0]).toBeLessThan(mocks.setCookie.mock.invocationCallOrder[0]!);
  });

  it('keeps the record that a link to another project names', async () => {
    await expect(selectProjectAction(selection('/dashboard/alerts?alert=one'))).rejects.toThrow('redirect:/dashboard/alerts?alert=one');
    await expect(selectProjectAction(selection('//other.example'))).rejects.toThrow('redirect:/dashboard');
  });

  it('does not change selection when a project is unassigned or archived', async () => {
    mocks.resolveMembership.mockRejectedValue(new Error('No project access'));
    await expect(selectProjectAction(selection())).rejects.toThrow('No project access');
    expect(mocks.setCookie).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it('requires a signed-in user', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(selectProjectAction(selection())).rejects.toThrow('Sign in to continue.');
    expect(mocks.resolveMembership).not.toHaveBeenCalled();
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it('rejects a missing or malformed project hint before checking membership', async () => {
    for (const project of ['', 'invalid']) {
      const form = selection(); form.set('projectId', project);
      await expect(selectProjectAction(form)).rejects.toThrow();
    }
    expect(mocks.resolveMembership).not.toHaveBeenCalled();
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });
});

describe('leaving an organization', () => {
  const organizationId = 'aa000000-0000-4000-8000-000000000002';
  function departure(id = organizationId) {
    const form = new FormData();
    form.set('organizationId', id);
    form.set('userId', 'forged-target');
    form.set('return_to', 'https://untrusted.test');
    return form;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'actor' } }, error: null });
    mocks.getCookie.mockReturnValue({ value: projectId });
    mocks.leave.mockResolvedValue([projectId]);
    mocks.rateLimit.mockResolvedValue(true);
  });

  it('only removes the signed-in user and clears a departed selection', async () => {
    await expect(leaveOrganizationAction({}, departure())).rejects.toThrow('redirect:/dashboard');
    expect(mocks.leave).toHaveBeenCalledWith('actor', organizationId);
    expect(mocks.deleteCookie).toHaveBeenCalledWith('adport_project');
  });

  it('retains a still-valid project selection from a different organization', async () => {
    mocks.getCookie.mockReturnValue({ value: 'different-project' });
    await expect(leaveOrganizationAction({}, departure())).rejects.toThrow('redirect:/dashboard');
    expect(mocks.deleteCookie).not.toHaveBeenCalled();
  });

  it('preserves the cookie and shows the last-owner error if leaving is blocked', async () => {
    mocks.leave.mockRejectedValue(new HttpError('The last organization owner cannot leave.', 409));
    await expect(leaveOrganizationAction({}, departure())).resolves.toEqual({ error: 'The last organization owner cannot leave.' });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.deleteCookie).not.toHaveBeenCalled();
  });

  it('requires a valid target and an authenticated session', async () => {
    await expect(leaveOrganizationAction({}, departure('invalid'))).resolves.toHaveProperty('error');
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(leaveOrganizationAction({}, departure())).resolves.toEqual({ error: 'Sign in to continue.' });
    expect(mocks.leave).not.toHaveBeenCalled();
  });
});
