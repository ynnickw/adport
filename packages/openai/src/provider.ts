import { writePlanFor } from '@adport/core';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AdportError, LocalMediaResolver, renamePreview, resolveDateRange, scheduleChanges, type Account, type AdProvider, type CopyTarget, type EntityLevel, type MediaResolver, type MetricName,
  type NormalizedQuery, type ResourceSecretStore, type Report, type ReportRow, type StandardActions,
  type WriteGuard, type WriteOperation, type WritePreview, type WriteResult,
} from '@adport/core';
import type { OpenAIAdsClient } from './client.js';
import { openaiCopies } from './copies.js';
import { changeHistory, type OpenAIHistoryQuery } from './history.js';
import { OpenAIEventService } from './events.js';
import {
  accountSchema, adGroupSchema, adSchema, archiveEntitySchema, campaignSchema, createAdGroupSchema, createAdSchema, createCampaignSchema, insightRowSchema,
  openaiId, renameAdGroupSchema, renameCampaignSchema, setAdGroupStatusSchema, setAdStatusSchema, setBudgetSchema, setCampaignScheduleSchema, setCampaignStatusSchema,
  uploadImageSchema, uploadSchema,
  type OpenAIAccount, type OpenAICampaign, type OpenAIInsightRow,
} from './schemas.js';

const LEVEL = { account: 'ad_account', campaign: 'campaign', ad_group: 'ad_group', ad: 'ad' } as const;
// Canonical request names; responses use flat keys (campaign.id → campaign_id, campaign.spend → spend).
const LEVEL_METRICS = ['impressions', 'clicks', 'spend'] as const;
const ACCOUNT_METRICS = ['conversions', 'order_created_attributed_sales'] as const;
type Entity = { id: string; name: string; status: string };
/** Strategies OpenAI refuses, by what the campaign optimizes for. */
const UNSUITABLE_BIDDING: Record<string, readonly string[]> = {
  impressions: ['target_cpc', 'target_cpa', 'maximize_clicks', 'maximize_conversions'],
  clicks: ['target_cpa', 'maximize_conversions'],
  conversions: ['target_cpc', 'maximize_clicks'],
};
const STATUS_TOOLS = {
  openai_set_campaign_status: { path: 'campaigns', label: 'campaign', schema: setCampaignStatusSchema, key: 'campaign_id', entity: campaignSchema as z.ZodType<Entity> },
  openai_set_ad_group_status: { path: 'ad_groups', label: 'ad group', schema: setAdGroupStatusSchema, key: 'ad_group_id', entity: adGroupSchema as z.ZodType<Entity> },
  openai_set_ad_status: { path: 'ads', label: 'ad', schema: setAdStatusSchema, key: 'ad_id', entity: adSchema as z.ZodType<Entity> },
} as const;

type Plan = Omit<WritePreview, 'serverValidated'> & { execute: () => Promise<WriteResult>; /** Lets OpenAI check the change without saving it. */ validate?: () => Promise<void> };

export class OpenAIAdsProvider implements AdProvider {
  readonly id = 'openai';
  private readonly events: OpenAIEventService;
  readonly copies: (accountId: string) => CopyTarget;
  private account?: Promise<OpenAIAccount>;
  constructor(private readonly client: OpenAIAdsClient, private readonly media: MediaResolver = new LocalMediaResolver(), secrets?: ResourceSecretStore) { this.events = new OpenAIEventService(client, media, secrets); this.copies = openaiCopies(client, id => this.assertAccount(id)); }
  /** API access for read tools (conversion insights is a read-only POST); callers check the account first. */
  get api(): OpenAIAdsClient { return this.client; }

  capabilities() { return { serverDryRun: false }; }
  standardActions(): StandardActions {
    return { pauseCampaign: (accountId, campaignId) => ({
      tool: 'openai_set_campaign_status', input: { account_id: accountId, campaign_id: campaignId, status: 'paused' },
    }) };
  }

  /** Advertiser API keys are bound to exactly one ad account. */
  private keyAccount(): Promise<OpenAIAccount> {
    this.account ??= this.client.get('ad_account', accountSchema).catch(error => { this.account = undefined; throw error; });
    return this.account;
  }

  private async assertAccount(accountId: string): Promise<OpenAIAccount> {
    const account = await this.keyAccount();
    if (openaiId.parse(accountId) !== account.id) throw new AdportError('INVALID_INPUT', 'openai: account_id does not match the ad account of the connected API key');
    return account;
  }

  async listAccounts(): Promise<Account[]> {
    const account = await this.keyAccount();
    return [{ provider: this.id, id: account.id, name: account.name, currency: account.currency_code, timezone: account.timezone, ...(account.status ? { status: account.status } : {}) }];
  }

  async changeHistory(query: OpenAIHistoryQuery) { return changeHistory(this.client, await this.assertAccount(query.account_id), query); }

  async accountMetadata(accountId: string) {
    const account = await this.assertAccount(accountId);
    return { currency: account.currency_code, timezone: account.timezone };
  }

  async listCampaigns(accountId: string) {
    await this.assertAccount(accountId);
    return this.client.list('campaigns', campaignSchema, { limit: '500' });
  }
  async listAdGroups(accountId: string, campaignId?: string) {
    await this.assertAccount(accountId);
    return this.client.list('ad_groups', adGroupSchema, { limit: '500', ...(campaignId ? { campaign_id: campaignId } : {}) });
  }
  async listAds(accountId: string, adGroupId?: string) {
    await this.assertAccount(accountId);
    return this.client.list('ads', adSchema, { limit: '500', ...(adGroupId ? { ad_group_id: adGroupId } : {}) });
  }

  async report(query: NormalizedQuery): Promise<Report> {
    const range = resolveDateRange(query.dateRange);
    const limit = query.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new AdportError('INVALID_INPUT', 'openai: report limit must be a positive integer');
    const account = await this.keyAccount();
    const accountIds = [...new Set(query.accountIds ?? [account.id])];
    const rows: ReportRow[] = [];
    let truncated = false;
    for (const id of accountIds) {
      await this.assertAccount(id);
      const level = LEVEL[query.level];
      const entityFields = query.level === 'account' ? ['ad_account.id', 'ad_account.name'] : [`${level}.id`, `${level}.name`, `${level}.status`];
      const { items, truncated: more } = await this.client.list('ad_account/insights', insightRowSchema, {
        aggregation_level: level, time_granularity: 'none', limit: '2000',
        // date_range is inclusive and defaults to the ad account's time zone.
        time_ranges: [JSON.stringify({ type: 'date_range', since: range.start, until: range.end })],
        fields: [...entityFields, ...LEVEL_METRICS.map(metric => `${level}.${metric}`), ...ACCOUNT_METRICS],
      }, limit + 1);
      truncated ||= more;
      for (const row of items) rows.push(this.row(row, query.level, account, query.metrics));
    }
    return { rows: rows.slice(0, limit), ...(truncated || rows.length > limit ? { truncated: true } : {}) };
  }

  private row(row: OpenAIInsightRow, level: EntityLevel, account: OpenAIAccount, metrics: MetricName[]): ReportRow {
    const prefix = LEVEL[level];
    const entityId = level === 'account' ? (row.ad_account_id ?? account.id) : row[`${prefix}_id` as keyof OpenAIInsightRow];
    if (typeof entityId !== 'string' || !entityId) throw new AdportError('PROVIDER_ERROR', `openai: insights row is missing ${prefix}_id`);
    const name = level === 'account' ? (row.ad_account_name ?? account.name) : row[`${prefix}_name` as keyof OpenAIInsightRow];
    const status = level === 'account' ? account.status : row[`${prefix}_status` as keyof OpenAIInsightRow];
    return {
      provider: this.id, accountId: account.id, currency: account.currency_code,
      entity: { level, id: entityId, name: typeof name === 'string' && name ? name : entityId, ...(typeof status === 'string' ? { status } : {}) },
      metrics: normalize(row, metrics),
    };
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const { execute: _execute, validate, ...preview } = await writePlanFor(guard, () => this.plan(op, guard));
    await validate?.();
    return { ...preview, serverValidated: Boolean(validate) };
  }
  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    return (await writePlanFor(guard, () => this.plan(op, guard))).execute();
  }

  private async plan(op: WriteOperation, guard: WriteGuard): Promise<Plan> {
    if (op.provider !== this.id) throw new AdportError('INVALID_INPUT', 'openai: provider mismatch');
    const account = await this.assertAccount(op.accountId);
    if (['openai_send_conversion_events', 'openai_create_conversions_key'].includes(op.tool) && op.kind === 'create') return this.events.plan(op, account);
    if (op.tool === 'openai_create_campaign' && op.kind === 'create') return this.planCreate(op, guard);
    if (op.tool === 'openai_create_ad_group' && op.kind === 'create') return this.planAdGroup(op, guard);
    if (op.tool === 'openai_create_ad' && op.kind === 'create') return this.planAd(op, guard);
    if (op.tool === 'openai_upload_image' && op.kind === 'create') return this.planUpload(op);
    if (op.tool === 'openai_rename_campaign' && op.kind === 'update') { const input = renameCampaignSchema.parse(op.payload); return this.planRename('openai_set_campaign_status', input.campaign_id, input.name); }
    if (op.tool === 'openai_rename_ad_group' && op.kind === 'update') { const input = renameAdGroupSchema.parse(op.payload); return this.planRename('openai_set_ad_group_status', input.ad_group_id, input.name); }
    if (op.tool === 'openai_set_budget' && op.kind === 'update') return this.planBudget(op);
    if (op.tool === 'openai_set_campaign_schedule' && op.kind === 'update') return this.planSchedule(op);
    if (op.kind === 'update' && Object.hasOwn(STATUS_TOOLS, op.tool)) return this.planStatus(op);
    if (op.tool === 'openai_archive_entity' && op.kind === 'remove') return this.planArchive(op);
    throw new AdportError('INVALID_INPUT', `openai: unsupported write ${op.tool}`);
  }

  private planCreate(op: WriteOperation, guard: WriteGuard): Plan {
    const input = createCampaignSchema.parse(op.payload);
    const start = input.start_time ? Math.floor(Date.parse(input.start_time) / 1000) : undefined;
    const end = input.end_time ? Math.floor(Date.parse(input.end_time) / 1000) : undefined;
    if (start !== undefined && end !== undefined && end <= start) throw new AdportError('INVALID_INPUT', 'openai: end_time must be after start_time');
    const status = guard.forcePausedCreation ? 'paused' : input.status;
    const budget = {
      ...(input.lifetime_spend_limit_micros !== undefined ? { lifetime_spend_limit_micros: input.lifetime_spend_limit_micros } : {}),
      ...(input.daily_spend_limit_micros !== undefined ? { daily_spend_limit_micros: input.daily_spend_limit_micros } : {}),
    };
    const body = {
      name: input.name, status, budget,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.bidding_type ? { bidding_type: input.bidding_type } : {}),
      ...(input.objective ? { objective: input.objective } : {}),
      ...(input.billing_event_type ? { billing_event_type: input.billing_event_type } : {}),
      ...(input.conversion_event_setting_ids ? { conversion_event_setting_ids: input.conversion_event_setting_ids } : {}),
      ...(start !== undefined ? { start_time: start } : {}),
      ...(end !== undefined ? { end_time: end } : {}),
      ...(input.target_location_ids || input.target_countries ? { targeting: { locations: {
        ...(input.target_location_ids ? { include: input.target_location_ids.map(id => ({ id })) } : {}),
        ...(input.target_countries ? { countries: input.target_countries } : {}),
      } } } : {}),
    };
    return {
      summary: `Create OpenAI Ads campaign "${input.name}"`,
      changes: [`+ ${JSON.stringify(body)}`],
      coercions: status !== input.status ? ['status coerced to paused by policy (paused_creation)'] : [],
      budgetDeltas: Object.entries(budget).map(([field, value]) => ({ target: `new campaign ${field}`, toMicros: value })),
      execute: async () => {
        const created = await this.client.post('campaigns', campaignSchema, body, randomUUID());
        const mismatch = !matchesCampaignReceipt(created, body);
        if (mismatch) throw new AdportError('PROVIDER_ERROR', 'openai: campaign creation receipt mismatch; reconcile before retrying', { resource_ids: [created.id] });
        return { applied: true, resourceIds: [created.id] };
      },
    };
  }

  private async planAdGroup(op: WriteOperation, guard: WriteGuard): Promise<Plan> {
    const input = createAdGroupSchema.parse(op.payload), { currency_code: currency } = await this.assertAccount(op.accountId);
    const campaign = await this.usable('openai_set_campaign_status', input.campaign_id, campaignSchema), strategy = input.bidding_strategy, bid = input.bid_micros;
    if (UNSUITABLE_BIDDING[campaign.bidding_type ?? '']?.includes(strategy)) throw new AdportError('INVALID_INPUT', `openai: ${strategy} does not fit campaign ${campaign.id}, which optimizes for ${campaign.bidding_type}`);
    if (bid === undefined && campaign.budget?.daily_spend_limit_micros == null) throw new AdportError('INVALID_INPUT', `openai: ${strategy} needs a campaign with a daily spend limit`);
    // OpenAI refuses an ad group that is billed differently from its campaign.
    const billing = campaign.billing_event_type ?? (campaign.bidding_type === 'impressions' ? 'impression' : 'click');
    const status = guard.forcePausedCreation ? 'paused' : input.status;
    const body = {
      campaign_id: campaign.id, name: input.name, status,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.context_hints ? { context_hints: input.context_hints } : {}),
      bidding_config: { billing_event_type: billing, strategy, ...(bid === undefined ? {} : strategy === 'fixed_bid' ? { max_bid_micros: bid } : { target_micros: bid }) },
    };
    return {
      summary: `Create OpenAI Ads ad group "${input.name}" in campaign "${campaign.name}"`,
      changes: [`+ ${JSON.stringify(body)}`],
      notes: [
        ...(bid === undefined ? ['OpenAI sets every bid itself. Only the campaign budget limits the spend.'] : []),
        ...(bid !== undefined && billing === 'impression' ? [`This bid equals ${Number((bid / 1000).toFixed(4))} ${currency} per 1,000 impressions.`] : []),
        ...(strategy === 'fixed_bid' ? ['OpenAI may save a maximum bid as a target cost instead. The result says so if it does.'] : []),
      ],
      coercions: status !== input.status ? ['status coerced to paused by policy (paused_creation)'] : [],
      budgetDeltas: bid === undefined ? [] : [{ target: 'new ad group bid', currency, toMicros: bid }],
      execute: async () => {
        const created = await this.client.post('ad_groups', adGroupSchema, body, randomUUID()), saved = created.bidding_config;
        const amount = saved?.target_micros ?? saved?.max_bid_micros, savedStrategy = saved?.target_strategy ?? saved?.strategy;
        if (created.name !== input.name || created.status !== status || (bid !== undefined && amount !== bid)) {
          throw new AdportError('PROVIDER_ERROR', 'openai: ad group creation receipt mismatch; reconcile before retrying', { resource_ids: [created.id] });
        }
        return { applied: true, resourceIds: [created.id],
          ...(savedStrategy && savedStrategy !== strategy ? { warnings: [`OpenAI saved the bidding strategy as ${savedStrategy} instead of ${strategy}. Check it before you activate the ad group.`] } : {}) };
      },
    };
  }

  private async planUpload(op: WriteOperation): Promise<Plan> {
    // OpenAI accepts JPEG, PNG and WebP and documents no size limit; 20 MiB keeps a hosted upload within its time limit.
    const file = await this.media.read(uploadImageSchema.parse(op.payload), { maxBytes: 20 * 1024 * 1024, contentTypes: ['image/jpeg', 'image/png', 'image/webp'] });
    return {
      summary: `Upload image "${file.name}" to OpenAI Ads`,
      changes: [`+ ${file.name} (${file.contentType}, ${file.bytes.byteLength} bytes, SHA-256 ${file.sha256})`],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        const form = new FormData();
        form.append('file', new Blob([file.bytes], { type: file.contentType }), file.name);
        return { applied: true, resourceIds: [(await this.client.postForm('upload', uploadSchema, form)).file_id] };
      },
    };
  }

  private async planAd(op: WriteOperation, guard: WriteGuard): Promise<Plan> {
    const { ad_group_id, name, status: requested, ...copy } = createAdSchema.parse(op.payload);
    const group = await this.usable('openai_set_ad_group_status', ad_group_id, adGroupSchema), status = guard.forcePausedCreation ? 'paused' : requested;
    const body = { ad_group_id, name, status, creative: { type: 'chat_card', ...copy } };
    return {
      summary: `Create OpenAI Ads ad "${name}" in ad group "${group.name}"`,
      changes: [`+ ${JSON.stringify(body)}`],
      notes: ['OpenAI reviews the ad as soon as it is created, even when it is paused.'],
      coercions: status !== requested ? ['status coerced to paused by policy (paused_creation)'] : [], budgetDeltas: [],
      execute: async () => {
        const created = await this.client.post('ads', adSchema, body, randomUUID()), { target_url, ...text } = copy;
        if (created.name !== name || created.status !== status || !matchesRequested(created.creative, text) || !sameUrl(created.creative?.target_url, target_url)) {
          throw new AdportError('PROVIDER_ERROR', 'openai: ad creation receipt mismatch; reconcile before retrying', { resource_ids: [created.id] });
        }
        return { applied: true, resourceIds: [created.id], ...(created.review_status ? { details: { review_status: created.review_status } } : {}) };
      },
    };
  }

  /** Read an item that gets a new name or new items inside it. Archived items accept neither. */
  private async usable<T extends Entity>(tool: 'openai_set_campaign_status' | 'openai_set_ad_group_status', id: string, schema: z.ZodType<T>): Promise<T> {
    const { path, label } = STATUS_TOOLS[tool], current = await this.client.get(`${path}/${id}`, schema);
    if (current.id !== id) throw new AdportError('PROVIDER_ERROR', `openai: ${label} response does not match the requested ${label}`);
    if (current.status === 'archived') throw new AdportError('INVALID_INPUT', `openai: ${label} ${id} is archived and can no longer be used`);
    return current;
  }

  private async planRename(tool: 'openai_set_campaign_status' | 'openai_set_ad_group_status', id: string, name: string): Promise<Plan> {
    const spec = STATUS_TOOLS[tool], current = await this.usable(tool, id, spec.entity);
    return {
      ...renamePreview({ provider: 'openai', platform: 'OpenAI Ads', label: spec.label, id, before: current.name, name }),
      execute: async () => {
        const updated = await this.client.post(`${spec.path}/${id}`, spec.entity, { name });
        if (updated.id !== id || updated.name !== name || updated.status !== current.status) throw new AdportError('PROVIDER_ERROR', `openai: ${spec.label} name receipt mismatch; reconcile before retrying`, { resource_ids: [id] });
        return { applied: true, resourceIds: [id] };
      },
    };
  }

  private async planBudget(op: WriteOperation): Promise<Plan> {
    const input = setBudgetSchema.parse(op.payload);
    const current = await this.client.get(`campaigns/${input.campaign_id}`, campaignSchema);
    if (current.id !== input.campaign_id) throw new AdportError('PROVIDER_ERROR', 'openai: campaign response does not match the requested campaign');
    const previous = current.budget[input.field];
    const otherField = input.field === 'daily_spend_limit_micros' ? 'lifetime_spend_limit_micros' : 'daily_spend_limit_micros';
    if (current.budget[otherField] !== undefined) throw new AdportError('INVALID_INPUT', 'openai: daily and lifetime campaign budgets are mutually exclusive; update the existing budget type instead of adding or replacing the other limit');
    const budget = { ...pickBudget(current.budget), [input.field]: input.budget_micros };
    return {
      summary: `Change ${input.field === 'daily_spend_limit_micros' ? 'daily' : 'lifetime'} spend limit of OpenAI Ads campaign "${current.name}"`,
      changes: [`~ ${current.id} ${input.field}: ${previous ?? 'unset'} → ${input.budget_micros}`],
      fieldChanges: [{ field: input.field, before: previous === undefined ? 'unset' : String(previous), after: String(input.budget_micros) }],
      coercions: [],
      budgetDeltas: [{ target: `campaign ${current.id} ${input.field}`, ...(previous !== undefined ? { fromMicros: previous } : {}), toMicros: input.budget_micros }],
      execute: async () => {
        const updated = await this.client.post(`campaigns/${current.id}`, campaignSchema, { budget });
        if (updated.id !== current.id || updated.budget[otherField] !== undefined || !matchesRequested(updated.budget, budget)) throw new AdportError('PROVIDER_ERROR', 'openai: campaign budget receipt mismatch; reconcile before retrying', { resource_ids: [current.id] });
        return { applied: true, resourceIds: [current.id] };
      },
    };
  }

  private async planSchedule(op: WriteOperation): Promise<Plan> {
    const input = setCampaignScheduleSchema.parse(op.payload);
    const current = await this.client.get(`campaigns/${input.campaign_id}`, campaignSchema);
    if (current.id !== input.campaign_id) throw new AdportError('PROVIDER_ERROR', 'openai: campaign response does not match the requested campaign');
    const iso = (seconds: number | null | undefined) => seconds ? new Date(seconds * 1000).toISOString() : undefined;
    const body = {
      ...(input.start_time ? { start_time: Math.floor(Date.parse(input.start_time) / 1000) } : {}),
      ...(input.end_time === undefined ? {} : { end_time: input.end_time === null ? null : Math.floor(Date.parse(input.end_time) / 1000) }),
    };
    return {
      summary: `Change dates of OpenAI Ads campaign "${current.name}"`,
      changes: scheduleChanges({
        provider: 'openai', entity: `campaign ${current.id}`, active: current.status === 'active',
        current: { start: iso(current.start_time), end: iso(current.end_time) }, change: { start: input.start_time, end: input.end_time },
      }),
      coercions: [], budgetDeltas: [],
      execute: async () => {
        const updated = await this.client.post(`campaigns/${current.id}`, campaignSchema, body);
        if (updated.id !== current.id || Object.entries(body).some(([key, value]) => (updated[key] ?? null) !== value)) throw new AdportError('PROVIDER_ERROR', 'openai: campaign schedule receipt mismatch; reconcile before retrying', { resource_ids: [current.id] });
        return { applied: true, resourceIds: [current.id] };
      },
    };
  }

  private async planArchive(op: WriteOperation): Promise<Plan> {
    const input = archiveEntitySchema.parse(op.payload), id = input.resource_id;
    const spec = STATUS_TOOLS[`openai_set_${input.entity}_status`];
    const current = await this.client.get(`${spec.path}/${id}`, spec.entity);
    if (current.id !== id) throw new AdportError('PROVIDER_ERROR', `openai: ${spec.label} response does not match the requested ${spec.label}`);
    if (current.status === 'archived') throw new AdportError('INVALID_INPUT', `openai: ${spec.label} ${id} is already archived`);
    return {
      summary: `Permanently archive OpenAI Ads ${spec.label} "${current.name}"`,
      changes: [`- ${spec.label} ${id} "${current.name}" (${current.status} → archived)`],
      notes: ['Archiving cannot be undone. Pause it instead if it may run again.'],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        const updated = await this.client.post(`${spec.path}/${id}/archive`, spec.entity);
        if (updated.id !== id || updated.status !== 'archived') throw new AdportError('PROVIDER_ERROR', `openai: archiving ${spec.label} ${id} was not confirmed; check it before retrying`, { resource_ids: [id] });
        return { applied: true, resourceIds: [id] };
      },
    };
  }

  private async planStatus(op: WriteOperation): Promise<Plan> {
    const spec = STATUS_TOOLS[op.tool as keyof typeof STATUS_TOOLS];
    const input = spec.schema.parse(op.payload) as Record<string, string>;
    const id = input[spec.key]!, status = input.status!;
    const current = await this.client.get(`${spec.path}/${id}`, spec.entity);
    if (current.id !== id) throw new AdportError('PROVIDER_ERROR', `openai: ${spec.label} response does not match the requested ${spec.label}`);
    return {
      summary: `${status === 'active' ? 'Activate' : 'Pause'} OpenAI Ads ${spec.label} "${current.name}"`,
      changes: [`~ ${id} status: ${current.status} → ${status}`],
      fieldChanges: [{ field: 'status', before: current.status, after: status }],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        const updated = await this.client.post(`${spec.path}/${id}/${status === 'active' ? 'activate' : 'pause'}`, spec.entity);
        if (updated.id !== id || updated.status !== status) throw new AdportError('PROVIDER_ERROR', `openai: ${spec.label} status receipt mismatch; reconcile before retrying`, { resource_ids: [id] });
        return { applied: true, resourceIds: [id] };
      },
    };
  }
}

function matchesCampaignReceipt(actual: OpenAICampaign, expected: Record<string, unknown>): boolean {
  const expectedBudget = expected.budget as Record<string, number>;
  const actualBudget = pickBudget(actual.budget);
  if (Object.keys(actualBudget).length !== Object.keys(expectedBudget).length || !matchesRequested(actualBudget, expectedBudget)) return false;
  const requestedTargeting = expected.targeting as { locations: { countries?: string[]; include?: { id: string }[] } } | undefined;
  if (!requestedTargeting?.locations.countries) return matchesRequested(actual, expected);
  const { targeting: _targeting, ...otherFields } = expected;
  if (!matchesRequested(actual, otherFields)) return false;
  const targeting = actual.targeting as { locations?: { countries?: unknown; include?: unknown } } | undefined;
  if (!targeting || Object.keys(targeting).some(key => key !== 'locations')) return false;
  const locations = targeting.locations;
  if (!locations) return false;
  const requested = requestedTargeting.locations;
  if (locations.countries !== undefined) return matchesRequested(locations.countries, requested.countries)
    && matchesRequested(locations.include ?? [], requested.include ?? []);
  // The live API expands country codes into country location records in its receipt.
  const parsed = z.array(z.object({ id: z.string(), type: z.string().optional(), country_code: z.string().nullable().optional() })).safeParse(locations.include);
  if (!parsed.success) return false;
  const included = parsed.data, ids = requested.include?.map(location => location.id) ?? [], countries = requested.countries!;
  return new Set(included.map(location => location.id)).size === included.length
    && ids.every(id => included.some(location => location.id === id))
    && countries.every(code => included.filter(location => location.type === 'country' && location.country_code === code).length === 1)
    && included.every(location => ids.includes(location.id) || location.type === 'country' && countries.includes(location.country_code ?? ''));
}

function matchesRequested(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length
    && expected.every(value => actual.some(candidate => matchesRequested(candidate, value)));
  if (expected && typeof expected === 'object') return Boolean(actual && typeof actual === 'object'
    && Object.entries(expected).every(([key, value]) => matchesRequested((actual as Record<string, unknown>)[key], value)));
  return actual === expected;
}

function sameUrl(actual: unknown, expected: string): boolean {
  return typeof actual === 'string' && URL.canParse(actual) && new URL(actual).href === new URL(expected).href;
}

function pickBudget(budget: { lifetime_spend_limit_micros?: number; daily_spend_limit_micros?: number }) {
  return {
    ...(budget.lifetime_spend_limit_micros !== undefined ? { lifetime_spend_limit_micros: budget.lifetime_spend_limit_micros } : {}),
    ...(budget.daily_spend_limit_micros !== undefined ? { daily_spend_limit_micros: budget.daily_spend_limit_micros } : {}),
  };
}

/** Insights spend and sales are major currency units; null means unavailable, never zero. */
function normalize(row: OpenAIInsightRow, metrics: MetricName[]): Partial<Record<MetricName, number>> {
  const mapped: Partial<Record<MetricName, number>> = {};
  const fields = { spend: 'spend', impressions: 'impressions', clicks: 'clicks', conversions: 'conversions', conversion_value: 'order_created_attributed_sales' } as const;
  for (const [metric, field] of Object.entries(fields)) {
    const value = row[field];
    if (typeof value === 'number') mapped[metric as MetricName] = value;
  }
  for (const [metric, numerator, denominator, factor] of [
    ['ctr', 'clicks', 'impressions', 100], ['cpc', 'spend', 'clicks', 1], ['cpm', 'spend', 'impressions', 1000],
    ['cpa', 'spend', 'conversions', 1], ['roas', 'conversion_value', 'spend', 1],
  ] as const) {
    // A zero denominator leaves the ratio absent rather than reporting a misleading 0.
    if (mapped[numerator] !== undefined && mapped[denominator]) mapped[metric] = mapped[numerator]! / mapped[denominator]! * factor;
  }
  return Object.fromEntries(metrics.filter(metric => mapped[metric] !== undefined).map(metric => [metric, mapped[metric]]));
}
