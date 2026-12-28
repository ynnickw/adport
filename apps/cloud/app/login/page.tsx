import { redirect } from 'next/navigation';
import { AuthScreen } from '@/components/auth/auth-screen';
import { loginErrorText, loginMessageText } from '@/lib/auth/login-notices';
import { safeReturnPath } from '@/lib/auth/return-path';
import { createClient } from '@/lib/supabase/server';
import { verifiedUser } from '@/lib/auth/saml';

export const metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ mode?: string; error?: string; message?: string; return_to?: string }> }) {
  const { mode, error, message, return_to: returnTo } = await searchParams;
  const supabase = await createClient();
  const { data } = await verifiedUser(supabase);
  if (data.user) redirect(safeReturnPath(returnTo ?? null));
  return <AuthScreen mode={mode === 'signup' ? 'signup' : 'signin'} error={loginErrorText(error)} message={loginMessageText(message)} returnTo={returnTo} />;
}
