'use server';

import { z } from 'zod';
import { redirect } from 'next/navigation';
import { safeReturnPath } from '@/lib/auth/return-path';
import { samlConnection } from '@/lib/auth/saml';
import { createClient } from '@/lib/supabase/server';
import { env } from '@/lib/env';

export interface EmailStep { email?: string; error?: string }

export async function continueWithEmail(_previous: EmailStep, form: FormData): Promise<EmailStep> {
  const parsed = z.string().trim().email().max(254).safeParse(form.get('email'));
  if (!parsed.success) return { error: 'Enter a valid email address.' };
  // Route by organization domain only. Never disclose whether a user exists.
  const connection = await samlConnection(parsed.data);
  if (!connection) return { email: parsed.data };
  return openProvider(connection.providerId, safeReturnPath(form.get('return_to')));
}

export async function startSso(form: FormData) {
  const returnTo = safeReturnPath(form.get('return_to'));
  const connection = await samlConnection(String(form.get('email') ?? ''));
  if (!connection) redirect('/login/sso?' + new URLSearchParams({ error: '1', return_to: returnTo }));
  return openProvider(connection.providerId, returnTo);
}

async function openProvider(providerId: string, returnTo: string): Promise<never> {
  const callback = new URL('/auth/callback', env().ADPORT_CLOUD_BASE_URL);
  callback.searchParams.set('return_to', returnTo);
  callback.searchParams.set('sso', '1');
  const { data, error } = await (await createClient()).auth.signInWithSSO({
    providerId, options: { redirectTo: callback.toString() },
  });
  if (!error && data.url) redirect(data.url);
  redirect('/login/sso?' + new URLSearchParams({ error: '1', return_to: returnTo }));
}
