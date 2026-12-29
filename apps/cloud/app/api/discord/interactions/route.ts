import { createPublicKey } from 'node:crypto';
import { handleDiscord } from '@/lib/discord-interactions';

// Public Ed25519 verification key for the Adport Discord application.
const key = createPublicKey({
  format: 'jwk',
  key: {
    kty: 'OKP',
    crv: 'Ed25519',
    x: Buffer.from('56eb9d15d8d37b8bc59008137cca8dac9d184f58ce86c332d4fa0e81c222612a', 'hex').toString('base64url'),
  },
});

export function POST(request: Request) {
  return handleDiscord(request, key);
}
