import { NextResponse } from 'next/server';
import { AdportError } from '@adport/core';
import { PlanLimitError } from './billing/plan-limit';

export class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'HttpError';
  }
}

function errorStatus(error: unknown): number {
  if (error instanceof HttpError) return error.status;
  if (error instanceof AdportError) {
    if (error.code === 'POLICY_VIOLATION') return 403;
    if (error.code === 'UNKNOWN_TOOL') return 404;
    if (error.code === 'PROVIDER_ERROR') return 502;
    if (error.code === 'INVALID_INPUT') return 400;
    return 409;
  }
  return 500;
}

export function apiError(error: unknown, status?: number): NextResponse {
  const responseStatus = error instanceof PlanLimitError ? error.status : status ?? errorStatus(error);
  const message = responseStatus >= 500
    ? 'Internal server error.'
    : error instanceof Error ? error.message : 'Request failed.';
  if (responseStatus >= 500) console.error(error);
  return NextResponse.json(error instanceof PlanLimitError
    ? { error: message, code: error.code, planLimit: { ...error.details, message } }
    : { error: message }, { status: responseStatus });
}

/** What went wrong with a tool, as MCP reports it. */
export function toolError(error: unknown): NextResponse {
  if (!(error instanceof AdportError)) return apiError(error);
  return noStoreJson({ error: error.message, code: error.code, details: error.details }, errorStatus(error));
}

/** Text for a change that the platform refused after its approval. Undefined for every other failure. */
export function refusedChange(error: unknown): string | undefined {
  const details = error instanceof AdportError ? error.details as { apply_state?: string; refusal_reason?: string } | undefined : undefined;
  if (details?.apply_state !== 'REFUSED') return undefined;
  return `Not applied. The platform refused this change${details.refusal_reason ? `: ${details.refusal_reason}` : ''}. Nothing was changed. Request a new preview to try again.`;
}

/**
 * Rate-limit subject for unauthenticated requests. Vercel overwrites this header at its edge.
 * Other hosts share one subject, because callers can set forwarded headers themselves.
 */
export function clientAddress(request: Request): string {
  return process.env.VERCEL === '1'
    ? request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    : 'non-vercel';
}

export function noStoreJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
