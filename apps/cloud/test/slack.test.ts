import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { limits, message, slackUrl, verifySlack } from '@adport/integrations/slack';
import { resetEnvForTests } from '@/lib/env';
import { encryptSecret, decryptSecret } from '@/lib/crypto';
import { POST as connect } from '@/app/api/slack/route';
import { GET as callback } from '@/app/api/slack/callback/route';
import { GET as cron } from '@/app/api/slack/run/route';
import { POST as command } from '@/app/api/slack/commands/route';
import { deliver } from '@/lib/slack/service';

const { sql, session, plan, call, network, later } = vi.hoisted(() => ({
  sql: vi.fn(), session: vi.fn(), plan: vi.fn(), call: vi.fn(), network: vi.fn(), later: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ db: () => sql }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: session }));
vi.mock('@/lib/billing/plans', () => ({ applyPlanToPrincipal: plan }));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: async () => ({ registry: { call }, ctx: {} }) }));
vi.mock('next/server', async original => ({ ...await original<typeof import('next/server')>(), after: later }));

const report = {
  resolved_date_range: { start: '2026-12-29', end: '2026-12-29' }, errors: [], warnings: [],
  summary: { complete: true, groups: ['USD', 'EUR'].map(currency => ({
    currency, accounts: ['private-id'], metrics: { spend: 123, roas: null, conversions: 3 },
  })) },
};
const base = 'https://app.adport.test';
const hook = 'https://hooks.slack.com/services/T/B/token';
const row = { id: 'id', organizationId: 'project', installedBy: 'admin', threshold: '100', currency: 'USD', encryptedWebhook: 'invalid' };
const user = { organizationId: 'project', userId: 'admin', role: 'owner', scopes: ['tools:read'] };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('SLACK_CLIENT_ID','client').stubEnv('SLACK_CLIENT_SECRET','secret').stubEnv('SLACK_SIGNING_SECRET','signing')
    .stubEnv('CRON_SECRET','a'.repeat(40)).stubEnv('ADPORT_CLOUD_BASE_URL',base);
  resetEnvForTests();
  vi.stubGlobal('fetch', network);
  session.mockResolvedValue(user);
  plan.mockResolvedValue(user);
  call.mockResolvedValue(report);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); resetEnvForTests(); });

it('keeps currency limits separate, labels incomplete results and excludes accounts and raw errors', () => {
  const payload = message({ ...report, errors: ['private error'] }, { currency: 'USD', threshold: 123 }, base);
  expect(payload.text).toContain('Partial report');
  expect(payload.text).toContain('ROAS N/A');
  expect(payload.text.match(/threshold reached/g)).toHaveLength(1);
  expect(JSON.stringify(payload)).not.toContain('private');
  expect(() => message({ ...report, errors: ['failed'], summary: { complete: false, groups: [] } }, { threshold: null, currency: null }, base)).toThrow();
  expect(limits.safeParse({ threshold: 15, currency: null }).success).toBe(false);
});

it('binds Slack signatures to the unmodified body and rejects expired deliveries and other endpoints', () => {
  const raw = Buffer.from('command=%2Fadport');
  const headers = signed(raw.toString());
  expect(verifySlack(raw, headers, 'signing')).toBe(true);
  expect(verifySlack(Buffer.from('other'), headers, 'signing')).toBe(false);
  expect(verifySlack(raw, headers, 'signing', Date.now() + 310000)).toBe(false);
  for (const bad of [hook, 'https://hooks.slack.com.other.test/commands/a','https://hooks.slack.com@other.test/commands/a'])
    expect(slackUrl('commands').safeParse(bad).success).toBe(false);
});

function signed(body: string) {
  const ts = String(Math.floor(Date.now()/1000));
  return new Headers({ 'x-slack-request-timestamp': ts,
    'x-slack-signature': 'v0=' + createHmac('sha256','signing').update('v0:' + ts + ':' + body).digest('hex') });
}

const start = (origin = base) => connect(new Request(base + '/api/slack', { method: 'POST', headers: { origin },
  body: new URLSearchParams({ action: 'connect', project: 'project', consent: 'on', currency: 'usd', threshold: '100' }) }));

it('requires same-origin admin consent and binds state to the authorizing project', async () => {
  expect((await start('https://other.test')).status).toBe(403);
  session.mockResolvedValueOnce({ ...user, role: 'member' });
  expect((await start()).status).toBe(403);
  const response = await start();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const html = await response.text();
  const url = new URL(html.match(/content="0;url=([^"]+)"/)![1]!.replaceAll('&amp;', '&'));
  expect(url.origin + url.pathname).toBe('https://slack.com/oauth/v2/authorize');
  expect(html).toContain('Continue to Slack');
  expect(url.searchParams.get('redirect_uri')).toBe(base + '/api/slack/callback');
  expect(url.searchParams.get('scope')).toBe('commands,incoming-webhook');
  const state = url.searchParams.get('state')!;
  const finish = (s: string) => callback(new NextRequest(base + '/api/slack/callback?code=one&state=' + s, {
    headers: { cookie: response.headers.get('set-cookie')!.split(';')[0]! },
  }));
  await finish('bad');
  session.mockResolvedValueOnce({ ...user, organizationId: 'different' });
  await finish(state);
  expect(network).not.toHaveBeenCalled();
  network.mockResolvedValueOnce(Response.json({ ok: true, team: { id: 'T', name: 'Team' },
    incoming_webhook: { channel: '#private', channel_id: 'C', url: hook } }));
  sql.mockResolvedValueOnce([{ id: 'install' }]);
  expect((await finish(state)).headers.get('location')).toBe(base + '/dashboard/integrations?slack=connected#slack');
  const args = sql.mock.calls[0]!;
  expect(args).not.toContain(hook);
  expect(decryptSecret(args[8], 'slack:' + args[1])).toBe(hook);
});

it('acknowledges a signed command before reading and returns an ephemeral report to the signed response URL', async () => {
  const reply = 'https://hooks.slack.com/commands/T/reply';
  const body = new URLSearchParams({ command: '/adport', text: 'today', team_id: 'T', channel_id: 'C', response_url: reply }).toString();
  const run = (headers: Headers) => command(new Request(base, { method: 'POST', body, headers }));
  expect((await run(new Headers())).status).toBe(401);
  expect((await run(signed(body))).status).toBe(200);
  expect(sql).not.toHaveBeenCalled();
  sql.mockResolvedValueOnce([row]).mockResolvedValueOnce([{}]);
  network.mockResolvedValueOnce(new Response('ok'));
  await later.mock.calls[0]![0]();
  expect(sql.mock.calls[0]!.slice(1)).toEqual(['T','C']);
  expect(call).toHaveBeenCalledWith('report', expect.objectContaining({ date_range: 'today' }), {});
  expect(network.mock.calls[0]![0]).toBe(reply);
  expect(JSON.parse(network.mock.calls[0]![1].body).response_type).toBe('ephemeral');
});

it('blocks revoked admins and disconnects during a read', async () => {
  plan.mockResolvedValueOnce({ ...user, role: 'viewer' });
  await expect(deliver(row,'today')).rejects.toThrow('revoked');
  expect(call).not.toHaveBeenCalled();
  sql.mockResolvedValueOnce([]);
  await expect(deliver(row,'today')).rejects.toThrow('Disconnected');
  expect(network).not.toHaveBeenCalled();
});

it('protects the scheduler and records failure without sending to an invalid webhook', async () => {
  expect((await cron(new Request(base))).status).toBe(401);
  expect(sql).not.toHaveBeenCalled();
  sql.mockResolvedValueOnce([row]).mockResolvedValueOnce([{}]);
  const result = await cron(new Request(base, { headers: { authorization: 'Bearer ' + 'a'.repeat(40) } }));
  expect(await result.json()).toEqual({ attempted: 1, failed: 1 });
  expect(sql.mock.calls.at(-1)?.slice(1)).toEqual(['failed', 'id']);
  expect(network).not.toHaveBeenCalled();
});

it('posts yesterday once to the authorized webhook without a bot token or private account data', async () => {
  const request = () => new Request(base, { headers: { authorization: 'Bearer ' + 'a'.repeat(40) } });
  sql.mockResolvedValueOnce([{ ...row, encryptedWebhook: encryptSecret(hook, 'slack:id') }])
    .mockResolvedValueOnce([{}]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  network.mockResolvedValueOnce(new Response('ok'));
  expect(await (await cron(request())).json()).toEqual({ attempted: 1, failed: 0 });
  expect(await (await cron(request())).json()).toEqual({ attempted: 0, failed: 0 });
  expect(call).toHaveBeenCalledWith('report', expect.objectContaining({ date_range: 'yesterday' }), {});
  expect(network).toHaveBeenCalledTimes(1);
  const [url, init] = network.mock.calls[0]!;
  expect(url).toBe(hook);
  expect(init.redirect).toBe('error');
  expect(init.body).not.toContain('private-id');
  expect(init.body).toContain('dashboard/approvals');
});

it('sends labeled sample data privately to a signed command without reading ad accounts', async () => {
  const reply = 'https://hooks.slack.com/commands/T/sample';
  const body = new URLSearchParams({ command: '/adport', text: 'sample', team_id: 'T', channel_id: 'C', response_url: reply }).toString();
  const result = await command(new Request(base, { method: 'POST', body, headers: signed(body) }));
  expect(await result.json()).toMatchObject({ response_type: 'ephemeral', text: expect.stringContaining('sample data') });
  sql.mockResolvedValueOnce([row]).mockResolvedValueOnce([{}]);
  network.mockResolvedValueOnce(new Response('ok'));
  await later.mock.calls[0]![0]();
  expect(sql.mock.calls[0]!.slice(1)).toEqual(['T','C']);
  expect(call).not.toHaveBeenCalled();
  expect(network).toHaveBeenCalledTimes(1);
  expect(network.mock.calls[0]![0]).toBe(reply);
  const payload = JSON.parse(network.mock.calls[0]![1].body);
  expect(payload.response_type).toBe('ephemeral');
  expect(payload.text).toContain('Sample data');
  expect(payload.blocks[0].text.text).toContain('Sample data');
  expect(payload.text).toContain('USD · Spend 540.00');
});

it('never posts a sample on the scheduled webhook or after disconnect', async () => {
  await expect(deliver(row,'sample')).rejects.toThrow('private response');
  sql.mockResolvedValueOnce([]);
  await expect(deliver(row,'sample','https://hooks.slack.com/commands/T/sample')).rejects.toThrow('Disconnected');
  expect(call).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
});
