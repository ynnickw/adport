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

/** A 4xx answer means the request was not carried out, except for a timeout, a conflict or a closed connection. */
export const isRefusedStatus = (status: number): boolean => status >= 400 && status < 500 && ![408, 409, 499].includes(status);

function readable(codes: readonly unknown[]): string | undefined {
  const known = codes.filter((code): code is string => typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,99}$/.test(code));
  return [...new Set(known)].slice(0, 3).map(code => code.charAt(0) + code.slice(1).toLowerCase().replaceAll('_', ' ')).join(', ') || undefined;
}

/** Follow the requests of one provider apply. One request that was accepted, or whose result is unknown, rules out a refusal. */
export function observeWrite() {
  const sent: WriteRequest[] = [];
  return {
    run: <T>(write: () => Promise<T>): Promise<T> => requests.run(sent, write),
    refusal(): WriteRefusal | undefined {
      if (!sent.length || sent.some(request => !request.refused)) return undefined;
      const reason = readable(sent.at(-1)!.refused!);
      return reason ? { reason } : {};
    },
  };
}
