import { beforeEach, expect, it, vi } from 'vitest';
import { continueWithEmail, startSso } from '@/app/login/sso/actions';
import { GET } from '@/app/auth/callback/route';

const auth = vi.hoisted(() => ({ signInWithSSO: vi.fn(), exchangeCodeForSession: vi.fn(), signOut: vi.fn() }));
const mocks = vi.hoisted(() => ({ samlConnection: vi.fn(), verifiedUser: vi.fn() }));
vi.mock('@/lib/auth/saml', () => mocks);
vi.mock('@/lib/env', () => ({ env: () => ({ ADPORT_CLOUD_BASE_URL: 'https://app.adport.dev' }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth }) }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(url); } }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.samlConnection.mockResolvedValue({ providerId: 'approved' });
  auth.signInWithSSO.mockResolvedValue({ data: { url: 'https://idp.example/signin' }, error: null });
  auth.exchangeCodeForSession.mockResolvedValue({ error: null });
});

it('uses the configured provider and returns to the invitation after code exchange', async () => {
  const form = new FormData();
  form.set('email', 'name@example.test');
  form.set('providerId', 'untrusted');
  form.set('return_to', '/auth/invite?token=fixture');
  await expect(startSso(form)).rejects.toThrow('https://idp.example/signin');
  const callback = 'https://app.adport.dev/auth/callback?return_to=%2Fauth%2Finvite%3Ftoken%3Dfixture&sso=1';
  expect(auth.signInWithSSO).toHaveBeenCalledWith({ providerId: 'approved', options: { redirectTo: callback } });
  mocks.verifiedUser.mockResolvedValue({ samlGroup: 'company' });
  const response = await GET(new Request(callback + '&code=temporary'));
  expect(auth.exchangeCodeForSession).toHaveBeenCalledWith('temporary');
  expect(response.headers.get('location')).toBe('https://app.adport.dev/auth/invite?token=fixture');
});

it('does not contact an unconfigured provider or accept an external return destination', async () => {
  mocks.samlConnection.mockResolvedValue(undefined);
  const form = new FormData();
  form.set('return_to', '//outside.example');
  await expect(startSso(form)).rejects.toThrow('/login/sso?error=1&return_to=%2Fdashboard');
  expect(auth.signInWithSSO).not.toHaveBeenCalled();
});

it('clears the local session if the plan changed during login', async () => {
  mocks.verifiedUser.mockResolvedValue({});
  const response = await GET(new Request('https://app.adport.dev/auth/callback?sso=1&code=temporary'));
  expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  expect(response.headers.get('location')).toContain('/login/sso?error=1');
});

it('discovers company SSO before asking for a password, preserving the destination', async () => {
  const form = new FormData();
  form.set('email', 'member@example.test');
  form.set('return_to', '/dashboard/team');
  await expect(continueWithEmail({}, form)).rejects.toThrow('https://idp.example/signin');
  expect(auth.signInWithSSO).toHaveBeenCalledWith({ providerId: 'approved', options: {
    redirectTo: 'https://app.adport.dev/auth/callback?return_to=%2Fdashboard%2Fteam&sso=1',
  } });
  mocks.samlConnection.mockResolvedValue(undefined);
  expect(await continueWithEmail({}, form)).toEqual({ email: 'member@example.test' });
  expect(auth.signInWithSSO).toHaveBeenCalledTimes(1);
});
