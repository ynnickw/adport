'use client';

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { PiArrowRight, PiCaretDown } from 'react-icons/pi';
import { SiGithub } from 'react-icons/si';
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
      github: [<SiGithub key="github" aria-hidden="true" />, 'GitHub'],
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
