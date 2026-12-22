import { expect, it, vi } from 'vitest';
import { revokeMcpOAuthToken } from '@/lib/mcp/oauth-repository';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ db: () => query }));
vi.mock('@/lib/mcp/oauth', () => ({
  verifyAccessTokenSignature: () => ({ client_id: 'client', jti: 'fixture' }),
}));

it('never treats a failed access-token revocation as an opaque refresh token', async () => {
  const failure = Object.assign(new Error('timeout'), { code: 'QUERY_TIMEOUT' });
  query.mockRejectedValueOnce(failure).mockResolvedValueOnce([]);
  await expect(revokeMcpOAuthToken('client', 'fixture')).rejects.toBe(failure);
  expect(query).toHaveBeenCalledTimes(1);
});
