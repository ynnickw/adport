import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { encryptSecret, decryptSecret, safeEqual } from '@/lib/crypto';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { configured } from '@/lib/slack/service';
import { slackUrl } from '@adport/integrations/slack';

const destination = z.object({
  ok: z.literal(true),
  team: z.object({ id: z.string().min(1), name: z.string() }),
  incoming_webhook: z.object({ channel_id: z.string().min(1), channel: z.string(), url: slackUrl('services') }),
});

export async function GET(request: NextRequest) {
  const e = env();
  const done = (status: string) => {
    const response = NextResponse.redirect(new URL('/dashboard/integrations?slack=' + status + '#slack', e.ADPORT_CLOUD_BASE_URL), 303);
    response.cookies.set('slack-install', '', { path: '/api/slack/callback', maxAge: 0, secure: true, httpOnly: true });
    return response;
  };
  try {
    const code = request.nextUrl.searchParams.get('code');
    const cookie = request.cookies.get('slack-install')?.value;
    if (!configured() || !cookie || !code) return done('failed');
    const pending = decryptSecret<{ organizationId: string; userId: string; state: string; expires: number;
      threshold: number | null; currency: string | null }>(cookie, 'slack-install');
    if (pending.expires <= Date.now() || !safeEqual(pending.state, request.nextUrl.searchParams.get('state') ?? '')) return done('failed');
    const { userId, role, organizationId } = await sessionPrincipal();
    if (pending.userId !== userId || pending.organizationId !== organizationId || !['owner','admin'].includes(role ?? '')) return done('failed');
    const result = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ code, client_id: e.SLACK_CLIENT_ID!, client_secret: e.SLACK_CLIENT_SECRET!,
        redirect_uri: new URL('/api/slack/callback', e.ADPORT_CLOUD_BASE_URL).href }),
    });
    if (!result.ok) return done('failed');
    const { team, incoming_webhook: hook } = destination.parse(await result.json());
    const id = randomUUID();
    const encrypted = encryptSecret(hook.url, 'slack:' + id);
    const rows = await db()`insert into private.slack_reports
      (id, organization_id, installed_by, team_id, team_name, channel_id, channel_name, encrypted_webhook, currency, threshold)
      values (${id}, ${organizationId}, ${pending.userId}, ${team.id}, ${team.name}, ${hook.channel_id}, ${hook.channel},
        ${encrypted}, ${pending.currency}, ${pending.threshold}) on conflict do nothing returning id`;
    return done(rows.length ? 'connected' : 'conflict');
  } catch { return done('failed'); }
}
