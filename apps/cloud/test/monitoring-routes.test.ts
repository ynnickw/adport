import { SESv2Client, SESv2ServiceException, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ principal: vi.fn(), run: vi.fn(), audit: vi.fn(), rate: vi.fn(), report: vi.fn(), support: vi.fn(),
  store: { availableAccounts: vi.fn(), deleteAlert: vi.fn(), deleteSchedule: vi.fn(), leaveMonitoring: vi.fn(), saveAlert: vi.fn(), saveSchedule: vi.fn() } }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.principal }));
vi.mock('@/lib/repository', () => ({ enforceRateLimit: mocks.rate, recordAudit: mocks.audit }));
vi.mock('@/lib/monitoring/store', () => mocks.store);
vi.mock('@/lib/monitoring/run', () => ({ runMonitoring: mocks.run }));
vi.mock('@/lib/support/support', () => ({ retrySupportMessages: mocks.support }));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: async () => ({ ctx: { providers: { get: () => ({ report: mocks.report }) } } }) }));

import { GET as run } from '@/app/api/monitoring/run/route';
import { GET as confirmUnsubscribe, POST as unsubscribe } from '@/app/api/monitoring/unsubscribe/route';
import { POST } from '@/app/api/dashboard/monitoring/route';
import { env, resetEnvForTests } from '@/lib/env';
import { PlanLimitError } from '@/lib/billing/plan-limit';
import { emailReady, sendEmail } from '@/lib/email/send';
import { unsubscribeUrl } from '@/lib/monitoring/links';

const project = '11111111-1111-4111-8111-111111111111', item = '22222222-2222-4222-8222-222222222222', user = '33333333-3333-4333-8333-333333333333';
const editor = { organizationId: project, userId: user, role: 'member', scopes: ['tools:read', 'tools:write'] };
const post = (body: unknown, headers: Record<string, string> = {}) => POST(new Request(`https://app.adport.test/api/dashboard/monitoring?projectId=${project}`,
  { method: 'POST', headers: { origin: new URL(env().ADPORT_CLOUD_BASE_URL).origin, ...headers }, body: JSON.stringify(body) }));

beforeEach(() => {
  vi.resetAllMocks(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvForTests();
  mocks.principal.mockResolvedValue(editor); mocks.rate.mockResolvedValue(true);
});

describe('hourly job', () => {
  const call = (authorization?: string) => run(new Request('https://app.adport.test/api/monitoring/run', { headers: authorization ? { authorization } : {} }));
  it('needs the cron secret', async () => {
    vi.stubEnv('CRON_SECRET', undefined); resetEnvForTests();
    expect((await call('Bearer x')).status).toBe(503);
    vi.stubEnv('CRON_SECRET', 'c'.repeat(40)); resetEnvForTests();
    expect((await call()).status).toBe(401); expect((await call('Bearer wrong')).status).toBe(401);
    expect(mocks.run).not.toHaveBeenCalled();
    const counters = { emails: { failed: 0, retrying: 0 }, alerts: { deferred: 0 }, budgets: { deferred: 0 } };
    mocks.run.mockResolvedValue({ ...counters, errors: 0 });
    expect(mocks.support).not.toHaveBeenCalled();
    mocks.support.mockResolvedValue(undefined);
    expect((await call('Bearer ' + 'c'.repeat(40))).status).toBe(200);
    expect(mocks.support).toHaveBeenCalledOnce();
    mocks.run.mockResolvedValue({ ...counters, errors: 1 });
    expect((await call('Bearer ' + 'c'.repeat(40))).status).toBe(500);
  });
});

describe('dashboard changes', () => {
  it('rejects other origins, API credentials and projects the user is not working in', async () => {
    expect((await post({ action: 'leave', kind: 'alert', id: item }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ action: 'leave', kind: 'alert', id: item }, { authorization: 'Bearer x' })).status).toBe(403);
    mocks.principal.mockResolvedValue({ ...editor, organizationId: item });
    expect((await post({ action: 'delete_alert', alert_id: item })).status).toBe(403);
    expect(mocks.store.deleteAlert).not.toHaveBeenCalled();
  });
  it('lets viewers stop their own emails but nothing else', async () => {
    mocks.principal.mockResolvedValue({ ...editor, role: 'viewer', scopes: ['tools:read'] });
    for (const body of [{ action: 'save_alert', alert: {} }, { action: 'delete_alert', alert_id: item }, { action: 'save_report', report: {} }, { action: 'delete_report', schedule_id: item }, { action: 'campaigns', provider: 'google', ad_account_id: '1' }]) {
      expect((await post(body)).status).toBe(403);
    }
    expect(mocks.store.saveAlert).not.toHaveBeenCalled();
    mocks.store.leaveMonitoring.mockResolvedValue({ name: 'x', organizationId: project });
    expect((await post({ action: 'leave', kind: 'alert', id: item })).status).toBe(200);
    expect(mocks.store.leaveMonitoring).toHaveBeenCalledWith('alert', item, user, project);
  });
  it('saves with an audit entry and returns plan limits for the upgrade dialog', async () => {
    mocks.store.saveAlert.mockResolvedValue({ id: item, created: true, summary: 'Created alert "Spend"' });
    expect(await (await post({ action: 'save_alert', alert: { metric: 'spend' } })).json()).toEqual({ message: 'Created alert "Spend".' });
    expect(mocks.audit).toHaveBeenCalledWith(editor, expect.objectContaining({ provider: 'monitoring', tool: 'alert_save', accountId: project }));
    mocks.store.saveAlert.mockRejectedValue(new PlanLimitError({ kind: 'alerts', currentPlan: 'Free', recommendedPlan: 'pro', message: 'Limit' }));
    const limited = await post({ action: 'save_alert', alert: {} });
    expect(limited.status).toBe(402); expect(await limited.json()).toMatchObject({ code: 'PLAN_LIMIT', planLimit: { kind: 'alerts' } });
    expect((await post({ action: 'save_alert', alert: { organization_id: item } })).status).toBe(400);
  });
  it('only lists campaigns of an account enabled in the project', async () => {
    mocks.store.availableAccounts.mockResolvedValue([{ provider: 'google', accountId: '1', name: 'Main', currency: 'EUR' }]);
    expect((await post({ action: 'campaigns', provider: 'google', ad_account_id: '2' })).status).toBe(404);
    expect(mocks.report).not.toHaveBeenCalled();
    mocks.report.mockResolvedValue({ rows: [{ entity: { id: 'c', name: 'Brand' } }] });
    expect(await (await post({ action: 'campaigns', provider: 'google', ad_account_id: '1' })).json()).toEqual({ campaigns: [{ id: 'c', name: 'Brand' }], truncated: false });
  });
});

describe('unsubscribe link', () => {
  it('changes nothing until it is confirmed and rejects a changed link', async () => {
    const url = unsubscribeUrl('report', item, user);
    const page = await confirmUnsubscribe(new Request(url));
    expect(page.status).toBe(200); expect(await page.text()).toContain('method="post"');
    expect(mocks.store.leaveMonitoring).not.toHaveBeenCalled();
    expect((await unsubscribe(new Request(url.replace(user, item), { method: 'POST' }))).status).toBe(400);
    expect((await unsubscribe(new Request(url.replace('kind=report', 'kind=alert'), { method: 'POST' }))).status).toBe(400);
    expect(mocks.store.leaveMonitoring).not.toHaveBeenCalled();
    mocks.store.leaveMonitoring.mockResolvedValue({ name: '<b>Weekly</b>', organizationId: project });
    const done = await (await unsubscribe(new Request(url, { method: 'POST' }))).text();
    expect(mocks.store.leaveMonitoring).toHaveBeenCalledWith('report', item, user);
    expect(done).toContain('&lt;b&gt;Weekly&lt;/b&gt;'); expect(done).not.toContain('<b>Weekly');
  });
});

describe('email sender', () => {
  const configure = (from?: string) => {
    vi.stubEnv('SES_REGION', 'us-east-1'); vi.stubEnv('SES_ACCESS_KEY_ID', 'fixture-access-key'); vi.stubEnv('SES_SECRET_ACCESS_KEY', 'fixture-secret-key');
    vi.stubEnv('EMAIL_FROM', from); resetEnvForTests();
  };
  const mail = { to: 'a@example.test', subject: 's', html: 'h', text: 't' };
  const send = () => vi.spyOn(SESv2Client.prototype, 'send');
  it('sends nothing until a sender is set', async () => {
    const ses = send(); configure();
    expect(emailReady()).toBe(false); expect(await sendEmail(mail)).toMatchObject({ status: 'retry' });
    expect(ses).not.toHaveBeenCalled();
    configure('Adport <notifications@adport.dev>'); expect(emailReady()).toBe(true);
  });
  it('passes the sender, reply address and one-click unsubscribe to SES', async () => {
    configure('Adport <notifications@adport.dev>');
    const ses = send().mockImplementation(async () => ({ MessageId: 'm' }));
    expect(await sendEmail({ ...mail, replyTo: 'b@example.test', unsubscribeUrl: 'https://app.example.test/u' })).toEqual({ status: 'sent', id: 'm' });
    const input = ses.mock.calls[0]![0].input as SendEmailCommandInput;
    expect(input).toMatchObject({ FromEmailAddress: 'Adport <notifications@adport.dev>', Destination: { ToAddresses: ['a@example.test'] }, ReplyToAddresses: ['b@example.test'] });
    expect(input.Content!.Simple!.Headers).toEqual([
      { Name: 'List-Unsubscribe', Value: '<https://app.example.test/u>' }, { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
    ]);
  });
  it('retries limits, outages and setup problems but not a rejected message', async () => {
    configure('Adport <notifications@adport.dev>');
    const outcome = async (error: Error) => { send().mockImplementation(async () => { throw error; }); return (await sendEmail(mail)).status; };
    const refused = (name: string, message = '') => new SESv2ServiceException({ name, message, $fault: 'client', $metadata: {} });
    expect(await outcome(new Error('socket hang up'))).toBe('retry');
    for (const name of ['TooManyRequestsException', 'AccessDeniedException', 'SendingPausedException']) expect(await outcome(refused(name))).toBe('retry');
    expect(await outcome(refused('MessageRejected', 'Email address is not verified.'))).toBe('retry');
    expect(await outcome(refused('MessageRejected', 'Email content was rejected.'))).toBe('rejected');
    expect(await outcome(refused('BadRequestException'))).toBe('rejected');
  });
});
