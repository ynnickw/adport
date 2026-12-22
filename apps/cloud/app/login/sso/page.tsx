import Link from 'next/link';
import { BrandLockup } from '@/components/connections/logos';
import { AuthFrame } from '@/components/ui/ui';
import { Input } from '@/components/ui/controls';
import { PendingButton } from '@/components/ui/pending-button';
import { safeReturnPath } from '@/lib/auth/return-path';
import { startSso } from './actions';

export const metadata = { title: 'Company single sign-on' };

export default async function SsoPage({ searchParams }: { searchParams: Promise<{ return_to?: string; error?: string }> }) {
  const params = await searchParams;
  const returnTo = safeReturnPath(params.return_to ?? null);
  return <AuthFrame label="Company single sign-on">
    <BrandLockup size="large" />
    <h1>Sign in with company SSO</h1>
    <p>Enter your work email to continue to your company’s sign-in page.</p>
    {params.error ? <div className="error-callout" role="alert">We couldn’t sign you in. Check your work email or ask your admin about SSO setup.</div> : null}
    <form action={startSso} className="form">
      <input type="hidden" name="return_to" value={returnTo} />
      <label className="field"><span>Work email</span><Input type="email" name="email" autoComplete="email" required maxLength={254} placeholder="you@company.com" /></label>
      <PendingButton className="button full" pendingLabel="Opening SSO…">Continue with SSO</PendingButton>
    </form>
    <p className="auth-switch"><Link href={'/login?return_to=' + encodeURIComponent(returnTo)}>Back to sign in</Link></p>
  </AuthFrame>;
}
