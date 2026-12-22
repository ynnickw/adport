import { expect, it, vi } from 'vitest';
import { catalogConnectionKey } from '@/lib/assistants/tool-catalog';
import { listMcpOAuthGrants } from '@/lib/mcp/oauth-repository';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ db: () => query }));

const resource = 'https://app.adport.test/mcp';
const grant = {
  clientId: 'client', userId: 'owner', resource, organizationGroupId: null, organizationGrantId: null,
  expiresAt: new Date(Date.now() + 60_000), consumedAt: null, revokedAt: null, grantSelection: null,
};

it('batches settings across project and organization grants without mixing their scopes', async () => {
  const project = { organizationId: 'project', userId: grant.userId, clientId: grant.clientId, resource };
  const projectKey = catalogConnectionKey(project);
  const groupKey = catalogConnectionKey({ ...project, oauthOrganizationGroupId: 'team' });
  query.mockReset().mockResolvedValueOnce([
    grant,
    { ...grant, organizationGroupId: 'team' },
    { ...grant, organizationGrantId: 'multi', grantSelection: { profile: 'reporting', providers: [] } },
    ...Array.from({ length: 20 }, (_, index) => ({ ...grant, clientId: 'old-' + index, revokedAt: new Date() })),
  ]).mockResolvedValueOnce([
    { connectionKey: groupKey, profile: 'full', providers: ['meta'] },
    { connectionKey: projectKey, profile: 'standard', providers: ['google'] },
  ]);
  const listed = await listMcpOAuthGrants('project', 'owner');
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[1]![1]).toHaveLength(22);
  expect(listed.slice(0, 3).map(item => item.toolSelection)).toEqual([
    { profile: 'standard', providers: ['google'] }, { profile: 'full', providers: ['meta'] }, { profile: 'reporting', providers: [] },
  ]);
  expect(listed[2]).not.toHaveProperty('grantSelection');
  expect(listed[3]).toMatchObject({ status: 'revoked', toolSelection: { profile: 'full', providers: null } });
});

it('does not fall back to legacy full access if a multi-organization grant is missing', async () => {
  query.mockReset().mockResolvedValueOnce([{ ...grant, organizationGrantId: 'missing' }]);
  await expect(listMcpOAuthGrants('project', 'owner')).rejects.toThrow('no longer available');
  expect(query).toHaveBeenCalledTimes(1);
});
