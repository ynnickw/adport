import { after } from 'next/server';
import { env } from '@/lib/env';
import { db } from '@/lib/db';
import { readLimited } from '@/lib/http';
import { configured, deliver, sendSlack, type Install } from '@/lib/slack/service';
import { slackUrl, verifySlack } from '@adport/integrations/slack';

export const maxDuration = 120;
const reply = (text: string) => Response.json({ response_type: 'ephemeral', text });

export async function POST(request: Request) {
  const raw = request.body && await readLimited(request.body, 16384);
  if (!configured() || !raw || !verifySlack(raw, request.headers, env().SLACK_SIGNING_SECRET!)) return new Response(null, { status: 401 });
  const form = new URLSearchParams(raw.toString());
  const period = form.get('text')?.trim() || 'yesterday';
  const url = slackUrl('commands').safeParse(form.get('response_url'));
  if (form.get('command') !== '/adport' || !url.success) return new Response(null, { status: 400 });
  if (period !== 'today' && period !== 'yesterday' && period !== 'sample') return reply('Use /adport today, /adport yesterday or /adport sample in the connected channel.');
  if (request.headers.has('x-slack-retry-num')) return new Response(null, { status: 200 });
  after(async () => {
    try {
      const [row] = await db()<Install[]>`update private.slack_reports set last_command_at = now()
        where team_id = ${form.get('team_id') ?? ''} and channel_id = ${form.get('channel_id') ?? ''}
        and (last_command_at is null or last_command_at < now() - interval '1 minute') returning *`;
      if (row) return await deliver(row, period, url.data);
    } catch { /* Never forward raw provider errors or secret URLs. */ }
    await sendSlack(url.data, { response_type: 'ephemeral', text: 'Report unavailable. Check the connected channel or try again in one minute.' }).catch(() => {});
  });
  if (period === 'sample') return reply('Preparing a private example with sample data…');
  return reply('Checking ad performance for ' + period + '…');
}
