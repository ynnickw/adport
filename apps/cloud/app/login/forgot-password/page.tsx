import Link from 'next/link';
import { AuthFrame } from '@/components/ui/ui';
import { safeReturnPath } from '@/lib/auth/return-path';
import { EmailLinkForm } from '../email-link/email-link-form';
import { requestPasswordReset } from './actions';

export const metadata = { title: 'Reset password' };
export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ return_to?: string }> }) {
  const params = await searchParams;
  const returnTo = safeReturnPath(params.return_to ?? null);
  return <AuthFrame label="reset password"><h1>Reset your password.</h1><p>We will email you a link to choose a new password.</p>
    <EmailLinkForm returnTo={returnTo} request={requestPasswordReset} submitLabel="Send reset link"
      confirmation="If an account uses this address, you will receive a password-reset link. Check your inbox and spam folder. If no email arrives, wait a minute before you request another." />
    <p className="auth-switch"><Link href={'/login?return_to=' + encodeURIComponent(returnTo)}>Back to sign in</Link></p></AuthFrame>;
}
