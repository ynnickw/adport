import { writePlanFor } from '@adport/core';
import {
  renamePreview,
  creativeStatusAction,
  type MediaResolver,
  creativesOutput,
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
} from '@adport/core';
import { GoogleAdsRestClient, normalizeCustomerId } from './client.js';
import { GoogleAssetService, GOOGLE_ASSET_WRITES } from './assets.js';
import { GoogleAssetLinks, GOOGLE_ASSET_LINK_WRITES } from './asset-links.js';
import { GoogleLabelService, GOOGLE_LABEL_WRITES } from './labels.js';
import { GoogleConversionService, GOOGLE_CONVERSION_WRITES } from './conversions.js';
import { GoogleConversionGoalService, GOOGLE_CONVERSION_GOAL_WRITES } from './conversion-goals.js';
import { GoogleDataManagerService } from './data-manager.js';
import { GoogleExperimentService, GOOGLE_EXPERIMENT_WRITES } from './experiments.js';
import { GooglePerformanceMaxService, GOOGLE_PMAX_WRITES } from './pmax.js';
import { GoogleTargetingService } from './targeting.js';
import { GoogleNegativeKeywordService, GOOGLE_NEGATIVE_KEYWORD_WRITES } from './negative-keywords.js';
import { GoogleKeywordService, GOOGLE_KEYWORD_WRITES, keywordUrlCreateFields } from './keywords.js';
import { changeHistory } from './history.js';
import { GoogleAudiences, GOOGLE_AUDIENCE_WRITES } from './audiences.js';
import { googleCustomerLists } from './customer-lists.js';
import { googleCopies } from './copies.js';

const LEVEL_RESOURCE = {
  account: 'customer',
  campaign: 'campaign',
  ad_group: 'ad_group',
  ad: 'ad_group_ad',
} as const;

/** Base metrics fetched from the API; ratio metrics are derived client-side for consistency. */
const BASE_METRIC_FIELDS: Record<string, string> = {
  spend: 'metrics.cost_micros',
  impressions: 'metrics.impressions',
  clicks: 'metrics.clicks',
  conversions: 'metrics.conversions',
  conversion_value: 'metrics.conversions_value',
};

interface WritePlan extends Omit<WritePreview, 'serverValidated'> {
  serverValidated?: boolean;
  execute: (validateOnly: boolean) => Promise<string[]>;
  resultDetails?: () => unknown;
  resultWarnings?: () => string[];
}

export class GoogleAdsProvider implements AdProvider {
  readonly id = 'google';
  private readonly discoveredLoginCustomerIds = new Map<string, string>();
  readonly assets: GoogleAssetService;
  readonly assetLinks: GoogleAssetLinks;
  readonly labels: GoogleLabelService;
  readonly conversions: GoogleConversionService;
  readonly conversionGoals: GoogleConversionGoalService;
  readonly dataManager: GoogleDataManagerService;
  readonly experiments: GoogleExperimentService;
  readonly performanceMax: GooglePerformanceMaxService;
  readonly targeting: GoogleTargetingService;
  readonly negativeKeywords: GoogleNegativeKeywordService;
  readonly keywords: GoogleKeywordService;
  readonly audiences: GoogleAudiences;
  readonly customerLists: ReturnType<typeof googleCustomerLists>;
  readonly copies: ReturnType<typeof googleCopies>;

  constructor(private readonly client: GoogleAdsRestClient, media?: MediaResolver) {
    this.assets = new GoogleAssetService(client, media);
    this.assetLinks = new GoogleAssetLinks(client, this.assets);
    this.labels = new GoogleLabelService(client);
    this.conversions = new GoogleConversionService(client);
    this.conversionGoals = new GoogleConversionGoalService(client, this.conversions);
    this.dataManager = new GoogleDataManagerService(client, this.conversions);
    this.experiments = new GoogleExperimentService(client);
    this.performanceMax = new GooglePerformanceMaxService(client);
    this.targeting = new GoogleTargetingService(client);
    this.negativeKeywords = new GoogleNegativeKeywordService(client);
    this.keywords = new GoogleKeywordService(client);
    this.audiences = new GoogleAudiences(client);
    this.customerLists = googleCustomerLists(client, this.audiences);
    this.copies = googleCopies(client);
  }

  keywordPlanning(customerId: string, method: 'generateKeywordIdeas' | 'generateKeywordHistoricalMetrics', body: Record<string, unknown>) {
    return this.client.keywordPlanning(customerId, method, body);
  }

  changeHistory(query: Parameters<typeof changeHistory>[1]) {
    return changeHistory(this.client, query);
  }

  fieldMetadata(query: string, pageSize: number, pageToken?: string) {
    return this.client.fieldMetadata(query, pageSize, pageToken);
  }

  async listAds(input: { account_id: string; campaign_id?: string; ad_group_id?: string; limit: number; include_drafts?: boolean }) {
    const cid = normalizeCustomerId(input.account_id);
    const conditions = ["ad_group_ad.status != 'REMOVED'"];
    if (input.campaign_id) conditions.push(`campaign.id = ${input.campaign_id}`);
    if (input.ad_group_id) conditions.push(`ad_group.id = ${input.ad_group_id}`);
    const rows = await this.client.search(cid,
      `SELECT campaign.id, ad_group.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.status, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions FROM ad_group_ad WHERE ${conditions.join(' AND ')} LIMIT ${input.limit + 1}`,
      { maxRows: input.limit + 1, includeDrafts: input.include_drafts });
    const textAssets = (value: unknown): string[] => Array.isArray(value)
      ? value.flatMap(item => item && typeof item === 'object' && 'text' in item && typeof item.text === 'string' ? [item.text] : []) : [];
    return creativesOutput.parse({
      truncated: rows.length > input.limit,
      creatives: rows.slice(0, input.limit).map(row => {
        const groupAd = row.adGroupAd as { ad?: { id?: string; name?: string; type?: string; finalUrls?: string[]; responsiveSearchAd?: { headlines?: unknown[]; descriptions?: unknown[] } }; status?: string };
        const ad = groupAd.ad;
        if (!ad?.id) throw new AdportError('PROVIDER_ERROR', 'google: ad response is missing its identifier');
        const adGroupId = String((row.adGroup as { id?: string })?.id ?? '');
        if (!/^\d+$/.test(adGroupId)) throw new AdportError('PROVIDER_ERROR', 'google: ad response is missing its ad-group identifier');
        const headlines = textAssets(ad.responsiveSearchAd?.headlines);
        return {
          id: ad.id, provider: this.id, account_id: cid, ad_group_id: adGroupId,
          campaign_id: String((row.campaign as { id?: string })?.id ?? ''),
          name: ad.name || headlines[0] || `Ad ${ad.id}`, type: ad.type ?? 'UNKNOWN', status: groupAd.status,
          headlines, descriptions: textAssets(ad.responsiveSearchAd?.descriptions),
          landing_urls: (ad.finalUrls ?? []).filter(url => { try { const parsed = new URL(url); return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password; } catch { return false; } }),
          media: [],
          actions: ['ENABLED', 'PAUSED'].includes(groupAd.status ?? '')
            ? [creativeStatusAction('google_set_ad_status', { account_id: cid, ad_group_id: adGroupId, ad_id: ad.id }, groupAd.status!, ['ENABLED', 'PAUSED']),
              ...(ad.type === 'RESPONSIVE_SEARCH_AD' ? [{
                label: 'Edit ad copy', tool: 'google_update_responsive_search_ad', arguments: { account_id: cid, ad_group_id: adGroupId, ad_id: ad.id },
                fields: [
                  { key: 'headlines', label: 'Headlines (one per line)', type: 'text_list', value: headlines },
                  { key: 'descriptions', label: 'Descriptions (one per line)', type: 'text_list', value: textAssets(ad.responsiveSearchAd?.descriptions) },
                  { key: 'final_urls', label: 'Landing pages (one per line)', type: 'url_list', value: ad.finalUrls ?? [] },
                ],
              }] : []),
            ] : [],
        };
      }),
    });
  }

  capabilities(): ProviderCapabilities {
    return { serverDryRun: true };
  }

  standardActions(): StandardActions {
    return {
      pauseCampaign: (accountId, campaignId) => ({
        tool: 'google_set_campaign_status',
        input: { account_id: accountId, campaign_id: campaignId, status: 'PAUSED' },
      }),
    };
  }

  async listAccounts(): Promise<Account[]> {
    const ids = await this.client.listAccessibleCustomers();
    const directlyAccessible = new Set(ids);
    const accounts = new Map<string, Account>();
    const managers: string[] = [];
    for (const id of ids) {
      try {
        const rows = await this.client.search(
          id,
          'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.status, customer.manager FROM customer LIMIT 1',
          { maxRows: 1, loginCustomerId: id },
        );
        const customer = (rows[0]?.customer ?? {}) as {
          descriptiveName?: string;
          currencyCode?: string;
          status?: string;
          manager?: boolean;
        };
        if (customer.manager) managers.push(id);
        else accounts.set(id, {
          provider: this.id, id, name: customer.descriptiveName ?? `(account ${id})`,
          currency: customer.currencyCode, status: customer.status,
        });
      } catch {
        accounts.set(id, { provider: this.id, id, name: '(details unavailable)', status: 'UNKNOWN' });
      }
    }

    for (const rootManagerId of managers) {
      const pending = [rootManagerId];
      const visited = new Set<string>();
      while (pending.length > 0) {
        const managerId = pending.shift()!;
        if (visited.has(managerId)) continue;
        visited.add(managerId);
        const rows = await this.client.search(
          managerId,
          'SELECT customer_client.client_customer, customer_client.id, customer_client.level, customer_client.manager, customer_client.descriptive_name, customer_client.currency_code, customer_client.status FROM customer_client WHERE customer_client.level <= 1',
          { maxRows: 10_000, loginCustomerId: rootManagerId },
        );
        for (const row of rows) {
          const customer = (row.customerClient ?? {}) as {
            clientCustomer?: string;
            id?: string | number;
            level?: number | string;
            manager?: boolean;
            descriptiveName?: string;
            currencyCode?: string;
            status?: string;
          };
          if (Number(customer.level ?? 0) === 0) continue;
          const customerId = customer.clientCustomer?.replace('customers/', '') ?? String(customer.id ?? '');
          if (!/^\d{10}$/.test(customerId)) continue;
          if (customer.manager) {
            pending.push(customerId);
            continue;
          }
          if (!directlyAccessible.has(customerId)) {
            this.discoveredLoginCustomerIds.set(customerId, rootManagerId);
            this.client.setLoginCustomerId(customerId, rootManagerId);
          }
          if (!accounts.has(customerId)) accounts.set(customerId, {
            provider: this.id,
            id: customerId,
            name: customer.descriptiveName ?? `(account ${customerId})`,
            currency: customer.currencyCode,
            status: customer.status,
          });
        }
      }
    }
    return [...accounts.values()];
  }

  /** Manager headers discovered for client accounts during account listing. */
  loginCustomerIds(): Record<string, string> {
    return Object.fromEntries(this.discoveredLoginCustomerIds);
  }

  async report(query: NormalizedQuery): Promise<Report> {
    const range = resolveDateRange(query.dateRange);
    const resource = LEVEL_RESOURCE[query.level];
    const accountIds =
      query.accountIds ??
      (await this.listAccounts()).filter((a) => !a.status?.includes('manager')).map((a) => a.id);

    const baseMetrics = new Set<string>();
    for (const metric of query.metrics) {
      const field = BASE_METRIC_FIELDS[metric];
      if (field) baseMetrics.add(field);
    }
    // Ratio metrics need their inputs.
    const wants = (m: MetricName) => query.metrics.includes(m);
    if (wants('ctr')) ['metrics.clicks', 'metrics.impressions'].forEach((f) => baseMetrics.add(f));
    if (wants('cpc') || wants('cpa') || wants('cpm') || wants('roas')) baseMetrics.add('metrics.cost_micros');
    if (wants('cpc')) baseMetrics.add('metrics.clicks');
    if (wants('cpm')) baseMetrics.add('metrics.impressions');
    if (wants('cpa')) baseMetrics.add('metrics.conversions');
    if (wants('roas')) baseMetrics.add('metrics.conversions_value');

    const entityFields = {
      account: ['customer.id', 'customer.descriptive_name', 'customer.status'],
      campaign: ['campaign.id', 'campaign.name', 'campaign.status'],
      ad_group: ['ad_group.id', 'ad_group.name', 'ad_group.status', 'campaign.name'],
      ad: ['ad_group_ad.ad.id', 'ad_group_ad.status', 'ad_group.name'],
    }[query.level];

    const gaql =
      `SELECT ${[...entityFields, ...baseMetrics].join(', ')} FROM ${resource} ` +
      `WHERE segments.date BETWEEN '${range.start}' AND '${range.end}' ` +
      `PARAMETERS omit_unselected_resource_names=true`;

    const rows: ReportRow[] = [];
    for (const accountId of accountIds) {
      const results = await this.client.search(accountId, gaql, { maxRows: query.limit ?? 1000 });
      for (const row of results) {
        rows.push(this.toReportRow(row, accountId, query));
      }
    }
    return { rows };
  }

  private toReportRow(row: Record<string, unknown>, accountId: string, query: NormalizedQuery): ReportRow {
    const metricsRaw = (row.metrics ?? {}) as Record<string, string | number>;
    const num = (key: string) => Number(metricsRaw[key] ?? 0);
    const spend = num('costMicros') / 1_000_000;
    const impressions = num('impressions');
    const clicks = num('clicks');
    const conversions = num('conversions');
    const conversionValue = num('conversionsValue');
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

    let entity: ReportRow['entity'];
    switch (query.level) {
      case 'account': {
        const customer = (row.customer ?? {}) as { id?: string; descriptiveName?: string; status?: string };
        entity = { level: 'account', id: String(customer.id ?? accountId), name: customer.descriptiveName ?? accountId, status: customer.status };
        break;
      }
      case 'campaign': {
        const campaign = (row.campaign ?? {}) as { id?: string; name?: string; status?: string };
        entity = { level: 'campaign', id: String(campaign.id ?? ''), name: campaign.name ?? '', status: campaign.status };
        break;
      }
      case 'ad_group': {
        const adGroup = (row.adGroup ?? {}) as { id?: string; name?: string; status?: string };
        entity = { level: 'ad_group', id: String(adGroup.id ?? ''), name: adGroup.name ?? '', status: adGroup.status };
        break;
      }
      case 'ad': {
        const adGroupAd = (row.adGroupAd ?? {}) as { ad?: { id?: string }; status?: string };
        entity = { level: 'ad', id: String(adGroupAd.ad?.id ?? ''), name: `ad ${adGroupAd.ad?.id ?? '?'}`, status: adGroupAd.status };
        break;
      }
    }
    return {
      provider: this.id,
      accountId,
      entity,
      metrics: Object.fromEntries(query.metrics.map((m) => [m, all[m]])),
    };
  }

  async gaqlSearch(input: {
    customer_id: string;
    resource: string;
    fields: string[];
    conditions?: string[];
    order_by?: string[];
    limit?: number;
    include_drafts?: boolean;
  }): Promise<Array<Record<string, unknown>>> {
    const limit = Math.min(input.limit ?? 200, 10_000);
    let query = `SELECT ${input.fields.join(', ')} FROM ${input.resource}`;
    if (input.conditions?.length) query += ` WHERE ${input.conditions.join(' AND ')}`;
    if (input.order_by?.length) query += ` ORDER BY ${input.order_by.join(', ')}`;
    query += ` LIMIT ${limit} PARAMETERS omit_unselected_resource_names=true`;
    return this.client.search(input.customer_id, query, { maxRows: limit, includeDrafts: input.include_drafts });
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
    await plan.execute(true); // server-side dry run that throws on invalid operations
    return {
      summary: plan.summary,
      changes: plan.changes,
      coercions: plan.coercions,
      budgetDeltas: plan.budgetDeltas,
      ...(plan.fieldChanges ? { fieldChanges: plan.fieldChanges } : {}),
      ...(plan.notes ? { notes: plan.notes } : {}),
      ...(plan.review ? { review: plan.review } : {}),
      serverValidated: plan.serverValidated ?? true,
    };
  }

  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
    const resourceIds = await plan.execute(false);
    return { applied: true, resourceIds, ...(plan.resultDetails ? { details: plan.resultDetails() } : {}), ...(plan.resultWarnings ? { warnings: plan.resultWarnings() } : {}) };
  }

  // ---- write planning ------------------------------------------------------

  private async plan(op: WriteOperation, guard: WriteGuard): Promise<WritePlan> {
    if (GOOGLE_ASSET_WRITES.has(op.tool)) return this.assets.plan(op);
    if (GOOGLE_ASSET_LINK_WRITES.has(op.tool)) return this.assetLinks.plan(op, guard);
    if (GOOGLE_LABEL_WRITES.has(op.tool)) return this.labels.plan(op);
    if (GOOGLE_CONVERSION_WRITES.has(op.tool)) return this.conversions.plan(op);
    if (GOOGLE_CONVERSION_GOAL_WRITES.has(op.tool)) return this.conversionGoals.plan(op);
    if (op.tool === 'google_ingest_conversion_events') return this.dataManager.plan(op);
    if (GOOGLE_EXPERIMENT_WRITES.has(op.tool)) return this.experiments.plan(op, guard);
    if (GOOGLE_PMAX_WRITES.has(op.tool)) return this.performanceMax.plan(op, guard);
    if (op.tool === 'google_update_targeting') return this.targeting.plan(op);
    if (GOOGLE_NEGATIVE_KEYWORD_WRITES.has(op.tool)) return this.negativeKeywords.plan(op);
    if (GOOGLE_KEYWORD_WRITES.has(op.tool)) return this.keywords.plan(op);
    if (GOOGLE_AUDIENCE_WRITES.has(op.tool)) return this.audiences.plan(op);
    const cid = normalizeCustomerId(op.accountId);
    // Tool input was already zod-validated at the registry boundary.
    const payload = op.payload as never;
    switch (op.tool) {
      case 'google_create_campaign':
        return this.planCreateCampaign(cid, payload, guard);
      case 'google_set_campaign_status':
        return this.planSetCampaignStatus(cid, payload);
      case 'google_set_campaign_schedule':
        return this.planSetCampaignSchedule(cid, payload);
      case 'google_rename_campaign':
        return this.planRename(cid, 'campaign', op.payload.campaign_id as string, op.payload.name as string);
      case 'google_rename_ad_group':
        return this.planRename(cid, 'ad_group', op.payload.ad_group_id as string, op.payload.name as string);
      case 'google_set_budget':
        return this.planSetBudget(cid, payload);
      case 'google_create_ad_group':
        return this.planCreateAdGroup(cid, payload);
      case 'google_remove_entity':
        return this.planRemoveEntity(cid, payload);
      case 'google_set_ad_group_status':
        return this.planSetAdGroupStatus(cid, payload);
      case 'google_add_keywords':
        return this.planAddKeywords(cid, payload);
      case 'google_set_keyword_status':
        return this.planSetKeywordStatus(cid, payload);
      case 'google_set_ad_status':
        return this.planSetAdStatus(cid, payload);
      case 'google_update_responsive_search_ad':
        return this.planUpdateRsa(cid, payload);
      case 'google_remove_keywords':
        return this.planRemoveKeywords(cid, payload);
      case 'google_create_responsive_search_ad':
        return this.planCreateRsa(cid, payload, guard);
      case 'google_set_bid_ceiling':
        return this.planSetBidCeiling(cid, payload);
      case 'google_set_bidding_strategy':
        return this.planSetBiddingStrategy(cid, payload);
      case 'google_api_create':
        return this.planApiCreate(cid, payload, guard);
      case 'google_api_update':
        return this.planApiUpdate(cid, payload);
      case 'google_api_remove':
        return this.planApiRemove(cid, payload);
      default:
        throw new AdportError('PROVIDER_ERROR', `google: unsupported write tool ${op.tool}`);
    }
  }

  private async planApiCreate(
    cid: string,
    payload: { service: string; creates: Array<Record<string, unknown>> },
    guard: WriteGuard,
  ): Promise<WritePlan> {
    const service = validateGoogleService(payload.service);
    const creates = structuredClone(payload.creates);
    validateCustomerReferences(creates, cid);
    const coercions: string[] = [];
    if (guard.forcePausedCreation && ['campaigns', 'adGroups', 'adGroupAds', 'assetGroups'].includes(service)) {
      for (const [index, create] of creates.entries()) {
        if (create.status !== 'PAUSED') {
          create.status = 'PAUSED';
          coercions.push(`creates[${index}].status coerced to PAUSED by policy (paused_creation)`);
        }
      }
    }
    const budgetDeltas = service === 'campaignBudgets' ? collectGoogleBudgetCreates(creates) : [];
    const operations = creates.map((create) => ({ create }));
    return {
      summary: `Create ${creates.length} Google Ads ${service} resource(s)`,
      changes: creates.map((create) => `+ ${service} ${JSON.stringify(create)}`),
      coercions,
      budgetDeltas,
      execute: async (validateOnly) => {
        const result = await this.client.mutate(cid, service, operations, { validateOnly });
        return (result.results ?? []).flatMap((item) => item.resourceName ? [item.resourceName] : []);
      },
    };
  }

  private async planApiUpdate(
    cid: string,
    payload: { service: string; updates: Array<{ update: Record<string, unknown>; update_mask: string }> },
  ): Promise<WritePlan> {
    const service = validateGoogleService(payload.service);
    if (service === 'campaignBudgets' || payload.updates.some((item) => /budget/i.test(item.update_mask))) {
      throw new AdportError(
        'INVALID_INPUT',
        'google: budget updates require google_set_budget so the current and proposed values can be policy-checked',
      );
    }
    validateCustomerReferences(payload.updates, cid);
    const operations = payload.updates.map((item) => ({ update: item.update, updateMask: item.update_mask }));
    return {
      summary: `Update ${operations.length} Google Ads ${service} resource(s)`,
      changes: payload.updates.map((item) => `~ ${service} mask=${item.update_mask} ${JSON.stringify(item.update)}`),
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const result = await this.client.mutate(cid, service, operations, { validateOnly });
        return (result.results ?? []).flatMap((item) => item.resourceName ? [item.resourceName] : []);
      },
    };
  }

  private async planApiRemove(
    cid: string,
    payload: { service: string; resource_names: string[] },
  ): Promise<WritePlan> {
    const service = validateGoogleService(payload.service);
    validateCustomerReferences(payload.resource_names, cid);
    const operations = payload.resource_names.map((remove) => ({ remove }));
    return {
      summary: `Permanently remove ${operations.length} Google Ads ${service} resource(s)`,
      changes: payload.resource_names.map((name) => `- ${name}`),
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const result = await this.client.mutate(cid, service, operations, { validateOnly });
        return (result.results ?? []).map((item, index) => item.resourceName ?? payload.resource_names[index]!);
      },
    };
  }

  private async planCreateCampaign(
    cid: string,
    payload: {
      name: string; daily_budget_micros: number; channel_type?: string; status?: string;
      bidding_strategy?: 'MANUAL_CPC' | 'MAXIMIZE_CLICKS' | 'MAXIMIZE_CONVERSIONS' | 'MAXIMIZE_CONVERSION_VALUE';
      search_partners?: boolean; display_expansion?: boolean;
      location_ids?: string[]; language_ids?: string[]; location_presence_only?: boolean;
      start_time?: string; end_time?: string;
    },
    guard: WriteGuard,
  ): Promise<WritePlan> {
    const start = campaignTime(payload.start_time, '00:00:00');
    const end = campaignTime(payload.end_time, '23:59:59');
    if (start && end && localMs(end) <= localMs(start)) throw new AdportError('INVALID_INPUT', 'google: campaign must end after it starts');
    const coercions: string[] = [];
    let status = payload.status ?? 'ENABLED';
    if (guard.forcePausedCreation && status === 'ENABLED') {
      status = 'PAUSED';
      coercions.push('status coerced to PAUSED by policy (paused_creation)');
    }
    const channelType = payload.channel_type ?? 'SEARCH';
    if (channelType === 'SEARCH' && payload.language_ids?.length) throw new AdportError('INVALID_INPUT', 'google: Search no longer supports manual language criteria. Omit language_ids; matching uses creative/landing-page language and user preferences. Existing legacy language criteria can only be removed.');
    if (channelType === 'PERFORMANCE_MAX') throw new AdportError('INVALID_INPUT', 'google: use google_create_performance_max_campaign to create the complete campaign, brand assets and asset-group hierarchy atomically');
    if (channelType !== 'SEARCH' && (payload.search_partners !== undefined || payload.display_expansion !== undefined)) {
      throw new AdportError('INVALID_INPUT', 'search_partners and display_expansion require a SEARCH campaign');
    }
    const strategy = payload.bidding_strategy ?? 'MANUAL_CPC';
    const strategyField = { MANUAL_CPC: 'manualCpc', MAXIMIZE_CLICKS: 'targetSpend', MAXIMIZE_CONVERSIONS: 'maximizeConversions', MAXIMIZE_CONVERSION_VALUE: 'maximizeConversionValue' }[strategy];
    const budgetTempResource = `customers/${cid}/campaignBudgets/-1`;
    const campaignTempResource = `customers/${cid}/campaigns/-2`;
    const mutateOperations: Array<Record<string, unknown>> = [
      {
        campaignBudgetOperation: {
          create: {
            resourceName: budgetTempResource,
            name: `Budget for ${payload.name} (${Date.now()})`,
            amountMicros: String(payload.daily_budget_micros),
            deliveryMethod: 'STANDARD',
            explicitlyShared: false,
          },
        },
      },
      {
        campaignOperation: {
          create: {
            resourceName: campaignTempResource,
            name: payload.name,
            status,
            advertisingChannelType: channelType,
            containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
            [strategyField]: {},
            ...(channelType === 'SEARCH' ? { networkSettings: {
              targetGoogleSearch: true,
              targetSearchNetwork: payload.search_partners ?? false,
              targetContentNetwork: payload.display_expansion ?? false,
              targetPartnerSearchNetwork: false,
            } } : {}),
            ...(payload.location_ids?.length ? { geoTargetTypeSetting: {
              positiveGeoTargetType: payload.location_presence_only === false ? 'PRESENCE_OR_INTEREST' : 'PRESENCE',
            } } : {}),
            campaignBudget: budgetTempResource,
            ...(start ? { startDateTime: start } : {}),
            ...(end ? { endDateTime: end } : {}),
          },
        },
      },
    ];
    for (const locationId of new Set(payload.location_ids ?? [])) {
      mutateOperations.push({ campaignCriterionOperation: { create: { campaign: campaignTempResource, location: { geoTargetConstant: `geoTargetConstants/${locationId}` } } } });
    }
    for (const languageId of new Set(payload.language_ids ?? [])) {
      mutateOperations.push({ campaignCriterionOperation: { create: { campaign: campaignTempResource, language: { languageConstant: `languageConstants/${languageId}` } } } });
    }
    return {
      summary: `Create ${channelType} campaign "${payload.name}" (${status}), daily budget ${payload.daily_budget_micros} micros`,
      changes: [
        `+ campaign_budget ${payload.daily_budget_micros} micros/day (not shared)`,
        `+ campaign "${payload.name}" status=${status} channel=${channelType} bidding=${strategy}`,
        ...(channelType === 'SEARCH' ? [`+ networks Google Search; search partners=${payload.search_partners ?? false}; Display expansion=${payload.display_expansion ?? false}`] : []),
        `+ locations ${payload.location_ids?.join(', ') ?? 'unrestricted'}${payload.location_ids?.length ? ` (${payload.location_presence_only === false ? 'presence or interest' : 'presence only'})` : ''}`,
        `+ languages ${payload.language_ids?.join(', ') ?? 'unrestricted'}`,
        ...(start || end ? [`+ dates ${start ?? 'start when enabled'} to ${end ?? 'no end date'} (account time zone)`] : []),
      ],
      coercions,
      budgetDeltas: [{ target: `new campaign "${payload.name}" daily budget`, toMicros: payload.daily_budget_micros }],
      execute: async (validateOnly) => {
        const res = await this.client.googleAdsMutate(cid, mutateOperations, { validateOnly });
        return (res.mutateOperationResponses ?? [])
          .flatMap((r) => Object.values(r).map((v) => v.resourceName))
          .filter((r): r is string => Boolean(r));
      },
    };
  }

  private async planSetCampaignStatus(
    cid: string,
    payload: { campaign_id: string; status: 'ENABLED' | 'PAUSED' },
  ): Promise<WritePlan> {
    const current = await this.lookupCampaign(cid, payload.campaign_id);
    const resourceName = `customers/${cid}/campaigns/${payload.campaign_id}`;
    return {
      summary: `Set campaign "${current.name}" status ${current.status} → ${payload.status}`,
      changes: [`~ campaign ${payload.campaign_id} status ${current.status} → ${payload.status}`],
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(
          cid,
          'campaigns',
          [{ update: { resourceName, status: payload.status }, updateMask: 'status' }],
          { validateOnly },
        );
        return (res.results ?? []).map((r) => r.resourceName ?? resourceName);
      },
    };
  }

  private async planRemoveEntity(
    cid: string,
    payload: { entity: 'campaign' | 'ad_group' | 'ad'; resource_id: string; ad_group_id?: string },
  ): Promise<WritePlan> {
    const { entity, resource_id: id } = payload;
    const target = {
      campaign: { service: 'campaigns', resourceName: `customers/${cid}/campaigns/${id}`,
        query: `SELECT campaign.resource_name, campaign.name, campaign.status, campaign.experiment_type, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${id} LIMIT 1` },
      ad_group: { service: 'adGroups', resourceName: `customers/${cid}/adGroups/${id}`,
        query: `SELECT ad_group.resource_name, ad_group.name, ad_group.status, campaign.name, campaign.status FROM ad_group WHERE ad_group.id = ${id} LIMIT 1` },
      ad: { service: 'adGroupAds', resourceName: `customers/${cid}/adGroupAds/${payload.ad_group_id}~${id}`,
        query: `SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group.name, campaign.name FROM ad_group_ad WHERE ad_group.id = ${payload.ad_group_id} AND ad_group_ad.ad.id = ${id} LIMIT 1` },
    }[entity];
    const label = entity.replace('_', ' ');
    const [row] = await this.client.search(cid, target.query, { maxRows: 1, includeDrafts: true });
    const current = { campaign: row?.campaign, ad_group: row?.adGroup, ad: row?.adGroupAd }[entity] as
      { resourceName?: string; name?: string; status?: string; experimentType?: string } | undefined;
    if (current?.resourceName !== target.resourceName || current.status === 'REMOVED') {
      throw new AdportError('INVALID_INPUT', `google: ${label} ${id} was not found in the selected account, or has already been removed`);
    }
    if (entity === 'campaign' && (current.experimentType ?? 'BASE') !== 'BASE') {
      throw new AdportError('INVALID_INPUT', 'google: this campaign belongs to an experiment; use google_end_experiment or google_remove_experiment');
    }
    const name = current.name ? ` "${current.name}"` : ` ${id}`;
    const ownBudget = entity === 'campaign' && (row?.campaignBudget as { explicitlyShared?: boolean } | undefined)?.explicitlyShared === false;
    return {
      summary: `Permanently delete Google Ads ${label}${name}`,
      changes: [`- ${label} ${id}${current.name ? ` "${current.name}"` : ''} (${current.status ?? 'status unknown'})`],
      notes: [
        ...(entity === 'ad' ? [] : [`Everything in this ${label} stops running with it.`]),
        ...(ownBudget ? ['Google also removes its budget, which no other campaign uses.'] : []),
        'Google cannot restore it. Past results stay in reports.',
      ],
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const result = await this.client.mutate(cid, target.service, [{ remove: target.resourceName }], { validateOnly });
        return (result.results ?? []).map((item) => item.resourceName ?? target.resourceName);
      },
    };
  }

  private async planSetCampaignSchedule(
    cid: string,
    payload: { campaign_id: string; start_time?: string; end_time?: string | null },
  ): Promise<WritePlan> {
    const resourceName = `customers/${cid}/campaigns/${payload.campaign_id}`;
    const rows = await this.client.search(
      cid,
      `SELECT campaign.name, campaign.status, campaign.start_date_time, campaign.end_date_time, customer.time_zone FROM campaign WHERE campaign.id = ${payload.campaign_id} LIMIT 1`,
      { maxRows: 1, includeDrafts: true },
    );
    const campaign = rows[0]?.campaign as { name?: string; status?: string; startDateTime?: string; endDateTime?: string } | undefined;
    if (!campaign) throw new AdportError('PROVIDER_ERROR', `google: campaign ${payload.campaign_id} not found in account ${cid}`);
    const timeZone = (rows[0]?.customer as { timeZone?: string } | undefined)?.timeZone ?? 'UTC';
    const start = campaignTime(payload.start_time, '00:00:00');
    const end = campaignTime(payload.end_time, '23:59:59');
    return {
      summary: `Change dates of campaign "${campaign.name ?? payload.campaign_id}" (${timeZone})`,
      changes: scheduleChanges({
        provider: 'google', entity: `campaign ${payload.campaign_id}`, active: campaign.status === 'ENABLED',
        current: { start: campaign.startDateTime, end: campaign.endDateTime }, change: { start, end },
        time: localMs, now: localMs(new Date().toLocaleString('sv-SE', { timeZone })),
      }),
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(
          cid,
          'campaigns',
          [{
            // A masked field without a value is cleared, which removes the end date.
            update: { resourceName, ...(start ? { startDateTime: start } : {}), ...(end ? { endDateTime: end } : {}) },
            updateMask: [...(start ? ['start_date_time'] : []), ...(end === undefined ? [] : ['end_date_time'])].join(','),
          }],
          { validateOnly },
        );
        return (res.results ?? []).map((r) => r.resourceName ?? resourceName);
      },
    };
  }

  private async planRename(cid: string, entity: 'campaign' | 'ad_group', id: string, name: string): Promise<WritePlan> {
    const service = entity === 'campaign' ? 'campaigns' : 'adGroups', label = entity === 'campaign' ? 'campaign' : 'ad group';
    const resourceName = `customers/${cid}/${service}/${id}`;
    const rows = await this.client.search(cid, `SELECT ${entity}.id, ${entity}.name FROM ${entity} WHERE ${entity}.id = ${id} LIMIT 1`, { maxRows: 1, includeDrafts: true });
    const current = rows[0]?.[entity === 'campaign' ? 'campaign' : 'adGroup'] as { name?: string } | undefined;
    if (!current) throw new AdportError('PROVIDER_ERROR', `google: ${label} ${id} not found in account ${cid}`);
    return {
      ...renamePreview({ provider: 'google', platform: 'Google Ads', label, id, before: current.name, name }),
      execute: async (validateOnly) => {
        const result = await this.client.mutate(cid, service, [{ update: { resourceName, name }, updateMask: 'name' }], { validateOnly });
        return (result.results ?? []).map((row) => row.resourceName ?? resourceName);
      },
    };
  }

  private async planSetBudget(
    cid: string,
    payload: { campaign_id: string; daily_budget_micros: number },
  ): Promise<WritePlan> {
    const current = await this.lookupCampaign(cid, payload.campaign_id);
    const changes = [
      `~ campaign_budget ${current.budgetResource} amount ${current.budgetMicros} → ${payload.daily_budget_micros}`,
    ];
    if (current.budgetShared) {
      changes.push('! this budget is SHARED. The change affects every campaign using it');
    }
    return {
      summary: `Change "${current.name}" daily budget ${current.budgetMicros} → ${payload.daily_budget_micros} micros`,
      changes,
      coercions: [],
      budgetDeltas: [
        {
          target: `campaign "${current.name}" daily budget`,
          resource: current.budgetResource,
          fromMicros: current.budgetMicros,
          toMicros: payload.daily_budget_micros,
        },
      ],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(
          cid,
          'campaignBudgets',
          [
            {
              update: {
                resourceName: current.budgetResource,
                amountMicros: String(payload.daily_budget_micros),
              },
              updateMask: 'amount_micros',
            },
          ],
          { validateOnly },
        );
        return (res.results ?? []).map((r) => r.resourceName ?? current.budgetResource);
      },
    };
  }

  private async planCreateAdGroup(
    cid: string,
    payload: { campaign_id: string; name: string; cpc_bid_micros?: number },
  ): Promise<WritePlan> {
    const campaign = await this.lookupCampaign(cid, payload.campaign_id);
    const create: Record<string, unknown> = {
      name: payload.name,
      campaign: `customers/${cid}/campaigns/${payload.campaign_id}`,
      status: 'ENABLED',
      type: 'SEARCH_STANDARD',
    };
    if (payload.cpc_bid_micros) create.cpcBidMicros = String(payload.cpc_bid_micros);
    return {
      summary: `Create ad group "${payload.name}" in campaign "${campaign.name}"`,
      changes: [`+ ad_group "${payload.name}" in campaign ${payload.campaign_id} (ENABLED, inherits campaign state)`],
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(cid, 'adGroups', [{ create }], { validateOnly });
        return (res.results ?? []).map((r) => r.resourceName ?? '');
      },
    };
  }

  private async planSetAdGroupStatus(
    cid: string,
    payload: { ad_group_id: string; status: 'ENABLED' | 'PAUSED' },
  ): Promise<WritePlan> {
    const resourceName = `customers/${cid}/adGroups/${payload.ad_group_id}`;
    return {
      summary: `Set ad group ${payload.ad_group_id} status → ${payload.status}`,
      changes: [`~ ad_group ${payload.ad_group_id} status → ${payload.status}`],
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(
          cid,
          'adGroups',
          [{ update: { resourceName, status: payload.status }, updateMask: 'status' }],
          { validateOnly },
        );
        return (res.results ?? []).map((r) => r.resourceName ?? resourceName);
      },
    };
  }

  private async planAddKeywords(
    cid: string,
    payload: { ad_group_id: string; keywords: Array<{ text: string; match_type: string; final_urls?: string[]; final_mobile_urls?: string[]; tracking_url_template?: string; final_url_suffix?: string }>; negative?: boolean },
  ): Promise<WritePlan> {
    const urls = payload.keywords.map(keywordUrlCreateFields);
    if (payload.negative && urls.some(fields => Object.keys(fields).length)) {
      throw new AdportError('INVALID_INPUT', 'google: negative keywords cannot have final URLs, tracking templates or URL suffixes');
    }
    const operations = payload.keywords.map((kw, index) => ({
      create: {
        adGroup: `customers/${cid}/adGroups/${payload.ad_group_id}`,
        status: 'ENABLED',
        negative: payload.negative ?? false,
        keyword: { text: kw.text, matchType: kw.match_type },
        ...urls[index],
      },
    }));
    const kind = payload.negative ? 'negative keywords' : 'keywords';
    return {
      summary: `Add ${payload.keywords.length} ${kind} to ad group ${payload.ad_group_id}`,
      changes: payload.keywords.map((kw) => `+ ${payload.negative ? 'negative ' : ''}keyword [${kw.match_type}] "${kw.text}"${kw.final_urls?.length ? ` → ${kw.final_urls.join(', ')}` : ''}${kw.final_mobile_urls?.length ? ` (mobile ${kw.final_mobile_urls.join(', ')})` : ''}${kw.tracking_url_template ? ` tracking ${kw.tracking_url_template}` : ''}${kw.final_url_suffix ? ` suffix ${kw.final_url_suffix}` : ''}`),
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(cid, 'adGroupCriteria', operations, { validateOnly });
        return (res.results ?? []).map((r) => r.resourceName ?? '');
      },
    };
  }

  private async planSetKeywordStatus(
    cid: string,
    payload: { ad_group_id: string; criterion_id: string; status: 'ENABLED' | 'PAUSED' },
  ): Promise<WritePlan> {
    const resourceName = `customers/${cid}/adGroupCriteria/${payload.ad_group_id}~${payload.criterion_id}`;
    return {
      summary: `Set keyword criterion ${payload.criterion_id} status → ${payload.status}`,
      changes: [`~ ad_group_criterion ${payload.ad_group_id}~${payload.criterion_id} status → ${payload.status}`],
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(
          cid,
          'adGroupCriteria',
          [{ update: { resourceName, status: payload.status }, updateMask: 'status' }],
          { validateOnly },
        );
        return (res.results ?? []).map((r) => r.resourceName ?? resourceName);
      },
    };
  }

  private async planRemoveKeywords(
    cid: string,
    payload: { ad_group_id: string; criterion_ids: string[] },
  ): Promise<WritePlan> {
    const resourceNames = payload.criterion_ids.map(
      (id) => `customers/${cid}/adGroupCriteria/${payload.ad_group_id}~${id}`,
    );
    return {
      summary: `PERMANENTLY remove ${resourceNames.length} keyword criteria from ad group ${payload.ad_group_id}`,
      changes: resourceNames.map((r) => `- ${r}`),
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(
          cid,
          'adGroupCriteria',
          resourceNames.map((remove) => ({ remove })),
          { validateOnly },
        );
        return (res.results ?? []).map((r) => r.resourceName ?? '');
      },
    };
  }

  private async planSetAdStatus(
    cid: string,
    payload: { ad_group_id: string; ad_id: string; status: 'ENABLED' | 'PAUSED' },
  ): Promise<WritePlan> {
    const resourceName = `customers/${cid}/adGroupAds/${payload.ad_group_id}~${payload.ad_id}`;
    const rows = await this.client.search(cid,
      `SELECT ad_group_ad.resource_name, ad_group_ad.status FROM ad_group_ad WHERE ad_group.id = ${payload.ad_group_id} AND ad_group_ad.ad.id = ${payload.ad_id} LIMIT 2`,
      { maxRows: 2, includeDrafts: true });
    const current = rows[0]?.adGroupAd as { resourceName?: string; status?: string } | undefined;
    if (rows.length !== 1 || current?.resourceName !== resourceName || current.status === 'REMOVED') {
      throw new AdportError('INVALID_INPUT', 'google: ad was not found in the selected account and ad group, or has been removed');
    }
    return {
      summary: `Set ad ${payload.ad_id} status ${current.status ?? 'unknown'} → ${payload.status}`,
      changes: [`~ ad ${payload.ad_id} status ${current.status ?? 'unknown'} → ${payload.status}`],
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const result = await this.client.mutate(cid, 'adGroupAds', [
          { update: { resourceName, status: payload.status }, updateMask: 'status' },
        ], { validateOnly });
        return (result.results ?? []).map(item => item.resourceName ?? resourceName);
      },
    };
  }

  private async planUpdateRsa(
    cid: string,
    payload: { ad_group_id: string; ad_id: string; headlines?: string[]; descriptions?: string[]; final_urls?: string[]; path1?: string; path2?: string },
  ): Promise<WritePlan> {
    type TextAsset = { text: string; pinnedField?: string };
    type Ad = { id: string; type: string; finalUrls?: string[]; responsiveSearchAd?: { headlines?: TextAsset[]; descriptions?: TextAsset[]; path1?: string; path2?: string } };
    const rows = await this.client.search(cid,
      `SELECT ad_group_ad.resource_name, ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad.responsive_search_ad.path1, ad_group_ad.ad.responsive_search_ad.path2 FROM ad_group_ad WHERE ad_group.id = ${payload.ad_group_id} AND ad_group_ad.ad.id = ${payload.ad_id} AND ad_group_ad.status != 'REMOVED' LIMIT 2`,
      { maxRows: 2, includeDrafts: true });
    const groupAd = rows[0]?.adGroupAd as { resourceName?: string; ad?: Ad } | undefined;
    if (rows.length !== 1 || groupAd?.resourceName !== `customers/${cid}/adGroupAds/${payload.ad_group_id}~${payload.ad_id}` || groupAd.ad?.type !== 'RESPONSIVE_SEARCH_AD') {
      throw new AdportError('INVALID_INPUT', 'google: responsive search ad was not found in the selected account and ad group');
    }
    const current = groupAd.ad;
    const update: Record<string, unknown> = { resourceName: `customers/${cid}/ads/${payload.ad_id}` };
    const responsiveSearchAd: Record<string, unknown> = {};
    const mask: string[] = [], changes: string[] = [];
    for (const key of ['headlines', 'descriptions'] as const) {
      if (payload[key] === undefined) continue;
      const existing = current.responsiveSearchAd?.[key] ?? [];
      responsiveSearchAd[key] = payload[key].map((text, index) => ({ text,
        ...(existing[index]?.pinnedField && existing[index]!.pinnedField !== 'UNSPECIFIED' ? { pinnedField: existing[index]!.pinnedField } : {}),
      }));
      mask.push(`responsive_search_ad.${key}`);
      changes.push(`~ ad ${payload.ad_id} ${key} ${JSON.stringify(existing.map(item => item.text))} → ${JSON.stringify(payload[key])}`);
    }
    for (const key of ['path1', 'path2'] as const) {
      if (payload[key] === undefined) continue;
      responsiveSearchAd[key] = payload[key]; mask.push(`responsive_search_ad.${key}`);
      changes.push(`~ ad ${payload.ad_id} ${key} ${current.responsiveSearchAd?.[key] ?? '(unset)'} → ${payload[key] || '(cleared)'}`);
    }
    if (Object.keys(responsiveSearchAd).length) update.responsiveSearchAd = responsiveSearchAd;
    if (payload.final_urls !== undefined) {
      update.finalUrls = payload.final_urls; mask.push('final_urls');
      changes.push(`~ ad ${payload.ad_id} final URLs ${JSON.stringify(current.finalUrls ?? [])} → ${JSON.stringify(payload.final_urls)}`);
    }
    return {
      summary: `Update responsive search ad ${payload.ad_id} content`, changes, coercions: [], budgetDeltas: [],
      execute: async validateOnly => {
        const result = await this.client.mutate(cid, 'ads', [{ update, updateMask: mask.join(',') }], { validateOnly });
        return (result.results ?? []).map(item => item.resourceName ?? String(update.resourceName));
      },
    };
  }

  private async planCreateRsa(
    cid: string,
    payload: {
      ad_group_id: string;
      headlines: string[];
      descriptions: string[];
      final_urls: string[];
      path1?: string;
      path2?: string;
    },
    guard: WriteGuard,
  ): Promise<WritePlan> {
    validateRsa(payload);
    const coercions: string[] = [];
    // RSAs always start paused (matches the reference implementation) unless policy says otherwise.
    const status = guard.forcePausedCreation ? 'PAUSED' : 'ENABLED';
    if (guard.forcePausedCreation) coercions.push('ad created PAUSED by policy (paused_creation)');
    const create = {
      adGroup: `customers/${cid}/adGroups/${payload.ad_group_id}`,
      status,
      ad: {
        finalUrls: payload.final_urls,
        responsiveSearchAd: {
          headlines: payload.headlines.map((text) => ({ text })),
          descriptions: payload.descriptions.map((text) => ({ text })),
          ...(payload.path1 ? { path1: payload.path1 } : {}),
          ...(payload.path2 ? { path2: payload.path2 } : {}),
        },
      },
    };
    return {
      summary: `Create responsive search ad (${payload.headlines.length} headlines, ${payload.descriptions.length} descriptions) in ad group ${payload.ad_group_id}`,
      changes: [`+ responsive_search_ad in ad_group ${payload.ad_group_id} status=${status}`],
      coercions,
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(cid, 'adGroupAds', [{ create }], { validateOnly });
        return (res.results ?? []).map((r) => r.resourceName ?? '');
      },
    };
  }

  /** CPC ceilings exist on TARGET_SPEND (Maximize clicks) and TARGET_IMPRESSION_SHARE. */
  private async planSetBidCeiling(
    cid: string,
    payload: { campaign_id: string; cpc_bid_ceiling_micros: number },
  ): Promise<WritePlan> {
    const current = await this.lookupCampaignBidding(cid, payload.campaign_id);
    const resourceName = `customers/${cid}/campaigns/${payload.campaign_id}`;
    let update: Record<string, unknown>;
    let updateMask: string;
    if (current.strategyType === 'TARGET_SPEND') {
      update = { resourceName, targetSpend: { cpcBidCeilingMicros: String(payload.cpc_bid_ceiling_micros) } };
      updateMask = 'target_spend.cpc_bid_ceiling_micros';
    } else if (current.strategyType === 'TARGET_IMPRESSION_SHARE') {
      update = {
        resourceName,
        targetImpressionShare: { cpcBidCeilingMicros: String(payload.cpc_bid_ceiling_micros) },
      };
      updateMask = 'target_impression_share.cpc_bid_ceiling_micros';
    } else {
      throw new AdportError(
        'PROVIDER_ERROR',
        `google: campaign "${current.name}" uses ${current.strategyType} bidding, which has no CPC bid ceiling. ` +
          'Use google_set_bidding_strategy to switch strategy (e.g. MAXIMIZE_CLICKS supports a ceiling).',
      );
    }
    // Note: bid ceilings are deliberately NOT reported as budgetDeltas because the
    // budget-delta policy cap targets budgets; bid tuning routinely moves >25%.
    return {
      summary:
        `Set "${current.name}" CPC bid ceiling ` +
        `${current.cpcBidCeilingMicros ?? '(unset)'} → ${payload.cpc_bid_ceiling_micros} micros (${current.strategyType})`,
      changes: [
        `~ campaign ${payload.campaign_id} ${updateMask} ${current.cpcBidCeilingMicros ?? '(unset)'} → ${payload.cpc_bid_ceiling_micros}`,
      ],
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(cid, 'campaigns', [{ update, updateMask }], { validateOnly });
        return (res.results ?? []).map((r) => r.resourceName ?? resourceName);
      },
    };
  }

  private async planSetBiddingStrategy(
    cid: string,
    payload: {
      campaign_id: string;
      strategy: 'MANUAL_CPC' | 'MAXIMIZE_CLICKS' | 'MAXIMIZE_CONVERSIONS' | 'MAXIMIZE_CONVERSION_VALUE';
      target_cpa_micros?: number;
      target_roas?: number;
      cpc_bid_ceiling_micros?: number;
    },
  ): Promise<WritePlan> {
    if (payload.target_cpa_micros && payload.strategy !== 'MAXIMIZE_CONVERSIONS') {
      throw new AdportError('INVALID_INPUT', 'target_cpa_micros only applies to MAXIMIZE_CONVERSIONS');
    }
    if (payload.target_roas && payload.strategy !== 'MAXIMIZE_CONVERSION_VALUE') {
      throw new AdportError('INVALID_INPUT', 'target_roas only applies to MAXIMIZE_CONVERSION_VALUE');
    }
    if (payload.cpc_bid_ceiling_micros && payload.strategy !== 'MAXIMIZE_CLICKS') {
      throw new AdportError('INVALID_INPUT', 'cpc_bid_ceiling_micros only applies to MAXIMIZE_CLICKS (target spend)');
    }
    const current = await this.lookupCampaignBidding(cid, payload.campaign_id);
    const resourceName = `customers/${cid}/campaigns/${payload.campaign_id}`;

    let strategyField: Record<string, unknown>;
    let updateMask: string;
    const details: string[] = [];
    switch (payload.strategy) {
      case 'MANUAL_CPC':
        strategyField = { manualCpc: {} };
        updateMask = 'manual_cpc';
        break;
      case 'MAXIMIZE_CLICKS':
        strategyField = {
          targetSpend: payload.cpc_bid_ceiling_micros
            ? { cpcBidCeilingMicros: String(payload.cpc_bid_ceiling_micros) }
            : {},
        };
        updateMask = payload.cpc_bid_ceiling_micros ? 'target_spend.cpc_bid_ceiling_micros' : 'target_spend';
        if (payload.cpc_bid_ceiling_micros) details.push(`ceiling ${payload.cpc_bid_ceiling_micros} micros`);
        break;
      case 'MAXIMIZE_CONVERSIONS':
        strategyField = {
          maximizeConversions: payload.target_cpa_micros
            ? { targetCpaMicros: String(payload.target_cpa_micros) }
            : {},
        };
        updateMask = payload.target_cpa_micros ? 'maximize_conversions.target_cpa_micros' : 'maximize_conversions';
        if (payload.target_cpa_micros) details.push(`target CPA ${payload.target_cpa_micros} micros`);
        break;
      case 'MAXIMIZE_CONVERSION_VALUE':
        strategyField = {
          maximizeConversionValue: payload.target_roas ? { targetRoas: payload.target_roas } : {},
        };
        updateMask = payload.target_roas ? 'maximize_conversion_value.target_roas' : 'maximize_conversion_value';
        if (payload.target_roas) details.push(`target ROAS ${payload.target_roas}`);
        break;
    }
    return {
      summary:
        `Switch "${current.name}" bidding ${current.strategyType} → ${payload.strategy}` +
        (details.length > 0 ? ` (${details.join(', ')})` : ''),
      changes: [`~ campaign ${payload.campaign_id} bidding_strategy ${current.strategyType} → ${payload.strategy}`],
      coercions: [],
      budgetDeltas: [],
      execute: async (validateOnly) => {
        const res = await this.client.mutate(
          cid,
          'campaigns',
          [{ update: { resourceName, ...strategyField }, updateMask }],
          { validateOnly },
        );
        return (res.results ?? []).map((r) => r.resourceName ?? resourceName);
      },
    };
  }

  private async lookupCampaignBidding(
    cid: string,
    campaignId: string,
  ): Promise<{ name: string; strategyType: string; cpcBidCeilingMicros?: number }> {
    if (!/^\d+$/.test(campaignId)) throw new AdportError('INVALID_INPUT', 'google: invalid campaign ID');
    const rows = await this.client.search(
      cid,
      `SELECT campaign.name, campaign.bidding_strategy_type, campaign.target_spend.cpc_bid_ceiling_micros, campaign.target_impression_share.cpc_bid_ceiling_micros FROM campaign WHERE campaign.id = ${campaignId} LIMIT 1`,
      { maxRows: 1, includeDrafts: true },
    );
    const row = rows[0];
    if (!row) {
      throw new AdportError('PROVIDER_ERROR', `google: campaign ${campaignId} not found in account ${cid}`);
    }
    const campaign = row.campaign as {
      name?: string;
      biddingStrategyType?: string;
      targetSpend?: { cpcBidCeilingMicros?: string };
      targetImpressionShare?: { cpcBidCeilingMicros?: string };
    };
    const ceiling =
      campaign.targetSpend?.cpcBidCeilingMicros ?? campaign.targetImpressionShare?.cpcBidCeilingMicros;
    return {
      name: campaign.name ?? campaignId,
      strategyType: campaign.biddingStrategyType ?? 'UNKNOWN',
      cpcBidCeilingMicros: ceiling !== undefined ? Number(ceiling) : undefined,
    };
  }

  private async lookupCampaign(
    cid: string,
    campaignId: string,
  ): Promise<{ name: string; status: string; budgetResource: string; budgetMicros: number; budgetShared: boolean }> {
    if (!/^\d+$/.test(campaignId)) throw new AdportError('INVALID_INPUT', 'google: invalid campaign ID');
    const rows = await this.client.search(
      cid,
      `SELECT campaign.name, campaign.status, campaign.campaign_budget, campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${campaignId} LIMIT 1`,
      { maxRows: 1, includeDrafts: true },
    );
    const row = rows[0];
    if (!row) {
      throw new AdportError('PROVIDER_ERROR', `google: campaign ${campaignId} not found in account ${cid}`);
    }
    const campaign = row.campaign as { name?: string; status?: string };
    const budget = (row.campaignBudget ?? {}) as {
      resourceName?: string;
      amountMicros?: string;
      explicitlyShared?: boolean;
    };
    return {
      name: campaign.name ?? campaignId,
      status: campaign.status ?? 'UNKNOWN',
      budgetResource: budget.resourceName ?? '',
      budgetMicros: Number(budget.amountMicros ?? 0),
      budgetShared: budget.explicitlyShared ?? false,
    };
  }
}

/** Google reads campaign dates as wall-clock time in the account time zone. */
function campaignTime<T extends string | null | undefined>(value: T, timeOfDay: string): T | string {
  return typeof value === 'string' && value.length === 10 ? `${value} ${timeOfDay}` : value;
}
const localMs = (value: string) => Date.parse(`${value.replace(' ', 'T')}Z`);

function validateRsa(payload: { headlines: string[]; descriptions: string[]; final_urls: string[] }): void {
  const problems: string[] = [];
  if (payload.headlines.length < 3 || payload.headlines.length > 15) problems.push('3–15 headlines required');
  if (payload.descriptions.length < 2 || payload.descriptions.length > 4) problems.push('2–4 descriptions required');
  if (payload.final_urls.length < 1) problems.push('at least one final_url required');
  for (const h of payload.headlines) if (h.length > 30) problems.push(`headline over 30 chars: "${h}"`);
  for (const d of payload.descriptions) if (d.length > 90) problems.push(`description over 90 chars: "${d}"`);
  if (problems.length > 0) {
    throw new AdportError('INVALID_INPUT', `Responsive search ad invalid: ${problems.join('; ')}`);
  }
}

function validateGoogleService(service: string): string {
  if (!/^[a-z][A-Za-z0-9]{1,80}$/.test(service)) {
    throw new AdportError('INVALID_INPUT', `google: invalid mutate service "${service}"`);
  }
  return service;
}

function validateCustomerReferences(value: unknown, customerId: string): void {
  if (Array.isArray(value)) {
    value.forEach((item) => validateCustomerReferences(item, customerId));
    return;
  }
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string') {
      const match = /^customers\/(\d+)/.exec(value);
      if (match && match[1] !== customerId) {
        throw new AdportError('INVALID_INPUT', `google: resource reference belongs to customer ${match[1]}, not ${customerId}`);
      }
    }
    return;
  }
  Object.values(value as Record<string, unknown>).forEach((item) => validateCustomerReferences(item, customerId));
}

function collectGoogleBudgetCreates(creates: Array<Record<string, unknown>>): WritePreview['budgetDeltas'] {
  return creates.map((create, index) => {
    const amount = Number(create.amountMicros);
    // Google also reads amount_micros, so a second amount could replace the one that was checked.
    if (!Number.isSafeInteger(amount) || amount <= 0 || Object.keys(create).some((key) => key !== 'amountMicros' && /amount_?micros/i.test(key))) {
      throw new AdportError(
        'INVALID_INPUT',
        `google: campaignBudgets create ${index} must include a positive integer amountMicros and no other amount for policy checks`,
      );
    }
    return { target: `new campaign budget ${String(create.name ?? index)}`, toMicros: amount };
  });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
