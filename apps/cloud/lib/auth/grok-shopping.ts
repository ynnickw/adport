import { verify, type WebBotVerifier } from 'web-bot-auth';
import { verifierFromJWK } from 'web-bot-auth/crypto';

// https://grok.com/bot-shopping-partner. Never discover keys from request headers.
const agent = 'https://cursorusercontent.com';
const directory = agent + '/.well-known/http-message-signatures-directory';
type Key = { verifier: WebBotVerifier; nbf: number; exp: number };
let cache: { until: number; keys: Promise<Key[]> } | undefined;

async function loadKeys(): Promise<Key[]> {
  const response = await fetch(directory, {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(2000), cache: 'no-store',
  });
  if (!response.ok) throw new Error('Signature directory unavailable');
  const { keys } = await response.json();
  const result: Key[] = [];
  for (const key of keys) {
    if (key.kty !== 'OKP' || key.crv !== 'Ed25519' || typeof key.x !== 'string') continue;
    const verifier = await verifierFromJWK({ kty: 'OKP', crv: 'Ed25519', x: key.x });
    if (key.kid === verifier.keyid && Number.isSafeInteger(key.nbf) && Number.isSafeInteger(key.exp)) {
      result.push({ verifier, nbf: key.nbf, exp: key.exp });
    }
  }
  return result;
}

async function resolveKey(keyid: string) {
  const now = Date.now();
  if (!cache || now >= cache.until) {
    const entry = { until: now + 3600000, keys: loadKeys() };
    cache = entry;
    // Coalesce concurrent requests and back off briefly during directory outages.
    entry.keys.catch(() => { entry.until = Date.now() + 30000; });
  }
  return (await cache.keys).find(key => key.verifier.keyid === keyid
    && key.nbf <= now / 1000 && now / 1000 < key.exp)?.verifier;
}

// A signed agent identifies the client only. It never authorizes a user or a purchase.
export async function verifiedGrokShopping(request: Request): Promise<boolean> {
  const url = new URL(request.url);
  if (url.origin !== 'https://app.adport.dev' || !['/login', '/dashboard/billing'].includes(url.pathname)
    || !request.headers.has('signature-agent') || !request.headers.has('signature-input') || !request.headers.has('signature')) return false;
  try {
    await verify(request, {
      algorithms: ['ed25519'],
      maxAge: 300,
      resolver: candidate => candidate.signatureAgent?.uri === agent ? resolveKey(candidate.keyid) : undefined,
    });
    return true;
  } catch {
    return false;
  }
}
