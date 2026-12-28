import { NextResponse } from 'next/server';
import { verifiedUser } from '@/lib/auth/saml';
import { env } from '@/lib/env';
import type { LoginErrorCode } from '@/lib/auth/login-notices';
import { safeReturnPath } from '@/lib/auth/return-path';
import { createClient } from '@/lib/supabase/server';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const returnTo = safeReturnPath(url.searchParams.get('return_to'));
  const sso = url.searchParams.get('sso') === '1';
  const ssoError = () => NextResponse.redirect(new URL('/login/sso?' + new URLSearchParams({ error: '1', return_to: returnTo }), env().ADPORT_CLOUD_BASE_URL));
  if (sso && !code) return ssoError();
  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (sso) {
      if (error) return ssoError();
      if (!(await verifiedUser(supabase)).samlGroup) {
        await supabase.auth.signOut({ scope: 'local' });
        return ssoError();
      }
    }
    if (error) {
      const target = new URL(returnTo, env().ADPORT_CLOUD_BASE_URL);
      if (target.pathname === '/auth/reset-password') {
        target.searchParams.set('error', 'invalid');
        return NextResponse.redirect(target);
      }
      const query = new URLSearchParams({ error: 'link' satisfies LoginErrorCode });
      if (returnTo !== '/dashboard') query.set('return_to', returnTo);
      return NextResponse.redirect(new URL('/login?' + query, env().ADPORT_CLOUD_BASE_URL));
    }
  }
  return NextResponse.redirect(new URL(returnTo, env().ADPORT_CLOUD_BASE_URL));
}
