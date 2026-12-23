import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MemberAccessFields } from '@/components/organizations/member-access-fields';

const fields = (projectRoles: Record<string, string>) => renderToStaticMarkup(<MemberAccessFields editing seatAvailable
  roles={[{ value: 'member', label: 'Member' }, { value: 'viewer', label: 'Viewer' }]} initialRole="member"
  projects={[{ id: 'a', name: 'Client A' }, { id: 'b', name: 'Client B' }]} initialProjectIds={Object.keys(projectRoles)} projectRoles={projectRoles} />);

it('marks only projects where the person has a different role', () => {
  const mixed = fields({ a: 'member', b: 'viewer' });
  expect(mixed).toContain('Client B<small class="project-own-role">Viewer</small>');
  expect(mixed.match(/project-own-role/g)).toHaveLength(1);
  expect(mixed).toContain('Projects marked with a role keep it.');
  expect(fields({ a: 'member', b: 'member' })).not.toContain('project-own-role');
});
