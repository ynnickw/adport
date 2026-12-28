import 'server-only';
import { randomBytes, randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import type { AgentProject } from '@adport/core';
import { db } from '@/lib/db';
import { digestState } from '@/lib/crypto';
import {
  OAuthGrantError,
  type AuthorizationRequest,
  type McpOAuthClient,
  type McpOAuthScope,
  parseScopes,
  pkceChallenge,
  signAccessToken,
  verifyAccessTokenSignature,
} from '@/lib/mcp/oauth';
import type { TenantPrincipal } from '../types';
import type { ToolSelection } from '@adport/core';
import { LEGACY_TOOL_SELECTION, toolSelectionSchema } from '@/lib/mcp/tool-selection';
import { HttpError } from '@/lib/http';
import { catalogConnectionKey } from '../assistants/tool-catalog';
import { mcpProjectLogoUrls } from './project-logos';
import { resolveMembership } from '../repository';
import { lockProjectOrganization } from '../organizations/member-capacity';
import { requireOrganizationAdmin } from '../organizations/workspaces';

const ACCESS_TOKEN_SECONDS = 60 * 60;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;
// Multiple scheduled clients can observe the same expired access token and
// refresh concurrently. Keep the consumed token usable briefly so both calls
// can complete, while retaining rotation and a bounded replay window.
const REFRESH_TOKEN_REUSE_GRACE_SECONDS = 60;

export async function listMcpProjects(principal: Partial<TenantPrincipal>, includeLogos = false): Promise<AgentProject[]> {
  if (!principal.userId) return [];
  const organizationIds = principal.oauthOrganizationGroupIds ?? (principal.oauthOrganizationGroupId ? [principal.oauthOrganizationGroupId] : null);
  const rows = await db()<Array<{ id: string; name: string; organizationName: string; logoPath: string | null; role: string; providers: string[] }>>`
    select project.id, project.name, project.logo_path, company.name as organization_name, access.role,
      array(select connection.provider from public.connections connection
        where connection.organization_id = project.id and connection.status = 'connected' order by connection.provider) as providers
    from private.project_memberships access
    join public.organizations project on project.id = access.organization_id
    join public.organization_groups company on company.id = project.organization_group_id
    where access.user_id = ${principal.userId}
      and ((${organizationIds}::uuid[] is null and project.id = ${principal.organizationId ?? null})
        or company.id = any(${organizationIds}::uuid[]))
    order by project.created_at, project.id
  `;
  const logos = includeLogos ? await mcpProjectLogoUrls(rows) : new Map<string, string>();
  return rows.map(({ organizationName, logoPath, ...project }) => ({ ...project, organization_name: organizationName,
    ...(logoPath && logos.has(logoPath) ? { logo_url: logos.get(logoPath)! } : {}),
  }));
}

interface McpOAuthTokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scopes: McpOAuthScope[];
  reusedRotatedToken?: boolean;
}

interface McpOAuthGrantSummary {
  toolSelection: ToolSelection;
  organizationGroupId?: string | null;
  organizationGrantId?: string | null;
  organizationGroupIds?: string[] | null;
  clientId: string;
  userId: string;
  userName?: string | null;
  clientName: string;
  clientUri: string | null;
  scopes: McpOAuthScope[];
  resource: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  status: 'active' | 'rotated' | 'revoked' | 'expired';
}

/**
 * List the latest MCP OAuth grant per client, user, and resource as credential
 * metadata. Historical grants remain visible after rotation, expiry, or
 * revocation; raw access and refresh tokens are never recoverable or returned.
 */
export async function listMcpOAuthGrants(organizationId: string, viewerUserId?: string): Promise<McpOAuthGrantSummary[]> {
  const grants = await db()<Array<Omit<McpOAuthGrantSummary, 'status' | 'toolSelection'> & {
    grantSelection: unknown;
    consumedAt: Date | null;
    revokedAt: Date | null;
  }>>`
    select distinct on (refresh.client_id, refresh.user_id, refresh.resource, refresh.organization_group_id, refresh.organization_grant_id)
      refresh.client_id,
      refresh.organization_group_id,
      refresh.organization_grant_id,
      case when grant_row.id is not null then jsonb_build_object(
        'profile', grant_row.profile, 'providers', grant_row.providers, 'categories', grant_row.categories
      ) end as grant_selection,
      case when refresh.user_id = ${viewerUserId ?? null} then grant_row.organization_group_ids end as organization_group_ids,
      refresh.user_id,
      (select profile.display_name from public.profiles profile where profile.user_id = refresh.user_id) as user_name,
      client.client_name,
      client.client_uri,
      refresh.scopes,
      refresh.resource,
      refresh.created_at,
      refresh.expires_at,
      refresh.consumed_at,
      refresh.revoked_at,
      access.last_used_at
    from private.mcp_oauth_refresh_tokens refresh
    join private.mcp_oauth_clients client on client.client_id = refresh.client_id
    left join private.mcp_oauth_organization_grants grant_row on grant_row.id = refresh.organization_grant_id
      and grant_row.user_id = refresh.user_id and grant_row.client_id = refresh.client_id and grant_row.resource = refresh.resource
    left join lateral (
      select token.last_used_at
      from private.mcp_oauth_access_tokens token
      where token.organization_id is not distinct from refresh.organization_id
        and token.user_id = refresh.user_id
        and token.client_id = refresh.client_id
        and token.resource = refresh.resource
        and token.organization_group_id is not distinct from refresh.organization_group_id
        and token.organization_grant_id is not distinct from refresh.organization_grant_id
        and token.revoked_at is null
      order by token.created_at desc
      limit 1
    ) access on true
    where refresh.organization_id = ${organizationId}
      or refresh.organization_group_id = (select organization_group_id from public.organizations where id = ${organizationId})
      or exists (select 1 from public.organizations project
        join private.project_memberships membership on membership.organization_id = project.id and membership.user_id = grant_row.user_id
        where project.id = ${organizationId} and project.organization_group_id = any(grant_row.organization_group_ids))
    order by refresh.client_id, refresh.user_id, refresh.resource, refresh.organization_group_id, refresh.organization_grant_id, refresh.created_at desc
  `;
  // Multi-organization settings came from the identity-checked join above.
  // Fetch all other settings together, including rotated and expired connections.
  const keys = grants.map(grant => grant.organizationGrantId ? null : catalogConnectionKey({
    organizationId, userId: grant.userId, clientId: grant.clientId, resource: grant.resource,
    oauthOrganizationGroupId: grant.organizationGroupId ?? undefined,
  }));
  const requested = keys.filter(key => key !== null);
  const settings = requested.length ? await db()<Array<{ connectionKey: string } & ToolSelection>>`
    select connection_key, profile, providers, categories from private.mcp_tool_catalog_settings
    where connection_key = any(${requested}::text[])
  ` : [];
  const selections = new Map(settings.map(row => [row.connectionKey, toolSelectionSchema.parse(row)]));
  return grants.map(({ consumedAt, revokedAt, grantSelection, ...grant }, index): McpOAuthGrantSummary => {
    const key = keys[index];
    if (!key && !grantSelection) throw new HttpError('This assistant connection is no longer available.', 403);
    return {
      ...grant,
      toolSelection: key ? selections.get(key) ?? LEGACY_TOOL_SELECTION : toolSelectionSchema.parse(grantSelection),
      status: revokedAt ? 'revoked' : grant.expiresAt.getTime() <= Date.now() ? 'expired' : consumedAt ? 'rotated' : 'active',
    };
  });
}

export async function registerMcpOAuthClient(input: {
  clientName: string;
  clientUri?: string;
  logoUri?: string;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: 'none';
}): Promise<McpOAuthClient> {
  const clientId = `adp_client_${randomBytes(24).toString('base64url')}`;
  const rows = await db()<McpOAuthClient[]>`
    insert into private.mcp_oauth_clients
      (client_id, client_name, client_uri, logo_uri, redirect_uris, grant_types, response_types, token_endpoint_auth_method)
    values
      (${clientId}, ${input.clientName}, ${input.clientUri ?? null}, ${input.logoUri ?? null},
       ${input.redirectUris}, ${input.grantTypes}, ${input.responseTypes}, ${input.tokenEndpointAuthMethod})
    returning client_id, client_name, client_uri, logo_uri, redirect_uris, grant_types,
      response_types, token_endpoint_auth_method, created_at
  `;
  return rows[0]!;
}

export async function getMcpOAuthClient(clientId: string): Promise<McpOAuthClient | undefined> {
  const rows = await db()<McpOAuthClient[]>`
    select client_id, client_name, client_uri, logo_uri, redirect_uris, grant_types,
      response_types, token_endpoint_auth_method, created_at
    from private.mcp_oauth_clients
    where client_id = ${clientId}
    limit 1
  `;
  return rows[0];
}

export async function createMcpAuthorizationCode(
  principal: TenantPrincipal,
  request: AuthorizationRequest,
  target?: string | { organizationIds: readonly string[]; selection: ToolSelection },
): Promise<string> {
  const userId = principal.userId;
  if (!userId) throw new HttpError('A user session is required to authorize an MCP client.', 401);
  const credentialScopes = principal.grantedScopes ?? principal.scopes;
  const scopes = request.scopes.filter((scope) => credentialScopes.includes(scope));
  if (scopes.length === 0) throw new HttpError('This workspace does not grant any of the requested MCP scopes.', 403);
  const code = `adp_code_${randomBytes(32).toString('base64url')}`;
  await db().begin(async sql => {
    let organizationId: string | null = principal.organizationId;
    const organizationGroupId = typeof target === 'string' ? target : null;
    let organizationGrantId: string | null = null;
    if (target && typeof target !== 'string') {
      const organizationIds = [...new Set(target.organizationIds)].sort();
      if (organizationIds.length < 2) throw new HttpError('Select at least two organizations for this connection.', 400);
      // Serialize grant issuance with membership removal in each selected organization.
      await sql`select id from public.organization_groups where id = any(${organizationIds}::uuid[]) order by id for share`;
      const access = await sql`select distinct project.organization_group_id from private.project_memberships membership
        join public.organizations project on project.id = membership.organization_id
        where membership.user_id = ${userId} and project.organization_group_id = any(${organizationIds}::uuid[])`;
      if (access.length !== organizationIds.length) throw new HttpError('You do not have access to every selected organization.', 403);
      const selection = toolSelectionSchema.parse(target.selection);
      const scopeKey = digestState(JSON.stringify([userId, request.clientId, request.resource, organizationIds, [...scopes].sort()]));
      const [grant] = await sql<Array<{ id: string }>>`insert into private.mcp_oauth_organization_grants
          (scope_key, user_id, client_id, resource, organization_group_ids, profile, providers, categories)
        values (${scopeKey}, ${userId}, ${request.clientId}, ${request.resource}, ${organizationIds}, ${selection.profile}, ${selection.providers}, ${selection.categories ?? null})
        on conflict (scope_key) do update set profile = excluded.profile, providers = excluded.providers, categories = excluded.categories returning id`;
      organizationGrantId = grant!.id;
      organizationId = null;
    } else if (organizationGroupId) {
      const [company] = await sql<Array<{ defaultProjectId: string }>>`
        select company.default_project_id from public.organization_groups company
        join public.organizations project on project.organization_group_id = company.id
        join private.project_memberships access on access.organization_id = project.id
        where company.id = ${organizationGroupId} and project.id = ${principal.organizationId} and access.user_id = ${userId}
        for share of company`;
      if (!company) throw new HttpError('You do not have access to this organization.', 403);
      organizationId = company.defaultProjectId;
    } else {
      await sql`select id from public.organizations where id = ${organizationId} for share`;
      await resolveMembership(userId, organizationId, sql);
    }
    await sql`
      insert into private.mcp_oauth_authorization_codes
        (code_hash, organization_id, organization_group_id, organization_grant_id, user_id, client_id, redirect_uri, scopes, code_challenge, resource, expires_at)
      values
        (${digestState(code)}, ${organizationId}, ${organizationGroupId}, ${organizationGrantId}, ${userId}, ${request.clientId},
         ${request.redirectUri}, ${scopes}, ${request.codeChallenge}, ${request.resource}, now() + interval '10 minutes')`;
  });
  return code;
}

async function issueTokenPair(
  sql: postgres.TransactionSql,
  input: { organizationId: string | null; organizationGroupId: string | null; organizationGrantId: string | null;
    userId: string; clientId: string; scopes: McpOAuthScope[]; resource: string; verifiedAt?: Date | null; lastReadAt?: Date | null },
): Promise<McpOAuthTokenPair> {
  const access = await sql`select access.role from private.project_memberships access
    join public.organizations project on project.id = access.organization_id
    where access.user_id = ${input.userId}
      and ((${input.organizationGroupId}::uuid is null and project.id = ${input.organizationId})
        or project.organization_group_id = ${input.organizationGroupId}
        or exists (select 1 from private.mcp_oauth_organization_grants grant_row
          where grant_row.id = ${input.organizationGrantId} and grant_row.user_id = ${input.userId}
            and grant_row.client_id = ${input.clientId} and grant_row.resource = ${input.resource}
            and project.organization_group_id = any(grant_row.organization_group_ids))) limit 1`;
  if (!access.length) throw new OAuthGrantError('Project access has been revoked.');
  const now = Math.floor(Date.now() / 1000);
  const tokenId = randomUUID();
  const refreshToken = `adp_refresh_${randomBytes(40).toString('base64url')}`;
  await sql`
    insert into private.mcp_oauth_access_tokens
      (token_id, organization_id, organization_group_id, organization_grant_id, user_id, client_id, scopes, resource, expires_at)
    values
      (${tokenId}, ${input.organizationId}, ${input.organizationGroupId}, ${input.organizationGrantId}, ${input.userId}, ${input.clientId}, ${input.scopes},
       ${input.resource}, to_timestamp(${now + ACCESS_TOKEN_SECONDS}))
  `;
  await sql`
    insert into private.mcp_oauth_refresh_tokens
      (token_hash, organization_id, organization_group_id, organization_grant_id, user_id, client_id, scopes, resource, expires_at, verified_at, last_read_at)
    values
      (${digestState(refreshToken)}, ${input.organizationId}, ${input.organizationGroupId}, ${input.organizationGrantId}, ${input.userId}, ${input.clientId},
       ${input.scopes}, ${input.resource}, to_timestamp(${now + REFRESH_TOKEN_SECONDS}), ${input.verifiedAt ?? null}, ${input.lastReadAt ?? null})
  `;
  const accessToken = signAccessToken({
    sub: input.userId,
    aud: input.resource,
    exp: now + ACCESS_TOKEN_SECONDS,
    iat: now,
    jti: tokenId,
    client_id: input.clientId,
    organization_id: input.organizationId,
    ...(input.organizationGrantId ? { organization_grant_id: input.organizationGrantId } : {}),
    scope: input.scopes.join(' '),
  });
  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_SECONDS, scopes: input.scopes };
}

export async function exchangeMcpAuthorizationCode(input: {
  clientId: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  resource: string;
}): Promise<McpOAuthTokenPair> {
  const codeHash = digestState(input.code);
  return db().begin(async (sql) => {
    await sql`select company.id from public.organization_groups company
      join private.mcp_oauth_authorization_codes code on code.organization_group_id = company.id
      where code.code_hash = ${codeHash} for share of company`;
    await sql`select company.id from private.mcp_oauth_authorization_codes code
      join private.mcp_oauth_organization_grants grant_row on grant_row.id = code.organization_grant_id
      join public.organization_groups company on company.id = any(grant_row.organization_group_ids)
      where code.code_hash = ${codeHash} order by company.id for share of company`;
    // Take the project lock before the credential lock, matching transfers.
    await sql`select project.id from public.organizations project
      join private.mcp_oauth_authorization_codes code on code.organization_id = project.id
      where code.code_hash = ${codeHash} and code.organization_group_id is null for share of project`;
    const rows = await sql<Array<{
      codeHash: string;
      organizationId: string | null;
      organizationGroupId: string | null;
      organizationGrantId: string | null;
      userId: string;
      clientId: string;
      redirectUri: string;
      scopes: McpOAuthScope[];
      codeChallenge: string;
      resource: string;
      expiresAt: Date;
      consumedAt: Date | null;
    }>>`
      select code_hash, organization_id, organization_group_id, organization_grant_id, user_id, client_id, redirect_uri, scopes,
        code_challenge, resource, expires_at, consumed_at
      from private.mcp_oauth_authorization_codes
      where code_hash = ${codeHash}
      for update
    `;
    const code = rows[0];
    if (!code || code.consumedAt || code.expiresAt.getTime() <= Date.now()) throw new OAuthGrantError('Authorization code is invalid, expired, or already used.');
    if (code.clientId !== input.clientId || code.redirectUri !== input.redirectUri || code.resource !== input.resource) {
      throw new OAuthGrantError('Authorization code was not issued for this client, redirect URI, and resource.');
    }
    if (pkceChallenge(input.codeVerifier) !== code.codeChallenge) throw new OAuthGrantError('PKCE verification failed.');
    await sql`
      update private.mcp_oauth_authorization_codes set consumed_at = now()
      where code_hash = ${code.codeHash} and consumed_at is null
    `;
    return issueTokenPair(sql, code);
  });
}

export async function exchangeMcpRefreshToken(input: {
  clientId: string;
  refreshToken: string;
  scopes?: string;
  resource: string;
}): Promise<McpOAuthTokenPair> {
  const tokenHash = digestState(input.refreshToken);
  return db().begin(async (sql) => {
    await sql`select company.id from public.organization_groups company
      join private.mcp_oauth_refresh_tokens refresh on refresh.organization_group_id = company.id
      where refresh.token_hash = ${tokenHash} for share of company`;
    await sql`select company.id from private.mcp_oauth_refresh_tokens refresh
      join private.mcp_oauth_organization_grants grant_row on grant_row.id = refresh.organization_grant_id
      join public.organization_groups company on company.id = any(grant_row.organization_group_ids)
      where refresh.token_hash = ${tokenHash} order by company.id for share of company`;
    await sql`select project.id from public.organizations project
      join private.mcp_oauth_refresh_tokens refresh on refresh.organization_id = project.id
      where refresh.token_hash = ${tokenHash} and refresh.organization_group_id is null for share of project`;
    const rows = await sql<Array<{
      tokenHash: string;
      organizationId: string | null;
      organizationGroupId: string | null;
      organizationGrantId: string | null;
      userId: string;
      clientId: string;
      scopes: McpOAuthScope[];
      resource: string;
      expiresAt: Date;
      consumedAt: Date | null;
      revokedAt: Date | null;
      verifiedAt: Date | null;
      lastReadAt: Date | null;
    }>>`
      select token_hash, organization_id, organization_group_id, organization_grant_id, user_id, client_id, scopes, resource, expires_at, consumed_at, revoked_at, verified_at, last_read_at
      from private.mcp_oauth_refresh_tokens
      where token_hash = ${tokenHash}
      for update
    `;
    const refresh = rows[0];
    const reusedRotatedToken = Boolean(refresh?.consumedAt
      && refresh.consumedAt.getTime() > Date.now() - REFRESH_TOKEN_REUSE_GRACE_SECONDS * 1000);
    if (!refresh || (refresh.consumedAt && !reusedRotatedToken)
      || refresh.revokedAt || refresh.expiresAt.getTime() <= Date.now()) {
      throw new OAuthGrantError('Refresh token is invalid, expired, revoked, or already rotated.',
        !refresh ? 'unknown' : refresh.revokedAt ? 'revoked' : refresh.expiresAt.getTime() <= Date.now() ? 'expired' : 'rotated');
    }
    if (refresh.clientId !== input.clientId || refresh.resource !== input.resource) {
      throw new OAuthGrantError('Refresh token was not issued for this client and resource.');
    }
    const scopes = input.scopes ? parseScopes(input.scopes, []) : refresh.scopes;
    if (scopes.some((scope) => !refresh.scopes.includes(scope))) throw new OAuthGrantError('Requested scope exceeds the original grant.');
    if (!refresh.consumedAt) {
      await sql`
        update private.mcp_oauth_refresh_tokens set consumed_at = now()
        where token_hash = ${refresh.tokenHash} and consumed_at is null
      `;
    }
    return {
      ...await issueTokenPair(sql, { ...refresh, scopes }),
      reusedRotatedToken,
    };
  });
}

export async function authenticateMcpOAuthAccessToken(token: string): Promise<TenantPrincipal | undefined> {
  let claims;
  try {
    claims = verifyAccessTokenSignature(token);
  } catch {
    return undefined;
  }
  const rows = await db()<Array<{
    tokenId: string;
    organizationId: string | null;
    signedOrganizationId: string | null;
    organizationGroupId: string | null;
    organizationGrantId: string | null;
    organizationGroupIds: string[] | null;
    userId: string;
    clientId: string;
    scopes: string[];
    resource: string;
    expiresAt: Date;
    revokedAt: Date | null;
  }>>`
    select access.token_id, access.organization_id, access.signed_organization_id, access.organization_group_id, access.organization_grant_id,
      grant_row.organization_group_ids, access.user_id, access.client_id, access.scopes, access.resource, access.expires_at, access.revoked_at
    from private.mcp_oauth_access_tokens access
    left join private.mcp_oauth_organization_grants grant_row on grant_row.id = access.organization_grant_id
      and grant_row.user_id = access.user_id and grant_row.client_id = access.client_id and grant_row.resource = access.resource
    where access.token_id = ${claims.jti}
    limit 1
  `;
  const found = rows[0];
  if (!found || found.revokedAt || found.expiresAt.getTime() <= Date.now()) return undefined;
  if ((found.signedOrganizationId ?? found.organizationId) !== claims.organization_id
    || (found.organizationGrantId ?? null) !== (claims.organization_grant_id ?? null) || found.userId !== claims.sub
    || found.clientId !== claims.client_id || found.resource !== claims.aud
    || found.scopes.join(' ') !== claims.scope) return undefined;
  let organizationId = found.organizationId;
  let oauthProjectIds: string[] | undefined;
  if (found.organizationGrantId) {
    if (!found.organizationGroupIds?.length) return undefined;
    const projects = await listMcpProjects({ userId: found.userId, oauthOrganizationGroupIds: found.organizationGroupIds });
    oauthProjectIds = projects.map(project => project.id);
    organizationId = oauthProjectIds[0] ?? null;
  }
  if (!organizationId) throw new HttpError('Project access has been revoked.', 403);
  await db()`update private.mcp_oauth_access_tokens set last_used_at = now() where token_id = ${found.tokenId}`;
  return {
    organizationId,
    oauthOrganizationGroupId: found.organizationGroupId ?? undefined,
    ...(found.organizationGrantId && found.organizationGroupIds ? {
      oauthOrganizationGrantId: found.organizationGrantId, oauthOrganizationGroupIds: found.organizationGroupIds, oauthProjectIds,
    } : {}),
    userId: found.userId,
    oauthTokenId: found.tokenId,
    clientId: found.clientId,
    scopes: found.scopes,
  };
}

/**
 * End one assistant connection from the dashboard. Everyone can end their own. A teammate's
 * connection can only be ended by someone who manages everything it reaches, so connections
 * that span several organizations stay with the person who authorized them.
 */
export async function disconnectMcpOAuthGrant(principal: TenantPrincipal, connection: {
  clientId: string; userId: string; resource: string; organizationGroupId: string | null; organizationGrantId: string | null;
}): Promise<void> {
  const { organizationGroupId, organizationGrantId } = connection;
  await db().begin(async sql => {
    const own = connection.userId === principal.userId;
    // Token exchanges share these rows, so no new tokens can appear while the connection ends.
    if (organizationGrantId) {
      if (!own) throw new HttpError('This connection covers several organizations. Only the person who authorized it can disconnect it.', 403);
      await sql`select company.id from private.mcp_oauth_organization_grants grant_row
        join public.organization_groups company on company.id = any(grant_row.organization_group_ids)
        where grant_row.id = ${organizationGrantId} order by company.id for no key update of company`;
    } else {
      const organizationId = await lockProjectOrganization(principal.organizationId, sql);
      if (organizationGroupId && organizationGroupId !== organizationId) throw new HttpError('This assistant connection is no longer active.', 404);
      await sql`select id from public.organizations where id = ${principal.organizationId} for no key update`;
      if (!own && organizationGroupId) await requireOrganizationAdmin(principal.userId!, organizationGroupId, sql);
      else if (!own && !['owner', 'admin'].includes((await resolveMembership(principal.userId!, principal.organizationId, sql)).role ?? '')) {
        throw new HttpError('Owner or admin access is required.', 403);
      }
    }
    const scope = sql`client_id = ${connection.clientId} and user_id = ${connection.userId} and resource = ${connection.resource}
      and organization_group_id is not distinct from ${organizationGroupId}::uuid
      and organization_grant_id is not distinct from ${organizationGrantId}::uuid
      ${organizationGroupId || organizationGrantId ? sql`` : sql`and organization_id = ${principal.organizationId}`}`;
    const refresh = await sql`update private.mcp_oauth_refresh_tokens set revoked_at = now() where ${scope} and revoked_at is null`;
    const access = await sql`update private.mcp_oauth_access_tokens set revoked_at = now() where ${scope} and revoked_at is null`;
    await sql`update private.mcp_oauth_authorization_codes set consumed_at = now() where ${scope} and consumed_at is null`;
    if (!refresh.count && !access.count) throw new HttpError('This assistant connection is no longer active.', 404);
    const [client] = await sql<Array<{ clientName: string }>>`select client_name from private.mcp_oauth_clients where client_id = ${connection.clientId}`;
    await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${principal.organizationId}, ${principal.userId!}, 'settings_updated', 'cloud', 'assistant_disconnect', ${connection.userId},
        ${`Disconnected ${client?.clientName ?? 'an assistant'} from ${organizationGrantId ? 'several organizations' : organizationGroupId ? 'all accessible projects' : 'this project'}`})`;
  });
}

export async function revokeMcpOAuthToken(clientId: string, token: string): Promise<void> {
  let claims;
  try {
    claims = verifyAccessTokenSignature(token);
  } catch {
    // The value may be an opaque refresh token.
  }
  if (claims) {
    if (claims.client_id !== clientId) return;
    await db()`
      update private.mcp_oauth_access_tokens set revoked_at = coalesce(revoked_at, now())
      where token_id = ${claims.jti} and client_id = ${clientId}
    `;
    return;
  }
  // Ending a connection also ends the access tokens that it issued.
  await db()`
    with ended as (
      update private.mcp_oauth_refresh_tokens set revoked_at = now()
      where token_hash = ${digestState(token)} and client_id = ${clientId} and revoked_at is null
      returning client_id, user_id, resource, organization_id, organization_group_id, organization_grant_id
    )
    update private.mcp_oauth_access_tokens access set revoked_at = now()
    from ended
    where access.client_id = ended.client_id and access.user_id = ended.user_id and access.resource = ended.resource
      and access.organization_group_id is not distinct from ended.organization_group_id
      and access.organization_grant_id is not distinct from ended.organization_grant_id
      and (ended.organization_group_id is not null or ended.organization_grant_id is not null or access.organization_id = ended.organization_id)
      and access.revoked_at is null
  `;
}
