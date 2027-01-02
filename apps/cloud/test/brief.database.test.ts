import { randomUUID } from 'node:crypto';
import { SESv2Client, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { AdportError, monthProgress, type BriefView, type NormalizedQuery, type Report, type WriteOperation } from '@adport/core';
import { GoogleAdsProvider } from '@adport/provider-google';
import { MetaAdsProvider } from '@adport/provider-meta';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => vi.fn());
const report = vi.hoisted(() => vi.fn<(query: NormalizedQuery & { provider: string }) => Promise<Report>>());
vi.mock('@/lib/auth/principal', async original => ({ ...await original<object>(), sessionPrincipal: session }));

import { POST as approveSelection } from '@/app/api/approvals/selection/route';
import { POST as approve } from '@/app/api/approvals/[id]/route';
import { POST as dashboard } from '@/app/api/dashboard/brief/route';
import { GET as unsubscribePage, POST as unsubscribe } from '@/app/api/monitoring/unsubscribe/route';
import { claimBudgetCheck, refreshBudgets } from '@/lib/brief/run';
import { addNote, leaveBudgetEmails, projectRules, readBrief, saveBrief, saveRules, scheduleBudgetCheck } from '@/lib/brief/store';
import { closeDbForTests, db } from '@/lib/db';
import { createTestUser, deleteTestUsers, describeDatabase } from './fixtures/supabase';
import { env, resetEnvForTests } from '@/lib/env';
import { sendDueEmails } from '@/lib/monitoring/outbox';
import { runMonitoring } from '@/lib/monitoring/run';
import { createProject, saveOrganizationMember } from '@/lib/organizations/workspaces';
import { saveToolSelection } from '@/lib/assistants/tool-catalog';
import { setAuthority } from '@/lib/brief/authority';
import { previewReader, readerSummary } from '@/lib/brief/reads';
import { workspace } from '@/lib/brief/workspace';
import { availableAccounts } from '@/lib/monitoring/store';
import { mcpResourceUrl, pkceChallenge } from '@/lib/mcp/oauth';
import { authenticateMcpOAuthAccessToken, createMcpAuthorizationCode, exchangeMcpAuthorizationCode, registerMcpOAuthClient } from '@/lib/mcp/oauth-repository';
import { PostgresFindingsStore } from '@/lib/repository';
import { createApiKey, getOrganizationPolicy, listPendingOperations, resolveMembership } from '@/lib/repository';
import { connectProvider } from './connect-provider';
import { createTenantRuntime } from '@/lib/runtime/runtime';

type Preview = { pending_operation_id: string; dashboard_approval_url?: string; preview: { changes: string[]; notes?: string[] } };
type Role = 'owner' | 'member' | 'viewer';

describeDatabase('project brief', () => {
  const users: string[] = [], emails: string[] = [], roles: Role[] = ['owner', 'member', 'viewer'];
  let company = '', project = '', other = '';
  let sent: Array<{ to: string[]; subject: string; text: string; html: string }> = [];
  const as = (role: Role, organizationId = project) => ({ organizationId, userId: users[roles.indexOf(role)]!, role, scopes: ['tools:read', 'tools:write'] });
  const assistant = (role: Role = 'owner', providers?: Array<'google' | 'meta'>) => createTenantRuntime(as(role), { surface: 'mcp', catalog: { profile: 'standard', providers: providers ?? null } });
  const post = (route: typeof dashboard, path: string, body?: unknown, init: RequestInit = {}) => route(new Request(`${env().ADPORT_CLOUD_BASE_URL}${path}`, {
    method: 'POST', headers: { origin: new URL(env().ADPORT_CLOUD_BASE_URL).origin, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), ...init }));
  const save = (body: unknown) => post(dashboard, `/api/dashboard/brief?projectId=${project}`, body);
  const approveInDashboard = (id: string) => post(request => approve(request, { params: Promise.resolve({ id }) }), `/api/approvals/${id}?projectId=${project}`);
  /** Month to date and the last seven days per account, with a fixed clock. */
  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  const spends = (values: Record<string, { month: number; week: number; currency?: string } | Error>) => report.mockImplementation(async query => {
    const id = query.accountIds![0]!, value = values[id];
    if (!value) throw new Error(`Unexpected read of ${id}`);
    if (value instanceof Error) throw value;
    const isMonth = (query.dateRange as { start: string }).start.endsWith('-01') && (query.dateRange as { end: string }).end === monthProgress(new Date(), 'UTC').today;
    return { rows: [{ provider: query.provider, accountId: id, currency: value.currency ?? (query.provider === 'google' ? 'EUR' : 'USD'),
      entity: { level: 'account', id, name: id }, metrics: { spend: isMonth ? value.month : value.week } }] };
  });
  const google = '1111111111', second = '3333333333';

  beforeAll(async () => {
    vi.stubEnv('GOOGLE_ADS_CLIENT_ID', 'fixture-client'); vi.stubEnv('GOOGLE_ADS_CLIENT_SECRET', 'fixture-secret');
    Object.assign(process.env, { SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'local-fixture-key-id', SES_SECRET_ACCESS_KEY: 'local-fixture-secret', EMAIL_FROM: 'Adport <notifications@mail.example.test>' });
    resetEnvForTests();
    vi.spyOn(SESv2Client.prototype, 'send').mockImplementation(async (command: { input: unknown }) => {
      const { Destination, Content } = command.input as SendEmailCommandInput, simple = Content!.Simple!;
      sent.push({ to: Destination!.ToAddresses!, subject: simple.Subject!.Data!, text: simple.Body!.Text!.Data!, html: simple.Body!.Html!.Data! });
      return { MessageId: randomUUID() };
    });
    for (let index = 0; index < 3; index++) {
      const user = await createTestUser('brief');
      users.push(user.id); emails.push(user.email);
    }
    company = (await resolveMembership(users[0]!)).organizationId;
    project = await createProject(users[0]!, company, 'Client <Schuh & Co>');
    other = await createProject(users[0]!, company, 'Other client');
    await db()`update public.organization_subscriptions set plan = 'growth', status = 'active' where organization_id = ${company}`;
    await saveOrganizationMember({ actorUserId: users[0]!, organizationId: company, userId: users[1]!, role: 'member', projectIds: [project] });
    await saveOrganizationMember({ actorUserId: users[0]!, organizationId: company, userId: users[2]!, role: 'viewer', projectIds: [project] });
    for (const [provider, accounts] of [['google', [[google, 'EUR'], [second, 'EUR']]], ['meta', [['act_222', 'USD']]]] as const) {
      const connection = await connectProvider({ organizationId: project, userId: users[0]!, provider,
        credential: provider === 'google' ? { refreshToken: 'local-test-only' } : { accessToken: 'local-test-only' } } as Parameters<typeof connectProvider>[0]);
      for (const [id, currency] of accounts) await db()`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, currency, enabled)
        values (${project}, ${connection}, ${provider}, ${id}, ${id === second ? 'Second shop' : `${provider} shop`}, ${currency}, true)`;
    }
    for (const provider of [GoogleAdsProvider, MetaAdsProvider]) {
      vi.spyOn(provider.prototype, 'report').mockImplementation(function (this: { id: string }, query) { return report({ ...query, provider: this.id }); });
      vi.spyOn(provider.prototype, 'previewWrite').mockImplementation(async (op: WriteOperation) => ({ summary: `Change ${op.tool}`, coercions: [], serverValidated: true, changes: ['~ change'],
        budgetDeltas: typeof op.payload.daily_budget_micros === 'number' ? [{ target: 'campaign "Brand" daily budget', fromMicros: 10_000_000, toMicros: op.payload.daily_budget_micros }] : [] }));
      vi.spyOn(provider.prototype, 'applyWrite').mockResolvedValue({ applied: true, resourceIds: ['1'] });
    }
  }, 60_000);
  beforeEach(async () => {
    vi.useRealTimers();
    sent = []; report.mockReset(); report.mockImplementation(async () => { throw new Error('Unexpected provider read'); });
    session.mockImplementation(async () => as('owner'));
    for (const table of ['brief_reads', 'brief_attempts', 'brief_authority', 'brief_suggestions', 'project_briefs', 'budget_readings', 'brief_notes', 'monitoring_emails']) await db()`delete from ${db()(`private.${table}`)} where organization_id in (${project}, ${other})`;
    await db()`delete from public.audit_events where organization_id = ${project}`;
    await db()`update public.organization_ad_accounts set enabled = true where organization_id = ${project}`;
  });
  afterAll(async () => {
    vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
    await deleteTestUsers(users);
    await closeDbForTests();
  });

  it('remembers background, goals and notes through an assistant', async () => {
    const { registry, ctx } = await assistant('member');
    expect(await registry.call('brief_get', {}, ctx)).toMatchObject({ configured: false, revision: 0, goals: [], budgets: [], notes: [], dashboard_url: expect.stringContaining(`/dashboard/brief?projectId=${project}`) });
    const input = { revision: 0, about: 'Sells shoes in Germany.',
      goals: [{ metric: 'cpa', target: 'at_most', value: 40, currency: 'EUR', provider: 'google' }, { metric: 'roas', target: 'at_least', value: 3 }] };
    const preview = await registry.call('brief_save', input, ctx) as Preview;
    expect(preview.preview.changes).toEqual(['Background: Sells shoes in Germany.', 'Add goal: Cost per conversion (CPA) at most €40.00, Google Ads', 'Add goal: ROAS at least 3×, All platforms']);
    expect((await readBrief(project)).configured).toBe(false);
    await registry.call('brief_save', { ...input, pending_operation_id: preview.pending_operation_id }, ctx);
    const note = { text: 'Paused the 100% brand test: too expensive.', date: '2026-12-01' };
    const resumed = await assistant('member');
    const [noted, repeated] = await Promise.all([
      registry.call('brief_note_add', note, ctx) as Promise<Preview>,
      resumed.registry.call('brief_note_add', note, resumed.ctx) as Promise<Preview>,
    ]);
    expect(repeated).toEqual(noted);
    expect(await db()`select id from public.audit_events where organization_id = ${project} and tool = 'brief_note_add' and event = 'validated'`).toHaveLength(1);
    await registry.call('brief_note_add', { ...note, pending_operation_id: noted.pending_operation_id }, ctx);
    await addNote(as('owner'), { text: 'Client wants no discounts' });
    const brief = await registry.call('brief_get', { search: '100%' }, ctx) as BriefView;
    expect(brief).toMatchObject({ configured: true, revision: 1, about: 'Sells shoes in Germany.', time_zone: 'UTC', notes_total: 1, notes: [{ ...note, author: emails[1] }] });
    expect(brief.goals).toEqual([{ metric: 'cpa', target: 'at_most', value: 40, currency: 'EUR', provider: 'google', ad_account_id: null }, { metric: 'roas', target: 'at_least', value: 3, currency: null, provider: null, ad_account_id: null }]);
    expect((await readBrief(project)).notes.map(item => item.text)).toEqual(['Client wants no discounts', note.text]);
    expect((await readBrief(other)).configured).toBe(false);
    await addNote(as('owner', other), { text: 'Only a note' });
    expect(await readBrief(other, null, { search: 'missing' })).toMatchObject({ configured: true, notes: [], notes_total: 0 });
    const history = await db()`select provider, event from public.audit_events where organization_id = ${project} and event = 'applied'`;
    expect(history).toHaveLength(2);
  });

  it('shows a goal that moves to an account of the same name or changes by less than a cent', async () => {
    await db()`update public.organization_ad_accounts set name = 'google shop' where organization_id = ${project} and account_id = ${second}`;
    try {
      const { registry, ctx } = await assistant();
      const goals = (ad_account_id: string, value: number) => ({ goals: [{ metric: 'cpc', target: 'at_most', value, currency: 'EUR', provider: 'google', ad_account_id }] });
      const changes = async (input: object) => (await registry.call('brief_save', { revision: 1, ...input }, ctx) as Preview).preview.changes;
      await saveBrief(as('owner'), { revision: 0, ...goals(google, 0.051) } as Parameters<typeof saveBrief>[1]);
      expect(await changes({ ...goals(second, 0.051), about: 'new' })).toEqual(['Background: new',
        `Add goal: Cost per click (CPC) at most €0.051, Google Ads, google shop (${second})`, `Remove goal: Cost per click (CPC) at most €0.051, Google Ads, google shop (${google})`]);
      expect(await changes(goals(google, 0.054))).toEqual([expect.stringContaining('Add goal: Cost per click (CPC) at most €0.054'), expect.stringContaining('Remove goal: Cost per click (CPC) at most €0.051')]);
    } finally { await db()`update public.organization_ad_accounts set name = 'Second shop' where organization_id = ${project} and account_id = ${second}`; }
  });

  it('refuses outdated, empty and invalid changes', async () => {
    const save = (values: object) => saveBrief(as('owner'), { revision: 0, ...values });
    await expect(save({})).rejects.toThrow('would not change anything');
    await expect(save({ goals: [{ metric: 'cpa', target: 'at_most', value: 40 }] })).rejects.toThrow('needs a currency');
    await expect(save({ goals: [{ metric: 'roas', target: 'at_least', value: 3, ad_account_id: google }] })).rejects.toThrow('provider together');
    await expect(save({ goals: [{ metric: 'roas', target: 'at_least', value: 3, provider: 'ga4' }] })).rejects.toThrow('not an ad platform');
    await expect(save({ goals: [{ metric: 'roas', target: 'at_least', value: 3, provider: 'google', ad_account_id: '999' }] })).rejects.toThrow('not enabled in this project');
    await expect(save({ goals: [3, 4].map(value => ({ metric: 'roas', target: 'at_least', value })) })).rejects.toThrow('Two goals');
    await save({ about: 'First' });
    await expect(save({ about: 'Second' })).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
    expect((await readBrief(project)).about).toBe('First');
    await expect(saveBrief(as('viewer'), { revision: 1, about: 'x' })).rejects.toThrow('write access');
    const rules = (values: object) => saveRules(as('owner'), { revision: 0, ...values });
    await expect(rules({ budgets: [{ amount: 10, currency: 'USD', provider: 'google', ad_account_id: google }] })).rejects.toThrow('reports in EUR');
    await expect(rules({ budgets: [1, 2].map(amount => ({ amount, currency: 'EUR', provider: 'google' })) })).rejects.toThrow('Two budgets');
    await expect(rules({ time_zone: 'Berlin' })).rejects.toThrow('not a known time zone');
    await expect(rules({ time_zone: 'UTC' })).rejects.toThrow('would not change anything');
    await expect(rules({ budget_recipients: ['stranger@example.test'] })).rejects.toThrow('not a member');
    await expect(rules({ freezes: [{ start: '2026-12-24', end: '2026-12-20', reason: 'x' }] })).rejects.toThrow('ends before');
    await expect(saveRules(as('member'), { revision: 0, blocked_words: ['free'] })).rejects.toThrow('Owner or admin');
    expect((await readBrief(project)).rules.revision).toBe(0);
  });

  it('lets only an owner or admin accept rules, and only in the dashboard', async () => {
    const { registry, ctx } = await assistant('member'), input = { revision: 0, blocked_words: ['Guaranteed', 'guaranteed'], budgets: [{ amount: 1000, currency: 'EUR', provider: 'google' }], block_over_budget: true, time_zone: 'Europe/Berlin' };
    const preview = await registry.call('brief_rules_save', input, ctx) as Preview, id = preview.pending_operation_id;
    expect(preview.dashboard_approval_url).toContain(`/approvals/${id}?projectId=${project}`);
    expect(preview.preview.changes).toEqual(['Add monthly budget for Google Ads: €1,000.00', 'Block budget increases that would exceed a monthly budget.', 'Add blocked word: guaranteed', 'Time zone: UTC → Europe/Berlin']);
    expect(preview.preview.notes).toEqual([expect.stringContaining('Nobody gets an email'), expect.stringContaining('owner or admin')]);
    await expect(registry.call('brief_rules_save', { ...input, pending_operation_id: id }, ctx)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    expect(await listPendingOperations(project, 1, { policy: await getOrganizationPolicy(project), pendingId: id })).toMatchObject([{ dashboardApproval: 'ready', provider: 'brief' }]);
    session.mockImplementation(async () => as('member'));
    const refused = await approveInDashboard(id);
    expect([refused.status, await refused.json()]).toEqual([403, { error: 'A project owner or admin can approve this change.' }]);
    session.mockImplementation(async () => as('owner'));
    spends({ [google]: { month: 0, week: 0 }, [second]: { month: 0, week: 0 } });
    expect(await (await approveInDashboard(id)).json()).toEqual({ status: 'applied' });
    expect(await readBrief(project)).toMatchObject({ time_zone: 'Europe/Berlin', rules: { revision: 1, blocked_words: ['guaranteed'], block_over_budget: true } });
    expect((await approveInDashboard(id)).status).toBe(409);
  });

  it('enforces the rules for every change, at preview and again when it is applied', async () => {
    const { registry, ctx } = await assistant(), campaign = { provider: 'google', account_id: google, campaign_id: '1' }, raise = { ...campaign, daily_budget: 12 };
    const approved = await registry.call('campaign_set_budget', raise, ctx) as Preview;
    const today = (await readBrief(project)).today;
    await saveRules(as('owner'), { revision: 0, freezes: [{ start: today, end: today, reason: 'Black Friday' }], campaign_name_pattern: 'DE_*' });
    // The freeze began after the preview.
    await expect(registry.call('campaign_set_budget', { ...raise, pending_operation_id: approved.pending_operation_id }, ctx)).rejects.toThrow('Black Friday');
    expect(GoogleAdsProvider.prototype.applyWrite).not.toHaveBeenCalled();
    await expect(registry.call('campaign_set_budget', raise, ctx)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    await registry.call('campaign_set_status', { ...campaign, status: 'paused' }, ctx);
    await expect(registry.call('campaign_set_status', { ...campaign, status: 'active' }, ctx)).rejects.toThrow('Pausing and lowering budgets stay possible');
    await registry.call('campaign_set_budget', { ...campaign, daily_budget: 9 }, ctx);
    await expect(registry.call('campaigns_bulk_update', { changes: [{ provider: 'google', account_id: google, level: 'campaign', id: '1', status: 'paused' }, { provider: 'google', account_id: google, level: 'campaign', id: '2', daily_budget: 12 }] }, ctx))
      .rejects.toThrow('Change 2 (campaign 2): Changes are frozen');
    expect(await readBrief(project)).toMatchObject({ rules: { active_freeze: { reason: 'Black Friday' } } });
  });

  it('hides other platforms from a limited connection and never drops what it cannot see', async () => {
    await saveBrief(as('owner'), { revision: 0, goals: [{ metric: 'cpa', target: 'at_most', value: 40, currency: 'EUR', provider: 'google' }, { metric: 'roas', target: 'at_least', value: 3 }] });
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 1000, currency: 'EUR', provider: 'google' }, { amount: 5000, currency: 'USD' }] });
    const { registry, ctx } = await assistant('owner', ['meta']);
    const brief = await registry.call('brief_get', {}, ctx) as BriefView;
    expect(brief.goals.map(goal => goal.provider)).toEqual([null]);
    expect(brief.budgets).toMatchObject([{ provider: null, amount: 5000, status: 'not_visible', spent: null }]);
    const goals = { revision: 1, goals: [{ metric: 'roas', target: 'at_least', value: 3 }, { metric: 'cpa', target: 'at_most', value: 25, currency: 'USD', provider: 'meta' }] };
    const preview = await registry.call('brief_save', goals, ctx) as Preview;
    expect(preview.preview.changes).toEqual(['Add goal: Cost per conversion (CPA) at most $25.00, Meta Ads']);
    const wider = await assistant('owner');
    await expect(wider.registry.call('brief_save', { ...goals, pending_operation_id: preview.pending_operation_id }, wider.ctx))
      .rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
    await registry.call('brief_save', { ...goals, pending_operation_id: preview.pending_operation_id }, ctx);
    expect((await readBrief(project)).goals.map(goal => goal.provider)).toEqual(['google', null, 'meta']);
    await expect(registry.call('brief_save', { revision: 2, goals: [{ metric: 'cpa', target: 'at_most', value: 1, currency: 'EUR', provider: 'google' }] }, ctx)).rejects.toThrow('cannot use Google Ads');
    await expect(registry.call('brief_rules_save', { revision: 1, budgets: [] }, ctx)).rejects.toThrow('platforms this connection cannot use');
    // It sees what applies to the whole project, but cannot change or drop it.
    for (const changed of [[], [{ metric: 'roas', target: 'at_least', value: 1 }]]) {
      await expect(registry.call('brief_save', { revision: 2, goals: changed }, ctx)).rejects.toThrow('cannot change or remove goals for the whole project');
    }
    await saveRules(as('owner'), { revision: 1, budgets: [{ amount: 5000, currency: 'USD' }] });
    for (const changed of [[], [{ amount: 1, currency: 'USD' }]]) {
      await expect(registry.call('brief_rules_save', { revision: 2, budgets: changed }, ctx)).rejects.toThrow('cannot change or remove the budget for the whole project');
    }
    const added = await registry.call('brief_rules_save', { revision: 2, budgets: [{ amount: 5000, currency: 'USD' }, { amount: 100, currency: 'USD', provider: 'meta' }] }, ctx) as Preview;
    expect(added.preview.changes).toEqual(['Add monthly budget for Meta Ads: $100.00']);
  });

  it('blocks an increase over the plan and remembers what already went live', async () => {
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 1e6, currency: 'EUR', provider: 'google' }], block_over_budget: true });
    spends({ [google]: { month: 0, week: 0 }, [second]: { month: 0, week: 0 } });
    const { registry, ctx } = await assistant(), raise = (value: number) => ({ provider: 'google', account_id: google, campaign_id: '1', daily_budget: value });
    // Without a reading a hard limit cannot be checked, so it does not let the increase through.
    await expect(registry.call('campaign_set_budget', raise(12), ctx)).rejects.toThrow('there is no recent spend data');
    expect(await refreshBudgets(project)).toEqual({ checked: 1, failed: 0, deferred: 0 });
    expect(await refreshBudgets(project)).toEqual({ checked: 0, failed: 0, deferred: 0 });
    const small = await registry.call('campaign_set_budget', raise(12), ctx) as Preview;
    await registry.call('campaign_set_budget', { ...raise(12), pending_operation_id: small.pending_operation_id }, ctx);
    expect((await projectRules(project))!.recentChanges).toEqual([expect.objectContaining({ provider: 'google', accountId: google, currency: 'EUR', daily: 2 })]);
    await db()`update private.project_budgets set projected = amount where organization_id = ${project}`;
    await expect(registry.call('campaign_set_budget', raise(11), ctx)).rejects.toThrow(/The monthly budget for Google Ads \(EUR\) would be exceeded: €0\.00 of €1,000,000\.00 is spent and €1,000,0\d\d\.\d\d is projected with the latest budget changes\./);
    await registry.call('campaign_set_budget', raise(9), ctx);
  });

  it('rolls back all selection claims when two increases fit only by counting a pending decrease', async () => {
    const { remainingDays } = monthProgress(new Date(), 'UTC');
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 3 * remainingDays, currency: 'EUR', provider: 'google' }], block_over_budget: true });
    spends({ [google]: { month: 0, week: 0 }, [second]: { month: 0, week: 0 } });
    await refreshBudgets(project);
    const { registry, ctx } = await assistant();
    const pendingIds = await Promise.all([12,12,8].map(async (daily_budget, index) => {
      const draft = await registry.call('campaign_set_budget', { provider: 'google', account_id: google, campaign_id: String(index + 1), daily_budget }, ctx) as Preview;
      return draft.pending_operation_id;
    }));
    vi.mocked(GoogleAdsProvider.prototype.applyWrite).mockClear();
    const response = await post(approveSelection, '/api/approvals/selection', { projectId: project, pendingIds, requestId: randomUUID() });
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('would be exceeded') });
    expect((await listPendingOperations(project)).map(row => row.id)).toEqual(expect.arrayContaining(pendingIds));
    expect(GoogleAdsProvider.prototype.applyWrite).not.toHaveBeenCalled();
  });

  it('lets only as many simultaneous increases through as the plan has room for', async () => {
    const { remainingDays } = monthProgress(new Date(), 'UTC');
    // Each increase adds 2 a day. The plan has room for one of them.
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 3 * remainingDays, currency: 'EUR', provider: 'google' }], block_over_budget: true });
    spends({ [google]: { month: 0, week: 0 }, [second]: { month: 0, week: 0 } });
    await refreshBudgets(project);
    const { registry, ctx } = await assistant(), raise = (id: string) => ({ provider: 'google', account_id: google, campaign_id: id, daily_budget: 12 });
    const ids = ['1', '2', '3'], approvals = await Promise.all(ids.map(id => registry.call('campaign_set_budget', raise(id), ctx) as Promise<Preview>));
    const apply = (index: number) => registry.call('campaign_set_budget', { ...raise(ids[index]!), pending_operation_id: approvals[index]!.pending_operation_id }, ctx);
    // Every apply re-reads the platform first. Release them together, so all of them pass the first check.
    const read = vi.mocked(GoogleAdsProvider.prototype.previewWrite), original = read.getMockImplementation()!, waiting: Array<() => void> = [];
    read.mockImplementation(async (...args) => { await new Promise<void>(resolve => { if (waiting.push(resolve) === 3) waiting.forEach(done => done()); }); return original(...args); });
    vi.mocked(GoogleAdsProvider.prototype.applyWrite).mockClear();
    try {
      const results = await Promise.allSettled([0, 1, 2].map(apply));
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'POLICY_VIOLATION', message: expect.stringContaining('would be exceeded') });
    } finally { read.mockImplementation(original); }
    expect(GoogleAdsProvider.prototype.applyWrite).toHaveBeenCalledTimes(1);
    expect((await projectRules(project))!.recentChanges).toEqual([expect.objectContaining({ daily: 2 })]);
  });

  it('counts an increase that is still being applied, and forgets one that never reported back', async () => {
    const { remainingDays } = monthProgress(new Date(), 'UTC');
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 3 * remainingDays, currency: 'EUR', provider: 'google' }], block_over_budget: true });
    spends({ [google]: { month: 0, week: 0 }, [second]: { month: 0, week: 0 } });
    await refreshBudgets(project);
    const { registry, ctx } = await assistant(), raise = { provider: 'google', account_id: google, campaign_id: '1', daily_budget: 12 };
    const approved = await registry.call('campaign_set_budget', raise, ctx) as Preview;
    let finish = () => {}; const started = new Promise<void>(resolve => vi.mocked(GoogleAdsProvider.prototype.applyWrite).mockImplementationOnce(() => { resolve(); return new Promise(done => { finish = () => done({ applied: true, resourceIds: ['1'] }); }); }));
    const running = registry.call('campaign_set_budget', { ...raise, pending_operation_id: approved.pending_operation_id }, ctx);
    await started;
    await expect(registry.call('campaign_set_budget', { ...raise, campaign_id: '2' }, ctx)).rejects.toThrow('would be exceeded');
    await db()`update public.audit_events set created_at = now() - interval '16 minutes' where organization_id = ${project} and details ? 'budgets'`;
    expect((await projectRules(project))!.recentChanges).toEqual([]);
    finish(); await running;
    expect((await projectRules(project))!.recentChanges).toHaveLength(1);
  });

  it('does not tell a connection limited to some platforms what the others spend', async () => {
    // 10.5 days left: €1,231.50 projected, then €1,252.50 with the €2 daily increase.
    vi.useFakeTimers({ toFake: ['Date'] }); at('2026-12-21T12:00:00Z');
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 1234, currency: 'EUR' }] });
    spends({ [google]: { month: 1200, week: 21 }, [second]: { month: 0, week: 0 } });
    await refreshBudgets(project);
    const notes = async (providers?: Array<'google' | 'meta'>) => {
      const { registry, ctx } = await assistant('owner', providers);
      return (await registry.call('campaign_set_budget', { provider: 'google', account_id: google, campaign_id: '1', daily_budget: 12 }, ctx) as Preview).preview.notes!.join(' ');
    };
    expect(await notes()).toContain('€1,200.00 of €1,234.00 is spent');
    const limited = await notes(['google']);
    expect(limited).toContain('The monthly budget for All platforms (EUR) would be exceeded.');
    expect(limited).not.toMatch(/1,2\d\d/);
  });

  const more = Array.from({ length: 6 }, (_, index) => `555555555${index}`);
  const withMoreAccounts = async (work: () => Promise<void>) => {
    await db()`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, currency, enabled)
      select organization_id, connection_id, provider, extra, 'Shop ' || extra, 'EUR', true from public.organization_ad_accounts, unnest(${more}::text[]) extra where organization_id = ${project} and account_id = ${google}`;
    try { await work(); } finally { await db()`delete from public.organization_ad_accounts where organization_id = ${project} and account_id = any(${more}::text[])`; }
  };

  it('checks the budgets of all other accounts when a platform denies one', async () => {
    await withMoreAccounts(async () => {
      await saveRules(as('owner'), { revision: 0, budgets: [google, second, ...more].map(id => ({ amount: 100, currency: 'EUR', provider: 'google', ad_account_id: id })) });
      let denied: string | undefined;
      report.mockImplementation(async query => {
        const id = query.accountIds![0]!;
        denied ??= id;
        if (id === denied) throw new AdportError('PROVIDER_ERROR', 'Google Ads HTTP 403 CUSTOMER_NOT_ENABLED');
        return { rows: [{ provider: 'google', accountId: id, currency: 'EUR', entity: { level: 'account', id, name: id }, metrics: { spend: 10 } }] };
      });
      expect(await refreshBudgets(project)).toEqual({ checked: 7, failed: 1, deferred: 0 });
      expect((await readBrief(project)).budgets.filter(budget => budget.status === 'error').map(budget => budget.ad_account_id)).toEqual([denied]);
    });
  });

  it('continues a check that ran out of time instead of starting over', async () => {
    await withMoreAccounts(async () => {
      vi.useFakeTimers({ toFake: ['Date'] }); at('2026-12-21T12:00:00Z');
      await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 1000, currency: 'EUR', provider: 'google' }] });
      const read = new Set<string>();
      let clock = '2026-12-21T12:05:00Z';
      report.mockImplementation(async query => {
        const id = query.accountIds![0]!; read.add(id); at(clock);
        return { rows: [{ provider: 'google', accountId: id, currency: 'EUR', entity: { level: 'account', id, name: id }, metrics: { spend: 10 } }] };
      });
      expect(await refreshBudgets(project)).toEqual({ checked: 0, failed: 0, deferred: 1 });
      expect(read.size).toBeGreaterThan(0); expect(read.size).toBeLessThan(8);
      expect((await readBrief(project)).budgets[0]).toMatchObject({ status: 'pending', spent: null });
      const first = [...read]; read.clear();
      at('2026-12-21T13:00:00Z'); clock = '2026-12-21T13:00:00Z';
      expect(await refreshBudgets(project)).toEqual({ checked: 1, failed: 0, deferred: 0 });
      expect([...read].sort()).toEqual([google, second, ...more].filter(id => !first.includes(id)).sort());
      expect((await readBrief(project)).budgets[0]).toMatchObject({ spent: 80, checked_at: '2026-12-21T12:00:00.000Z' });
      expect(await db()`select 1 from private.budget_readings where organization_id = ${project}`).toHaveLength(0);
      // Without any progress it waits, so one slow platform cannot keep a run busy.
      await scheduleBudgetCheck(project);
      const result = { checked: 0, failed: 0, deferred: 0 };
      await (await claimBudgetCheck(Date.now() - 1, result, project))!();
      expect(await claimBudgetCheck(Date.now() - 1, result, project)).toBeUndefined();
      expect(result).toEqual({ checked: 0, failed: 0, deferred: 1 });
    });
  });

  it('follows spend and warns once a month', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); at('2026-12-21T12:00:00Z');
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 1000, currency: 'EUR', provider: 'google' }], budget_recipients: [emails[0]!, emails[1]!] });
    const budget = async () => (await readBrief(project)).budgets[0]!;
    expect(await budget()).toMatchObject({ status: 'pending', spent: null, days_left: 11, month_elapsed_pct: 66 });
    spends({ [google]: { month: 400, week: 210 }, [second]: { month: 200, week: 35 } });
    expect(await refreshBudgets(project)).toEqual({ checked: 1, failed: 0, deferred: 0 });
    // 600 spent + 35 per day for 10.5 days.
    expect(await budget()).toMatchObject({ status: 'on_track', spent: 600, daily_average: 35, projected: 967.5, daily_target: 400 / 10.5, status_detail: null });
    expect(await db()`select 1 from private.monitoring_emails where organization_id = ${project}`).toHaveLength(0);
    spends({ [google]: { month: 500, week: 420 }, [second]: { month: 200, week: 35 } });
    await scheduleBudgetCheck(project); await refreshBudgets(project);
    expect(await budget()).toMatchObject({ status: 'over_pace', spent: 700 });
    await scheduleBudgetCheck(project); await refreshBudgets(project);
    vi.useRealTimers();
    // Drain only the queued warnings. A new budget check would use today's date instead of the fixture month.
    await sendDueEmails(Date.now() + 20_000);
    expect(sent.map(mail => mail.to[0]).sort()).toEqual([emails[0], emails[1]].sort());
    expect(sent[0]!.subject).toBe('Heading over budget: Google Ads, December 2026');
    expect(sent[0]!.text).toContain('€700.00 of €1,000.00 spent');
    expect(sent[0]!.text).toContain('To land on the budget, spend about €28.57 per day until 31 Dec 2026.');
    expect(sent[0]!.text).toContain(`/dashboard/brief?projectId=${project}`);
    expect(sent[0]!.html).toContain('Client &lt;Schuh &amp; Co&gt;');
  });

  it('never shows an incomplete total, keeps the last good one and reports a long failure once', async () => {
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 1000, currency: 'EUR', provider: 'google' }, { amount: 500, currency: 'EUR' }], budget_recipients: [emails[0]!] });
    spends({ [google]: { month: 10, week: 7 }, [second]: { month: 5, week: 7 }, act_222: { month: 900, week: 900 } });
    await refreshBudgets(project);
    expect(report.mock.calls.filter(([query]) => query.provider === 'meta')).toHaveLength(0);
    expect((await readBrief(project)).budgets.map(item => item.spent)).toEqual([15, 15]);
    expect(report).toHaveBeenCalledTimes(4);
    spends({ [google]: { month: 20, week: 7 }, [second]: new AdportError('PROVIDER_ERROR', 'upstream 503') });
    await scheduleBudgetCheck(project);
    expect(await refreshBudgets(project)).toEqual({ checked: 0, failed: 2, deferred: 0 });
    expect((await readBrief(project)).budgets[0]).toMatchObject({ status: 'error', spent: 15, status_detail: expect.stringMatching(/^1 of 2 accounts could not be read\. Second shop: /) });
    await db()`update private.project_budgets set failing_since = now() - interval '25 hours', next_check_at = now() where organization_id = ${project}`;
    await refreshBudgets(project); await scheduleBudgetCheck(project); await refreshBudgets(project);
    await runMonitoring(20_000);
    expect(sent.filter(mail => mail.subject === 'Monthly budgets cannot be checked')).toHaveLength(1);
    spends({ [google]: { month: 20, week: 7 }, [second]: { month: 5, week: 7 } });
    await scheduleBudgetCheck(project); await refreshBudgets(project);
    expect((await readBrief(project)).budgets[0]).toMatchObject({ spent: 25, status: expect.stringMatching(/track|under/) });
  });

  it('counts one currency only and says what is left out', async () => {
    await db()`update public.organization_ad_accounts set currency = null where organization_id = ${project} and account_id = ${second}`;
    try {
      await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 1000, currency: 'EUR', provider: 'google' }, { amount: 100, currency: 'GBP' }] });
      spends({ [google]: { month: 10, week: 7 }, [second]: { month: 99, week: 70, currency: 'CHF' } });
      await refreshBudgets(project);
      expect((await readBrief(project)).budgets).toMatchObject([{ spent: 10, status_detail: '1 account in another currency is not included.' }, { status: 'no_accounts', status_detail: 'No enabled ad account reports in GBP.' }]);
    } finally { await db()`update public.organization_ad_accounts set currency = 'EUR' where organization_id = ${project} and account_id = ${second}`; }
  });

  it('keeps a budget and its reading when other rules change, and drops results for an edited one', async () => {
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 1000, currency: 'EUR', provider: 'google' }] });
    spends({ [google]: { month: 10, week: 7 }, [second]: { month: 5, week: 7 } });
    await refreshBudgets(project);
    const id = async () => (await db()<Array<{ id: string }>>`select id from private.project_budgets where organization_id = ${project} and provider = 'google'`)[0]!.id, before = await id();
    await saveRules(as('owner'), { revision: 1, blocked_words: ['free'] });
    await saveRules(as('owner'), { revision: 2, budgets: [{ amount: 50, currency: 'USD', provider: 'meta' }, { amount: 14, currency: 'EUR', provider: 'google' }] });
    expect(await id()).toBe(before);
    expect((await readBrief(project)).budgets).toMatchObject([{ provider: 'meta', status: 'pending' }, { amount: 14, spent: 15, status: 'exceeded' }]);
    // The amount changes while a check is reading.
    report.mockImplementation(async query => {
      await db()`update private.project_budgets set claim_token = null, claimed_until = null where organization_id = ${project}`;
      return { rows: [{ provider: query.provider, accountId: query.accountIds![0]!, currency: 'EUR', entity: { level: 'account', id: '1', name: '1' }, metrics: { spend: 999 } }] };
    });
    await refreshBudgets(project);
    expect((await readBrief(project)).budgets[1]!.spent).toBe(15);
  });

  it('works from the dashboard with the same limits', async () => {
    expect(await (await save({ action: 'save_brief', brief: { revision: 0, about: 'Shoes' } })).json()).toEqual({ message: 'Updated the project brief.' });
    expect((await save({ action: 'save_brief', brief: { revision: 0, about: 'Stale' } })).status).toBe(409);
    expect((await save({ action: 'save_brief', brief: { revision: 1, about: 'x', extra: true } })).status).toBe(400);
    // It decides when a freeze ends, so an editor must not be able to change it here.
    expect((await save({ action: 'save_brief', brief: { revision: 1, time_zone: 'Asia/Tokyo' } })).status).toBe(400);
    expect((await save({ action: 'add_note', note: { text: 'A note' } })).status).toBe(200);
    const [note] = (await readBrief(project)).notes;
    expect((await save({ action: 'delete_note', note_id: note!.id })).status).toBe(200);
    session.mockImplementation(async () => as('member'));
    expect((await save({ action: 'save_rules', rules: { revision: 0, blocked_words: ['free'] } })).status).toBe(403);
    session.mockImplementation(async () => as('viewer'));
    expect((await save({ action: 'add_note', note: { text: 'x' } })).status).toBe(403);
    session.mockImplementation(async () => as('owner'));
    expect((await save({ action: 'save_rules', rules: { revision: 0, budgets: [{ amount: 100, currency: 'EUR', provider: 'google' }], budget_recipients: [emails[0]] } })).status).toBe(200);
    spends({ [google]: { month: 10, week: 7 }, [second]: { month: 5, week: 7 } });
    expect(await (await save({ action: 'check_budgets' })).json()).toEqual({ message: 'Budgets checked.' });
    expect(await db()`select tool, provider from public.audit_events where organization_id = ${project} and event = 'settings_updated' order by id`)
      .toEqual(['brief_save', 'brief_note_add', 'brief_note_delete', 'brief_rules_save'].map(tool => ({ tool, provider: 'brief' })));
  });

  it('lets people leave budget emails from the link or the dashboard', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); at('2026-12-21T12:00:00Z');
    await saveRules(as('owner'), { revision: 0, budgets: [{ amount: 10, currency: 'EUR', provider: 'google' }], budget_recipients: [emails[0]!, emails[1]!, emails[2]!] });
    spends({ [google]: { month: 10, week: 7 }, [second]: { month: 5, week: 7 } });
    await refreshBudgets(project);
    vi.useRealTimers();
    // Left after the email was queued, so it must not be sent any more.
    await leaveBudgetEmails(project, users[1]!);
    await sendDueEmails(Date.now() + 20_000);
    expect(sent.map(mail => [mail.to[0], mail.subject]).sort()).toEqual([emails[0], emails[2]].map(email => [email, 'Over budget: Google Ads, December 2026']).sort());
    const link = sent.find(mail => mail.to[0] === emails[2])!.text.match(/Stop budget emails: (\S+)/)![1]!;
    expect(await (await unsubscribePage(new Request(link))).text()).toContain('Stop emails for monthly budgets?');
    expect((await readBrief(project)).rules.budget_recipients).toEqual([emails[0], emails[2]]);
    expect(await (await unsubscribe(new Request(link, { method: 'POST' }))).text()).toContain('Emails stopped');
    expect((await readBrief(project)).rules.budget_recipients).toEqual([emails[0]]);
    await save({ action: 'leave_budget_emails' });
    expect((await readBrief(project)).rules.budget_recipients).toEqual([]);
  });

  const keyRuntime = async (name: string, write = true, providers: ('google' | 'meta')[] | null = null) => {
    const scopes = write ? ['tools:read', 'tools:write'] : ['tools:read'];
    const key = await createApiKey({ organizationId: project, userId: users[0]!, scopes, name });
    const principal = { organizationId: project, apiKeyId: key.id, scopes };
    const catalog = { profile: 'standard' as const, providers };
    await saveToolSelection(principal, catalog);
    const runtime = await createTenantRuntime(principal, { surface: 'mcp', catalog });
    return { call: (name: string, input: object = {}) => runtime.registry.call(name, input, runtime.ctx), principal };
  };
  const pause = { provider: 'google', account_id: google, campaign_id: '1', status: 'paused' };
  const grant = (revision = 0) => ({ mode: 'pause' as const, provider: 'google' as const, accountId: google, campaignId: '1', revision, attemptLimit: 1,
    expiresAt: new Date(Date.now() + 3600000).toISOString() });

  it('returns older scoped guidance and records only genuine reads, with a matching preview', async () => {
    const { call, principal } = await keyRuntime('Research bot', false, ['google']);
    const decision = { kind: 'decision' as const, provider: 'google', ad_account_id: google, date: '2025-01-01', text: 'Review holiday results', review_on: '2027-01-02' };
    const note = await addNote(as('owner'), decision);
    await addNote(as('owner'), { text: 'Meta only', kind: 'restriction', provider: 'meta' });
    await db()`insert into private.brief_notes (organization_id, noted_on, body)
      select ${project}, '2026-01-02', 'Legacy ' || n from generate_series(1,55) n`;
    const key = 'key:' + principal.apiKeyId;
    const preview = await previewReader(as('owner'), key);
    await expect(previewReader(as('owner', other), key)).rejects.toThrow('unavailable');
    await expect(previewReader(as('member'), key)).rejects.toThrow('unavailable');
    await expect(call('brief_get', { search: ' ' })).rejects.toThrow();
    const receipts = () => readerSummary(as('owner'), preview).then(list => list.find(item => item.key === key)?.last);
    expect(await receipts()).toBeNull();
    const actual = await call('brief_get') as BriefView;
    expect(actual).toEqual(preview);
    expect(actual.notes_total).toBe(56);
    expect(actual.notes).toHaveLength(50);
    expect(actual.in_scope).toEqual([expect.objectContaining({ ...decision, id: note.id })]);
    expect(actual.authority?.access).toBe('read');
    expect(await receipts()).toMatchObject({ changed: false, items: [{ id: note.id }] });
    await expect(call('brief_note_add', { text: 'blocked' })).rejects.toThrow();
    await saveBrief(as('owner'), { revision: 0, objective: { outcome: 'paying_customers', source: 'Stripe' } });
    expect((await readerSummary(as('owner'), await readBrief(project))).find(item => item.key === key)?.last?.changed).toBe(true);
    const restricted = await keyRuntime('Other', true, ['meta']);
    await expect(restricted.call('brief_note_update', { note_id: note.id, state: 'resolved', version: 1 })).rejects.toThrow('outside');
    await expect(restricted.call('brief_note_delete', { note_id: note.id })).rejects.toThrow('outside');
    await db()`update public.api_keys set revoked_at = now() where id = ${principal.apiKeyId}`;
    await expect(previewReader(as('owner'), key)).rejects.toThrow('unavailable');
  });

  it('keeps decisions idempotent, reviews experiments once and restores through section permissions', async () => {
    const input = { text: 'Try screenshot ads', kind: 'experiment' as const, review_on: '2027-01-17' };
    const [a, b] = await Promise.all([addNote(as('owner'), input), addNote(as('member'), input)]);
    expect(a.id).toEqual(b.id);
    const update = { action: 'update_note', note_id: a.id, state: 'resolved', version: 1 };
    expect((await save(update)).status).toBe(200);
    expect((await save(update)).status).toBe(409);
    const load = async () => workspace(as('owner'), await readBrief(project), []);
    const item = (await load()).suggestions[0]!;
    expect(item.note.kind).toBe('learning');
    const accept = { action: 'add_note', source: item.source, note: { ...item.note, text: 'First purchases increased' } };
    expect((await save(accept)).status).toBe(200);
    expect((await save(accept)).status).toBe(409);
    expect((await load()).suggestions).toEqual([]);
    expect((await readBrief(project)).notes_total).toBe(2);
    await saveBrief(as('owner'), { revision: 0, about: 'Original' });
    await saveBrief(as('owner'), { revision: 1, priorities: ['Validate first purchases'], about: 'Changed' });
    await saveRules(as('owner'), { revision: 0, blocked_words: ['sale'] });
    await saveRules(as('owner'), { revision: 1, blocked_words: ['cheap'] });
    const history = (await load()).history;
    const previous = history.find(row => row.section === 'brief')!.snapshot;
    const rules = history.find(row => row.section === 'rules')!.snapshot;
    session.mockImplementation(async () => as('member'));
    expect((await save({ action: 'save_rules', rules: { ...rules, revision: 2 } })).status).toBe(403);
    expect((await save({ action: 'save_brief', brief: { ...previous, revision: 2 } })).status).toBe(200);
    expect((await save({ action: 'save_brief', brief: { ...previous, revision: 2 } })).status).toBe(409);
    expect(await readBrief(project)).toMatchObject({ about: 'Original', revision: 3, rules: { blocked_words: ['cheap'] } });
  });

  it('serializes the same rolling limit across assistants, retries, replacement grants and manual approvals', async () => {
    const bot = await keyRuntime('Bot A'), peer = await keyRuntime('Bot B');
    const body = { action: 'authority', authority: grant() };
    session.mockImplementation(async () => as('member'));
    expect((await save(body)).status).toBe(403);
    session.mockImplementation(async () => as('owner'));
    expect((await save(body)).status).toBe(200);
    expect((await save(body)).status).toBe(409);
    const preview = async (instance: typeof bot) => instance.call('campaign_set_status', pause) as Promise<Preview & { next_step: string }>;
    const [one, two] = await Promise.all([preview(bot), preview(peer)]);
    expect(one.next_step).toContain('Owner-delegated');
    const apply = (client: typeof bot, id: string) => client.call('campaign_set_status', { ...pause, pending_operation_id: id });
    vi.mocked(GoogleAdsProvider.prototype.applyWrite).mockClear();
    const results = await Promise.allSettled([apply(bot, one.pending_operation_id), apply(peer, two.pending_operation_id), apply(peer, one.pending_operation_id)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(GoogleAdsProvider.prototype.applyWrite).toHaveBeenCalledTimes(1);
    expect(await db()`select * from private.brief_attempts where organization_id = ${project}`).toHaveLength(1);
    expect(await db()`select * from public.audit_events where organization_id = ${project} and details ? 'authority_revision'`).toHaveLength(1);
    expect((await save({ action: 'authority', authority: grant(1) })).status).toBe(200);
    const exhausted = await preview(peer);
    expect(exhausted.dashboard_approval_url).toBeTruthy();
    await expect(apply(peer, exhausted.pending_operation_id)).rejects.toThrow('dashboard');
    expect((await approveInDashboard(exhausted.pending_operation_id)).status).toBe(200);
    expect(GoogleAdsProvider.prototype.applyWrite).toHaveBeenCalledTimes(2);
    await db()`update private.brief_attempts set claimed_at = now() - interval '25 hours' where organization_id = ${project}`;
    expect((await preview(bot)).next_step).toContain('Owner-delegated');
  });

  it('rejects scope expansion, bulk, stronger policy, expiry, revocation and self-authorization', async () => {
    const bot = await keyRuntime('Delegate', true, ['google']);
    const preview = async () => bot.call('campaign_set_status', pause) as Promise<Preview>;
    const apply = (item: Preview) => bot.call('campaign_set_status', { ...pause, pending_operation_id: item.pending_operation_id });
    vi.mocked(GoogleAdsProvider.prototype.applyWrite).mockClear();
    expect((await save({ action: 'save_brief', brief: { revision: 0, authority: grant() } })).status).toBe(400);
    await expect(setAuthority(bot.principal, grant())).rejects.toThrow('owner');
    await expect(setAuthority(as('owner', other), grant())).rejects.toThrow('not enabled');
    expect((await save({ action: 'authority', authority: { ...grant(), attemptLimit: 0 } })).status).toBe(400);
    expect((await save({ action: 'authority', authority: { ...grant(), provider: 'posthog' } })).status).toBe(400);
    await expect(setAuthority(as('owner'), { ...grant(), expiresAt: new Date(Date.now() + 31 * 86400000).toISOString() })).rejects.toThrow('30 days');
    const old = await preview();
    await setAuthority(as('owner'), grant());
    await expect(apply(old)).rejects.toThrow('authority changed');
    for (const [tool, input] of [
      ['campaign_set_status', { ...pause, status: 'active' }], ['campaign_set_status', { ...pause, campaign_id: '2' }],
      ['campaign_set_status', { ...pause, account_id: second }], ['campaign_set_budget', { provider: 'google', account_id: google, campaign_id: '1', daily_budget: 9 }],
      ['campaigns_bulk_update', { changes: ['1', '2'].map(id => ({ provider: 'google', account_id: google, level: 'campaign', id, status: 'paused' })) }],
    ] as const) {
      const review = await bot.call(tool, input) as Preview;
      expect(review.dashboard_approval_url).toBeTruthy();
      await expect(bot.call(tool, { ...input, pending_operation_id: review.pending_operation_id })).rejects.toThrow('dashboard');
    }
    const pending = await preview();
    await saveToolSelection(bot.principal, { profile: 'reporting', providers: ['meta'] });
    await expect(apply(pending)).rejects.toThrow('dashboard');
    await saveToolSelection(bot.principal, { profile: 'standard', providers: ['google'] });
    await db()`update private.brief_authority set expires_at = now() - interval '1 second' where organization_id = ${project}`;
    await expect(apply(pending)).rejects.toThrow('dashboard');
    await setAuthority(as('owner'), grant(1));
    const next = await preview();
    await setAuthority(as('owner'), { mode: 'preview', revision: 2 });
    await expect(apply(next)).rejects.toThrow('authority changed');
    await setAuthority(as('owner'), { mode: 'read', revision: 3 });
    await expect(preview()).rejects.toThrow('read and recommend');
    await setAuthority(as('owner'), grant(4));
    const final = await preview();
    await db()`update public.organization_settings set policy = '{"require_dashboard_approval":true}' where organization_id = ${project}`;
    try { await expect(apply(final)).rejects.toThrow('dashboard'); }
    finally { await db()`update public.organization_settings set policy = '{}' where organization_id = ${project}`; }
    await db()`update public.api_keys set revoked_at = now() where id = ${bot.principal.apiKeyId}`;
    await expect(apply(final)).rejects.toThrow('revoked');
    expect(GoogleAdsProvider.prototype.applyWrite).not.toHaveBeenCalled();
  });

  it('offers a scoped applied decision once and warns on related previews without promoting a restriction to a rule', async () => {
    const bot = await keyRuntime('Campaign planner', true, ['google']);
    const note = { text: 'Wait for pilot review', provider: 'google', ad_account_id: google, kind: 'restriction' as const, entity: '1' };
    await addNote(as('owner'), note);
    await expect(bot.call('brief_note_add', { ...note, text: 'Wait  for pilot review' })).rejects.toThrow('already saved');
    const review = await bot.call('campaign_set_status', pause) as Preview;
    expect(review.preview.notes?.join(' ')).toContain('Advisory restriction');
    const unrelated = await bot.call('campaign_set_status', { ...pause, campaign_id: '2' }) as Preview;
    expect(unrelated.preview.notes?.join(' ') ?? '').not.toContain('pilot');
    const suggestions = async () => (await workspace(as('owner'), await readBrief(project), await availableAccounts(project))).suggestions;
    expect(await suggestions()).toEqual([]);
    await bot.call('campaign_set_status', { ...pause, pending_operation_id: review.pending_operation_id });
    const [item] = await suggestions();
    expect(item?.note).toMatchObject({ kind: 'decision', provider: 'google', entity: '1', ad_account_id: google, review_on: expect.any(String), evidence: expect.stringContaining('History #') });
    const dismiss = { action: 'dismiss', source: item!.source };
    expect((await save(dismiss)).status).toBe(200);
    expect((await save(dismiss)).status).toBe(409);
    expect(await suggestions()).toEqual([]);
    expect((await readBrief(project)).notes_total).toBe(1);
  });

  it('shares authority between OAuth and project keys, rechecks disabled accounts and counts an uncertain apply only once', async () => {
    const redirectUri = 'http://127.0.0.1:45892/brief', verifier = 'v'.repeat(64);
    const client = await registerMcpOAuthClient({ clientName: 'Atlas OAuth', redirectUris: [redirectUri],
      grantTypes: ['authorization_code', 'refresh_token'], responseTypes: ['code'], tokenEndpointAuthMethod: 'none' });
    try {
      const code = await createMcpAuthorizationCode(as('member'), { clientId: client.clientId, clientName: 'Atlas OAuth', redirectUri,
        scopes: ['tools:read', 'tools:write'], codeChallenge: pkceChallenge(verifier), resource: mcpResourceUrl(), state: 'test' });
      const token = await exchangeMcpAuthorizationCode({ clientId: client.clientId, code, codeVerifier: verifier, redirectUri, resource: mcpResourceUrl() });
      const actor = (await authenticateMcpOAuthAccessToken(token.accessToken))!;
      const catalog = { profile: 'standard' as const, providers: ['google' as const] };
      await saveToolSelection(actor, catalog);
      const runtime = await createTenantRuntime(actor, { surface: 'mcp', catalog });
      const call = (tool: string, input: object) => runtime.registry.call(tool, input, runtime.ctx);
      await setAuthority(as('owner'), grant());
      const read = await call('brief_get', {}) as BriefView;
      const reader = (await readerSummary(as('member'), read, 1)).find(item => item.name.includes('Atlas OAuth'))!;
      expect(reader.last?.changed).toBe(false);
      expect(await previewReader(as('member'), reader.key)).toEqual(read);
      expect(read.authority).toMatchObject({ access: 'pause', campaign_id: '1', remaining_24h: 1 });
      const pending = await call('campaign_set_status', pause) as Preview;
      const apply = () => call('campaign_set_status', { ...pause, pending_operation_id: pending.pending_operation_id });
      const native = vi.mocked(GoogleAdsProvider.prototype.applyWrite);
      native.mockClear();
      await db()`update public.organization_ad_accounts set enabled = false where organization_id = ${project} and account_id = ${google}`;
      expect((await call('brief_get', {}) as BriefView).authority?.access).toBe('preview');
      await expect(apply()).rejects.toThrow(/not enabled/);
      expect(native).not.toHaveBeenCalled();
      await db()`update public.organization_ad_accounts set enabled = true where organization_id = ${project} and account_id = ${google}`;
      native.mockRejectedValueOnce(new Error('Provider timeout'));
      await expect(apply()).rejects.toThrow();
      await expect(apply()).rejects.toThrow();
      expect(native).toHaveBeenCalledTimes(1);
      const key = await keyRuntime('API peer');
      expect(await key.call('campaign_set_status', pause)).toMatchObject({ dashboard_approval_url: expect.any(String) });
      expect((await key.call('brief_get') as BriefView).authority?.remaining_24h).toBe(0);
    } finally {
      await db()`delete from private.mcp_oauth_clients where client_id = ${client.clientId}`;
    }
  });

  it('forces indirect changes outside the grant through dashboard approval', async () => {
    const bot = await keyRuntime('Reviewer');
    await setAuthority(as('owner'), grant());
    const store = new PostgresFindingsStore(project);
    const id = randomUUID(), now = new Date().toISOString();
    await store.save({ id, ruleId: 'fixture', severity: 'warn', provider: 'google', accountId: google,
      entity: { level: 'campaign', id: '2', name: 'Competitor' }, title: 'Review spend', detail: 'Other campaign',
      recommendation: 'Pause it', metrics: {}, dateRange: { start: '2026-12-20', end: '2026-12-26' }, status: 'open', createdAt: now, updatedAt: now,
      proposedAction: { tool: 'campaign_set_status', input: { ...pause, campaign_id: '2' } } });
    vi.mocked(GoogleAdsProvider.prototype.applyWrite).mockClear();
    // Hosted assistant catalogs exclude the wrapper. The internal runtime
    // still has it, and nested dispatch must hit the same approval gate.
    await expect(bot.call('recommendation_apply', { finding_id: id })).rejects.toThrow('Unknown tool');
    const internal = await createTenantRuntime(bot.principal);
    const indirect = (input: object) => internal.registry.call('recommendation_apply', input, internal.ctx);
    const { result } = await indirect({ finding_id: id }) as { result: Preview };
    expect(result.dashboard_approval_url).toBeTruthy();
    await expect(indirect({ finding_id: id, pending_operation_id: result.pending_operation_id })).rejects.toThrow('dashboard');
    expect(GoogleAdsProvider.prototype.applyWrite).not.toHaveBeenCalled();
    expect((await store.get(id))?.status).toBe('open');
  });
});
