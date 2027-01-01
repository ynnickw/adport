import { generateKeyPairSync, sign } from 'node:crypto';
import { expect, it } from 'vitest';
import { handleDiscord } from '@/lib/discord-interactions';
import { POST } from '@/app/api/discord/interactions/route';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
function signed(body: string, age = 0, sent = body) {
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  return new Request('https://example.com/api/discord/interactions', {
    method: 'POST',
    body: sent,
    headers: {
      'x-signature-timestamp': timestamp,
      'x-signature-ed25519': sign(null, Buffer.from(timestamp + body), privateKey).toString('hex'),
    },
  });
}

it('acknowledges signed Discord verification pings using the original bytes', async () => {
  expect(await (await handleDiscord(signed('{ "type": 1 }'), publicKey)).json()).toEqual({ type: 1 });
});

it('rejects a different signing key, tampering, stale requests and unknown commands', async () => {
  expect((await POST(signed('{"type":1}'))).status).toBe(401);
  expect((await handleDiscord(signed('{}', 0, '{"type":1}'), publicKey)).status).toBe(401);
  expect((await handleDiscord(signed('{}', 310), publicKey)).status).toBe(401);
  expect((await handleDiscord(signed('{"type":2}'), publicKey)).status).toBe(400);
});

it('returns private help without reflecting user input or reporting credentials', async () => {
  const body = JSON.stringify({ type: 2, data: { name: 'adport', options: ['private-input'] } });
  const result = await (await handleDiscord(signed(body), publicKey)).json();
  expect(result).toMatchObject({ type: 4, data: { flags: 64, allowed_mentions: { parse: [] } } });
  expect(result.data.content).toContain('https://github.com/ynnickw/adport-integrations/tree/main/integrations/discord#daily-discord-digest');
  expect(result.data.content).toContain('dashboard/approvals');
  expect(result.data.content).not.toContain('private-input');
});
