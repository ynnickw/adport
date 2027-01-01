import { verify, type KeyObject } from 'node:crypto';

export async function handleDiscord(request: Request, key: KeyObject) {
  const timestamp = request.headers.get('x-signature-timestamp') ?? '';
  const signature = request.headers.get('x-signature-ed25519') ?? '';
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      !/^[a-f0-9]{128}$/i.test(signature)) return new Response(null, { status: 401 });

  const body = Buffer.from(await request.arrayBuffer());
  if (!verify(null, Buffer.concat([Buffer.from(timestamp), body]), key, Buffer.from(signature, 'hex'))) {
    return new Response(null, { status: 401 });
  }

  const interaction = await new Response(body).json().catch(() => null);
  if (interaction?.type === 1) return Response.json({ type: 1 });
  if (interaction?.type !== 2 || interaction.data?.name !== 'adport') {
    return new Response(null, { status: 400 });
  }

  // Discord users are not authenticated to an Adport project. Only share public
  // instructions and let the dashboard authorize access to pending operations.
  return Response.json({
    type: 4,
    data: {
      flags: 64,
      allowed_mentions: { parse: [] },
      content: [
        '**Adport · Daily reports**',
        'See yesterday’s spend and ROAS grouped by currency. Choose a private channel and give your bot View Channel, Send Messages and Embed Links.',
        'Configure your read-only project key in your scheduler. Never post keys in Discord.',
        '[Set up daily reports](https://github.com/ynnickw/adport-integrations/tree/main/integrations/discord#daily-discord-digest) · [Review changes](https://app.adport.dev/dashboard/approvals) · [Get support](https://www.adport.dev/support)',
      ].join('\n\n'),
    },
  });
}
