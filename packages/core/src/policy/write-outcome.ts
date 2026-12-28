import { AsyncLocalStorage } from 'node:async_hooks';

/** A platform refused every request that could have changed something, so nothing changed. */
export interface WriteRefusal {
  /** Readable form of the platform's error codes. Never its messages, which can repeat submitted values. */
  reason?: string;
}

interface WriteRequest { refused?: readonly unknown[] }
const requests = new AsyncLocalStorage<WriteRequest[]>();

/**
 * Platform clients call this right before they send a request that can change
 * something. The result counts as unknown until the returned function reports
 * that the platform refused the whole request. Reads and dry runs are not
 * tracked, and clients that never call this keep every failure unconfirmed.
 */
export function trackWriteRequest(): (codes: readonly unknown[]) => void {
  const request: WriteRequest = {};
  requests.getStore()?.push(request);
  return codes => { request.refused = codes; };
}

const unconfirmed = (last: WriteRequest | undefined): boolean => last !== undefined && !last.refused;

/** Whether the platform may have carried out the latest request of the running apply, because it did not refuse it. */
export const lastWriteUnconfirmed = (): boolean => unconfirmed(requests.getStore()?.at(-1));

/** The same for one of several objects: only requests that were sent after this call count. */
export function followWrite(): () => boolean {
  const sent = requests.getStore(), before = sent?.length ?? 0;
  return () => unconfirmed(sent?.slice(before).at(-1));
}

/** A 4xx answer means the request was not carried out, except for a timeout, a conflict, a lock or a closed connection. */
export const isRefusedStatus = (status: number): boolean => status >= 400 && status < 500 && ![408, 409, 423, 499].includes(status);

/** Bring a platform's fixed error code, such as "accessDenied" or "INVALID.AD_SET", into the form that a reason accepts. Only for fields that hold codes. */
export function errorCode(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]{1,99}$/.test(value)) return undefined;
  return value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('.', '_').toUpperCase();
}

const STATUS_CODES: Record<number, string> = {
  401: 'ACCESS_TOKEN_EXPIRED_OR_INVALID', 402: 'PAYMENT_REQUIRED', 403: 'MISSING_PERMISSION', 404: 'NOT_FOUND', 410: 'NOT_FOUND', 413: 'REQUEST_TOO_LARGE', 429: 'TOO_MANY_REQUESTS',
};
/** The general reason behind an HTTP status, for platforms that send no code of their own. */
export const statusCode = (status: number): string => STATUS_CODES[status] ?? 'INVALID_REQUEST';

function readable(codes: readonly unknown[]): string | undefined {
  const known = codes.filter((code): code is string => typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,99}$/.test(code));
  return [...new Set(known)].slice(0, 3).map(code => code.charAt(0) + code.slice(1).toLowerCase().replaceAll('_', ' ').replace(/\be(?=\d)/g, 'E')).join(', ') || undefined;
}

/** One request that was accepted, or whose result is unknown, rules out a refusal. */
function refusalOf(sent: readonly WriteRequest[]): WriteRefusal | undefined {
  if (!sent.length || sent.some(request => !request.refused)) return undefined;
  const reason = readable(sent.at(-1)!.refused!);
  return reason ? { reason } : {};
}

/** The refusal of the provider apply that is still running, for a record that is saved before the apply returns. */
export const writeRefusal = (): WriteRefusal | undefined => refusalOf(requests.getStore() ?? []);

/** Follow the requests of one provider apply. */
export function observeWrite() {
  const sent: WriteRequest[] = [];
  return {
    run: <T>(write: () => Promise<T>): Promise<T> => requests.run(sent, write),
    refusal: () => refusalOf(sent),
  };
}
