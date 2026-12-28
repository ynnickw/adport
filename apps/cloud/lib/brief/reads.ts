import 'server-only';
import { briefOutput, type BriefView, type ToolSelection } from '@adport/core';
import { db } from '../db';
import { HttpError } from '../http';
import { catalogConnectionKey, loadToolSelection, type CatalogConnection } from '../assistants/tool-catalog';
import { canWriteOnPlan, getOrganizationEntitlement } from '../billing/plans';
import { listMcpOAuthGrants } from '../mcp/oauth-repository';
import { mcpResourceUrl } from '../mcp/oauth';
import { getOrganizationPolicy } from '../repository';
import type { TenantPrincipal } from '../types';
import type { PlatformScope } from '../monitoring/store';
import { readBrief } from './store';
import { authority, canTargetCampaigns, visibleAuthority } from './authority';
import { isProjectAdmin } from './access';

const identity = (connection: CatalogConnection) => connection.oauthOrganizationGrantId
  ? 'grant:' + connection.oauthOrganizationGrantId : catalogConnectionKey(connection);

export async function assistantBrief(projectId: string, scope: PlatformScope, write: boolean, search?: string): Promise<BriefView> {
  const [brief, access, policy] = await Promise.all([readBrief(projectId, scope, { search }), authority(projectId), getOrganizationPolicy(projectId)]);
  return { ...brief, authority: await visibleAuthority(projectId, access, scope, write, policy) };
}

/** Called after a successful non-synthetic brief_get at the MCP transport boundary only. */
export async function recordBriefRead(principal: TenantPrincipal, scope: PlatformScope, result: unknown, selection?: ToolSelection) {
  if (!(principal.apiKeyId || principal.oauthTokenId) || !principal.scopes.includes('tools:read')) return;
  const brief = briefOutput.parse(result);
  const ids = (brief.in_scope ?? []).map(note => note.id);
  await db()`insert into private.brief_reads (organization_id, connection_key, providers, revision, rules_revision, notes_revision, scope_ids, authority_revision, campaign_read_only)
    values (${principal.organizationId}, ${identity(principal)}, ${scope ? [...scope] : null}::text[], ${brief.revision},
      ${brief.rules.revision}, ${brief.notes_revision ?? 0}, ${ids}::uuid[], ${brief.authority?.revision ?? 0}, ${!canTargetCampaigns(selection)})
    on conflict (organization_id, connection_key) do update set read_at = clock_timestamp(), providers = excluded.providers,
      revision = excluded.revision, rules_revision = excluded.rules_revision, notes_revision = excluded.notes_revision, scope_ids = excluded.scope_ids,
      authority_revision = excluded.authority_revision, campaign_read_only = excluded.campaign_read_only`;
}

type Reader = { key: string; name: string; selection: ToolSelection; write: boolean };
interface Read { campaignReadOnly: boolean; authorityRevision: number; connectionKey: string; readAt: Date; providers: string[] | null; revision: number; rulesRevision: number; notesRevision: number; scopeIds: string[] }
type Viewer = Pick<TenantPrincipal, 'organizationId' | 'role' | 'userId'>;

async function readers(viewer: Viewer) {
  const { organizationId: project, userId } = viewer, admin = isProjectAdmin(viewer.role);
  if (!userId || !viewer.role) throw new HttpError('Project membership required.', 403);
  const [grants, keys, members, { plan }, reads] = await Promise.all([
    listMcpOAuthGrants(project, userId),
    admin ? db()<Array<{ id: string; name: string; scopes: string[] }>>`select id, name, scopes from public.api_keys
      where organization_id = ${project} and revoked_at is null and (expires_at is null or expires_at > clock_timestamp())
        and 'tools:read' = any(scopes)` : [],
    db()<Array<{ userId: string; role: TenantPrincipal['role'] }>>`select user_id, role from private.project_memberships where organization_id = ${project}`,
    getOrganizationEntitlement(project),
    db()<Read[]>`select * from private.brief_reads where organization_id = ${project}`,
  ]);
  const connections: Reader[] = await Promise.all(keys.map(async key => {
    const connection = { organizationId: project, apiKeyId: key.id };
    return { key: identity(connection), name: key.name, selection: await loadToolSelection(connection), write: key.scopes.includes('tools:write') && plan.writeAccess };
  }));
  for (const grant of grants) {
    const member = members.find(item => item.userId === grant.userId);
    if (!member || (!admin && grant.userId !== userId) || grant.status !== 'active' || grant.resource !== mcpResourceUrl() || !grant.scopes.includes('tools:read')) continue;
    connections.push({
      key: identity({ organizationId: project, clientId: grant.clientId, userId: grant.userId, resource: grant.resource,
        oauthOrganizationGroupId: grant.organizationGroupId ?? undefined, oauthOrganizationGrantId: grant.organizationGrantId ?? undefined }),
      name: [grant.clientName, grant.userName].filter(Boolean).join(' · '), selection: grant.toolSelection,
      write: grant.scopes.includes('tools:write') && await canWriteOnPlan(plan, project, grant.userId, member.role),
    });
  }
  return connections.map(({ key, name, selection, write }) => {
    const read = reads.find(row => row.connectionKey === key);
    // A per-request URL may have narrowed a saved connection. Never widen a
    // historical receipt to include another platform, even after a grant edit.
    const providers = read?.providers?.filter(id => !selection.providers || selection.providers.some(provider => id === provider)) ?? selection.providers;
    return { key, name, providers, write: write && canTargetCampaigns(selection) && !read?.campaignReadOnly, read };
  });
}

export async function readerSummary(viewer: Viewer, brief: BriefView, authorityRevision = 0) {
  const notes = new Map([...(brief.in_scope ?? []), ...brief.notes].map(item => [item.id, item]));
  return (await readers(viewer)).map(({ key, name, providers, write, read }) => ({
    key, name, providers, write, last: read ? {
      at: read.readAt.toISOString(), revision: read.revision, rules: read.rulesRevision, notes: read.notesRevision,
      changed: read.authorityRevision !== authorityRevision || read.revision !== brief.revision || read.rulesRevision !== brief.rules.revision || read.notesRevision !== brief.notes_revision,
      items: read.scopeIds.flatMap(id => {
        const item = notes.get(id);
        return item && (!providers || !item.provider || providers.some(provider => provider === item.provider)) ? [item] : [];
      }),
    } : null,
  })).sort((a, b) => (b.last?.at ?? '').localeCompare(a.last?.at ?? ''));
}

export async function previewReader(viewer: Viewer, key: string) {
  const reader = (await readers(viewer)).find(item => item.key === key);
  if (!reader) throw new HttpError('This connection is unavailable.', 403);
  return assistantBrief(viewer.organizationId, reader.providers, reader.write);
}
