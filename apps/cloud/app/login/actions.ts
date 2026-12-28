'use server';

import { redirect } from 'next/navigation';
import { env } from '@/lib/env';
import { CONFIRM_EMAIL_MESSAGE, signUpErrorCode } from '@/lib/auth/login-notices';
import { loginPath, safeReturnPath } from '@/lib/auth/return-path';
import { createClient } from '@/lib/supabase/server';

const socialProviders = new Set(['google', 'azure', 'github']);

function credentials(formData: FormData, mode: 'signin' | 'signup') {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  if (!email || password.length < 12) {
    redirect(loginPath(safeReturnPath(formData.get('return_to')), { error: 'credentials' }, mode));
  }
  return { email, password };
}

export async function signIn(_state: { error?: string }, formData: FormData): Promise<{ error?: string }> {
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(credentials(formData, 'signin'));
  if (error) return { error: error.code === 'email_not_confirmed' ? 'Confirm your email before signing in.' : 'Couldn’t sign in. Check your email and password or use a sign-in link.' };
  redirect(safeReturnPath(formData.get('return_to')));
}

export async function signUp(formData: FormData) {
  const supabase = await createClient();
  const input = credentials(formData, 'signup');
  const displayName = String(formData.get('display_name') ?? '').trim();
  const returnTo = safeReturnPath(formData.get('return_to'));
  const { data, error } = await supabase.auth.signUp({
    ...input,
    options: {
      data: { full_name: displayName || input.email.split('@')[0] },
      emailRedirectTo: `${env().ADPORT_CLOUD_BASE_URL}/auth/callback${returnTo === '/dashboard' ? '' : `?return_to=${encodeURIComponent(returnTo)}`}`,
    },
  });
  if (error) redirect(loginPath(returnTo, { error: signUpErrorCode(error.code) }, 'signup'));
  if (data.session) redirect(returnTo);
  redirect(loginPath(returnTo, { message: CONFIRM_EMAIL_MESSAGE }));
}

export async function signInWithSocialProvider(formData: FormData) {
  const provider = String(formData.get('provider') ?? '');
  const returnTo = safeReturnPath(formData.get('return_to'));
  const mode = formData.get('mode') === 'signup' ? 'signup' : 'signin';
  if (!socialProviders.has(provider)) redirect(loginPath(returnTo, { error: 'provider' }, mode));

  const callback = new URL('/auth/callback', env().ADPORT_CLOUD_BASE_URL);
  if (returnTo !== '/dashboard') callback.searchParams.set('return_to', returnTo);

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: provider as 'google' | 'azure' | 'github',
    options: { redirectTo: callback.toString(), ...(provider === 'azure' ? { scopes: 'email' } : {}) },
  });
  if (error || !data.url) redirect(loginPath(returnTo, { error: 'social' }, mode));
  redirect(data.url);
}
