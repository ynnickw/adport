'use client';

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { PiArrowRight, PiCaretDown } from 'react-icons/pi';
import { Input } from '@/components/ui/controls';
import { signIn, signInWithSocialProvider, signUp } from '@/app/login/actions';
import { continueWithEmail } from '@/app/login/sso/actions';
import { requestEmailLink } from '@/app/login/email-link/actions';
import { requestPasswordReset } from '@/app/login/forgot-password/actions';
import { BrandLockup } from '@/components/connections/logos';
import { PendingButton } from '@/components/ui/pending-button';
import { MicrosoftIcon } from './microsoft-icon';
import { GoogleIcon } from './google-icon';

export interface AuthScreenProps {
  mode: 'signin' | 'signup';
  error?: string;
  message?: string;
  returnTo?: string;
}

export function AuthScreen(props: AuthScreenProps) {
  const [attempt, reset] = useState(0);
  const [address, setAddress] = useState('');
  return <main className="auth-page login-page">
    <div className="login-wrap">
      <a className="login-brand" href="https://adport.dev"><BrandLockup size="large" /></a>
      <LoginSteps key={props.mode + attempt} {...props} address={address} setAddress={setAddress} back={() => reset(n => n + 1)} />
      <footer><a href="https://adport.dev/privacy">Privacy</a><a href="https://adport.dev/terms">Terms</a><a href="/source">Source</a></footer>
    </div>
  </main>;
}

function LoginSteps({ mode, error, message, returnTo, address, setAddress, back }: AuthScreenProps & { address: string; setAddress: (value: string) => void; back: () => void }) {
  const signup = mode === 'signup';
  const [step, next] = useActionState(continueWithEmail, {});
  const [manual, setManual] = useState(false);
  const email = step.email;
  const destination = <input type="hidden" name="return_to" value={returnTo ?? '/dashboard'} />;
  function socialButton(provider: 'google' | 'azure' | 'github') {
    const [icon, name] = {
      google: [<GoogleIcon key="google" />, 'Google'],
      azure: [<MicrosoftIcon key="azure" />, 'Microsoft'],
      github: [<GitHubIcon key="github" />, 'GitHub'],
    }[provider];
    return <form action={signInWithSocialProvider}>
      {destination}
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="provider" value={provider} />
      <PendingButton className="social-auth-button" aria-label={`Continue with ${name}`} pendingLabel="Opening…">
        {icon}{provider === 'github' ? 'Continue with GitHub' : name}
      </PendingButton>
    </form>;
  }
  const link = (path: string) => path + (returnTo ? (path.includes('?') ? '&' : '?') + 'return_to=' + encodeURIComponent(returnTo) : '');
  const title = signup ? 'Create your account' : 'Sign in';
  return <section className="auth-card login-panel" aria-label={title}>
    {email || manual ? <Credentials email={email} signup={signup} returnTo={returnTo} back={back} /> : <>
      <h1>{title}</h1>
      {(step.error || error) && <p className="error-callout" role="alert">{step.error || error}</p>}
      {message && <p className="callout" role="status">{message}</p>}
      <div className="social-auth">
        {socialButton('google')}
        {socialButton('azure')}
      </div>
      <div className="auth-divider"><span>or</span></div>
      <form className="login-fields" action={next}>
        {destination}
        <Input name="email" aria-label="Email" placeholder="Email address" type="email" autoComplete="username" required maxLength={254} value={address} onChange={e => setAddress(e.target.value)} />
        <PendingButton className="button full" pendingLabel="Continuing…">Continue <PiArrowRight aria-hidden /></PendingButton>
      </form>
      <details className="login-more">
        <summary>{signup ? 'More options' : 'Other sign-in options'} <PiCaretDown aria-hidden /></summary>
        {socialButton('github')}
        {!signup && <div className="login-links"><button type="button" onClick={() => setManual(true)}>Use password</button><Link href={link('/login/email-link')}>Email sign-in link</Link></div>}
      </details>
      <p className="login-switch">{signup ? 'Already have an account?' : 'New to Adport?'} <Link href={link(signup ? '/login' : '/login?mode=signup')}>{signup ? 'Sign in' : 'Create account'}</Link></p>
    </>}
  </section>;
}

function Credentials({ email, signup, returnTo, back }: { email?: string; signup: boolean; returnTo?: string; back: () => void }) {
  const [state, login] = useActionState(signIn, {});
  const [delivery, send, sending] = useActionState<{ sent?: string; error?: string }, FormData>(async (_, form) => {
    const reset = form.get('method') === 'reset';
    const result = await (reset ? requestPasswordReset : requestEmailLink)({}, form);
    return result.sent ? { sent: reset ? 'password reset' : 'sign-in' } : { error: result.error };
  }, {});
  const destination = <input type="hidden" name="return_to" value={returnTo ?? '/dashboard'} />;
  return <>
    <h1>{delivery.sent ? 'Check your email' : signup ? 'Create your account' : email ? 'Enter your password' : 'Sign in'}</h1>
    {email && <div className="login-identity"><span>{email}</span><button type="button" onClick={back}>Change</button></div>}
    {delivery.sent ? <p role="status" className="callout">If this address has an account, you’ll receive a {delivery.sent} link shortly. If no email arrives, wait a minute before you request another.</p> : <>
      <form action={signup ? signUp : login} className="login-fields">
        {destination}
        {email ? <input hidden readOnly name="email" autoComplete="username" value={email} /> : <Input name="email" aria-label="Email" autoComplete="username" placeholder="Email address" type="email" required />}
        {signup && <Input aria-label="Name" name="display_name" autoComplete="name" placeholder="Name (optional)" />}
        <Input autoFocus={!!email && !signup} aria-label="Password" name="password" type="password" minLength={12} required autoComplete={signup ? 'new-password' : 'current-password'} placeholder={signup ? 'Password (12+ characters)' : 'Password'} />
        {state.error && <p className="error-callout" role="alert">{state.error}</p>}
        <PendingButton className="button full" pendingLabel={signup ? 'Creating account…' : 'Signing in…'}>{signup ? 'Create account' : 'Sign in'}</PendingButton>
      </form>
      {email && !signup && <form className="login-links" action={send}>
        {destination}<input type="hidden" name="email" value={email} />
        <button disabled={sending} name="method" value="link">Email sign-in link</button>
        <button disabled={sending} name="method" value="reset">Forgot password?</button>
      </form>}
      {delivery.error && <p role="alert" className="error-callout">{delivery.error}</p>}
    </>}
    {(!email || delivery.sent) && <button className="login-back" type="button" onClick={back}>Back to sign in</button>}
  </>;
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M12 .7a11.5 11.5 0 0 0-3.64 22.4c.58.1.79-.25.79-.56v-2.23c-3.22.7-3.9-1.37-3.9-1.37-.52-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.17.08 1.78 1.2 1.78 1.2 1.04 1.78 2.72 1.27 3.38.97.1-.75.4-1.27.74-1.56-2.57-.3-5.28-1.29-5.28-5.69 0-1.26.45-2.29 1.2-3.1-.12-.3-.52-1.48.11-3.07 0 0 .98-.31 3.16 1.19A10.9 10.9 0 0 1 12 6.09c.98 0 1.95.13 2.87.39 2.19-1.5 3.17-1.19 3.17-1.19.63 1.6.23 2.78.11 3.07.75.81 1.2 1.84 1.2 3.1 0 4.42-2.72 5.39-5.3 5.68.42.36.79 1.07.79 2.16v3.24c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .7Z" />
    </svg>
  );
}
