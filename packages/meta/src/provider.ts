import {
  AdportError,
  resolveDateRange,
  scheduleChanges,
  type Account,
  type AdProvider,
  type MetricName,
  type NormalizedQuery,
  type ProviderCapabilities,
  type Report,
  type ReportRow,
  type StandardActions,
  type WriteGuard,
  type WriteOperation,
  type WritePreview,
  type WriteResult,
  type MediaResolver,
} from '@adport/core';
import { ACCOUNT_STATUS, isEditLimit, MetaGraphClient, normalizeAccountId, withinEditLimit } from './client.js';
import { campaignOutput } from './outputs.js';
import { adSetAppPromotedObject, appPromotedObject, advertisableApplication, type AppPromotedObject } from './app-schemas.js';
import { MetaCreativeService } from './creatives.js';
import { MetaAudienceService } from './audiences.js';
import { MetaConversionService } from './conversions.js';

/** Meta budgets are minor currency units (cents); the policy engine speaks micros. */
export const CENTS_TO_MICROS = 10_000;
const CAMPAIGN_FIELDS = 'id,account_id,name,status,effective_status,objective,daily_budget,lifetime_budget,is_skadnetwork_attribution,promoted_object';

const INSIGHTS_LEVEL = {
  account: 'account',
  campaign: 'campaign',
  ad_group: 'adset',
  ad: 'ad',
} as const;

interface ActionStat {
  action_type: string;
  value: string;
}

interface InsightsRow {
  account_id?: string;
  campaign_id?: string;
  campaign_name?: string;
  adset_id?: string;
  adset_name?: string;
  ad_id?: string;
  ad_name?: string;
  spend?: string;
  impressions?: string;
  clicks?: string;
  actions?: ActionStat[];
  action_values?: ActionStat[];
}

interface MetaPageRow {
  id?: string;
  name?: string;
  category?: string;
  tasks?: string[];
}

interface MetaPagePostRow {
  id?: string;
  message?: string;
  created_time?: string;
  permalink_url?: string;
  shares?: { count?: number };
  likes?: { summary?: { total_count?: number } };
  comments?: { summary?: { total_count?: number } };
}

interface WritePlan extends Omit<WritePreview, 'serverValidated'> {
  execute: (validateOnly: boolean) => Promise<string[]>;
  serverValidated?: boolean;
  /** One request that changes one existing object. Meta limits how often that may happen. */
  edit?: boolean;
  resultDetails?: () => Record<string, unknown>;
  resultWarnings?: () => string[];
}

export class MetaAdsProvider implements AdProvider {
  readonly id = 'meta';

  readonly creatives: MetaCreativeService;
  readonly audiences: MetaAudienceService;
  readonly conversions: MetaConversionService;

  constructor(private readonly client: MetaGraphClient, private readonly selectedPageIds?: ReadonlySet<string>, media?: MediaResolver) {
    this.creatives = new MetaCreativeService(client, () => this.listPages(), media);
    this.audiences = new MetaAudienceService(client);
    this.conversions = new MetaConversionService(client);
  }

  capabilities(): ProviderCapabilities {
    return { serverDryRun: true };
  }

  standardActions(): StandardActions {
    return {
      pauseCampaign: (accountId, campaignId) => ({
        tool: 'meta_set_campaign_status',
        input: { account_id: accountId, campaign_id: campaignId, status: 'PAUSED' },
      }),
    };
  }

  async listAccounts(): Promise<Account[]> {
    const rows = await this.client.getPaged<{
      account_id?: string;
      name?: string;
      currency?: string;
      account_status?: number;
    }>('me/adaccounts', { fields: 'account_id,name,currency,account_status', limit: '100' }, 500);
    return rows.map((row) => ({
      provider: this.id,
      id: row.account_id ?? '',
      name: row.name ?? `(account ${row.account_id})`,
      currency: row.currency,
      status: row.account_status !== undefined ? (ACCOUNT_STATUS[row.account_status] ?? String(row.account_status)) : undefined,
    }));
  }

  async listPages(): Promise<Array<{ id: string; name: string; category?: string; tasks: string[] }>> {
    if (this.selectedPageIds?.size === 0) return [];
    const rows = await this.client.getPaged<MetaPageRow>(
      'me/accounts',
      { fields: 'id,name,category,tasks', limit: '100' },
      500,
    );
    return rows
      .filter((row): row is MetaPageRow & { id: string } => Boolean(row.id))
      .filter(row => this.selectedPageIds === undefined || this.selectedPageIds.has(row.id))
      .map((row) => ({
        id: row.id,
        name: row.name ?? `(page ${row.id})`,
        ...(row.category ? { category: row.category } : {}),
        tasks: row.tasks ?? [],
      }));
  }

  async pageEngagement(input: { page_id: string; post_limit?: number }): Promise<{
    page: Record<string, unknown>;
    posts: Array<Record<string, unknown>>;
  }> {
    const pages = await this.listPages();
    if (!pages.some((page) => page.id === input.page_id)) {
      throw new AdportError('INVALID_INPUT', `Meta Page ${input.page_id} is not accessible to the connected user.`);
    }
    const [page, posts] = await Promise.all([
      this.client.get<Record<string, unknown>>(input.page_id, {
        fields: 'id,name,category,fan_count,followers_count,talking_about_count',
      }),
      this.client.getPaged<MetaPagePostRow>(
        `${input.page_id}/posts`,
        {
          fields:
            'id,message,created_time,permalink_url,shares,likes.limit(0).summary(true),comments.limit(0).summary(true)',
          limit: '25',
        },
        Math.min(input.post_limit ?? 25, 100),
      ),
    ]);
    return {
      page,
      posts: posts.map((post) => ({
        id: post.id,
        message: post.message,
        created_time: post.created_time,
        permalink_url: post.permalink_url,
        shares: post.shares?.count ?? 0,
        likes: post.likes?.summary?.total_count ?? 0,
        comments: post.comments?.summary?.total_count ?? 0,
      })),
    };
  }

  async report(query: NormalizedQuery): Promise<Report> {
    const range = resolveDateRange(query.dateRange);
    const level = INSIGHTS_LEVEL[query.level];
    const accountIds = query.accountIds ?? (await this.listAccounts()).map((a) => a.id);

    const idFields = {
      account: ['account_id'],
      campaign: ['campaign_id', 'campaign_name'],
      adset: ['adset_id', 'adset_name'],
      ad: ['ad_id', 'ad_name'],
    }[level];
    const fields = [...idFields, 'spend', 'impressions', 'clicks', 'actions', 'action_values'].join(',');

    const rows: ReportRow[] = [];
    for (const accountId of accountIds) {
      const act = normalizeAccountId(accountId);
      const results = await this.client.getPaged<InsightsRow>(
        `act_${act}/insights`,
        {
          level,
          fields,
          time_range: JSON.stringify({ since: range.start, until: range.end }),
          limit: '100',
        },
        query.limit ?? 1000,
      );
      for (const row of results) {
        rows.push(this.toReportRow(row, act, query));
      }
    }
    return { rows };
  }

  private toReportRow(row: InsightsRow, accountId: string, query: NormalizedQuery): ReportRow {
    // Insights values are strings; spend is whole currency units (not cents).
    const spend = Number(row.spend ?? 0);
    const impressions = Number(row.impressions ?? 0);
    const clicks = Number(row.clicks ?? 0);
    // omni_purchase is Meta's canonical cross-channel purchase action.
    const conversions = actionValue(row.actions, 'omni_purchase');
    const conversionValue = actionValue(row.action_values, 'omni_purchase');
    const all: Record<MetricName, number> = {
      spend: round2(spend),
      impressions,
      clicks,
      conversions,
      conversion_value: round2(conversionValue),
      ctr: impressions > 0 ? round2((clicks / impressions) * 100) : 0,
      cpc: clicks > 0 ? round2(spend / clicks) : 0,
      cpm: impressions > 0 ? round2((spend / impressions) * 1000) : 0,
      cpa: conversions > 0 ? round2(spend / conversions) : 0,
      roas: spend > 0 ? round2(conversionValue / spend) : 0,
    };

    const entity: ReportRow['entity'] =
      query.level === 'account'
        ? { level: 'account', id: accountId, name: accountId }
        : query.level === 'campaign'
          ? { level: 'campaign', id: row.campaign_id ?? '', name: row.campaign_name ?? '' }
          : query.level === 'ad_group'
            ? { level: 'ad_group', id: row.adset_id ?? '', name: row.adset_name ?? '' }
            : { level: 'ad', id: row.ad_id ?? '', name: row.ad_name ?? `ad ${row.ad_id ?? '?'}` };

    return {
      provider: this.id,
      accountId,
      entity,
      metrics: Object.fromEntries(query.metrics.map((m) => [m, all[m]])),
    };
  }

  async insights(input: {
    account_id: string;
    level: 'account' | 'campaign' | 'adset' | 'ad';
    fields?: string[];
    date_preset?: string;
    time_range?: { since: string; until: string };
    breakdowns?: string[];
    limit?: number;
  }): Promise<Array<Record<string, unknown>>> {
    const act = normalizeAccountId(input.account_id);
    const campaignFields = input.level === 'adset' || input.level === 'ad' ? ['campaign_id', 'campaign_name'] : [];
    const fields = input.fields ?? [...campaignFields, input.level + '_id', input.level + '_name', 'account_currency', 'spend', 'impressions', 'clicks'];
    const params: Record<string, string> = {
      level: input.level,
      fields: fields.join(','),
      limit: '100',
    };
    if (input.time_range) params.time_range = JSON.stringify(input.time_range);
    else params.date_preset = input.date_preset ?? 'last_30d';
    if (input.breakdowns?.length) params.breakdowns = input.breakdowns.join(',');
    return this.client.getPaged(`act_${act}/insights`, params, Math.min(input.limit ?? 200, 5000));
  }

  async apiRead(input: {
    account_id: string;
    edge: string;
    fields?: string[];
    params?: Record<string, string>;
    limit?: number;
    paged?: boolean;
  }): Promise<unknown> {
    const act = normalizeAccountId(input.account_id);
    const edge = validateMetaEdge(input.edge);
    const params = { ...input.params, ...(input.fields?.length ? { fields: input.fields.join(',') } : {}) };
    return input.paged === false
      ? this.client.get(`act_${act}/${edge}`, params)
      : this.client.getPaged(`act_${act}/${edge}`, params, Math.min(input.limit ?? 200, 5000));
  }

  async listCampaigns(input: { account_id: string; limit: number }) {
    const account = normalizeAccountId(input.account_id);
    const rows = await this.client.getPaged<unknown>(`act_${account}/campaigns`, {
      fields: CAMPAIGN_FIELDS,
      limit: '100',
    }, input.limit);
    const campaigns = rows.map(row => campaignOutput.parse(row));
    if (campaigns.some(row => normalizeAccountId(row.account_id) !== account)) {
      throw new AdportError('INVALID_INPUT', 'Meta returned a campaign outside the selected ad account.');
    }
    return { campaigns, count: campaigns.length };
  }

  async getCampaign(input: { account_id: string; campaign_id: string }) {
    const account = normalizeAccountId(input.account_id);
    if (!/^\d+$/.test(input.campaign_id)) throw new AdportError('INVALID_INPUT', 'Meta campaign_id must be numeric.');
    const campaign = campaignOutput.parse(await this.client.get<unknown>(input.campaign_id, {
      fields: CAMPAIGN_FIELDS,
    }));
    if (campaign.id !== input.campaign_id || normalizeAccountId(campaign.account_id) !== account) {
      throw new AdportError('INVALID_INPUT', 'Meta campaign does not belong to the selected ad account.');
    }
    return campaign;
  }

  async advertisableApplications(input: { account_id: string; app_id?: string; limit: number; after?: string }) {
    const account = normalizeAccountId(input.account_id);
    if (input.app_id !== undefined && !/^\d+$/.test(input.app_id)) throw new AdportError('INVALID_INPUT', 'Meta app_id must be numeric.');
    const page = await this.client.getPage<unknown>(`act_${account}/advertisable_applications`, {
      fields: 'id,name,object_store_urls', limit: String(input.limit),
      ...(input.app_id ? { app_id: input.app_id } : {}),
      ...(input.after ? { after: input.after } : {}),
    });
    const applications = page.rows.map(row => advertisableApplication.parse(row));
    if (input.app_id && applications.some(app => app.id !== input.app_id)) {
      throw new AdportError('PROVIDER_ERROR', 'Meta returned an application outside the requested app filter.');
    }
    return { applications, count: applications.length, ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}), truncated: !!page.next_cursor };
  }

  private async verifyAdvertisableApplication(act: string, applicationId: string): Promise<void> {
    const result = await this.advertisableApplications({ account_id: act, app_id: applicationId, limit: 100 });
    if (!result.applications.some(app => app.id === applicationId)) {
      throw new AdportError('INVALID_INPUT', 'The Meta application is not available to the selected ad account. Use meta_advertisable_applications to find the app binding.');
    }
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const plan = await this.plan(op, guard);
    const notes = [...(plan.notes ?? [])];
    let serverValidated = plan.serverValidated ?? true;
    // A dry run counts as an edit, so it would block the approved edit that follows.
    if (serverValidated && !(plan.edit && guard.applying)) {
      try {
        await plan.execute(true); // execution_options=["validate_only"]
      } catch (error) {
        if (!plan.edit || !isEditLimit(error)) throw error;
        serverValidated = false;
        notes.push('Meta did not check this change in advance, because it was changed or checked less than 30 seconds ago.');
      }
    }
    return {
      summary: plan.summary,
      changes: plan.changes,
      coercions: plan.coercions,
      budgetDeltas: plan.budgetDeltas,
      serverValidated,
      ...(plan.fieldChanges ? { fieldChanges: plan.fieldChanges } : {}),
      ...(notes.length ? { notes } : {}),
      ...(plan.review ? { review: plan.review } : {}),
    };
  }

  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    const plan = await this.plan(op, guard);
    const resourceIds = await (plan.edit ? withinEditLimit(() => plan.execute(false)) : plan.execute(false));
    const warnings = plan.resultWarnings?.();
    return { applied: true, resourceIds, ...(plan.resultDetails ? { details: plan.resultDetails() } : {}), ...(warnings?.length ? { warnings } : {}) };
  }

  // ---- write planning ------------------------------------------------------

  private async plan(op: WriteOperation, guard: WriteGuard): Promise<WritePlan> {
    const act = normalizeAccountId(op.accountId);
    const payload = op.payload as never;
    switch (op.tool) {
      case 'meta_create_campaign':
        return this.planCreateCampaign(act, payload, guard);
      case 'meta_set_campaign_status':
        return this.planSetStatus(act, payload, 'campaign');
      case 'meta_set_budget':
        return this.planSetBudget(act, payload);
      case 'meta_create_ad_set':
        return this.planCreateAdSet(act, payload, guard);
      case 'meta_set_ad_set_status':
        return this.planSetStatus(act, payload, 'ad set');
      case 'meta_set_ad_set_schedule':
        return this.planSetAdSetSchedule(act, payload);
      case 'meta_set_lifetime_budget':
        return this.planSetLifetimeBudget(act, payload);
      case 'meta_api_create':
        return this.planApiCreate(act, payload, guard);
      case 'meta_api_update':
        return this.planApiUpdate(act, payload);
      case 'meta_api_delete':
        return this.planApiDelete(act, payload);
      default:
        return this.conversions.supports(op.tool) ? this.conversions.plan(op) : this.audiences.supports(op.tool) ? this.audiences.plan(op) : this.creatives.plan(op, guard);
    }
  }

  private async planSetAdSetSchedule(act: string, payload: { ad_set_id: string; start_time?: string; end_time?: string | null }): Promise<WritePlan> {
    const current = await this.client.get<{ account_id?: string; name?: string; status?: string; start_time?: string; end_time?: string; lifetime_budget?: string }>(payload.ad_set_id, {
      fields: 'account_id,name,status,start_time,end_time,lifetime_budget',
    });
    if (normalizeAccountId(current.account_id ?? '') !== act) throw new AdportError('INVALID_INPUT', 'Meta ad set does not belong to the selected ad account.');
    if (payload.end_time === null && Number(current.lifetime_budget ?? 0) > 0) {
      throw new AdportError('INVALID_INPUT', 'meta: an ad set with a lifetime budget needs an end date');
    }
    const fields = {
      ...(payload.start_time === undefined ? {} : { start_time: payload.start_time }),
      // Meta's documented value for "no end date" is 0.
      ...(payload.end_time === undefined ? {} : { end_time: payload.end_time ?? 0 }),
    };
    return {
      summary: `Change dates of ad set "${current.name ?? payload.ad_set_id}"`,
      changes: scheduleChanges({
        provider: 'meta', entity: `ad set ${payload.ad_set_id}`, active: current.status === 'ACTIVE',
        current: { start: current.start_time, end: current.end_time }, change: { start: payload.start_time, end: payload.end_time },
      }),
      coercions: [],
      budgetDeltas: [],
      edit: true,
      execute: async (validateOnly) => {
        await this.client.post(payload.ad_set_id, this.withExecutionOptions(fields, validateOnly));
        return [payload.ad_set_id];
      },
    };
  }

  private async planSetLifetimeBudget(act: string, payload: { object_id: string; lifetime_budget_cents: number }): Promise<WritePlan> {
    const current = await this.client.get<{ account_id?: string; name?: string; lifetime_budget?: string }>(payload.object_id, {
      fields: 'account_id,name,lifetime_budget',
    });
    if (normalizeAccountId(current.account_id ?? '') !== act) throw new AdportError('INVALID_INPUT', 'Meta object does not belong to the selected ad account.');
    const fromCents = current.lifetime_budget !== undefined ? Number(current.lifetime_budget) : undefined;
    if (fromCents === undefined) {
      throw new AdportError('PROVIDER_ERROR', `meta: object ${payload.object_id} has no lifetime_budget`);
    }
    return {
      summary: `Change "${current.name ?? payload.object_id}" lifetime budget ${fromCents} → ${payload.lifetime_budget_cents} minor units`,
      changes: [`~ ${payload.object_id} lifetime_budget ${fromCents} → ${payload.lifetime_budget_cents}`],
      coercions: [],
      budgetDeltas: [{
        target: `"${current.name ?? payload.object_id}" lifetime budget`,
        fromMicros: fromCents * CENTS_TO_MICROS,
        toMicros: payload.lifetime_budget_cents * CENTS_TO_MICROS,
      }],
      edit: true,
      execute: async (validateOnly) => {
        await this.client.post(payload.object_id, this.withExecutionOptions({ lifetime_budget: payload.lifetime_budget_cents }, validateOnly));
        return [payload.object_id];
      },
    };
  }

  private async planApiCreate(
    act: string,
    payload: { edge: string; fields: Record<string, unknown> },
    guard: WriteGuard,
  ): Promise<WritePlan> {
    const edge = validateMetaEdge(payload.edge);
    const fields = structuredClone(payload.fields);
    const coercions: string[] = [];
    if (guard.forcePausedCreation && /^(campaigns|adsets|ads)$/.test(edge) && fields.status !== 'PAUSED') {
      fields.status = 'PAUSED';
      coercions.push('status coerced to PAUSED by policy (paused_creation)');
    }
    const budgetDeltas = collectMetaCreateBudgets(fields);
    return {
      summary: `Create Meta ${edge} resource`,
      changes: [`+ act_${act}/${edge} ${JSON.stringify(fields)}`],
      coercions,
      budgetDeltas,
      serverValidated: false,
      execute: async (validateOnly) => {
        const result = await this.client.post<{ id?: string }>(
          `act_${act}/${edge}`,
          this.withExecutionOptions(fields, validateOnly),
        );
        return result.id ? [result.id] : [];
      },
    };
  }

  private async planApiUpdate(
    act: string,
    payload: { object_id: string; fields: Record<string, unknown> },
  ): Promise<WritePlan> {
    if (containsMetaBudget(payload.fields)) {
      throw new AdportError('INVALID_INPUT', 'meta: budget updates require a typed budget tool for policy checks');
    }
    await this.assertObjectOwnedByAccount(payload.object_id, act);
    return {
      summary: `Update Meta object ${payload.object_id}`,
      changes: [`~ ${payload.object_id} ${JSON.stringify(payload.fields)}`],
      coercions: [],
      budgetDeltas: [],
      serverValidated: false,
      edit: true,
      execute: async (validateOnly) => {
        await this.client.post(payload.object_id, this.withExecutionOptions(payload.fields, validateOnly));
        return [payload.object_id];
      },
    };
  }

  private async planApiDelete(act: string, payload: { object_id: string }): Promise<WritePlan> {
    await this.assertObjectOwnedByAccount(payload.object_id, act);
    return {
      summary: `Permanently delete Meta object ${payload.object_id}`,
      changes: [`- ${payload.object_id}`],
      coercions: [],
      budgetDeltas: [],
      serverValidated: false,
      execute: async (validateOnly) => {
        await this.client.delete(payload.object_id, this.withExecutionOptions({}, validateOnly));
        return [payload.object_id];
      },
    };
  }

  private async assertObjectOwnedByAccount(objectId: string, act: string): Promise<void> {
    if (!/^\d+$/.test(objectId)) throw new AdportError('INVALID_INPUT', 'meta: object_id must be numeric');
    const object = await this.client.get<{ account_id?: string }>(objectId, { fields: 'account_id' });
    if (normalizeAccountId(object.account_id ?? '') !== act) {
      throw new AdportError('INVALID_INPUT', `meta: object ${objectId} does not belong to ad account ${act}`);
    }
  }

  private withExecutionOptions(fields: Record<string, unknown>, validateOnly: boolean): Record<string, unknown> {
    return validateOnly ? { ...fields, execution_options: ['validate_only'] } : fields;
  }

  private async planCreateCampaign(
    act: string,
    payload: {
      name: string;
      objective: string;
      status?: string;
      special_ad_categories?: string[];
      daily_budget_cents?: number;
      is_adset_budget_sharing_enabled?: boolean;
      is_skadnetwork_attribution?: boolean;
      promoted_object?: AppPromotedObject;
    },
    guard: WriteGuard,
  ): Promise<WritePlan> {
    if (payload.is_skadnetwork_attribution && (payload.objective !== 'OUTCOME_APP_PROMOTION' || !payload.promoted_object?.object_store_url)) {
      throw new AdportError('INVALID_INPUT', 'SKAdNetwork requires OUTCOME_APP_PROMOTION, promoted_object.application_id and object_store_url at campaign creation.');
    }
    if (payload.promoted_object) {
      appPromotedObject.parse(payload.promoted_object);
      if (payload.objective !== 'OUTCOME_APP_PROMOTION') throw new AdportError('INVALID_INPUT', 'The typed application binding requires OUTCOME_APP_PROMOTION.');
      await this.verifyAdvertisableApplication(act, payload.promoted_object.application_id);
    }
    const coercions: string[] = [];
    let status = payload.status ?? 'ACTIVE';
    if (guard.forcePausedCreation && status === 'ACTIVE') {
      status = 'PAUSED';
      coercions.push('status coerced to PAUSED by policy (paused_creation)');
    }
    const fields: Record<string, unknown> = {
      name: payload.name,
      objective: payload.objective,
      status,
      // Required by the API even when empty.
      special_ad_categories: payload.special_ad_categories ?? [],
      ...(payload.is_skadnetwork_attribution !== undefined ? { is_skadnetwork_attribution: payload.is_skadnetwork_attribution } : {}),
      ...(payload.promoted_object ? { promoted_object: payload.promoted_object } : {}),
    };
    const budgetDeltas: WritePreview['budgetDeltas'] = [];
    const changes = [`+ campaign "${payload.name}" objective=${payload.objective} status=${status}`];
    if (payload.promoted_object) changes.push(`+ application ${payload.promoted_object.application_id}` + (payload.promoted_object.object_store_url ? ` store=${payload.promoted_object.object_store_url}` : ''));
    if (payload.is_skadnetwork_attribution !== undefined) changes.push(`+ SKAdNetwork attribution ${payload.is_skadnetwork_attribution ? 'enabled' : 'disabled'}`);
    if (payload.daily_budget_cents) {
      fields.daily_budget = payload.daily_budget_cents;
      changes.push(`+ campaign-level (Advantage/CBO) daily budget ${payload.daily_budget_cents} minor units`);
      budgetDeltas.push({
        target: `new campaign "${payload.name}" daily budget`,
        toMicros: payload.daily_budget_cents * CENTS_TO_MICROS,
      });
    } else {
      // Required by Marketing API v25 when the campaign does not own a budget.
      // false keeps every ad set's budget isolated; true permits Meta to share
      // up to 20% between eligible ad sets in this campaign.
      fields.is_adset_budget_sharing_enabled = payload.is_adset_budget_sharing_enabled ?? false;
      changes.push(
        `+ ad set budget sharing ${fields.is_adset_budget_sharing_enabled ? 'enabled' : 'disabled'}`,
      );
    }
    return {
      summary: `Create Meta campaign "${payload.name}" (${payload.objective}, ${status})`,
      changes,
      coercions,
      budgetDeltas,
      execute: async (validateOnly) => {
        const res = await this.client.post<{ id?: string; success?: boolean }>(
          `act_${act}/campaigns`,
          this.withExecutionOptions(fields, validateOnly),
        );
        return res.id ? [res.id] : [];
      },
    };
  }

  private async planSetStatus(
    act: string,
    payload: { object_id?: string; campaign_id?: string; ad_set_id?: string; status: 'ACTIVE' | 'PAUSED' },
    kind: string,
  ): Promise<WritePlan> {
    const objectId = payload.campaign_id ?? payload.ad_set_id ?? payload.object_id;
    if (!objectId) throw new AdportError('INVALID_INPUT', `meta: missing id for ${kind} status change`);
    const current = await this.client.get<{ account_id?: string; name?: string; status?: string }>(objectId, {
      fields: 'account_id,name,status',
    });
    if (normalizeAccountId(current.account_id ?? '') !== act) throw new AdportError('INVALID_INPUT', 'Meta object does not belong to the selected ad account.');
    return {
      summary: `Set ${kind} "${current.name ?? objectId}" status ${current.status ?? '?'} → ${payload.status}`,
      changes: [`~ ${kind} ${objectId} status ${current.status ?? '?'} → ${payload.status}`],
      coercions: [],
      budgetDeltas: [],
      edit: true,
      execute: async (validateOnly) => {
        await this.client.post<{ success?: boolean }>(
          objectId,
          this.withExecutionOptions({ status: payload.status }, validateOnly),
        );
        return [objectId];
      },
    };
  }

  /** Works for both campaigns (CBO) and ad sets. Either can own daily_budget. */
  private async planSetBudget(act: string, payload: { object_id: string; daily_budget_cents: number }): Promise<WritePlan> {
    const current = await this.client.get<{ account_id?: string; name?: string; daily_budget?: string }>(payload.object_id, {
      fields: 'account_id,name,daily_budget',
    });
    if (normalizeAccountId(current.account_id ?? '') !== act) throw new AdportError('INVALID_INPUT', 'Meta object does not belong to the selected ad account.');
    const fromCents = current.daily_budget !== undefined ? Number(current.daily_budget) : undefined;
    if (fromCents === undefined) {
      throw new AdportError(
        'PROVIDER_ERROR',
        `meta: object ${payload.object_id} ("${current.name ?? '?'}") has no daily_budget. ` +
          'The budget may live on the other level (campaign vs ad set) or be a lifetime budget.',
      );
    }
    return {
      summary: `Change "${current.name ?? payload.object_id}" daily budget ${fromCents} → ${payload.daily_budget_cents} minor units`,
      changes: [`~ ${payload.object_id} daily_budget ${fromCents} → ${payload.daily_budget_cents}`],
      coercions: [],
      budgetDeltas: [
        {
          target: `"${current.name ?? payload.object_id}" daily budget`,
          fromMicros: fromCents * CENTS_TO_MICROS,
          toMicros: payload.daily_budget_cents * CENTS_TO_MICROS,
        },
      ],
      edit: true,
      execute: async (validateOnly) => {
        await this.client.post<{ success?: boolean }>(
          payload.object_id,
          this.withExecutionOptions({ daily_budget: payload.daily_budget_cents }, validateOnly),
        );
        return [payload.object_id];
      },
    };
  }

  private async planCreateAdSet(
    act: string,
    payload: {
      campaign_id: string;
      name: string;
      daily_budget_cents?: number;
      optimization_goal?: string;
      billing_event?: string;
      bid_strategy?: string;
      bid_amount?: number;
      bid_constraints?: { roas_average_floor: number };
      dsa_beneficiary?: string;
      dsa_payor?: string;
      countries: string[];
      status?: string;
      promoted_object?: AppPromotedObject;
      user_os?: string[];
      start_time?: string;
      end_time?: string;
    },
    guard: WriteGuard,
  ): Promise<WritePlan> {
    if (payload.end_time && Date.parse(payload.end_time) <= (payload.start_time ? Date.parse(payload.start_time) : Date.now())) {
      throw new AdportError('INVALID_INPUT', 'meta: ad set must end after it starts');
    }
    const coercions: string[] = [];
    let status = payload.status ?? 'ACTIVE';
    if (guard.forcePausedCreation && status === 'ACTIVE') {
      status = 'PAUSED';
      coercions.push('status coerced to PAUSED by policy (paused_creation)');
    }
    const fields: Record<string, unknown> = {
      name: payload.name,
      campaign_id: payload.campaign_id,
      optimization_goal: payload.optimization_goal ?? (payload.promoted_object ? 'APP_INSTALLS' : 'LINK_CLICKS'),
      billing_event: payload.billing_event ?? 'IMPRESSIONS',
      targeting: { geo_locations: { countries: payload.countries }, ...(payload.user_os ? { user_os: payload.user_os } : {}) },
      status,
    };
    // Never override campaign bidding for CBO, or infer a strategy when a caller
    // supplied a bid cap/ROAS constraint for an inherited campaign strategy.
    const bidStrategy = payload.bid_strategy ?? (
      payload.daily_budget_cents !== undefined && payload.bid_amount === undefined && payload.bid_constraints === undefined
        ? 'LOWEST_COST_WITHOUT_CAP' : undefined
    );
    if (bidStrategy === 'LOWEST_COST_WITHOUT_CAP' && (payload.bid_amount !== undefined || payload.bid_constraints !== undefined)) {
      throw new AdportError('INVALID_INPUT', 'LOWEST_COST_WITHOUT_CAP cannot include bid_amount or bid_constraints.');
    }
    if ((bidStrategy === 'LOWEST_COST_WITH_BID_CAP' || bidStrategy === 'COST_CAP') && payload.bid_amount === undefined) {
      throw new AdportError('INVALID_INPUT', `${bidStrategy} requires bid_amount in minor currency units.`);
    }
    if (bidStrategy === 'LOWEST_COST_WITH_MIN_ROAS' && (
      payload.bid_constraints === undefined || !['VALUE', 'ADVERTISER_SILOED_VALUE'].includes(String(fields.optimization_goal))
    )) {
      throw new AdportError('INVALID_INPUT', 'LOWEST_COST_WITH_MIN_ROAS requires bid_constraints.roas_average_floor and VALUE or ADVERTISER_SILOED_VALUE optimization.');
    }
    const campaign = await this.getCampaign({ account_id: act, campaign_id: payload.campaign_id });
    if (campaign.objective === 'OUTCOME_APP_PROMOTION' && !payload.promoted_object) {
      throw new AdportError('INVALID_INPUT', 'App-promotion ad sets require promoted_object.application_id and object_store_url.');
    }
    if (campaign.is_skadnetwork_attribution && !campaign.promoted_object?.application_id) {
      throw new AdportError('INVALID_INPUT', 'The SKAdNetwork campaign has no application binding. Meta requires this binding at campaign creation; create a new paused campaign with promoted_object.');
    }
    if (payload.promoted_object) {
      adSetAppPromotedObject.parse(payload.promoted_object);
      if (campaign.objective !== 'OUTCOME_APP_PROMOTION') throw new AdportError('INVALID_INPUT', 'The application binding requires an OUTCOME_APP_PROMOTION parent campaign.');
      if (campaign.promoted_object?.application_id && campaign.promoted_object.application_id !== payload.promoted_object.application_id) {
        throw new AdportError('INVALID_INPUT', 'The ad set application must match the campaign application binding.');
      }
      if (campaign.promoted_object?.object_store_url && campaign.promoted_object.object_store_url !== payload.promoted_object.object_store_url) {
        throw new AdportError('INVALID_INPUT', 'The ad set store URL must match the campaign application binding.');
      }
      await this.verifyAdvertisableApplication(act, payload.promoted_object.application_id);
      fields.promoted_object = payload.promoted_object;
    }
    if (bidStrategy !== undefined) fields.bid_strategy = bidStrategy;
    if (payload.bid_amount !== undefined) fields.bid_amount = payload.bid_amount;
    if (payload.bid_constraints !== undefined) fields.bid_constraints = payload.bid_constraints;
    if (payload.dsa_beneficiary !== undefined) fields.dsa_beneficiary = payload.dsa_beneficiary;
    if (payload.dsa_payor !== undefined) fields.dsa_payor = payload.dsa_payor;
    if (payload.start_time !== undefined) fields.start_time = payload.start_time;
    if (payload.end_time !== undefined) fields.end_time = payload.end_time;
    const budgetDeltas: WritePreview['budgetDeltas'] = [];
    if (payload.daily_budget_cents) {
      fields.daily_budget = payload.daily_budget_cents;
      budgetDeltas.push({
        target: `new ad set "${payload.name}" daily budget`,
        toMicros: payload.daily_budget_cents * CENTS_TO_MICROS,
      });
    }
    return {
      summary: `Create ad set "${payload.name}" in campaign ${payload.campaign_id} (${status})`,
      changes: [
        `+ ad_set "${payload.name}" targeting countries=[${payload.countries.join(', ')}] ` +
          `goal=${fields.optimization_goal} billing=${fields.billing_event} status=${status}` +
          (payload.daily_budget_cents ? ` daily_budget=${payload.daily_budget_cents}` : ' (budget on campaign/CBO)'),
        `+ bidding strategy=${bidStrategy ?? 'inherited from campaign'}` +
          (payload.bid_amount !== undefined ? ` bid_amount=${payload.bid_amount} minor units` : '') +
          (payload.bid_constraints !== undefined ? ` bid_constraints=${JSON.stringify(payload.bid_constraints)}` : ''),
        ...(payload.dsa_beneficiary !== undefined ? [`+ advertiser (DSA beneficiary)=${payload.dsa_beneficiary}`] : []),
        ...(payload.dsa_payor !== undefined ? [`+ payer (DSA)=${payload.dsa_payor}`] : []),
        ...(payload.promoted_object ? [`+ application ${payload.promoted_object.application_id} store=${payload.promoted_object.object_store_url}`] : []),
        ...(payload.user_os ? [`+ operating systems=[${payload.user_os.join(', ')}]`] : []),
        ...(payload.start_time || payload.end_time ? [`+ dates ${payload.start_time ?? 'start when active'} to ${payload.end_time ?? 'no end date'}`] : []),
      ],
      coercions,
      budgetDeltas,
      execute: async (validateOnly) => {
        const res = await this.client.post<{ id?: string; success?: boolean }>(
          `act_${act}/adsets`,
          this.withExecutionOptions(fields, validateOnly),
        );
        return res.id ? [res.id] : [];
      },
    };
  }
}

function actionValue(stats: ActionStat[] | undefined, actionType: string): number {
  const stat = stats?.find((s) => s.action_type === actionType);
  return stat ? Number(stat.value) : 0;
}

/** Strip surrounding slashes in linear time; a `/^\/+|\/+$/g` replace is quadratic on long slash runs. */
function trimSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === '/') start++;
  while (end > start && value[end - 1] === '/') end--;
  return value.slice(start, end);
}

function validateMetaEdge(edge: string): string {
  const normalized = trimSlashes(edge).trim();
  if (!/^[a-z][a-z0-9_]{1,80}(?:\/[a-z0-9_]+)*$/.test(normalized) || normalized.includes('..')) {
    throw new AdportError('INVALID_INPUT', `meta: invalid ad-account edge "${edge}"`);
  }
  return normalized;
}

function collectMetaCreateBudgets(fields: Record<string, unknown>): WritePreview['budgetDeltas'] {
  const deltas: WritePreview['budgetDeltas'] = [];
  const visit = (value: unknown, path: string): void => {
    if (Array.isArray(value)) return value.forEach((item, index) => visit(item, `${path}[${index}]`));
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const childPath = `${path}.${key}`;
      if (/budget/i.test(key)) {
        const cents = Number(child);
        if (Number.isFinite(cents) && cents > 0) {
          deltas.push({ target: childPath, toMicros: Math.round(cents * CENTS_TO_MICROS) });
        }
      }
      visit(child, childPath);
    }
  };
  visit(fields, 'fields');
  return deltas;
}

function containsMetaBudget(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsMetaBudget);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value as Record<string, unknown>)
    .some(([key, child]) => /budget/i.test(key) || containsMetaBudget(child));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
