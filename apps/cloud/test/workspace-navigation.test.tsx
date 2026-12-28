// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeDefaultProjectAction, selectProjectAction } from '@/app/dashboard/projects/actions';
import { ProjectSwitcher } from '@/components/organizations/project-switcher';
import { ProjectManager } from '@/components/organizations/project-manager';
import type { ProjectAccess } from '@/lib/organizations/workspaces';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/dashboard/projects/actions', () => ({
  selectProjectAction: vi.fn(),
  createProjectAction: vi.fn(),
  createOrganizationAction: vi.fn(),
  updateProjectAction: vi.fn(),
  changeDefaultProjectAction: vi.fn(),
  transferProjectAction: vi.fn(),
}));

function project(role: ProjectAccess['organizationRole']): ProjectAccess {
  return { id: 'project', name: 'Product marketing', logoPath: null, organizationId: 'company', organizationName: 'Acme', organizationLogoPath: null, role, organizationRole: role, defaultProjectId: 'project', archivedAt: null };
}

describe('workspace navigation permissions', () => {
  it.each(['owner', 'admin'] as const)('exposes project and organization management to an %s', role => {
    const html = renderToStaticMarkup(<ProjectSwitcher projects={[project(role)]} currentProjectId="project" />);
    expect(html).toContain('New project');
    expect(html).toContain('Manage projects');
    expect(html).toContain('Organization settings');
  });

  it.each(['member', 'viewer'] as const)('lets a %s browse assigned projects without management controls', role => {
    const projects = [project(role)];
    const switcher = renderToStaticMarkup(<ProjectSwitcher projects={projects} currentProjectId="project" />);
    expect(switcher).toContain('View projects');
    expect(switcher).not.toContain('New project');
    expect(switcher).not.toContain('Organization settings');
    const directory = renderToStaticMarkup(<ProjectManager projects={projects} currentProjectId="project" defaultProjectId="project" organizationName="Acme" canManage={false} />);
    expect(directory).toContain('Product marketing');
    expect(directory).not.toContain('Settings for ');
    expect(directory).not.toContain('>Archived');
  });
});

describe('project switcher logos', () => {
  const logos = (changes: Partial<ProjectAccess>) => {
    render(<ProjectSwitcher projects={[{ ...project('owner'), ...changes }]} currentProjectId="project" />);
    const trigger = screen.getByRole('button', { name: 'Switch organization or project. Acme, Product marketing' });
    return [...trigger.querySelectorAll('.workspace-logo')].map(logo => logo.querySelector('img')?.getAttribute('src') ?? logo.textContent);
  };
  afterEach(cleanup);

  it('shows the project logo with the organization logo as its badge', () => {
    expect(logos({ logoPath: 'project/project/a.png', organizationLogoPath: 'organization/company/b.png' }))
      .toEqual(['/api/workspace-logos/project/project?v=a.png', '/api/workspace-logos/organization/company?v=b.png']);
  });

  it('falls back to the project initial, and leaves the badge out without an organization logo', () => {
    expect(logos({ organizationLogoPath: 'organization/company/b.png' })).toEqual(['P', '/api/workspace-logos/organization/company?v=b.png']);
    cleanup();
    expect(logos({ logoPath: 'project/project/a.png' })).toEqual(['/api/workspace-logos/project/project?v=a.png']);
    cleanup();
    expect(logos({})).toEqual(['P']);
  });
});

describe('switching projects', () => {
  afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

  it('opens the same page without the previous project’s record', () => {
    window.history.replaceState(null, '', '/dashboard/approvals?projectId=project&review=change');
    render(<ProjectSwitcher projects={[project('owner'), { ...project('owner'), id: 'next', name: 'Next project' }]} currentProjectId="project" />);
    fireEvent.click(screen.getByText('Next project'));
    expect(Object.fromEntries(vi.mocked(selectProjectAction).mock.calls[0]![0])).toEqual({ projectId: 'next', return_to: '/dashboard/approvals' });
  });
});

describe('default project settings', () => {
  const original = project('owner');
  const projects = [
    original,
    { ...original, id: 'replacement', name: 'Replacement' },
    { ...original, id: 'archived', name: 'Archived project', archivedAt: new Date() },
  ];
  const props = { projects, currentProjectId: 'replacement', defaultProjectId: original.id, organizationName: 'Acme', canManage: true };

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  });
  afterEach(cleanup);

  function openOriginalSettings() {
    fireEvent.click(screen.getByRole('button', { name: 'Settings for Product marketing' }));
    return within(screen.getByRole('dialog', { name: 'Settings for Product marketing' }));
  }

  it('lets the owner choose an active replacement and reveals transfer when the default updates', async () => {
    vi.mocked(changeDefaultProjectAction).mockResolvedValue({ success: 'Replacement is now the default project.' });
    const ownerProps = {
      ...props,
      defaultProjectOrganizationId: 'company',
      transfer: { sourceId: 'company', destinations: [{ id: 'other', name: 'Another organization' }] },
    };
    const view = render(<ProjectManager {...ownerProps} />);
    const dialog = openOriginalSettings();
    const submit = dialog.getByRole<HTMLButtonElement>('button', { name: 'Change default project' });
    expect(submit.disabled).toBe(true);
    expect(dialog.queryByRole('heading', { name: 'Transfer project' })).toBeNull();

    const select = dialog.getByRole('combobox', { name: /New default project/ });
    fireEvent.keyDown(select, { key: 'ArrowDown' });
    expect(dialog.getAllByRole('option').map(option => option.textContent)).toEqual(['Replacement']);
    fireEvent.keyDown(select, { key: 'Enter' });
    expect(submit.disabled).toBe(false);
    // Waits for the whole action, so its last render cannot collide with the new props below.
    await act(async () => { fireEvent.click(submit); });
    expect(changeDefaultProjectAction).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(vi.mocked(changeDefaultProjectAction).mock.calls[0]![1])).toEqual({
      organizationId: 'company',
      currentDefaultProjectId: original.id,
      newDefaultProjectId: 'replacement',
    });

    view.rerender(<ProjectManager {...ownerProps} defaultProjectId="replacement" />);
    expect(dialog.getByRole('combobox', { name: /Destination organization/ })).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Change default project' })).toBeNull();
  });

  it('shows why an admin cannot change the default', () => {
    render(<ProjectManager {...props} />);
    const dialog = openOriginalSettings();
    expect(dialog.getByText('Only organization owners can change the default project.')).toBeTruthy();
    expect(dialog.queryByRole('combobox', { name: /New default project/ })).toBeNull();
  });

  it('prompts an owner to create an active replacement when no candidate exists', () => {
    render(<ProjectManager {...props} projects={[original, projects[2]!]} defaultProjectOrganizationId="company" />);
    const dialog = openOriginalSettings();
    expect(dialog.getByText('Create another active project to change the default.')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Change default project' })).toBeNull();
  });
});

it('filters active projects to outstanding work without counting archived projects', () => {
  const projects = [
    { id: 'a', name: 'Alpha', archivedAt: null, waiting: 2 },
    { id: 'b', name: 'Bravo', archivedAt: null, enabledAccounts: 2 },
    { id: 'c', name: 'Charlie', archivedAt: new Date(), broken: 1 },
  ];
  render(<ProjectManager projects={projects} currentProjectId="a" defaultProjectId="a" organizationName="Studio" canManage />);
  fireEvent.click(screen.getByText('Needs attention'));
  expect(screen.getByText('2 awaiting approval')).toBeTruthy();
  expect(screen.queryByText('Bravo')).toBeNull();
  expect(screen.queryByText('Charlie')).toBeNull();
});
