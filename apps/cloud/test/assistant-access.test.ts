import { expect, it, vi } from 'vitest';
import { assistantAccess } from '@/lib/connections/assistant-access';

const list = vi.hoisted(() => vi.fn());
vi.mock('@/lib/mcp/oauth-repository', () => ({ listMcpOAuthGrants: list }));

it('counts only my active read grants for each platform, including all-project selections', async () => {
  const grant = { userId: 'me', scopes: ['tools:read'], status: 'active', toolSelection: { providers: null } };
  list.mockResolvedValueOnce([grant, { ...grant, userId: 'someone' }, { ...grant, status: 'expired' },
    { ...grant, scopes: [] }, { ...grant, toolSelection: { providers: [] } },
    { ...grant, toolSelection: { providers: ['gtm'] } }]);
  expect(await assistantAccess('project', 'me')).toMatchObject({ gtm: 2, google: 1, posthog: 1 });
  expect(list).toHaveBeenCalledWith('project', 'me');
  list.mockRejectedValueOnce(new Error('offline'));
  expect(await assistantAccess('project', 'me')).toBeUndefined();
});
