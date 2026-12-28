/** The URL carries a code and the page looks up its text, so a link cannot supply wording of its own. */
const LOGIN_ERRORS = {
  credentials: 'Use a valid email and a password of at least 12 characters',
  weak_password: 'This password is too easy to guess. Choose a different one.',
  signup: 'Your account could not be created. Check your email address, or sign in if you already have an account.',
  rate_limit: 'Too many attempts. Wait a minute and try again.',
  provider: 'Unsupported sign-in provider',
  social: 'Unable to start social sign-in',
  link: 'Authentication link is invalid or expired',
  unfinished: 'Sign-in did not finish. Please try again.',
};

export type LoginErrorCode = keyof typeof LOGIN_ERRORS;

export const CONFIRM_EMAIL_MESSAGE = 'confirm_email';

export function signUpErrorCode(code: string | undefined): LoginErrorCode {
  if (code === 'weak_password') return 'weak_password';
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') return 'rate_limit';
  return 'signup';
}

export function loginErrorText(code: string | undefined): string | undefined {
  if (!code) return undefined;
  return Object.hasOwn(LOGIN_ERRORS, code) ? LOGIN_ERRORS[code as LoginErrorCode] : LOGIN_ERRORS.unfinished;
}

export function loginMessageText(code: string | undefined): string | undefined {
  return code === CONFIRM_EMAIL_MESSAGE ? 'Check your email to confirm your account' : undefined;
}
