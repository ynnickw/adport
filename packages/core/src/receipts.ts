import { timingSafeEqual } from 'node:crypto';
import { AdportError } from './errors.js';

type ReceiptMac = (payload: string) => Buffer;

/** `mac` is the platform's own HMAC-SHA256, so a receipt stays bound to one credential and purpose. */
export function signReceipt(value: Record<string, unknown>, mac: ReceiptMac): string {
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${payload}.${mac(payload).toString('base64url')}`;
}

export function openReceipt(receipt: string, mac: ReceiptMac, maxLength: number, message: string): unknown {
  const invalid = () => new AdportError('INVALID_INPUT', message);
  if (receipt.length > maxLength || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(receipt)) throw invalid();
  const [payload, signature] = receipt.split('.'), expected = mac(payload!), supplied = Buffer.from(signature!, 'base64url');
  if (supplied.toString('base64url') !== signature || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw invalid();
  try { return JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')); } catch { throw invalid(); }
}
