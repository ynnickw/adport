import { writePlanFor } from '@adport/core';
import {
  AdportError,
  LocalMediaResolver,
  resolveDateRange,
  type Account,
  type AdProvider,
  type CustomerListTarget,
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
import { appPromotedObject, advertisableApplication, type AppPromotedObject } from './app-schemas.js';
import { MetaAdSetService } from './ad-sets.js';
import { MetaAbTestService } from './ab-tests.js';
import { MetaAdService } from './ads.js';
import { creativeFields, MetaCreativeService } from './creatives.js';
import { MetaAudienceService } from './audiences.js';
import { MetaConversionService } from './conversions.js';
import { metaCustomerLists } from './customer-lists.js';
import { MetaEventService } from './events.js';
import { changeHistory } from './history.js';
import { MetaManagementService } from './manage.js';
import { CENTS_TO_MICROS, OFFSET_ONE_CURRENCIES, PAUSED_BY_POLICY, type WritePlan } from './plan.js';

export { CENTS_TO_MICROS } from './plan.js';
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

export class MetaAdsProvider implements AdProvider {
  readonly id = 'meta';

  readonly abTests: MetaAbTestService;
  readonly events: MetaEventService;
  readonly customerLists: (accountId: string) => CustomerListTarget;
  readonly ads: MetaAdService;
  readonly creatives: MetaCreativeService;
  readonly audiences: MetaAudienceService;
  readonly conversions: MetaConversionService;
  private readonly adSets: MetaAdSetService;
  private readonly management: MetaManagementService;

  constructor(private readonly client: MetaGraphClient, private readonly selectedPageIds?: ReadonlySet<string>, media: MediaResolver = new LocalMediaResolver()) {
    this.creatives = new MetaCreativeService(client, page => this.usePage(page), media);
    this.audiences = new MetaAudienceService(client);
    this.customerLists = metaCustomerLists(client, (account, id) => this.audiences.get(account, id));
    this.events = new MetaEventService(client, media);
    this.conversions = new MetaConversionService(client);
    this.management = new MetaManagementService(client);
    this.abTests = new MetaAbTestService(client, (level, id, account) => this.management.owned(account, level, id));
    this.ads = new MetaAdService(client, { page: page => this.usePage(page), owned: (id, account, fields) => this.creatives.owned(id, account, fields), card: (content, account, ad) => this.creatives.card(content, account, ad), creativeFields });
    this.adSets = new MetaAdSetService(client, {
      campaign: (account_id, campaign_id) => this.getCampaign({ account_id, campaign_id }),
      application: (account, applicationId) => this.verifyAdvertisableApplication(account, applicationId),
      page: page => this.usePage(page),
      conversions: this.conversions,
    });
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
    return (await this.grantedPages())
      .filter(row => this.selectedPageIds === undefined || this.selectedPageIds.has(row.id))
      .map((row) => ({
        id: row.id,
        name: row.name ?? `(page ${row.id})`,
        ...(row.category ? { category: row.category } : {}),
        tasks: row.tasks ?? [],
      }));
  }

  private async grantedPages(): Promise<Array<MetaPageRow & { id: string }>> {
    const rows = await this.client.getPaged<MetaPageRow>('me/accounts', { fields: 'id,name,category,tasks', limit: '100' }, 500);
    return rows.filter((row): row is MetaPageRow & { id: string } => Boolean(row.id));
  }

  /** Pages the ads of an account already run under. Reading ads needs no Page rights, so this also works when Meta lists no Pages. */
  async pagesInAds(accountId: string): Promise<Array<{ id: string; creatives: number }>> {
    const rows = await this.client.getPaged<{ actor_id?: string; object_story_spec?: { page_id?: string } }>(`act_${normalizeAccountId(accountId)}/adcreatives`, { fields: 'id,actor_id,object_story_spec{page_id}', limit: '100' }, 200);
    const seen = new Map<string, number>();
    for (const row of rows) { const page = row.object_story_spec?.page_id ?? row.actor_id; if (page && /^\d+$/.test(page)) seen.set(page, (seen.get(page) ?? 0) + 1); }
    return [...seen].map(([id, creatives]) => ({ id, creatives })).sort((a, b) => b.creatives - a.creatives);
  }

  /**
   * Adport's own sign-in asks for ad rights only, so Meta often lists no Pages at all. A missing Page is therefore left to
   * Meta, which refuses Pages the account may not advertise for (code 10/3858749 in a dry run on 2026-12-23). A Page that
   * Meta does list still has to be one the project selected.
   */
  private async usePage(pageId: string): Promise<void> {
    if (this.selectedPageIds === undefined || this.selectedPageIds.has(pageId)) return;
    if ((await this.grantedPages()).some(page => page.id === pageId)) throw new AdportError('INVALID_INPUT', `Facebook Page ${pageId} is not selected for this project. Select it under Accounts, then try again.`);
  }

  changeHistory(query: Parameters<typeof changeHistory>[1]) { return changeHistory(this.client, query); }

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
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
    const notes = [...(plan.notes ?? [])], money = plan.budgetDeltas.length || plan.review?.fields.some(field => field.format === 'money') ? await this.accountMoney(normalizeAccountId(op.accountId)) : undefined;
    let serverValidated = plan.serverValidated ?? true;
    // A dry run counts as an edit, so it would block the approved edit that follows.
    if (serverValidated && !((plan.edit || plan.bulk) && guard.applying)) {
      try {
        await plan.execute(true); // execution_options=["validate_only"]
      } catch (error) {
        if (!plan.edit || !isEditLimit(error)) throw error;
        serverValidated = false;
        notes.push('Meta did not check this change in advance, because it was changed or checked less than 30 seconds ago.');
      }
    }
    const [budget] = plan.budgetDeltas;
    return {
      // Approvals and the history show this sentence to people, so it uses the money of the account.
      summary: money?.unit.currency && budget?.fromMicros !== undefined && plan.summary.endsWith(' minor units')
        ? `Change ${budget.target} ${budget.fromMicros * money.scale / 1e6} → ${budget.toMicros * money.scale / 1e6} ${money.unit.currency}` : plan.summary,
      changes: plan.changes,
      coercions: plan.coercions,
      budgetDeltas: money ? plan.budgetDeltas.map(delta => ({ ...delta, ...(delta.fromMicros === undefined ? {} : { fromMicros: delta.fromMicros * money.scale }), toMicros: delta.toMicros * money.scale, ...money.unit })) : plan.budgetDeltas,
      serverValidated,
      ...(plan.fingerprint ? { fingerprint: plan.fingerprint } : {}),
      ...(plan.fieldChanges ? { fieldChanges: plan.fieldChanges } : {}),
      ...(notes.length ? { notes } : {}),
      ...(plan.review ? { review: money ? { ...plan.review, fields: plan.review.fields.map(field => field.format === 'money' && typeof field.after === 'number' ? { ...field, ...(typeof field.before === 'number' ? { before: field.before * money.scale } : {}), after: field.after * money.scale, ...money.unit } : field) } : plan.review } : {}),
    };
  }

  /** Plans count in hundredths. Currencies without a minor unit are scaled here, so limits and approvals see the real amount. */
  private async accountMoney(act: string): Promise<{ scale: number; unit: { currency?: string } }> {
    const { currency } = await this.client.get<{ currency?: string }>(`act_${act}`, { fields: 'currency' });
    return { scale: currency && OFFSET_ONE_CURRENCIES.has(currency) ? 100 : 1, unit: currency ? { currency } : {} };
  }

  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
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
        return this.adSets.planCreate(act, payload, guard);
      case 'meta_set_ad_set_status':
        return this.planSetStatus(act, payload, 'ad set');
      case 'meta_set_lifetime_budget':
        return this.planSetLifetimeBudget(act, payload);
      case 'meta_api_create':
        return this.planApiCreate(act, payload, guard);
      case 'meta_api_update':
        return this.planApiUpdate(act, payload);
      case 'meta_api_delete':
        return this.planApiDelete(act, payload);
      default:
        if (this.management.supports(op.tool)) return this.management.plan(op);
        if (this.ads.supports(op.tool)) return this.ads.plan(op, guard);
        if (this.abTests.supports(op.tool)) return this.abTests.plan(op);
        if (this.events.supports(op.tool)) return this.events.plan(op);
        return this.conversions.supports(op.tool) ? this.conversions.plan(op) : this.audiences.supports(op.tool) ? this.audiences.plan(op) : this.creatives.plan(op, guard);
    }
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
    if (UNREADABLE_EDGES.test(edge)) {
      throw new AdportError('INVALID_INPUT', `meta: ${edge} can start ads or change budgets that no preview can show. Create campaigns, ad sets and ads with meta_create_campaign, meta_create_ad_set and meta_create_ads, or one at a time with meta_api_create.`);
    }
    requirePlainFieldNames(payload.fields);
    const fields = structuredClone(payload.fields);
    const coercions: string[] = [];
    if (guard.forcePausedCreation && /^(campaigns|adsets|ads)$/.test(edge)) {
      if (fields.status !== 'PAUSED') {
        fields.status = 'PAUSED';
        coercions.push(PAUSED_BY_POLICY);
      }
      pauseNestedSpecs(fields, coercions);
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
    requirePlainFieldNames(payload.fields);
    if (containsMetaBudget(payload.fields)) {
      throw new AdportError('INVALID_INPUT', 'meta: budget updates require a typed budget tool for policy checks');
    }
    // Only rules have these fields and this status.
    if (['execution_spec', 'evaluation_spec', 'schedule_spec'].some((key) => key in payload.fields) || payload.fields.status === 'ENABLED') {
      throw new AdportError('INVALID_INPUT', 'meta: an automated rule can start ads or change budgets that no preview can show. Edit the rule in Meta Ads Manager.');
    }
    if (payload.fields.status === 'DELETED') {
      throw new AdportError('INVALID_INPUT', 'meta: deleting is not an update; use meta_delete_campaign, meta_delete_ad_set, meta_delete_ad or meta_api_delete');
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
      coercions.push(PAUSED_BY_POLICY);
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

/** Batches carry encoded requests, rules and recommendations act later, and a message campaign takes no status. */
const UNREADABLE_EDGES = /^(?:async_batch_requests|asyncadrequestsets|adrules_library|recommendations|message_campaign)(?:\/|$)/;

/** A form can also spell a nested field as `targeting[geo_locations]`. The checks for status and budgets read objects. */
function requirePlainFieldNames(fields: Record<string, unknown>): void {
  const name = Object.keys(fields).find((key) => !/^\w+$/.test(key));
  if (name !== undefined) throw new AdportError('INVALID_INPUT', `meta: field name "${name}" is not supported; pass nested fields as an object`);
}

/** Forms carry objects as JSON text, so Meta reads both the same way. */
function parseJsonText(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** An ad can create its ad set, and an ad set its campaign. */
function pauseNestedSpecs(fields: Record<string, unknown>, coercions: string[], path = 'fields'): void {
  for (const key of ['adset_spec', 'campaign_spec']) {
    if (fields[key] === undefined) continue;
    const spec = parseJsonText(fields[key]);
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new AdportError('INVALID_INPUT', `meta: ${path}.${key} must be an object`);
    const values = spec as Record<string, unknown>;
    fields[key] = values;
    if (values.status !== 'PAUSED') {
      values.status = 'PAUSED';
      coercions.push(`${path}.${key}.status set to PAUSED by policy (paused_creation)`);
    }
    pauseNestedSpecs(values, coercions, `${path}.${key}`);
  }
}

function collectMetaCreateBudgets(fields: Record<string, unknown>): WritePreview['budgetDeltas'] {
  const deltas: WritePreview['budgetDeltas'] = [];
  const visit = (raw: unknown, path: string): void => {
    const value = parseJsonText(raw);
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

function containsMetaBudget(raw: unknown): boolean {
  const value = parseJsonText(raw);
  if (Array.isArray(value)) return value.some(containsMetaBudget);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value as Record<string, unknown>)
    .some(([key, child]) => /budget/i.test(key) || containsMetaBudget(child));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
