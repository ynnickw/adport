import { NextResponse } from 'next/server';
import { verifiedUser } from '@/lib/auth/saml';
import { env } from '@/lib/env';
import type { LoginErrorCode } from '@/lib/auth/login-notices';
import { loginPath, safeReturnPath } from '@/lib/auth/return-path';
import { createClient } from '@/lib/supabase/server';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const returnTo = safeReturnPath(url.searchParams.get('return_to'));
  const sso = url.searchParams.get('sso') === '1';
  const ssoError = () => NextResponse.redirect(new URL('/login/sso?' + new URLSearchParams({ error: '1', return_to: returnTo }), env().ADPORT_CLOUD_BASE_URL));
  if (sso && !code) return ssoError();
  const failed = (error: LoginErrorCode) => {
    const target = new URL(returnTo, env().ADPORT_CLOUD_BASE_URL);
    if (target.pathname === '/auth/reset-password') {
      target.searchParams.set('error', 'invalid');
      return NextResponse.redirect(target);
    }
    return NextResponse.redirect(new URL(loginPath(returnTo, { error }), env().ADPORT_CLOUD_BASE_URL));
  };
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
    if (error) return failed('link');
  } else if (url.searchParams.has('error')) {
    return failed(url.searchParams.get('error_code') === 'otp_expired' ? 'link' : 'unfinished');
  }
  return NextResponse.redirect(new URL(returnTo, env().ADPORT_CLOUD_BASE_URL));
}
