import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { sessionPrincipal } from '@/lib/auth/principal';
import { encryptSecret } from '@/lib/crypto';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { apiError, isSameOrigin } from '@/lib/http';
import { configured } from '@/lib/slack/service';
import { limits } from '@/lib/slack/messages';

export async function POST(request: Request) {
  if (!configured() || !isSameOrigin(request)) return new Response(null, { status: 403 });
  try {
    const data = await request.formData();
    const { organizationId, userId, role } = await sessionPrincipal();
    if (!userId || data.get('project') !== organizationId || !['owner','admin'].includes(role ?? '')) return new Response(null, { status: 403 });
    const base = env().ADPORT_CLOUD_BASE_URL;
    const back = new URL('/dashboard/developer#slack', base);
    const action = data.get('action');
    const installation = String(data.get('installation') ?? '');
    if (action === 'disconnect') {
      await db()`delete from private.slack_reports where organization_id = ${organizationId} and id::text = ${installation}`;
      return NextResponse.redirect(back, 303);
    }
    const parsed = limits.safeParse({ currency: data.get('currency') || null, threshold: data.get('threshold') || null });
    if (!parsed.success) return NextResponse.redirect(new URL('/dashboard/developer?slack=limit#slack', base), 303);
    const { currency, threshold } = parsed.data;
    if (action === 'save') {
      await db()`update private.slack_reports set currency = ${currency}, threshold = ${threshold} where organization_id = ${organizationId} and id::text = ${installation}`;
      return NextResponse.redirect(back, 303);
    }
    if (action !== 'connect' || !data.has('consent')) return new Response(null, { status: 400 });
    const state = randomBytes(32).toString('base64url');
    const url = new URL('https://slack.com/oauth/v2/authorize');
    url.search = new URLSearchParams({ client_id: env().SLACK_CLIENT_ID!, scope: 'commands,incoming-webhook',
      redirect_uri: new URL('/api/slack/callback', base).href, state }).toString();
    const response = NextResponse.redirect(url, 303);
    const value = encryptSecret({ organizationId, userId, state, currency, threshold, expires: Date.now() + 600000 }, 'slack-install');
    response.cookies.set('slack-install', value, { httpOnly: true, secure: true, sameSite: 'lax', path: '/api/slack/callback', maxAge: 600 });
    return response;
  } catch (error) { return apiError(error); }
}
