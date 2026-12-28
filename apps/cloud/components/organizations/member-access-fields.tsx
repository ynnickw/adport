'use client';

import { useEffect, useRef, useState } from 'react';
import { Checkbox } from '../ui/controls';
import { InfoTooltip } from '../ui/info-tooltip';
import { sentenceCase } from '../ui/ui';
import { MemberRoleField } from './team-access-guide';
import { UpgradeButton } from '../billing/upgrade-button';

export function MemberAccessFields({ roles, projects, initialRole, initialProjectIds, projectRoles = {}, seatAvailable, requiredSeats, editing = false }: {
  roles: Array<{ value: string; label: string }>;
  projects: Array<{ id: string; name: string }>;
  initialRole: string;
  initialProjectIds: string[];
  /** The role this person already has in each project. */
  projectRoles?: Record<string, string>;
  seatAvailable: boolean;
  requiredSeats?: number;
  editing?: boolean;
}) {
  const [role, setRole] = useState(initialRole);
  const [selected, setSelected] = useState(new Set(initialProjectIds));
  const roleField = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = roleField.current?.closest('form');
    const reset = () => {
      setRole(initialRole);
      setSelected(new Set(initialProjectIds));
    };
    form?.addEventListener('reset', reset);
    return () => form?.removeEventListener('reset', reset);
  }, [initialRole, initialProjectIds]);
  const allProjects = role === 'owner' || role === 'admin';
  // Saving with an unchanged role keeps each project's own role, so show the ones that differ.
  const ownRole = (projectId: string) => editing && role === initialRole && projectRoles[projectId] !== role ? projectRoles[projectId] : undefined;
  return <>
    <MemberRoleField ref={roleField} scope="organization" value={role} onValueChange={setRole}
      options={roles.map(option => ({ ...option, disabled: !seatAvailable && option.value !== 'viewer' }))} />
    {editing && ['owner', 'admin'].includes(initialRole) && !allProjects ? <p className="field-hint">API keys this person created will stop working.</p> : null}
    {editing && role === 'owner' && initialRole !== 'owner' ? <p className="field-hint">The member must accept an email invitation before becoming an owner.</p> : null}
    {!seatAvailable ? <p className="member-seat-note">No team seats available. <UpgradeButton kind="members" required={requiredSeats} message="Your organization has used all of its editing-member seats. Read-only viewers remain free." /></p> : null}
    {allProjects ? <div className="member-project-scope"><strong>All current and future projects</strong></div>
      : <fieldset className="project-access-fields"><legend>Project access <InfoTooltip>Only the selected projects will be available to this person.</InfoTooltip></legend>
        {projects.map(project => <label className="project-checkbox" key={project.id}><Checkbox name="projectIds" value={project.id} checked={selected.has(project.id)} onChange={event => {
          const checked = event.target.checked; setSelected(current => { const next = new Set(current); if (checked) next.add(project.id); else next.delete(project.id); return next; });
        }} />{project.name}{ownRole(project.id) ? <small className="project-own-role">{sentenceCase(ownRole(project.id)!)}</small> : null}</label>)}
        {projects.some(project => ownRole(project.id)) ? <p className="field-hint">Projects marked with a role keep it. Change it on that project’s Project team page, or choose a new role above to use it everywhere.</p> : null}
      </fieldset>}
  </>;
}
