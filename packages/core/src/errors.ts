import { asRecord } from './json.js';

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

/** The HTTP status that a client recorded, or that its message names. Other numbers in a message can be IDs or error codes. */
function httpStatus(details: Record<string, unknown>, message: string): number | undefined {
  const recorded = [details.status, details.http_status].find(value => typeof value === 'number');
  return recorded ?? (Number(/\bHTTP\s+(\d{3})\b/.exec(message)?.[1]) || undefined);
}

/** A provider may mention tokens in a throttling or outage response. Prefer the HTTP outcome. */
export function providerFailure(error: unknown): ProviderFailure {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const details = asRecord(error instanceof AdportError ? error.details : undefined);
  const numbers = String(httpStatus(details, message) ?? message);
  if (/\b429\b/.test(numbers) || /rate.?limit|too many (?:requests|calls)|requests made too frequently|request limit reached|CallRateExceeded|quota|resource_exhausted/i.test(message)) return 'rate_limit';
  if (/\b5\d\d\b/.test(numbers) || /timed? ?out|timeout|ECONNRESET|temporarily unavailable/i.test(message)) return 'temporary';
  // A new sign-in does not repair a wrong app secret.
  if (details.sign_in_ended !== undefined) return details.sign_in_ended ? 'authorization' : 'unknown';
  if (/\b403\b/.test(numbers) || /permission|NotAuthorized|insufficient.scope|access denied|forbidden/i.test(message)) return 'permission';
  if (/\b401\b/.test(numbers) || /\b(invalid_grant|invalid_token|revoked|malformed access token|code 190|TikTok API error 4010[2456]|(?:token|grant|credentials?) (?:has |have |is )?expired|expired (?:access )?token|not connected)\b/i.test(message)
    || (/\bOAuth\b.*\bfailed\b/i.test(message) && /HTTP\s+400\b|\(400\)/.test(message))) return 'authorization';
  return 'unknown';
}

/** No answer, or no sign-in. It contains nothing that the platform wrote, so a read that hides the platform's message can still show this one. */
export class ConnectionError extends AdportError {
  constructor(message: string, details?: Record<string, unknown>) { super('PROVIDER_ERROR', message, details); }
}

/**
 * Whether one failed object of a batch also speaks against the next one: no clear answer, no sign-in, a limit, missing access or an outage.
 * A refusal, for example of a disapproved ad, only concerns the object itself.
 */
export const concernsNext = (error: unknown, unclear: boolean): boolean => unclear || error instanceof ConnectionError || providerFailure(error) !== 'unknown';

/** A read that ended without a usable answer. Changes keep the original error, because the policy engine reports their open outcome. */
export const noAnswer = (platform: string): ConnectionError =>
  new ConnectionError(`${platform} did not answer. The connection failed, timed out or returned something unreadable. Try again in a few minutes.`);

/**
 * For `catch` at each step of a request: the connection, the body and its JSON. `write` is set for a change. A JSON error quotes the answer, so it is replaced.
 * No AdportError for a change: callers read that as an answer from the platform.
 */
export const unansweredBy = (platform: string, write?: unknown) => (error: unknown): never => {
  if (!write) throw noAnswer(platform);
  throw error instanceof SyntaxError ? new Error(`${platform} returned something unreadable. The change may have been applied. Check the account before you repeat it.`) : error;
};

/** Time limits of requests, and of uploads and downloads of whole files, also over a slow line. Hosted requests end after 300 seconds. */
export const REQUEST_TIMEOUT_MS = 60_000;
export const FILE_TIMEOUT_MS = 240_000;

const GOOGLE_QUOTA_REASONS: unknown[] = ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded'];

/** Tag Manager and Search Console answer an exceeded quota with 403 and a reason, Google Analytics with 429. */
export function googleQuotaExceeded(status: number, body: unknown): boolean {
  const errors = (body as { error?: { errors?: unknown } } | undefined)?.error?.errors;
  return status === 429 || Array.isArray(errors) && errors.some(item => GOOGLE_QUOTA_REASONS.includes(item?.reason));
}

export const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
