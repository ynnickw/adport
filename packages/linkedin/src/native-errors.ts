import { AdportError, asRecord as row } from '@adport/core';
type Row = Record<string, unknown>;

const FIELD = /^\/[A-Za-z][A-Za-z0-9_/.:[\]-]{0,255}$/;

/** The cause of a failed step, for the details of the error that replaces it. Only our own errors have a text that is safe to repeat. */
export const causeOf = (error: unknown): Row => error instanceof AdportError ? { ...row(error.details), reason: error.message } : {};

/** Preserve the documented machine diagnostics, never free-form messages or input values. */
export async function linkedinErrorDetails(response: Response, secrets: readonly (string | undefined)[], onBody?: (body: Row) => void): Promise<Row> {
  const details: Row = { http_status: response.status };
  const safe = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value) && !secrets.some(secret => secret && value.includes(secret)) ? value : undefined;
  const requestId = safe(response.headers.get('x-li-uuid') ?? response.headers.get('x-li-request-id'), /^[A-Za-z0-9._:+/=-]{1,200}$/);
  if (requestId) details.request_id = requestId;
  let body: Row;
  try {
    const reader = response.body?.getReader(); if (!reader) return details;
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      while (true) {
        const part = await reader.read(); if (part.done) break;
        size += part.value.byteLength;
        if (size > 32 * 1024) { await reader.cancel(); return details; }
        chunks.push(part.value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const part of chunks) { bytes.set(part, offset); offset += part.byteLength; }
    body = row(JSON.parse(new TextDecoder().decode(bytes)));
  } catch { return details; }
  onBody?.(body);
  const code = safe(body.code, /^[A-Z][A-Z0-9_]{0,99}$/);
  if (code) details.native_code = code;
  if (typeof body.serviceErrorCode === 'number' && Number.isSafeInteger(body.serviceErrorCode) && body.serviceErrorCode >= 0) details.service_error_code = body.serviceErrorCode;
  // Batches name the entry and the kind of problem only inside the message.
  const entry = typeof body.message === 'string' ? /\bbatchIndex=(\d{1,5}), type=([A-Z][A-Z_]{0,99})\b/.exec(body.message) : null;
  if (entry) { details.batch_index = Number(entry[1]); details.batch_problem = entry[2]; }
  const errors = row(body.errorDetails), collected: Row[] = [];
  for (const [key, conditional] of [['inputErrors', false], ['conditionalInputErrors', true]] as const) {
    const values = errors[key]; if (!Array.isArray(values)) continue;
    for (const value of values.slice(0, 20)) {
      const error = row(value), path = row(row(error.input).inputPath), nativeCode = safe(error.code, /^[A-Z][A-Z0-9_]{0,99}$/);
      const field = safe(path.fieldPath ?? path.parameterPath, FIELD);
      if (!nativeCode && !field) continue;
      const item: Row = { conditional, ...(nativeCode ? { code: nativeCode } : {}), ...(field ? { field_path: field } : {}) };
      for (const bound of ['minValue','maxValue']) { const number = error[bound]; if (typeof number === 'string' && /^-?\d{1,50}(?:\.\d{1,50})?$/.test(number)) item[bound === 'minValue' ? 'min_value' : 'max_value'] = number; }
      for (const length of ['minLength','maxLength']) { const number = error[length]; if (typeof number === 'number' && Number.isSafeInteger(number) && number >= 0) item[length === 'minLength' ? 'min_length' : 'max_length'] = number; }
      collected.push(item);
    }
  }
  // Schema errors come without a code and name the field only inside the message.
  if (!collected.length && typeof body.message === 'string') for (const [, path] of body.message.slice(0, 4096).matchAll(/\bERROR :: (\S{1,256}) :: /g)) {
    const field = safe(path, FIELD);
    if (field && collected.length < 20) collected.push({ conditional: false, field_path: field });
  }
  if (collected.length) details.input_errors = collected;
  return details;
}
