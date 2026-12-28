import { beforeEach, expect, it, vi } from 'vitest';

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/navigation', () => ({ redirect: (url: string): never => { throw new Error(`redirect:${url}`); } }));
vi.mock('next/headers', () => ({ cookies: async () => ({
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  set: (name: string, value: string, options: { maxAge?: number }) => { if (options.maxAge === 0) jar.delete(name); else jar.set(name, value); },
}) }));
vi.mock('@/lib/env', () => ({ env: () => ({ NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'publishable' }) }));
import { signOut } from '@/app/dashboard/actions';

beforeEach(() => {
  const session = { access_token: 'header.payload.signature', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user' } };
  jar.clear();
  jar.set('sb-example-auth-token', 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'));
});

it.each([204, 503])('removes the session from this browser when Auth answers %i', async status => {
  const fetch = vi.fn(async (_url: string) => new Response(status === 204 ? null : '{}', { status }));
  vi.stubGlobal('fetch', fetch);
  await expect(signOut()).rejects.toThrow('redirect:/');
  expect(String(fetch.mock.calls[0]![0])).toContain('/logout?scope=global');
  expect([...jar.keys()]).toEqual([]);
});
