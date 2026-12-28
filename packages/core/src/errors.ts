export type AdportErrorCode =
  | 'POLICY_VIOLATION'
  | 'PLAN_LIMIT'
  | 'PENDING_NOT_FOUND'
  | 'PENDING_EXPIRED'
  | 'PENDING_MISMATCH'
  | 'PROVIDER_ERROR'
  | 'INVALID_INPUT'
  | 'NOT_CONNECTED'
  | 'UNKNOWN_TOOL';

export class AdportError extends Error {
  constructor(
    public readonly code: AdportErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AdportError';
  }

  toJSON() {
    return { error: this.code, message: this.message, details: this.details,
      ...(this.code === 'PROVIDER_ERROR' ? { provider_failure: providerFailure(this) } : {}) };
  }
}

export type ProviderFailure = 'authorization' | 'permission' | 'rate_limit' | 'temporary' | 'unknown';

/** A provider may mention tokens in a throttling or outage response. Prefer the HTTP outcome. */
export function providerFailure(error: unknown): ProviderFailure {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/\b429\b|rate.?limit|too many requests|quota|resource_exhausted/i.test(message)) return 'rate_limit';
  if (/\b5\d\d\b|timed? ?out|timeout|ECONNRESET|temporarily unavailable/i.test(message)) return 'temporary';
  if (/\b403\b|permission|insufficient.scope|access denied|forbidden/i.test(message)) return 'permission';
  if (/\b(401|invalid_grant|invalid_token|revoked|malformed access token|code 190|TikTok API error 4010[2456]|(?:token|grant|credentials?) (?:has |have |is )?expired|expired (?:access )?token|not connected)\b/i.test(message)
    || (/\bOAuth\b.*\bfailed\b/i.test(message) && /HTTP\s+400\b|\(400\)/.test(message))) return 'authorization';
  return 'unknown';
}

export const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
