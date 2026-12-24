import { AdportError } from '@adport/core';
import type { LinkedInAdsClient } from './client.js';

/** LinkedIn gives these to an app only after a review, separately from the Advertising API. */
const USES = { rw_dmp_segments: 'customer lists', rw_conversions: 'sending conversions' } as const;
export type ReviewedScope = keyof typeof USES;

const missing = (scope: ReviewedScope, more = ''): AdportError => new AdportError('NOT_CONNECTED', `This LinkedIn connection has no permission for ${USES[scope]} (${scope}). LinkedIn gives it to an app only after a review. Once the app has it, connect LinkedIn again.${more}`, { missing_permission: scope });

/** Says before the approval that LinkedIn would refuse the request, if LinkedIn tells what the connection may do. */
export async function requireScope(client: LinkedInAdsClient, scope: ReviewedScope): Promise<void> {
  const scopes = await client.scopes();
  if (scopes && !scopes.includes(scope)) throw missing(scope);
}
export async function permitted<T>(request: Promise<T>, scope: ReviewedScope): Promise<T> {
  try { return await request; } catch (error) {
    if (statusOf(error) === 403) throw missing(scope, ' You also need a role above Viewer in the ad account.');
    throw error;
  }
}
export const statusOf = (error: unknown): unknown => error instanceof AdportError ? (error.details as { http_status?: number } | undefined)?.http_status : undefined;
