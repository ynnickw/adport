import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { AdportError } from '@adport/core';
import { PlanLimitError } from './billing/plan-limit';
import { brokenDatabaseRule, transientDatabaseCode } from './database-errors';
import { env } from './env';

const TEMPORARILY_UNAVAILABLE = 'Adport is temporarily unavailable. Try again in a minute.';

/** A failure that the caller caused or can act on. The message is shown to them. */
export class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'HttpError';
  }
}

function errorStatus(error: unknown): number {
  if (error instanceof PlanLimitError) return error.status;
  if (error instanceof HttpError) return error.status;
  if (error instanceof AdportError) {
    if (error.code === 'POLICY_VIOLATION') return 403;
    if (error.code === 'UNKNOWN_TOOL') return 404;
    if (error.code === 'PROVIDER_ERROR') return 502;
    if (error.code === 'INVALID_INPUT') return 400;
    return 409;
  }
  if (transientDatabaseCode(error)) return 503;
  if (brokenDatabaseRule(error)) return 403;
  return 500;
}

function errorText(error: unknown, status: number): string {
  if (error instanceof HttpError || error instanceof AdportError) return error.message;
  if (status === 503) return TEMPORARILY_UNAVAILABLE;
  return status < 500 && error instanceof Error ? error.message : 'Internal server error.';
}

export function apiError(error: unknown): NextResponse {
  const status = errorStatus(error);
  if (status >= 500) console.error(error);
  const message = errorText(error, status);
  return NextResponse.json(error instanceof PlanLimitError
    ? { error: message, code: error.code, planLimit: { ...error.details, message } }
    : { error: message }, { status });
}

/** Log a failure by its code only. Its text may hold a key, a platform's answer or an email address. */
export function logFailure(area: string, error: unknown): void {
  if (errorStatus(error) < 500) return;
  console.error(JSON.stringify({ level: 'error', area,
    reason: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'internal_error' }));
}

/** A fixed answer for routes whose errors may hold a key or a platform's answer. */
export function fixedError(area: string, error: unknown, message: string, status: number): NextResponse {
  logFailure(area, error);
  if (error instanceof HttpError) return noStoreJson({ error: error.message }, error.status);
  if (transientDatabaseCode(error)) return noStoreJson({ error: TEMPORARILY_UNAVAILABLE }, 503);
  return noStoreJson({ error: message }, status);
}

/** Input that does not fit is the caller's mistake, unlike stored data that fails its schema. */
export function parseInput<T>(schema: z.ZodType<T>, value: unknown, message?: string): T {
  const input = schema.safeParse(value);
  if (input.success) return input.data;
  const { path, message: problem } = input.error.issues[0]!;
  throw new HttpError(message ?? (path.length ? `${path.join('.')}: ${problem}` : problem), 400);
}

export async function readInput<T>(request: Request, schema: z.ZodType<T>, message?: string): Promise<T> {
  return parseInput(schema, await request.json().catch(() => undefined), message);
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

/** The whole body, or undefined above maxBytes. Counts the bytes read, because the sender controls Content-Length. */
export async function readLimited(stream: ReadableStream<Uint8Array>, maxBytes: number) {
  const reader = stream.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return undefined; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

/** Cookie-authenticated writes accept only requests from the dashboard's own origin. */
export function isSameOrigin(request: Request): boolean {
  return request.headers.get('origin') === new URL(env().ADPORT_CLOUD_BASE_URL).origin;
}
