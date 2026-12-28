import { isOAuthProvider, type OAuthProvider } from '../types';
import { PROVIDER_ERROR_REASONS, providerErrorText, summarizeProviderError } from './provider-errors';
import { providerLabel } from './providers';

/** The URL carries a code and the page looks up its text, so a link cannot supply wording of its own. */
export const CONNECTION_START_ERROR = 'start';
export const connectionFailedCode = (provider: OAuthProvider) => `connect.${provider}`;

export function verificationFailedCode(provider: OAuthProvider, error: unknown): string {
  const { reason, status } = summarizeProviderError(error, provider);
  return ['verify', provider, reason, ...(status ? [status] : [])].join('.');
}

export function connectionErrorText(code: string | undefined): string | undefined {
  if (!code) return undefined;
  if (code === CONNECTION_START_ERROR) return 'Could not start authorization. Try again from this project.';
  const [stage, provider = '', reasonCode, status] = code.split('.');
  if (isOAuthProvider(provider)) {
    if (stage === 'connect') return `${providerLabel(provider)} connection failed. Please retry.`;
    const reason = PROVIDER_ERROR_REASONS.find(reason => reason === reasonCode);
    if (stage === 'verify' && reason) {
      return `${providerLabel(provider)} was authorized, but account verification failed. ${providerErrorText({ provider, reason, status: status?.match(/^\d{3}$/)?.[0] })}`;
    }
  }
  return 'The platform could not be connected. Please retry.';
}
