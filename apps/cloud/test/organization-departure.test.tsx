// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OrganizationPage from '@/app/dashboard/organization/page';
import NewWorkspacePage from '@/app/workspaces/new/page';
import { ContextNav } from '@/components/dashboard/nav';
import { ToastProvider } from '@/components/ui/toast';
import type { DashboardTenant } from '@/lib/auth/dashboard-tenant';

const mocks = vi.hoisted(() => ({
  tenant: vi.fn(), members: vi.fn(), leave: vi.fn(), projects: vi.fn(), auth: vi.fn(),
  redirect: vi.fn((url: string): never => { throw new Error(`redirect:${url}`); }),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/organization', useRouter: () => ({ push: vi.fn() }), redirect: mocks.redirect }));
vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: mocks.tenant }));
vi.mock('@/lib/organizations/workspaces', () => ({
  listOrganizationTeam: mocks.members, listOrganizationProjects: async () => [], listProjectAccess: mocks.projects,
}));
vi.mock('@/lib/organizations/member-invitations', () => ({ listPendingInvitations: async () => [] }));
vi.mock('@/lib/billing/plans', () => ({ getOrganizationEntitlement: async () => ({ plan: { maxMembers: 5 } }) }));
vi.mock('@/lib/billing/usage', async original => ({ ...await original<typeof import('@/lib/billing/usage')>(), getOrganizationUsage: async () => ({ editingMembers: 1, viewers: 0 }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.auth } }) }));
vi.mock('@/app/dashboard/actions', () => ({ signOut: vi.fn() }));
vi.mock('@/app/dashboard/projects/actions', () => ({
  leaveOrganizationAction: mocks.leave, createOrganizationAction: vi.fn(),
  renameCompanyAction: vi.fn(), saveMemberAction: vi.fn(), removeMemberAction: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  mocks.auth.mockResolvedValue({ data: { user: { id: 'self' } } });
  mocks.projects.mockResolvedValue([]);
  mocks.leave.mockResolvedValue({ error: 'The last organization owner cannot leave.' });
});
afterEach(cleanup);

function tenant(role: DashboardTenant['organizationRole']) {
  mocks.tenant.mockResolvedValue({ userId: 'self', organizationId: 'project', organizationRole: role, organizationGroupId: 'org', organizationGroupName: 'Acme' });
}

describe('organization membership settings', () => {
  it.each(['member', 'viewer'] as const)('offers departure to a %s without exposing admin settings', async role => {
    tenant(role);
    render(<ToastProvider>{await OrganizationPage()}</ToastProvider>);
    expect(renderToStaticMarkup(<ContextNav />)).toContain('href="/dashboard/organization"');
    expect(screen.getByRole('button', { name: 'Leave organization' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Invite member' })).toBeNull();
    expect(mocks.members).not.toHaveBeenCalled();
  });

  it('requires confirmation before leaving and allows cancellation', async () => {
    tenant('member');
    render(<ToastProvider>{await OrganizationPage()}</ToastProvider>);
    const leave = screen.getByRole('button', { name: 'Leave organization' });
    fireEvent.click(leave);
    const confirmation = () => within(screen.getByRole('dialog', { name: 'Leave Acme?' }));
    expect(confirmation().getByText(/lose access to every project/i)).toBeTruthy();
    fireEvent.click(confirmation().getByRole('button', { name: 'Cancel' }));
    expect(mocks.leave).not.toHaveBeenCalled();
    fireEvent.click(leave);
    fireEvent.click(confirmation().getByRole('button', { name: 'Leave organization' }));
    await waitFor(() => expect(mocks.leave).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(mocks.leave.mock.calls[0]![1])).toEqual({ organizationId: 'org' });
    expect((await screen.findByRole('alert')).textContent).toBe('The last organization owner cannot leave.');
  });

  it('explains why a sole owner cannot leave', async () => {
    tenant('owner');
    mocks.members.mockResolvedValue([{ userId: 'self', displayName: 'Owner', email: 'owner@example.test', role: 'owner', projectRoles: {} }]);
    render(<ToastProvider>{await OrganizationPage()}</ToastProvider>);
    expect(screen.getByText(/only owner.*add another owner/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Leave organization' })).toBeNull();
  });

  it('offers setup when no project is accessible and keeps existing workspaces reachable', async () => {
    render(<ToastProvider>{await NewWorkspacePage()}</ToastProvider>);
    expect(screen.getByRole('heading', { name: 'No projects yet' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create organization' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    mocks.projects.mockResolvedValue([{ id: 'project' }]);
    await expect(NewWorkspacePage()).rejects.toThrow('redirect:/dashboard');
    mocks.auth.mockResolvedValue({ data: { user: null } });
    await expect(NewWorkspacePage()).rejects.toThrow('redirect:/?return_to=%2Fworkspaces%2Fnew');
  });
});
