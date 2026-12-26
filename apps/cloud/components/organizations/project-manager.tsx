'use client';

import { useId, useState } from 'react';
import { selectProjectAction, changeDefaultProjectAction, updateProjectAction } from '@/app/dashboard/projects/actions';
import { Button, Input } from '../ui/controls';
import { FilterButtons, ListToolbar, SearchField } from '../ui/list-controls';
import { Dialog } from '../ui/dialog';
import { InfoTooltip } from '../ui/info-tooltip';
import { Select } from '../ui/select';
import { WorkspaceForm } from './workspace-form';
import { WorkspaceLogo } from './workspace-logo';
import { WorkspaceLogoEditor } from './workspace-logo-editor';
import { ProjectTransfer, type ProjectTransferOptions } from './project-transfer';
import { workspaceLogoUrl } from '@/lib/organizations/workspace-logos';

interface ManagedProject { id: string; name: string; logoPath?: string | null; archivedAt: Date | null; enabledAccounts?: number; broken?: number; waiting?: number; openFindings?: number; }

function attention(project: ManagedProject) {
  if (project.archivedAt) return [];
  return [
    project.broken && `${project.broken} to reconnect`,
    project.waiting && `${project.waiting} awaiting approval`,
    project.openFindings && `${project.openFindings} open finding${project.openFindings === 1 ? '' : 's'}`,
    project.enabledAccounts === 0 && 'No enabled ad accounts',
  ].filter(Boolean);
}

export function ProjectManager({ projects, accessibleIds = [], currentProjectId, defaultProjectId, organizationName, canManage, dangerZone, transfer,
  defaultProjectOrganizationId, initialStatus = 'active' }: {
  projects: ManagedProject[];
  accessibleIds?: string[];
  currentProjectId: string;
  defaultProjectId: string;
  organizationName: string;
  canManage: boolean;
  dangerZone?: React.ReactNode;
  transfer?: ProjectTransferOptions;
  defaultProjectOrganizationId?: string;
  initialStatus?: 'active' | 'archived';
}) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'active' | 'attention' | 'waiting' | 'archived'>(initialStatus);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = projects.find(project => project.id === editingId);
  const editingDefault = editing?.id === defaultProjectId;
  const search = query.trim().toLocaleLowerCase();
  const visible = projects.filter(project => (status === 'waiting' ? !project.archivedAt && !!project.waiting : status === 'attention' ? attention(project).length > 0 : Boolean(project.archivedAt) === (status === 'archived')) && project.name.toLocaleLowerCase().includes(search));
  const waiting = projects.filter(p => !p.archivedAt && p.waiting);
  const attentionCount = projects.filter(project => attention(project).length).length;
  const activeCount = projects.filter(project => !project.archivedAt).length;
  return <>
    <section className="settings-section project-directory" aria-label={`Projects in ${organizationName}`}>
      <ListToolbar divided filters={<FilterButtons label="Project status" value={status} onChange={setStatus} options={[
        { value: 'active', label: 'Active', count: activeCount },
        ...(canManage && (attentionCount || status === 'attention') ? [{ value: 'attention' as const, label: 'Needs attention', count: attentionCount }] : []),
        ...(canManage && (waiting.length || status === 'waiting') ? [{ value: 'waiting' as const, label: 'Pending approval', count: waiting.length }] : []),
        ...(canManage ? [{ value: 'archived' as const, label: 'Archived', count: projects.length - activeCount }] : []),
      ]} />}>
        <SearchField aria-label="Search projects" placeholder="Find a project…" value={query} onChange={event => setQuery(event.target.value)} />
        {canManage && accessibleIds.length > 1 && <a className="button secondary small" href="/dashboard/briefing?agency=1">Compare projects</a>}
      </ListToolbar>
      <div className="row-list">{visible.map(project => <div className="row-item project-row" key={project.id}>
        <div className="identity"><WorkspaceLogo name={project.name} logoUrl={workspaceLogoUrl('project', project.id, project.logoPath)} className="project-monogram" /><div><div className="project-row-title"><strong>{project.name}</strong>{project.id === currentProjectId ? <span className="status neutral">Current</span> : null}</div><div className="cell-sub">{project.archivedAt ? 'Archived' : project.id === defaultProjectId ? 'Default project' : 'Project'}{project.enabledAccounts !== undefined ? ` · ${project.enabledAccounts} enabled ${project.enabledAccounts === 1 ? 'ad account' : 'ad accounts'}` : ''}</div>
          {canManage && attention(project).length > 0 ? <div className="cell-sub project-attention">{attention(project).join(' · ')}</div> : null}
        </div></div>
        <div className="row-actions">
          {!project.archivedAt && accessibleIds.includes(project.id) && <form action={selectProjectAction}>
            <input type="hidden" name="projectId" value={project.id} />
            <input type="hidden" name="return_to" value={project.waiting ? '/dashboard/approvals' : project.broken ? '/dashboard/connections' : project.openFindings ? '/dashboard/findings' : '/dashboard'} />
            <button className="button secondary small" type="submit">{project.waiting ? 'Review approvals' : project.broken ? 'Connections' : project.openFindings ? 'Findings' : 'Overview'}</button>
          </form>}
          {canManage || project.id === currentProjectId && dangerZone ? <Button type="button" className="button secondary small" aria-label={`Settings for ${project.name}`} onClick={event => { event.currentTarget.focus({ preventScroll: true }); setEditingId(project.id); }}>Settings</Button> : null}
        </div>
      </div>)}</div>
      {visible.length === 0 ? <div className="project-directory-empty">
        <h2>{search ? 'No matching projects' : status === 'archived' ? 'No archived projects' : status === 'waiting' ? 'No changes waiting' : status === 'attention' ? 'No projects need attention' : 'No active projects'}</h2>
        {search ? <><p>Try another project name.</p><Button type="button" className="button secondary small" onClick={() => setQuery('')}>Clear search</Button></>
          : status === 'archived' ? <p>Projects you archive can be restored here.</p> : null}
      </div> : null}
    </section>
    {editing ? <Dialog key={editing.id} title={`Settings for ${editing.name}`} onClose={() => setEditingId(null)}><div className="stack">
      {canManage ? <>
        <WorkspaceLogoEditor kind="project" id={editing.id} name={editing.name} logoUrl={workspaceLogoUrl('project', editing.id, editing.logoPath)} />
        <WorkspaceForm action={updateProjectAction} label="Save name"><input type="hidden" name="projectId" value={editing.id} /><label>Project name<Input data-autofocus="fine-pointer" name="name" defaultValue={editing.name} required maxLength={120} /></label></WorkspaceForm>
        {editingDefault ? <DefaultProjectSetting organizationId={defaultProjectOrganizationId}
          currentDefault={editing} candidates={projects.filter(project => project.id !== defaultProjectId && !project.archivedAt)} /> :
          <div className="settings-row project-settings-row">
            <div className="settings-row-copy">
              <h3 className="settings-inline-label">Availability <InfoTooltip label="About archiving projects">Archiving suspends access for your team and connected assistants. Campaigns keep running. You can restore the project and enable its ad accounts again.</InfoTooltip></h3>
              <p className="settings-note">{editing.archivedAt ? 'Archived' : 'Active'}</p>
            </div>
            <WorkspaceForm action={updateProjectAction} label={editing.archivedAt ? 'Restore project' : 'Archive project'} secondary
              confirmation={!editing.archivedAt ? { title: `Archive ${editing.name}?`, description: 'Adport will disable this project’s account access. Connected assistants cannot use it while archived. Campaigns keep running. You can restore the project later, then enable the accounts you need.', confirmLabel: 'Archive project' } : undefined}>
              <input type="hidden" name="projectId" value={editing.id} />
              <input type="hidden" name="archived" value={String(!editing.archivedAt)} />
            </WorkspaceForm>
          </div>}
      </> : null}
      {transfer && !editingDefault ? <ProjectTransfer project={editing}
        sourceName={organizationName} options={transfer} /> : null}
      {editing.id === currentProjectId ? dangerZone : null}
    </div></Dialog> : null}
  </>;
}

function DefaultProjectSetting({ organizationId, currentDefault, candidates }: {
  organizationId?: string;
  currentDefault: ManagedProject;
  candidates: ManagedProject[];
}) {
  const id = useId();
  const [selected, setSelected] = useState('');
  return <section className="project-settings-section">
    <h3 className="settings-inline-label">Default project <InfoTooltip label="About the default project">Adport prefers this project when you open the organization. Your organization keeps its subscription when you change the default.</InfoTooltip></h3>
    {!organizationId ? <p className="settings-note">Only organization owners can change the default project.</p>
      : candidates.length ? <>
      <p className="settings-note">Choose another active project before archiving or transferring {currentDefault.name}.</p>
      <WorkspaceForm action={changeDefaultProjectAction} label="Change default project" pendingLabel="Changing default…" secondary
        disabled={!candidates.some(project => project.id === selected)}>
        <input type="hidden" name="organizationId" value={organizationId} />
        <input type="hidden" name="currentDefaultProjectId" value={currentDefault.id} />
        <div className="field">
          <label className="field-label" htmlFor={id}>New default project</label>
          <Select id={id} name="newDefaultProjectId" aria-label="New default project" required value={selected} onValueChange={setSelected}
            options={candidates.map(project => ({ value: project.id, label: project.name }))} />
        </div>
      </WorkspaceForm>
    </> : <p className="settings-note">Create another active project to change the default.</p>}
  </section>;
}
