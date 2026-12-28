import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  authenticateMcpOAuthAccessToken,
  createMcpAuthorizationCode,
  exchangeMcpAuthorizationCode,
  exchangeMcpRefreshToken,
  listMcpOAuthGrants,
  registerMcpOAuthClient,
  revokeMcpOAuthToken,
} from '@/lib/mcp/oauth-repository';
import { loadToolSelection, saveToolSelection } from '@/lib/assistants/tool-catalog';
import { resolveMembership } from '@/lib/repository';
import { digestState } from '@/lib/crypto';
import { closeDbForTests, db } from '@/lib/db';
import { admin, createTestUser, describeDatabase } from './fixtures/supabase';
import { mcpResourceUrl, pkceChallenge, type AuthorizationRequest } from '@/lib/mcp/oauth';

describeDatabase('MCP OAuth persistence and token lifecycle', () => {
  let userId: string;
  let organizationId: string;
  let clientId: string;
  const verifier = 'v'.repeat(64);
  const redirectUri = 'http://127.0.0.1:45892/callback';

  beforeAll(async () => {
    userId = (await createTestUser('mcp-oauth')).id;
    organizationId = (await resolveMembership(userId)).organizationId;
    const client = await registerMcpOAuthClient({
      clientName: 'Database OAuth test',
      redirectUris: [redirectUri],
      grantTypes: ['authorization_code', 'refresh_token'],
      responseTypes: ['code'],
      tokenEndpointAuthMethod: 'none',
    });
    clientId = client.clientId;
  });

  afterAll(async () => {
    if (organizationId) await db()`delete from public.organizations where id = ${organizationId}`;
    if (clientId) await db()`delete from private.mcp_oauth_clients where client_id = ${clientId}`;
    if (userId) await admin.auth.admin.deleteUser(userId);
    await closeDbForTests();
  });

  it('enforces PKCE and one-time codes, tolerates concurrent refresh rotation, and revokes access tokens', async () => {
    const authorization: AuthorizationRequest = {
      clientId,
      clientName: 'Database OAuth test',
      redirectUri,
      scopes: ['tools:read', 'tools:write'],
      codeChallenge: pkceChallenge(verifier),
      resource: mcpResourceUrl(),
      state: 'test-state',
    };
    const code = await createMcpAuthorizationCode({ organizationId, userId, role: 'owner', scopes: ['tools:read'] }, authorization);
    await expect(exchangeMcpAuthorizationCode({
      clientId, code, codeVerifier: 'x'.repeat(64), redirectUri, resource: mcpResourceUrl(),
    })).rejects.toThrow(/PKCE/);

    const first = await exchangeMcpAuthorizationCode({
      clientId, code, codeVerifier: verifier, redirectUri, resource: mcpResourceUrl(),
    });
    expect(first).toMatchObject({ expiresIn: 3600, scopes: ['tools:read'] });
    await expect(authenticateMcpOAuthAccessToken(first.accessToken)).resolves.toMatchObject({
      organizationId,
      userId,
      clientId,
      scopes: ['tools:read'],
    });
    await expect(exchangeMcpAuthorizationCode({
      clientId, code, codeVerifier: verifier, redirectUri, resource: mcpResourceUrl(),
    })).rejects.toThrow(/already used/);

    const catalogConnection = { organizationId, userId, clientId, resource: mcpResourceUrl() };
    expect(await loadToolSelection(catalogConnection)).toEqual({ profile: 'full', providers: null });
    const listedSelection = async () => (await listMcpOAuthGrants(organizationId, userId))
      .find(grant => grant.clientId === clientId && grant.userId === userId)?.toolSelection;
    expect(await listedSelection()).toEqual({ profile: 'full', providers: null });
    await saveToolSelection(catalogConnection, { profile: 'standard', providers: ['meta'] });
    expect(await listedSelection()).toEqual({ profile: 'standard', providers: ['meta'] });

    const [second, concurrent] = await Promise.all([
      exchangeMcpRefreshToken({
        clientId,
        refreshToken: first.refreshToken,
        scopes: 'tools:read',
        resource: mcpResourceUrl(),
      }),
      exchangeMcpRefreshToken({
        clientId,
        refreshToken: first.refreshToken,
        scopes: 'tools:read',
        resource: mcpResourceUrl(),
      }),
    ]);
    expect(second.scopes).toEqual(['tools:read']);
    const refreshedPrincipal = await authenticateMcpOAuthAccessToken(second.accessToken);
    expect(await loadToolSelection(refreshedPrincipal!)).toEqual({ profile: 'standard', providers: ['meta'] });
    await saveToolSelection(catalogConnection, { profile: 'reporting', providers: [] });
    expect(await loadToolSelection(refreshedPrincipal!)).toEqual({ profile: 'reporting', providers: [] });
    expect(await listedSelection()).toEqual({ profile: 'reporting', providers: [] });
    expect(concurrent.scopes).toEqual(['tools:read']);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect([second.reusedRotatedToken, concurrent.reusedRotatedToken].sort()).toEqual([false, true]);
    expect(concurrent.refreshToken).not.toBe(second.refreshToken);

    await db()`
      update private.mcp_oauth_refresh_tokens
      set consumed_at = now() - interval '2 minutes'
      where token_hash = ${digestState(first.refreshToken)}
    `;
    await expect(exchangeMcpRefreshToken({
      clientId, refreshToken: first.refreshToken, resource: mcpResourceUrl(),
    })).rejects.toThrow(/already rotated/);

    const refresh = (refreshToken: string) => exchangeMcpRefreshToken({ clientId, refreshToken, resource: mcpResourceUrl() });
    await expect(refresh(first.refreshToken)).rejects.toMatchObject({ reason: 'rotated' });
    await expect(refresh('unknown')).rejects.toMatchObject({ reason: 'unknown' });
    await revokeMcpOAuthToken(clientId, concurrent.refreshToken);
    await expect(refresh(concurrent.refreshToken)).rejects.toMatchObject({ reason: 'revoked' });
    await db()`update private.mcp_oauth_refresh_tokens set created_at = now() - interval '2 days', expires_at = now() - interval '1 second'
      where token_hash = ${digestState(second.refreshToken)}`;
    await expect(refresh(second.refreshToken)).rejects.toMatchObject({ reason: 'expired' });

    await revokeMcpOAuthToken(clientId, second.accessToken);
    await expect(authenticateMcpOAuthAccessToken(second.accessToken)).resolves.toBeUndefined();
  });
});
