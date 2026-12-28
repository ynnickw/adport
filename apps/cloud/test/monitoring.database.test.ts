import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { SESv2Client, SESv2ServiceException, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { createClient } from '@supabase/supabase-js';
import { AdportError, type NormalizedQuery, type Report } from '@adport/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const report = vi.hoisted(() => vi.fn<(query: NormalizedQuery & { provider: string }) => Promise<Report>>());
const runtimePrincipals = vi.hoisted(() => [] as Array<{ organizationId: string; scopes: string[] }>);
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: async (principal: { organizationId: string; scopes: string[] }) => {
  runtimePrincipals.push(principal);
  return { ctx: { providers: { get: (provider: string) => ({ report: (query: NormalizedQuery) => report({ ...query, provider }) }) } } };
} }));

import { closeDbForTests, db } from '@/lib/db';
import { sendNoticeOnce } from '@/lib/email/send';
import { resetEnvForTests } from '@/lib/env';
import { readUnsubscribe, unsubscribeUrl } from '@/lib/monitoring/links';
import { sendDueEmails } from '@/lib/monitoring/outbox';
import { runMonitoring } from '@/lib/monitoring/run';
import { ProjectMonitoring } from '@/lib/monitoring/service';
import { deleteAlert, leaveMonitoring, listAlerts, listSchedules, monitoringDashboard, saveAlert, saveSchedule } from '@/lib/monitoring/store';
import { updateWorkspaceLogo } from '@/lib/organizations/workspace-logos.server';
import { createProject, saveOrganizationMember } from '@/lib/organizations/workspaces';
import { resolveMembership, upsertProviderConnection } from '@/lib/repository';

const describeDatabase = process.env.ADPORT_RUN_DATABASE_TESTS === '1' ? describe : describe.skip;

describeDatabase('alerts and scheduled reports', () => {
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const users: string[] = [], emails: string[] = [];
  let company = '', project = '', other = '';
  let sent: Array<{ html: string; images: string[]; to: string[]; subject: string; text: string; headers: string[] }> = [];
  let mailStatus = 200;
  const owner = (organizationId = project) => ({ organizationId, userId: users[0]!, role: 'owner' as const, scopes: ['tools:read', 'tools:write'] });
  const row = (metrics: Report['rows'][number]['metrics'], query: { provider: string; accountIds?: string[]; level: string }, id = 'c1'): Report['rows'][number] =>
    ({ provider: query.provider, accountId: query.accountIds![0]!, currency: 'EUR', entity: { level: query.level as 'campaign', id, name: `Campaign ${id}` }, metrics });
  const spend = (value: number) => report.mockImplementation(async query => ({ rows: [row({ spend: value }, query)] }));
  const newAlert = (values: Parameters<typeof saveAlert>[1] = {}, organizationId = project) => saveAlert(owner(organizationId),
    { name: 'Spend limit', provider: 'google', ad_account_id: '111-111-1111', metric: 'spend', condition: 'above', threshold: 100, window: '7_days', time_zone: 'UTC', ...values });
  const due = (id: string) => db()`update private.alert_rules set next_check_at = now() - interval '1 minute' where id = ${id}`;
  const status = async (id: string) => (await listAlerts(project)).items.find(item => item.id === id)!;
  const check = async (id: string) => { await due(id); return runMonitoring(20_000); };

  beforeAll(async () => {
    Object.assign(process.env, { SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'local-fixture-key-id', SES_SECRET_ACCESS_KEY: 'local-fixture-secret' }); process.env.EMAIL_FROM = 'Adport <notifications@mail.example.test>';
    resetEnvForTests();
    // Fail closed: nothing in this suite may reach the real email service.
    vi.spyOn(SESv2Client.prototype, 'send').mockImplementation(async (command: { input: unknown }) => {
      const { Destination, Content } = command.input as SendEmailCommandInput, simple = Content!.Simple!;
      sent.push({ html: simple.Body!.Html!.Data!, images: (simple.Attachments ?? []).filter(part => part.ContentDisposition === 'INLINE').map(part => part.ContentId!),
        to: Destination!.ToAddresses!, subject: simple.Subject!.Data!, text: simple.Body!.Text!.Data!, headers: (simple.Headers ?? []).map(header => header.Name!) });
      if (mailStatus !== 200) throw new SESv2ServiceException({ name: mailStatus === 429 ? 'TooManyRequestsException' : 'InternalFailure', $fault: 'server', $metadata: { httpStatusCode: mailStatus } });
      return { MessageId: randomUUID() };
    });
    for (let index = 0; index < 4; index++) {
      const email = `monitoring-${randomUUID()}@example.test`;
      const { data, error } = await admin.auth.admin.createUser({ email, password: 'Local-Monitoring-Test-Passw0rd!', email_confirm: true });
      if (error || !data.user) throw error ?? new Error('Local fixture user failed');
      users.push(data.user.id); emails.push(email);
    }
    company = (await resolveMembership(users[0]!)).organizationId;
    project = await createProject(users[0]!, company, 'Monitoring project');
    other = await createProject(users[0]!, company, 'Other project');
    await db()`update public.organization_subscriptions set plan = 'growth', status = 'active' where organization_id = ${company}`;
    await saveOrganizationMember({ actorUserId: users[0]!, organizationId: company, userId: users[1]!, role: 'member', projectIds: [project] });
    await saveOrganizationMember({ actorUserId: users[0]!, organizationId: company, userId: users[2]!, role: 'viewer', projectIds: [project] });
    for (const id of [project, other]) for (const provider of ['google', 'meta'] as const) {
      const connection = await upsertProviderConnection({ organizationId: id, userId: users[0]!, provider,
        credential: provider === 'google' ? { refreshToken: 'local-test-only' } : { accessToken: 'local-test-only' }, scopes: [] } as Parameters<typeof upsertProviderConnection>[0]);
      await db()`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, currency, enabled)
        values (${id}, ${connection}, ${provider}, ${provider === 'google' ? '1111111111' : 'act_222'}, ${`${provider} account`}, ${provider === 'google' ? 'EUR' : 'USD'}, true)`;
    }
  });
  beforeEach(async () => {
    sent = []; mailStatus = 200; runtimePrincipals.length = 0; report.mockReset();
    report.mockImplementation(async () => { throw new Error('Unexpected provider read'); });
    await db()`delete from private.alert_rules where organization_id in (${project}, ${other})`;
    await db()`delete from private.report_schedules where organization_id in (${project}, ${other})`;
    await db()`delete from private.monitoring_emails where organization_id in (${project}, ${other})`;
    await db()`update public.organization_subscriptions set plan = 'growth', status = 'active' where organization_id = ${company}`;
    await db()`update public.organization_ad_accounts set enabled = true where organization_id in (${project}, ${other})`;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    if (users.length) {
      await db()`delete from public.organizations where created_by in ${db()(users)} and id <> organization_group_id`;
      await db()`delete from public.organizations where created_by in ${db()(users)}`;
      for (const id of users) await admin.auth.admin.deleteUser(id);
    }
    await closeDbForTests();
  });

  it('embeds a private project logo and provider mark in the SES message without storage links', async () => {
    const png = await sharp({ create: { width: 80, height: 40, channels: 4, background: '#ff660080' } }).png().toBuffer();
    await updateWorkspaceLogo(users[0]!, 'project', project, new File([new Uint8Array(png)], 'logo.png', { type: 'image/png' }));
    try {
      await newAlert();
      spend(150);
      await runMonitoring(20_000);
      expect(sent[0]!.images).toEqual(['project@adport', 'provider-google@adport']);
      for (const id of sent[0]!.images) expect(sent[0]!.html).toContain(`src="cid:${id}"`);
      expect(sent[0]!.html).not.toContain('workspace-logos');
    } finally {
      await updateWorkspaceLogo(users[0]!, 'project', project, null);
    }
  });

  it('emails once per incident, stays quiet while it lasts and reports the recovery', async () => {
    const { id } = await newAlert();
    spend(150);
    await runMonitoring(20_000);
    expect(sent.map(mail => [mail.to, mail.subject])).toEqual([[[emails[0]], 'Alert: Spend limit']]);
    expect(sent[0]!.text).toContain('Spend: €150.00');
    expect(sent[0]!.text).toMatch(/Dates checked: .+ \(UTC\)/);
    expect(sent[0]!.text).toContain(`/dashboard/alerts?projectId=${project}&alert=${id}`);
    expect(sent[0]!.headers).toEqual(['List-Unsubscribe', 'List-Unsubscribe-Post']);
    for (let hour = 0; hour < 3; hour++) await check(id);
    expect(sent).toHaveLength(1);
    expect(await status(id)).toMatchObject({ status: 'triggered', last_value: 150, triggered_since: expect.any(String) });
    spend(80);
    await check(id); await check(id);
    expect(sent.map(mail => mail.subject)).toEqual(['Alert: Spend limit', 'Recovered: Spend limit']);
    expect(await status(id)).toMatchObject({ status: 'ok', triggered_since: null, last_recovered_at: expect.any(String) });
    // A value moving around the threshold opens a new incident but cannot send another email the same day.
    spend(150); await check(id); spend(80); await check(id);
    expect(sent).toHaveLength(2);
  });

  it('never lets a failed, truncated or empty read trigger or resolve an alert', async () => {
    const low = await newAlert({ name: 'Spend stopped', condition: 'below', threshold: 10 });
    report.mockRejectedValue(new Error('HTTP 503 upstream body')); await check(low.id);
    expect(await status(low.id)).toMatchObject({ status: 'error', triggered_since: null, last_value: null });
    report.mockResolvedValue({ rows: [], truncated: true }); await check(low.id);
    expect((await status(low.id)).status).toBe('error');
    report.mockResolvedValue({ rows: [] }); await check(low.id);
    expect(await status(low.id)).toMatchObject({ status: 'no_data', triggered_since: null });
    spend(0); await check(low.id);
    expect(await status(low.id)).toMatchObject({ status: 'triggered', last_value: 0 });
    report.mockRejectedValue(new Error('invalid_grant')); await check(low.id);
    report.mockResolvedValue({ rows: [] }); await check(low.id);
    expect((await status(low.id)).triggered_since).not.toBeNull();
    expect(sent.map(mail => mail.subject)).toEqual(['Alert: Spend stopped']);
  });

  it('does not compare amounts after the account currency changed', async () => {
    const { id } = await newAlert();
    report.mockImplementation(async query => ({ rows: [{ ...row({ spend: 5000 }, query), currency: 'JPY' }] }));
    await check(id);
    expect(await status(id)).toMatchObject({ status: 'error', triggered_since: null, status_detail: expect.stringContaining('JPY') });
    expect(sent).toEqual([]);
  });

  it('stops calling a platform after it rejects the grant and shares one read between equal alerts', async () => {
    await newAlert({ threshold: 10 }); await newAlert({ threshold: 20 });
    await newAlert({ metric: 'clicks', threshold: 5 }); await newAlert({ provider: 'meta', ad_account_id: 'act_222' });
    report.mockImplementation(async query => { if (query.provider === 'google') throw new Error('HTTP 401 expired'); return { rows: [] }; });
    const result = await runMonitoring(20_000);
    expect(result.alerts).toMatchObject({ checked: 1, failed: 3 });
    expect(report.mock.calls.map(([query]) => query.provider).sort()).toEqual(['google', 'meta']);
    expect(runtimePrincipals).toEqual([{ organizationId: project, scopes: ['tools:read'] }]);
  });

  it('sends one grouped notice after checks failed for a day', async () => {
    const first = await newAlert({ name: 'First' }), second = await newAlert({ name: 'Second', threshold: 200 });
    report.mockRejectedValue(new Error('HTTP 401 expired'));
    await runMonitoring(20_000);
    expect(sent).toEqual([]);
    await db()`update private.alert_rules set failing_since = now() - interval '25 hours', next_check_at = now() where organization_id = ${project}`;
    await runMonitoring(20_000);
    await check(first.id); await check(second.id);
    expect(sent.map(mail => mail.subject)).toEqual(['Alerts cannot check Google Ads']);
    expect(sent[0]!.text).toContain('First'); expect(sent[0]!.text).toContain('Second');
  });

  it.skipIf(process.env.ADPORT_CAPACITY !== '1')('drains uneven projects and recovers expired leases under the hourly budget', async () => {
    for (let i = 0; i < 8; i++) await newAlert({ name: `Busy ${i}`, threshold: 100 + i });
    const quiet = await newAlert({ name: 'Quiet' }, other);
    await db()`update private.alert_rules set claim_token = ${randomUUID()}, claimed_until = now() - interval '1 minute'
      where id = ${quiet.id}`;
    spend(1);
    const start = Date.now();
    const results = await Promise.all([runMonitoring(270_000), runMonitoring(270_000)]);
    const elapsedMs = Date.now() - start;
    const [remaining] = await db()`select count(*)::int as due from private.alert_rules
      where organization_id in (${project}, ${other}) and enabled and (next_check_at <= now() or claim_token is not null)`;
    console.log(JSON.stringify({ monitoringMs: elapsedMs, due: remaining!.due, providerCalls: report.mock.calls.length }));
    expect(results.reduce((n, r) => n + r.alerts.checked, 0)).toBe(9);
    expect(remaining!.due).toBe(0);
    expect(report).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(0);
    expect(elapsedMs).toBeLessThan(270_000);
  }, 275_000);

  it('checks each due alert once when two runs overlap', async () => {
    for (let index = 0; index < 5; index++) await newAlert({ name: `Alert ${index}`, threshold: index });
    spend(50);
    const results = await Promise.all([runMonitoring(20_000), runMonitoring(20_000)]);
    expect(results.reduce((total, result) => total + result.alerts.checked, 0)).toBe(5);
    expect(sent).toHaveLength(5);
    expect(new Set(sent.map(mail => mail.subject)).size).toBe(5);
  });

  it('discards a result when the alert was edited during the check', async () => {
    const { id } = await newAlert();
    report.mockImplementation(async query => { await saveAlert(owner(), { alert_id: id, threshold: 1000 }); return { rows: [row({ spend: 150 }, query)] }; });
    await runMonitoring(3_000);
    expect(sent).toEqual([]);
    expect(await status(id)).toMatchObject({ threshold: 1000, triggered_since: null });
  });

  it('closes the incident quietly when it is edited or paused', async () => {
    const { id } = await newAlert();
    spend(150); await check(id);
    await saveAlert(owner(), { alert_id: id, enabled: false });
    expect(await status(id)).toMatchObject({ status: 'paused', triggered_since: null, last_recovered_at: null });
    spend(50); await check(id);
    expect(sent).toHaveLength(1);
  });

  it('checks membership, account access and the recipient list again when it sends', async () => {
    const recipients = [emails[0]!, emails[1]!, emails[2]!];
    await newAlert({ recipients });
    spend(150); mailStatus = 500;
    await runMonitoring(20_000);
    expect(sent).toHaveLength(3);
    const pending = () => db()`update private.monitoring_emails set next_attempt_at = now() where organization_id = ${project}`;
    await saveOrganizationMember({ actorUserId: users[0]!, organizationId: company, userId: users[1]!, role: 'member', projectIds: [other] });
    await db()`update private.alert_rules set recipient_ids = array_remove(recipient_ids, ${users[2]!}::uuid) where organization_id = ${project}`;
    sent = []; mailStatus = 200; await pending();
    expect(await sendDueEmails(Date.now() + 10_000)).toMatchObject({ sent: 1, skipped: 2 });
    expect(sent.map(mail => mail.to)).toEqual([[emails[0]]]);
    const stored = await db()<Array<{ message: unknown }>>`select message from private.monitoring_emails where organization_id = ${project}`;
    expect(stored.every(email => email.message === null)).toBe(true);
    await saveOrganizationMember({ actorUserId: users[0]!, organizationId: company, userId: users[1]!, role: 'member', projectIds: [project] });
  });

  it('does not send data of an account that was disabled after the check', async () => {
    await newAlert(); spend(150); mailStatus = 429; await runMonitoring(20_000);
    await db()`update public.organization_ad_accounts set enabled = false where organization_id = ${project} and provider = 'google'`;
    await db()`update private.monitoring_emails set next_attempt_at = now() where organization_id = ${project}`;
    sent = []; mailStatus = 200;
    expect(await sendDueEmails(Date.now() + 5_000)).toMatchObject({ sent: 0, skipped: 1 });
    expect(sent).toEqual([]);
  });

  it('retries a failed delivery, never repeats a sent one and drops a stale one', async () => {
    await newAlert(); spend(150); mailStatus = 503; await runMonitoring(20_000);
    await db()`update private.monitoring_emails set next_attempt_at = now() where organization_id = ${project}`;
    await sendDueEmails(Date.now() + 5_000);
    expect(sent).toHaveLength(2);
    const again = () => db()`update private.monitoring_emails set next_attempt_at = now() where organization_id = ${project}`;
    mailStatus = 200; await again();
    expect(await sendDueEmails(Date.now() + 5_000)).toMatchObject({ sent: 1 });
    await again();
    expect(await sendDueEmails(Date.now() + 5_000)).toMatchObject({ sent: 0 });
    await newAlert({ name: 'Second' }); mailStatus = 503; await runMonitoring(20_000);
    await db()`update private.monitoring_emails set next_attempt_at = now(), created_at = now() - interval '24 hours' where organization_id = ${project}`;
    mailStatus = 200;
    expect(await sendDueEmails(Date.now() + 5_000)).toMatchObject({ sent: 0, failed: 1 });
  });

  it('sends an operator notice once per key, but again after a failed delivery', async () => {
    const key = `test-${randomUUID()}`, notice = { to: 'support@example.test', subject: 'Notice', html: 'h', text: 't' };
    mailStatus = 503; expect((await sendNoticeOnce(key, notice)).status).toBe('retry');
    mailStatus = 200; expect((await sendNoticeOnce(key, notice)).status).toBe('sent');
    expect((await sendNoticeOnce(key, notice)).status).toBe('duplicate');
    expect(sent).toHaveLength(2);
    await db()`delete from private.email_notices where key = ${key}`;
  });

  it('keeps projects, viewers and outsiders apart', async () => {
    const { id } = await newAlert();
    expect((await listAlerts(other)).items).toEqual([]);
    await expect(saveAlert(owner(other), { alert_id: id, threshold: 1 })).rejects.toThrow('not found in this project');
    await expect(deleteAlert(owner(other), id)).rejects.toThrow('not found in this project');
    expect(await leaveMonitoring('alert', id, users[0]!, other)).toBeUndefined();
    await expect(saveAlert({ ...owner(), userId: users[2]!, role: 'owner' }, { alert_id: id, threshold: 1 })).rejects.toThrow('write access');
    await expect(saveAlert({ ...owner(), userId: users[3]! }, { alert_id: id, threshold: 1 })).rejects.toThrow();
    await expect(newAlert({ recipients: [emails[3]!] })).rejects.toThrow('not a member');
    await db()`update public.organization_ad_accounts set enabled = false where organization_id = ${project} and provider = 'meta'`;
    await expect(newAlert({ provider: 'meta', ad_account_id: 'act_222' })).rejects.toThrow('not enabled');
    // A connection limited to Meta neither sees nor edits the Google alert.
    expect((await listAlerts(project, ['meta'])).items).toEqual([]);
    await expect(saveAlert(owner(), { alert_id: id, threshold: 1 }, ['meta'])).rejects.toThrow('not found');
  });

  it('blocks browser roles from every table', async () => {
    for (const table of ['alert_rules', 'alert_incidents', 'report_schedules', 'monitoring_emails', 'email_notices']) {
      const [state] = await db()<Array<{ rls: boolean; anon: boolean; authenticated: boolean }>>`select relrowsecurity as rls,
        has_table_privilege('anon', c.oid, 'select, insert, update, delete') as anon, has_table_privilege('authenticated', c.oid, 'select, insert, update, delete') as authenticated
        from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'private' and c.relname = ${table}`;
      expect(state).toEqual({ rls: true, anon: false, authenticated: false });
    }
  });

  it('loads both lists with shared organization usage, project-only details and current seat access', async () => {
    const alert = await newAlert();
    await newAlert({}, other);
    const schedule = await saveSchedule(owner(), { frequency: 'weekly', weekday: 1, hour: 8, time_zone: 'UTC' });
    const view = await monitoringDashboard(owner());
    expect(view.canEdit).toBe(true);
    expect(view.alerts).toMatchObject({ used: 2, items: [{ id: alert.id, recipients: [emails[0]] }] });
    expect(view.schedules).toMatchObject({ used: 1, items: [{ id: schedule.id }] });
    expect(view.accounts).toHaveLength(2);
    expect(view.members.map(member => member.email)).toContain(emails[1]);
    const viewer = await monitoringDashboard({ organizationId: project, userId: users[2]!, role: 'viewer' });
    expect(viewer.canEdit).toBe(false);
    await db()`update public.organization_subscriptions set plan = 'free' where organization_id = ${company}`;
    const member = await monitoringDashboard({ organizationId: project, userId: users[1]!, role: 'member' });
    expect(member.canEdit).toBe(false);
    const downgraded = await monitoringDashboard(owner(other));
    expect(downgraded.alerts.items.map(item => item.status)).toEqual(['plan_limit']);
    expect(downgraded.schedules).toMatchObject({ used: 1, items: [] });
  });

  it('enforces the plan across projects, also when requests race, and parks the newest after a downgrade', async () => {
    await db()`update public.organization_subscriptions set plan = 'free' where organization_id = ${company}`;
    const attempts = await Promise.allSettled([newAlert(), newAlert({}, other)]);
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    await expect(newAlert()).rejects.toMatchObject({ code: 'PLAN_LIMIT', details: { kind: 'alerts', recommendedPlan: 'pro' } });
    await newAlert({ enabled: false });
    await db()`delete from private.alert_rules where organization_id in (${project}, ${other})`;
    await db()`update public.organization_subscriptions set plan = 'growth' where organization_id = ${company}`;
    const oldest = await newAlert({ name: 'Oldest' }), newest = await newAlert({ name: 'Newest' });
    await db()`update public.organization_subscriptions set plan = 'free' where organization_id = ${company}`;
    spend(10); await runMonitoring(20_000);
    expect((await status(oldest.id)).status).toBe('ok'); expect((await status(newest.id)).status).toBe('plan_limit');
    expect(sent).toEqual([]);
  });

  it('previews and applies through the assistant service and refuses read-only access', async () => {
    const payload = { provider: 'google', ad_account_id: '1111111111', metric: 'cpa', condition: 'above', threshold: 40, time_zone: 'Europe/Berlin' };
    const op = { tool: 'alert_save', provider: 'monitoring', accountId: project, kind: 'update' as const, payload };
    const service = new ProjectMonitoring(owner());
    const preview = await service.previewWrite(op, null);
    expect(preview.changes.join(' ')).toContain('skipping the latest 1');
    expect((await listAlerts(project)).items).toEqual([]);
    const { resourceIds } = await service.applyWrite(op, null);
    expect((await service.listAlerts(null)).alerts).toMatchObject([{ id: resourceIds[0], metric: 'cpa', conversion_delay_days: 1, recipients: [emails[0]] }]);
    await expect(new ProjectMonitoring({ ...owner(), scopes: ['tools:read'] }).previewWrite(op, null)).rejects.toThrow('tools:write');
    await expect(new ProjectMonitoring({ organizationId: project, apiKeyId: randomUUID(), scopes: ['tools:write'] }).previewWrite(op, null)).rejects.toThrow('Set recipients');
    await expect(service.previewWrite({ ...op, payload: { ...payload, time_zone: undefined } }, null)).rejects.toThrow('time_zone');
    await db()`update public.organization_subscriptions set plan = 'free' where organization_id = ${company}`;
    await expect(service.previewWrite(op, null)).rejects.toSatisfy((error: AdportError) => error.code === 'PLAN_LIMIT' && error.message.includes('/dashboard/billing?'));
  });

  it('requires an unrestricted MCP connection for reports covering all enabled accounts', async () => {
    const service = new ProjectMonitoring(owner());
    const payload = { frequency: 'weekly', weekday: 1, provider: null, ad_account_id: null, time_zone: 'Europe/Berlin', recipients: [emails[0]!] };
    const op = { tool: 'scheduled_report_save', provider: 'monitoring', accountId: project, kind: 'update' as const, payload };
    await expect(service.previewWrite(op, ['google'])).rejects.toThrow('limited to some platforms');
    await expect(service.applyWrite(op, ['google'])).rejects.toThrow('limited to some platforms');
    expect((await service.listSchedules(null)).schedules).toEqual([]);
    expect((await service.previewWrite(op, null)).changes).toContain('Every enabled ad account in this project.');
  });

  it('unsubscribes one person with a signed link and pauses an alert nobody receives', async () => {
    const { id } = await newAlert({ recipients: [emails[0]!, emails[2]!] });
    const link = new URL(unsubscribeUrl('alert', id, users[2]!));
    expect(readUnsubscribe(link)).toEqual({ kind: 'alert', id, userId: users[2] });
    link.searchParams.set('user', users[0]!);
    expect(readUnsubscribe(link)).toBeUndefined();
    await leaveMonitoring('alert', id, users[2]!);
    expect(await status(id)).toMatchObject({ enabled: true, recipients: [emails[0]] });
    await leaveMonitoring('alert', id, users[0]!); await leaveMonitoring('alert', id, users[0]!);
    expect(await status(id)).toMatchObject({ enabled: false, recipients: [] });
  });

  describe('scheduled reports', () => {
    const newReport = (values = {}) => saveSchedule(owner(), { name: 'Weekly numbers', frequency: 'weekly', weekday: 1, hour: 8, time_zone: 'UTC', ...values });
    const occurrence = (id: string, at: string) => db()`update private.report_schedules set next_run_at = ${at}::text::timestamptz, retry_at = null where id = ${id}`;
    const byPeriod = (query: { dateRange: unknown }) => (query.dateRange as { start: string }).start;

    it('sends one report per occurrence, keeps currencies apart and shows missing values as N/A', async () => {
      const { id } = await newReport();
      await occurrence(id, '2026-03-09T08:00:00Z');
      report.mockImplementation(async query => ({ rows: [{ ...row(query.provider === 'google' ? { spend: byPeriod(query) === '2026-03-02' ? 120 : 100, conversions: 4, clicks: 10 } : { spend: 50 }, query), currency: query.provider === 'google' ? 'EUR' : 'USD' }] }));
      await Promise.all([runMonitoring(20_000), runMonitoring(20_000)]);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.subject).toBe('Weekly numbers: 2 Mar 2026 to 8 Mar 2026');
      expect(sent[0]!.text).toContain('Spend: €120.00 (before: €100.00, +20%)');
      expect(sent[0]!.text).toContain('Spend: $50.00 (before: $50.00, 0%)');
      expect(sent[0]!.text).toContain('Conversions: N/A (before: N/A)');
      // Only amounts count: the random token in the unsubscribe link can contain 170 too.
      expect(sent[0]!.text).not.toMatch(/[€$]170/);
      const [item] = (await listSchedules(project)).items;
      expect(item).toMatchObject({ status: 'sent' });
      expect(new Date(item!.next_run_at!).getTime()).toBeGreaterThan(Date.now());
      // Replaying the same occurrence cannot send it again.
      await occurrence(id, '2026-03-09T08:00:00Z'); await runMonitoring(20_000);
      expect(sent).toHaveLength(1);
    });

    it('reports an expired connection at once as incomplete instead of zero', async () => {
      const { id } = await newReport(); await occurrence(id, '2026-03-09T08:00:00Z');
      report.mockImplementation(async query => { if (query.provider === 'meta') throw new Error('HTTP 401 expired'); return { rows: [row({ spend: 10, conversions: 1, clicks: 1 }, query)] }; });
      await runMonitoring(20_000);
      expect(sent[0]!.subject).toContain('(incomplete)');
      expect(sent[0]!.text).toContain('Incomplete: 1 of 2 accounts could be read');
      expect((await listSchedules(project)).items[0]).toMatchObject({ status: 'partial' });
    });

    it('retries a temporary failure for the same period, then sends what it has', async () => {
      const { id } = await newReport(); await occurrence(id, '2026-03-09T08:00:00Z');
      report.mockRejectedValue(new Error('HTTP 503'));
      for (let attempt = 0; attempt < 3; attempt++) {
        expect(sent).toEqual([]);
        await runMonitoring(20_000);
        await db()`update private.report_schedules set retry_at = case when retry_at is null then null else now() end where id = ${id}`;
      }
      expect(sent).toHaveLength(1);
      expect(sent[0]!.subject).toBe('Weekly numbers: 2 Mar 2026 to 8 Mar 2026 (incomplete)');
      expect(sent[0]!.text).toContain('Incomplete: 0 of 2 accounts');
      expect(sent[0]!.text).not.toContain('No campaign activity');
    });
  });
});
