/** A plain JSON object: not null and not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export const asRecord = (value: unknown): Record<string, unknown> => isRecord(value) ? value : {};

/** Text that is not JSON, such as a proxy's error page, comes back unchanged. */
export function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
