import { AdportError, asRecord as object, defineTool, guardedWriteTool, invalid, showTime, type AnyToolDefinition, type ReviewField, type WriteGuard, type WriteOperation } from '@adport/core';
import { z } from 'zod';
import { readable } from './audience-review.js';
import { MetaGraphClient, normalizeAccountId, parseWithIds, text, type Row } from './client.js';
import { CENTS_TO_MICROS, type WritePlan } from './plan.js';
import type { MetaAdsProvider } from './provider.js';
import { accountTimeZone, time } from './schedule.js';

type Level = 'campaign' | 'ad_set' | 'ad';
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value : Array.isArray(object(value).data) ? object(value).data as unknown[] : []).map(object);

const LEVELS = {
  campaign: { label: 'campaign', payload: 'campaign_ids', cell: 'campaigns', max: 5 },
  ad_set: { label: 'ad set', payload: 'ad_set_ids', cell: 'adsets', max: 5 },
  ad: { label: 'ad', payload: 'ad_ids', cell: 'ads', max: 7 },
} as const;
const HOUR_MS = 3_600_000, SCAN = 200;
const id = z.string().regex(/^\d+$/), name = z.string().trim().min(1).max(200), account = z.string().regex(/^(act_)?\d+$/);

const createInput = z.object({
  name,
  campaign_ids: z.array(id).min(2).max(LEVELS.campaign.max).optional().describe('Compare campaigns'),
  ad_set_ids: z.array(id).min(2).max(LEVELS.ad_set.max).optional().describe('Compare ad sets, such as two audiences'),
  ad_ids: z.array(id).min(2).max(LEVELS.ad.max).optional().describe('Compare ads, such as images. Needs a test budget'),
  end_time: time.describe('With offset, such as 2027-03-15T08:00:00+01:00'),
  start_time: time.optional().describe('Right away when omitted'),
  split: z.array(z.number().int().min(10).max(90)).optional().describe('Share of people for each version in percent, in the same order. Equal when omitted'),
  daily_test_budget_cents: z.number().int().positive().optional().describe('Only for ads with a daily budget: the part of it that the test uses, in the smallest unit of the currency'),
  lifetime_budget_percentage: z.number().int().min(1).max(100).optional().describe('Only for ads with a lifetime budget: the share of it that the test uses'),
});
type CreateTest = z.infer<typeof createInput>;
const updateInput = z.object({ test_id: id, name: name.optional(), end_time: time.optional() });

const version = z.object({ name: z.string(), share_percent: z.number().optional(), compares: z.array(z.object({ id: z.string(), name: z.string().optional(), status: z.string().optional() })) });
const test = z.object({
  id: z.string(), name: z.string(), state: z.enum(['scheduled', 'running', 'ended', 'canceled']), type: z.string().optional(), start: z.string().optional(), end: z.string().optional(), versions: z.array(version),
  result: z.object({ winner_ids: z.array(z.string()), confidence: z.number().optional().describe('As Meta reports it'), confidence_by_id: z.record(z.string(), z.number()).optional() }).optional(),
});
type Test = z.infer<typeof test>;
const listOutput = z.object({ tests: z.array(test), time_zone: z.string(), truncated: z.boolean() });
const studyFields = 'id,name,type,start_time,end_time,canceled_time,cells{id,name,treatment_percentage,ad_ids,campaigns{id,name,status},adsets{id,name,status}},objectives{id,is_primary,results}';

/**
 * Meta calls a test an ad study. Checked on 2026-12-23 against Meta's split testing guide, its ad study reference and its
 * Business SDK v27.0.2, and with reads in a live account. Studies have no dry run: Meta answers "validate_only is only
 * supported for GeoLift ad studies". A test of two paused ad sets was created, changed and canceled live on 2026-12-23.
 */
export class MetaAbTestService {
  constructor(private readonly client: MetaGraphClient, private readonly owned: (level: Level, id: string, account: string) => Promise<Row>) {}

  supports(tool: string): boolean { return /^meta_(?:create|update|cancel)_ab_test$/.test(tool); }

  plan(op: WriteOperation, guard: WriteGuard): Promise<WritePlan> {
    const act = normalizeAccountId(op.accountId);
    return op.tool === 'meta_create_ab_test' ? this.planCreate(act, op.payload as unknown as CreateTest, guard) : op.tool === 'meta_cancel_ab_test' ? this.planCancel(act, text(op.payload.test_id)) : this.planUpdate(act, op.payload as z.infer<typeof updateInput>);
  }

  async list({ account_id, limit }: { account_id: string; limit: number }): Promise<z.infer<typeof listOutput>> {
    const act = normalizeAccountId(account_id), [timeZone, studies] = await Promise.all([accountTimeZone(this.client, act), this.studies(act, limit + 1)]);
    const names = await this.adNames(act, studies.flatMap(study => rows(study.cells).flatMap(cell => ids(cell.ad_ids))));
    return { tests: studies.slice(0, limit).map(study => shown(study, timeZone, names)), time_zone: timeZone, truncated: studies.length > limit };
  }

  /** `ad_studies` of an ad account leaves out tests of its campaigns and ad sets. This list has them, as seen live on 2026-12-23. */
  private studies(act: string, limit: number): Promise<Row[]> { return this.client.getPaged<Row>(`act_${act}/impacting_ad_studies`, { fields: studyFields, limit: '50' }, limit).then(found => found.slice(0, limit)); }

  private async adNames(act: string, adIds: string[]): Promise<Map<string, Row>> {
    const wanted = [...new Set(adIds)].slice(0, 100);
    const ads = wanted.length ? await this.client.getPaged<Row>(`act_${act}/ads`, { fields: 'id,name,status', limit: '100', filtering: JSON.stringify([{ field: 'id', operator: 'IN', value: wanted }]) }, wanted.length) : [];
    return new Map(ads.map(ad => [text(ad.id), ad]));
  }

  /** Only tests the ad account lists count as its own. */
  private async find(act: string, testId: string): Promise<{ study: Row; timeZone: string; current: Test }> {
    const [timeZone, studies] = await Promise.all([accountTimeZone(this.client, act), this.studies(act, SCAN)]);
    const study = studies.find(row => text(row.id) === testId) ?? invalid('The selected ad account has no such test. meta_list_ab_tests shows its tests.');
    const current = shown(study, timeZone, new Map());
    if (current.state === 'ended' || current.state === 'canceled') invalid(`Test "${current.name}" has already ${current.state === 'ended' ? 'ended' : 'been canceled'}.`);
    return { study, timeZone, current };
  }

  private async planCreate(act: string, payload: CreateTest, guard: WriteGuard): Promise<WritePlan> {
    const chosen = (Object.keys(LEVELS) as Level[]).filter(level => payload[LEVELS[level].payload]);
    if (chosen.length !== 1) invalid('Choose what to compare: campaign_ids, ad_set_ids or ad_ids.');
    const level = chosen[0]!, { label, cell } = LEVELS[level], compared = payload[LEVELS[level].payload]!;
    if (new Set(compared).size !== compared.length) invalid(`A ${label} is listed twice.`);
    const split = payload.split ?? compared.map((_, index) => Math.floor(100 / compared.length) + (index < 100 % compared.length ? 1 : 0));
    if (split.length !== compared.length || split.reduce((sum, share) => sum + share, 0) !== 100) invalid(`split needs one share for each ${label}, and together they must be 100.`);
    const { daily_test_budget_cents: daily, lifetime_budget_percentage: percentage } = payload;
    if (level === 'ad' ? (daily === undefined) === (percentage === undefined) : daily !== undefined || percentage !== undefined) invalid(level === 'ad' ? 'A test of ads needs either daily_test_budget_cents or lifetime_budget_percentage.' : 'Only a test of ads has its own test budget. Campaigns and ad sets use the budgets they already have.');
    const end = Date.parse(payload.end_time), start = payload.start_time ? Date.parse(payload.start_time) : undefined;
    if (end <= Date.now()) invalid('end_time is in the past.');
    // A start that passes while the approval waits becomes "right away".
    if (start !== undefined && start <= Date.now() && !guard.applying) invalid('start_time is in the past. Leave it out to start right away.');
    if (end - Math.max(start ?? 0, Date.now()) < 24 * HOUR_MS) invalid('A test needs at least a full day, and a week or two for a clear result.');

    const [timeZone, ...items] = await Promise.all([accountTimeZone(this.client, act), ...compared.map(item => this.owned(level, item, act))]) as [string, ...Row[]];
    if (level === 'ad') await this.checkTestBudget(act, items, daily);
    const names = items.map((item, index) => text(item.name) || compared[index]!), off = items.filter(item => text(item.effective_status) !== 'ACTIVE').map(item => text(item.name) || text(item.id));
    const when = (value: number) => `${showTime(new Date(value).toISOString(), timeZone)} (${timeZone})`;
    const cells = compared.map((item, index) => ({ name: names[index]!, treatment_percentage: split[index], [cell]: [item] }));
    const budget: ReviewField[] = daily ? [{ label: 'Test budget per day', after: daily * CENTS_TO_MICROS, format: 'money' }] : percentage ? [{ label: 'Test budget', after: `${percentage}% of the lifetime budget` }] : [];
    return {
      summary: `Create Meta A/B test "${payload.name}"`, coercions: [], budgetDeltas: [], serverValidated: false,
      changes: [`+ A/B test "${payload.name}" from ${start ? new Date(start).toISOString() : 'approval'} to ${new Date(end).toISOString()}: ${JSON.stringify({ cells, ...(daily ? { daily_budget: daily } : {}), ...(percentage ? { lifetime_budget_percentage: percentage } : {}) })}`],
      review: { provider: 'meta', accountId: act, kind: 'create', title: 'Start A/B test', subject: payload.name, fields: [
        ...names.map((title, index) => ({ label: `Version ${'ABCDEFG'[index]}`, after: `${title}, ${split[index]}% of people` })),
        { label: 'Compares', after: `${compared.length} ${label}s` }, ...budget, { label: 'Start', after: start ? when(start) : 'Right away' }, { label: 'End', after: when(end) },
      ], notices: [
        ...(off.length ? [`Not running at the moment: ${off.join(', ')}. The test measures only what runs.`] : []),
        ...(daily || percentage ? ['The test budget is part of the budget you already have. It is not added on top.'] : []),
      ] },
      notes: ['Meta cannot check a test in advance. It decides when you approve.'],
      execute: async () => {
        const from = Math.ceil(Math.max(start ?? 0, Date.now() + 60_000) / 1000), to = Math.floor(end / 1000);
        const study = await this.client.post<Row>('me/ad_studies', { name: payload.name, start_time: from, end_time: to, cells, ...(level === 'ad'
          ? { type: 'SPLIT_TEST_V2', cooldown_start_time: from, observation_end_time: to, creative_test_config: daily ? { daily_budget: daily } : { lifetime_budget_percentage: percentage } } : { type: 'SPLIT_TEST' }) });
        if (!/^\d+$/.test(text(study.id))) throw new AdportError('PROVIDER_ERROR', 'Meta did not return the ID of the new test. Look at meta_list_ab_tests before trying again.');
        return [text(study.id)];
      },
    };
  }

  /** The test uses a part of the budget the ads already have, so it can never be more than that. */
  private async checkTestBudget(act: string, ads: Row[], daily: number | undefined): Promise<void> {
    if (new Set(ads.map(ad => text(ad.adset_id))).size > 1) invalid('Choose ads from the same ad set. To compare ads in different ad sets, compare the ad sets.');
    const adSet = await this.owned('ad_set', text(ads[0]!.adset_id), act), owner = Number(adSet.daily_budget) || Number(adSet.lifetime_budget) ? adSet : await this.owned('campaign', text(adSet.campaign_id), act), perDay = Number(owner.daily_budget) || 0;
    if (daily === undefined && perDay) invalid('These ads have a daily budget. Pass daily_test_budget_cents instead of lifetime_budget_percentage.');
    if (daily !== undefined && !perDay) invalid('These ads have a lifetime budget. Pass lifetime_budget_percentage instead of daily_test_budget_cents.');
    if (daily !== undefined && daily > perDay) invalid(`The test budget is part of the daily budget of the ads, which is ${perDay} in the smallest unit of the currency.`);
  }

  private async planUpdate(act: string, { test_id, name: title, end_time }: z.infer<typeof updateInput>): Promise<WritePlan> {
    if (title === undefined && end_time === undefined) invalid('Pass a new name or a new end_time.');
    const { study, timeZone, current } = await this.find(act, test_id), oldEnd = Date.parse(isoTime(study.end_time)), end = end_time ? Date.parse(end_time) : undefined;
    if (end !== undefined && end <= Date.now()) invalid('end_time is in the past. meta_cancel_ab_test stops a test right away.');
    if (end !== undefined && current.state === 'scheduled' && end - Date.parse(isoTime(study.start_time)) < 24 * HOUR_MS) invalid(`This test starts on ${current.start}. end_time must be at least a full day later.`);
    const fields: ReviewField[] = [
      ...(title !== undefined && title !== current.name ? [{ label: 'Name', before: current.name, after: title }] : []),
      ...(end !== undefined && end !== oldEnd ? [{ label: 'End', before: current.end, after: `${showTime(new Date(end).toISOString(), timeZone)} (${timeZone})` }] : []),
    ];
    if (!fields.length) invalid('The test already has this name and end.');
    return {
      summary: `Change Meta A/B test "${current.name}"`, coercions: [], budgetDeltas: [], serverValidated: false, changes: fields.map(field => `~ ${field.label.toLowerCase()} ${text(field.before)} -> ${text(field.after)}`),
      review: { provider: 'meta', accountId: act, kind: 'update', title: 'Change A/B test', subject: current.name, fields, notices: [] },
      execute: async () => { this.confirmed(await this.client.post<Row>(test_id, { ...(title !== undefined ? { name: title } : {}), ...(end !== undefined ? { end_time: Math.floor(end / 1000), ...(study.type === 'SPLIT_TEST_V2' ? { observation_end_time: Math.floor(end / 1000) } : {}) } : {}) })); return [test_id]; },
    };
  }

  private async planCancel(act: string, testId: string): Promise<WritePlan> {
    const { current } = await this.find(act, testId);
    return {
      summary: `Cancel Meta A/B test "${current.name}"`, coercions: [], budgetDeltas: [], serverValidated: false, changes: [`- A/B test ${testId} "${current.name}" (${current.state})`],
      review: { provider: 'meta', accountId: act, kind: 'remove', title: 'Cancel A/B test', subject: current.name, fields: [...current.versions.map((item, index) => ({ label: `Version ${'ABCDEFG'[index] ?? index + 1}`, after: item.name })), { label: 'State', after: readable(current.state) }],
        notices: ['The campaigns, ad sets and ads stay as they are, and running ones keep spending. Pause them if you want them to stop.'] },
      execute: async () => { this.confirmed(await this.client.delete<Row>(testId)); return [testId]; },
    };
  }

  private confirmed(result: unknown): void {
    if (result !== true && object(result).success !== true) throw new AdportError('PROVIDER_ERROR', 'Meta did not confirm the change. Look at meta_list_ab_tests before trying again.');
  }
}

const ids = (value: unknown): string[] => (Array.isArray(value) ? value : []).map(text).filter(Boolean);
/** Meta writes offsets without a colon, which not every JavaScript engine reads. */
const isoTime = (value: unknown): string => text(value).replace(/([+-]\d\d)(\d\d)$/, '$1:$2');

function shown(study: Row, timeZone: string, ads: Map<string, Row>): Test {
  const start = Date.parse(isoTime(study.start_time)), end = Date.parse(isoTime(study.end_time)), now = Date.now(), result = outcome(study);
  const when = (value: number) => Number.isNaN(value) ? {} : showTime(new Date(value).toISOString(), timeZone);
  return {
    id: text(study.id), name: text(study.name) || text(study.id), state: study.canceled_time ? 'canceled' : end <= now ? 'ended' : start > now ? 'scheduled' : 'running', ...(study.type ? { type: text(study.type) } : {}),
    ...(typeof when(start) === 'string' ? { start: when(start) as string } : {}), ...(typeof when(end) === 'string' ? { end: when(end) as string } : {}),
    versions: rows(study.cells).map(cell => ({
      name: text(cell.name), ...(typeof cell.treatment_percentage === 'number' ? { share_percent: cell.treatment_percentage } : {}),
      compares: [...rows(cell.campaigns), ...rows(cell.adsets), ...ids(cell.ad_ids).map(adId => ads.get(adId) ?? { id: adId })].map(item => ({ id: text(item.id), ...(item.name ? { name: text(item.name) } : {}), ...(item.status ? { status: text(item.status) } : {}) })),
    })),
    ...(result ? { result } : {}),
  };
}

/** Meta lists results as JSON strings per objective. Only fields its split testing guide documents are read. */
function outcome(study: Row): Test['result'] {
  const objectives = rows(study.objectives), main = objectives.find(item => item.is_primary === true) ?? objectives[0];
  const results = (Array.isArray(main?.results) ? main.results as unknown[] : [main?.results]).map(value => typeof value === 'string' ? parseWithIds(value) : object(value));
  const found = results.find(value => ids(value.high_performer_ids).length || text(value.winner_ad_object_id) || Object.keys(object(value.confidence_by_ad_object_id)).length);
  if (!found) return undefined;
  const winner = text(found.winner_ad_object_id), confidence = Object.entries(object(found.confidence_by_ad_object_id)).filter((entry): entry is [string, number] => typeof entry[1] === 'number');
  return { winner_ids: winner ? [winner] : ids(found.high_performer_ids), ...(typeof found.winner_confidence === 'number' ? { confidence: found.winner_confidence } : {}), ...(confidence.length ? { confidence_by_id: Object.fromEntries(confidence) } : {}) };
}

export function metaAbTestTools(provider: MetaAdsProvider): AnyToolDefinition[] {
  const catalog = { category: 'experiments', exposure: 'standard' } as const, write = { namespace: 'meta', provider: 'meta', catalog } as const;
  return [
    defineTool({ name: 'meta_list_ab_tests', namespace: 'meta', catalog, annotations: { readOnly: true }, input: z.object({ account_id: account, limit: z.number().int().min(1).max(100).default(25) }), output: listOutput,
      description: 'List the A/B tests of a Meta ad account with their versions, dates, state and, once Meta has one, the result. Use meta_insights for the numbers of each version.', handler: input => provider.abTests.list(input) }),
    guardedWriteTool({ ...write, name: 'meta_create_ab_test', kind: 'create', destructive: false, payload: createInput,
      description: 'Start a Meta A/B test that shows each person only one version. Compares 2 to 5 campaigns or ad sets, or 2 to 7 ads of one ad set. The versions should differ in one thing only.' }),
    guardedWriteTool({ ...write, name: 'meta_update_ab_test', kind: 'update', destructive: false, payload: updateInput, description: 'Rename a Meta A/B test or move its end.' }),
    guardedWriteTool({ ...write, name: 'meta_cancel_ab_test', kind: 'remove', destructive: true, payload: z.object({ test_id: id }), description: 'Cancel a Meta A/B test. What it compared keeps running.' }),
  ];
}
