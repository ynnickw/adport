// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OtherProject } from '@/app/dashboard/other-project';
import type { ProjectAccess } from '@/lib/organizations/workspaces';

vi.mock('@/app/dashboard/projects/actions', () => ({ selectProjectAction: vi.fn() }));
afterEach(cleanup);

const project: ProjectAccess = {
  id: 'target', name: 'Northstar', logoPath: 'project/target/logo.png', archivedAt: null,
  organizationId: 'org', organizationName: 'Studio', organizationLogoPath: null,
  role: 'owner', organizationRole: 'owner', defaultProjectId: 'target',
};
const tenant = { organizationName: 'Current', projects: [project] };

it('identifies the linked project and keeps the current project available', () => {
  const { container } = render(<OtherProject tenant={tenant} projectId="target" path="/dashboard/brief" />);
  expect(screen.getByRole('heading').textContent).toBe('Northstar');
  expect(screen.getByText('Studio')).toBeTruthy();
  const image = container.querySelector('img')!;
  expect(image.getAttribute('src')).toBe('/api/workspace-logos/project/target?v=logo.png');
  fireEvent.error(image);
  expect(screen.getByText('N')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Stay in Current' }).getAttribute('href')).toBe('/dashboard/brief');
  const form = screen.getByRole('button', { name: 'Switch project' }).closest('form')!;
  expect(Object.fromEntries(new FormData(form))).toEqual({ projectId: 'target', return_to: '/dashboard/brief' });
});

it.each(['alert', 'report'])('keeps the linked %s only on the switch action', kind => {
  const { container } = render(<OtherProject tenant={tenant} projectId="target" path="/dashboard/alerts" query={{ [kind]: 'item' }} />);
  expect(screen.getByText(`Switch projects to view this ${kind}.`)).toBeTruthy();
  expect(new FormData(container.querySelector('form')!).get('return_to')).toBe(`/dashboard/alerts?${kind}=item`);
  expect(screen.getByRole('link').getAttribute('href')).toBe('/dashboard/alerts');
});

it.each([{ projects: [] }, { projects: [{ ...project, archivedAt: new Date() }] }])('hides unavailable project details and actions', ({ projects }) => {
  const { container } = render(<OtherProject tenant={{ ...tenant, projects }} projectId="target" path="/dashboard/brief" />);
  expect(screen.getByRole('heading').textContent).toBe('Project unavailable');
  expect(container.querySelector('form, img')).toBeNull();
  expect(container.textContent).not.toContain(project.name);
});
