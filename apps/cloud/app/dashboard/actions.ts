'use server';

import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

export async function signOut() {
  const supabase = await createClient();
  const { error } = await supabase.auth.signOut();
  // Without a confirmed global sign-out the library keeps the session cookies.
  if (error) await supabase.auth.signOut({ scope: 'local' });
  redirect('/');
}
