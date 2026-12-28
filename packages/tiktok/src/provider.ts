import {
  AdportError,
  collectBudgets,
  collectIds,
  hasField,
  isRecord,
  LocalMediaResolver,
  type MediaResolver,
  addRatios,
  reportAccounts,
  pickMetrics,
  resolveDateRange,
  toMicros,
  trimSlashes,
  roundMetrics,
  type Account,
  type AdProvider, type CopyTarget, type CustomerListTarget,
  type NormalizedQuery,
  type ProviderCapabilities,
  type Report,
  type ReportRow,
  type StandardActions,
  type WriteGuard,
  type WriteOperation,
  type WritePlan,
  type WritePreview,
  type WriteResult,
  writePlanFor,
} from '@adport/core';
import { TikTokClient } from './client.js';
import { changeHistory, type TikTokHistoryQuery } from './history.js';
import { budgetLabel, TikTokCreativeService, truncated, type Page, type PageInfo } from './creatives.js';
import { TikTokAudienceService } from './audiences.js';
import { TikTokCustomAudiences } from './custom-audiences.js';
import { tiktokCustomerLists } from './customer-lists.js';
import { tiktokCopies } from './copies.js';
import { TikTokAudienceSources } from './audience-sources.js';
import { TikTokAudienceAuthoring } from './audience-authoring.js';
import { TikTokEventService } from './events.js';
import { TikTokMeasurementService } from './measurement.js';
import { TikTokAutomatedRulesService } from './automated-rules.js';
import { TikTokCatalogService } from './catalogs.js';
import { TikTokAudienceSharing } from './audience-sharing.js';
import { isSmartPlus, newRequestId, updateStatus, usesSmartPlus } from './smart-plus.js';
import { audienceSharingWrites } from './audience-sharing-schemas.js';
import type { TikTokCatalogAccessStore } from './catalog-access.js';

/** TikTok budgets are floats in whole account-currency units. */
export const UNITS_TO_MICROS = 1_000_000;

const TIKTOK_ID = /(?:^|_)ids?$/;

const DATA_LEVEL = {
  account: 'AUCTION_ADVERTISER',
  campaign: 'AUCTION_CAMPAIGN',
  ad_group: 'AUCTION_ADGROUP',
  ad: 'AUCTION_AD',
} as const;

const ID_DIMENSION = {
  account: 'advertiser_id',
  campaign: 'campaign_id',
  ad_group: 'adgroup_id',
  ad: 'ad_id',
} as const;

const RESULTS = ['spend', 'impressions', 'clicks', 'conversion', 'total_complete_payment_rate'];
interface IntegratedRow { dimensions: Record<string, string>; metrics: Record<string, string> }

/** Without this filter TikTok leaves out the results of deleted items. The account level always has them. */
const STATUS_FILTER: Record<string, string> = { AUCTION_CAMPAIGN: 'campaign_status', AUCTION_ADGROUP: 'adgroup_status', AUCTION_AD: 'ad_status' };
const withDeleted = (level: string) => STATUS_FILTER[level] ? [{ field_name: STATUS_FILTER[level], filter_type: 'IN', filter_value: '["STATUS_ALL"]' }] : undefined;

interface TikTokCampaign {
  advertiser_id?: string;
  campaign_id: string;
  campaign_name: string;
  operation_status: 'ENABLE' | 'DISABLE';
  secondary_status?: string;
  budget: number;
  budget_mode: string;
  objective_type: string;
  campaign_automation_type?: string;
}

/** Create something that can deliver but accept no status for it, so it could start running at once. */
const ALWAYS_ACTIVE = ['campaign/gmv_max/create', 'campaign/gmv_max/session/create', 'business/spark_ad/create', 'ad/aco/create', 'adgroup/rf/create'];

type AdvertiserDetails = { advertiser_id: string; name?: string; currency?: string; status?: string; timezone?: string; display_timezone?: string };
/** display_timezone is a place such as Europe/Berlin, timezone only an offset. */
const timeZoneOf = (details?: AdvertiserDetails) => { const timezone = details?.display_timezone || details?.timezone; return timezone ? { timezone } : {}; };

export class TikTokAdsProvider implements AdProvider {
  readonly id = 'tiktok';
  readonly creatives: TikTokCreativeService;
  readonly audiences: TikTokAudienceService;
  readonly customAudiences: TikTokCustomAudiences;
  readonly customerLists: (accountId: string) => CustomerListTarget;
  readonly copies: (accountId: string) => CopyTarget;
  readonly audienceSources: TikTokAudienceSources;
  readonly audienceAuthoring: TikTokAudienceAuthoring;
  readonly audienceSharing: TikTokAudienceSharing;
  readonly measurement: TikTokMeasurementService;
  readonly events: TikTokEventService;
  readonly automatedRules: TikTokAutomatedRulesService;
  readonly catalogs: TikTokCatalogService;

  constructor(
    private readonly client: TikTokClient,
    private readonly app: { appId: string; secret: string },
    media: MediaResolver = new LocalMediaResolver(),
    catalogAccess?: TikTokCatalogAccessStore,
  ) {
    const authorizeAccounts = async (ids: string[]) => {
      const authorized = await client.get<{ list?: Array<{ advertiser_id: string }> }>('oauth2/advertiser/get', { app_id: this.app.appId, secret: this.app.secret });
      if (!Array.isArray(authorized.list) || authorized.list.some(row => typeof row.advertiser_id !== 'string') || ids.some(id => !authorized.list!.some(row => row.advertiser_id === id))) throw new AdportError('POLICY_VIOLATION', 'Every selected advertiser must be in the current native authorization.');
    };
    this.creatives = new TikTokCreativeService(client, media);
    this.audiences = new TikTokAudienceService(client);
    this.customAudiences = new TikTokCustomAudiences(client, media);
    this.customerLists = tiktokCustomerLists(client, this.customAudiences);
    this.copies = tiktokCopies(client, async account => (await this.accountMetadata(account)).currency);
    this.audienceSources = new TikTokAudienceSources(client, account => authorizeAccounts([account]));
    this.audienceAuthoring = new TikTokAudienceAuthoring(client, this.customAudiences, this.audienceSources);
    this.audienceSharing = new TikTokAudienceSharing(client, this.customAudiences, authorizeAccounts);
    this.measurement = new TikTokMeasurementService(client);
    this.events = new TikTokEventService(client, this.measurement, media);
    this.automatedRules = new TikTokAutomatedRulesService(client);
    this.catalogs = new TikTokCatalogService(client, catalogAccess, media);
  }

  capabilities(): ProviderCapabilities {
    // No server-side dry run in the Marketing API. Previews are client-side diffs.
    return { serverDryRun: false };
  }

  standardActions(): StandardActions {
    return {
      pauseCampaign: (accountId, campaignId) => ({
        tool: 'tiktok_set_campaign_status',
        input: { account_id: accountId, campaign_ids: [campaignId], operation_status: 'DISABLE' },
      }),
    };
  }

  private async accountDetails(ids: string[]): Promise<AdvertiserDetails[]> {
    const details: AdvertiserDetails[] = [];
    for (let start = 0; start < ids.length; start += 100) {
      const data = await this.client.get<{ list?: AdvertiserDetails[] }>('advertiser/info', { advertiser_ids: ids.slice(start, start + 100), fields: ['advertiser_id', 'name', 'currency', 'status', 'timezone', 'display_timezone'] });
      details.push(...data.list ?? []);
    }
    return details;
  }

  async changeHistory(query: TikTokHistoryQuery) { return changeHistory(this.client, (await this.accountMetadata(query.account_id)).timezone, query); }

  async accountMetadata(accountId: string) {
    const details = (await this.accountDetails([accountId])).find((row) => row.advertiser_id === accountId);
    return { ...(details?.currency ? { currency: details.currency } : {}), ...timeZoneOf(details) };
  }

  async listAccounts(): Promise<Account[]> {
    const authorized = await this.client.get<{ list?: Array<{ advertiser_id: string; advertiser_name: string }> }>(
      'oauth2/advertiser/get',
      { app_id: this.app.appId, secret: this.app.secret },
    );
    const ids = (authorized.list ?? []).map((a) => a.advertiser_id);
    if (ids.length === 0) return [];
    const byId = new Map((await this.accountDetails(ids)).map((i) => [i.advertiser_id, i]));
    return ids.map((id) => {
      const details = byId.get(id);
      return {
        provider: this.id,
        id,
        name: details?.name ?? (authorized.list ?? []).find((a) => a.advertiser_id === id)?.advertiser_name ?? id,
        currency: details?.currency,
        status: details?.status?.replace('STATUS_', ''),
        ...timeZoneOf(details),
      };
    });
  }

  async report(query: NormalizedQuery): Promise<Report> {
    const range = resolveDateRange(query.dateRange);
    const accountIds = query.accountIds ?? (await this.listAccounts()).map((a) => a.id);
    const level = DATA_LEVEL[query.level];
    const idDim = ID_DIMENSION[query.level];
    const nameMetric = { campaign: 'campaign_name', ad_group: 'adgroup_name', ad: 'ad_name' }[
      query.level as string
    ];

    return reportAccounts(accountIds, query.limit ?? 1000, async (accountId, room) => {
      const read = (metrics: string[], filtering: ReturnType<typeof withDeleted>, page: number, page_size: number) =>
        this.client.get<{ list?: IntegratedRow[]; page_info?: PageInfo }>('report/integrated/get', {
          advertiser_id: accountId,
          report_type: 'BASIC',
          data_level: level,
          dimensions: [idDim],
          metrics,
          filtering,
          start_date: range.start,
          end_date: range.end,
          // Items without results come last, so a limit never drops results for them.
          order_field: 'spend',
          order_type: 'DESC',
          page,
          page_size,
        });
      const page_size = Math.min(room, 1000);
      const list: IntegratedRow[] = [];
      let more = true;
      for (let page = 1; more && list.length < room; page++) {
        const data = await read([...(nameMetric ? [nameMetric] : []), ...RESULTS], withDeleted(level), page, page_size);
        list.push(...(data.list ?? []));
        more = truncated(data, { page, page_size });
      }
      let statuses: Map<string, string | undefined> | undefined;
      if (query.level === 'campaign') statuses = await this.campaignStatuses(accountId, list.map((row) => row.dimensions[idDim]!));
      else if (query.level !== 'account') {
        const active = (row: IntegratedRow) => RESULTS.some((metric) => Number(row.metrics[metric] ?? 0));
        const idle = list.filter((row) => !active(row)).map((row) => row.dimensions[idDim]!);
        statuses = new Map(list.filter(active).map((row) => [row.dimensions[idDim]!, undefined]));
        for (let start = 0; start < idle.length; start += 100) {
          // Without a status filter TikTok only answers for items that still exist.
          const data = await read(['spend'], [{ field_name: `${idDim}s`, filter_type: 'IN', filter_value: JSON.stringify(idle.slice(start, start + 100)) }], 1, 100);
          for (const row of data.list ?? []) statuses.set(row.dimensions[idDim]!, undefined);
        }
      }
      return { rows: list.map((row) => this.toReportRow(row, accountId, query, idDim, nameMetric, statuses)), truncated: more };
    });
  }

  /** TikTok lists every campaign type here, but no deleted campaigns. */
  private async campaignStatuses(accountId: string, ids: string[]): Promise<Map<string, string | undefined>> {
    const statuses = new Map<string, string | undefined>();
    for (let start = 0; start < ids.length; start += 100) {
      for (const campaign of await this.listCampaigns(accountId, ids.slice(start, start + 100))) statuses.set(campaign.campaign_id, campaign.operation_status);
    }
    return statuses;
  }

  private toReportRow(
    row: IntegratedRow,
    accountId: string,
    query: NormalizedQuery,
    idDim: string,
    nameMetric?: string,
    statuses?: Map<string, string | undefined>,
  ): ReportRow {
    // All TikTok metric values are strings ("14.68"); spend is whole currency units.
    const num = (key: string) => Number(row.metrics[key] ?? 0);
    const spend = num('spend');
    const impressions = num('impressions');
    const clicks = num('clicks');
    const conversions = num('conversion');
    // total_complete_payment_rate is (despite the name) total purchase VALUE.
    const conversionValue = num('total_complete_payment_rate');
    const base = { spend, impressions, clicks, conversions, conversion_value: conversionValue };
    const all = { ...roundMetrics(addRatios(base)), conversions };
    const entityId = row.dimensions[idDim] ?? '';
    return {
      provider: this.id,
      accountId,
      entity: {
        level: query.level,
        id: entityId,
        name: (nameMetric ? row.metrics[nameMetric] : undefined) ?? entityId,
        status: statuses && (statuses.has(entityId) ? statuses.get(entityId) : 'DELETED'),
      },
      metrics: pickMetrics(all, query.metrics),
    };
  }

  async rawReport(input: {
    account_id: string;
    data_level: string;
    dimensions: string[];
    metrics: string[];
    start_date: string;
    end_date: string;
    page: number;
    page_size: number;
  }): Promise<{ rows: Array<Record<string, unknown>>; page_info?: PageInfo; truncated: boolean }> {
    const data = await this.client.get<{ list?: Array<Record<string, unknown>>; page_info?: PageInfo }>('report/integrated/get', {
      advertiser_id: input.account_id,
      report_type: 'BASIC',
      data_level: input.data_level,
      dimensions: input.dimensions,
      metrics: input.metrics,
      filtering: withDeleted(input.data_level),
      start_date: input.start_date,
      end_date: input.end_date,
      page: input.page,
      page_size: input.page_size,
    });
    return { rows: data.list ?? [], page_info: data.page_info, truncated: truncated(data, input) };
  }

  async apiRead(input: {
    account_id: string;
    path: string;
    params?: Record<string, unknown>;
  }): Promise<unknown> {
    const path = validateTikTokPath(input.path);
    return this.client.get(path, { ...input.params, advertiser_id: input.account_id });
  }

  async campaigns(input: Page & { campaign_ids?: string[] }) {
    const data = await this.client.get<{ list?: TikTokCampaign[]; page_info?: PageInfo }>('campaign/get', {
      advertiser_id: input.account_id,
      ...(input.campaign_ids ? { filtering: { campaign_ids: input.campaign_ids } } : {}),
      page: input.page,
      page_size: input.page_size,
    });
    return { campaigns: data.list ?? [], page_info: data.page_info, truncated: truncated(data, input) };
  }

  private async listCampaigns(accountId: string, campaignIds: string[]): Promise<TikTokCampaign[]> {
    return (await this.campaigns({ account_id: accountId, campaign_ids: campaignIds, page: 1, page_size: campaignIds.length })).campaigns;
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
    // No validate_only equivalent. The preview is a client-side diff from live lookups.
    const { execute: _execute, ...preview } = plan;
    return { ...preview, serverValidated: false };
  }

  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
    const resourceIds = await plan.execute();
    if (!Array.isArray(resourceIds)) return resourceIds;
    if (op.tool === 'tiktok_create_catalog') return { applied: true, resourceIds, details: { configuration_readback: 'VERIFIED', project_catalog_access: 'write', products_created: false, ads_created: false } };
    if (op.tool === 'tiktok_migrate_catalog') return { applied: true, resourceIds, details: { destination_catalog_readback: 'VERIFIED', source_ownership: 'OWNER_ATTESTED_NATIVE_ENFORCED', project_catalog_access: 'UNCHANGED' } };
    if (op.tool === 'tiktok_delete_catalog') return { applied: true, resourceIds, details: { deletion_readback: 'ABSENT_FROM_FILTERED_CATALOG_VIEW', resource_grant_retained: true } };
    if (op.tool === 'tiktok_upload_catalog_videos') {
      const payload = op.payload as { bc_id: string; catalog_id: string; media_id: string; expected_sha256: string; sync_to_selected_account?: boolean };
      return { applied: true, resourceIds, details: { status: 'ACCEPTED_FOR_PROCESSING', processed: false, feed_log_id: resourceIds[0], source_media_id: payload.media_id, source_sha256: payload.expected_sha256, advertiser_sync_requested: payload.sync_to_selected_account === true, advertiser_sync_confirmed: false, next_tool: 'tiktok_catalog_video_log', next_arguments: { account_id: op.accountId, bc_id: payload.bc_id, catalog_id: payload.catalog_id, feed_log_id: resourceIds[0] } } };
    }
    if (op.tool === 'tiktok_delete_catalog_video') return { applied: true, resourceIds, details: { deletion_readback: 'ABSENT_FROM_FILTERED_CATALOG_VIEW', synced_copies_may_remain: true } };
    if (['tiktok_import_catalog_file', 'tiktok_upsert_catalog_products', 'tiktok_update_catalog_products', 'tiktok_delete_catalog_products'].includes(op.tool)) {
      const payload = op.payload as { bc_id: string; catalog_id: string; feed_id: string; media_id: string; expected_sha256: string; media_assets?: unknown[] };
      return { applied: true, resourceIds, details: { status: 'ACCEPTED_FOR_PROCESSING', processed: false, feed_log_id: resourceIds[0], feed_id: payload.feed_id,
        ...(op.tool === 'tiktok_import_catalog_file' ? { source_media_id: payload.media_id, source_sha256: payload.expected_sha256 } : payload.media_assets?.length ? { source_media_assets: payload.media_assets } : {}), next_tool: 'tiktok_catalog_product_log',
        next_arguments: { account_id: op.accountId, bc_id: payload.bc_id, catalog_id: payload.catalog_id, feed_id: payload.feed_id, feed_log_id: resourceIds[0] },
      } };
    }
    return { applied: true, resourceIds };
  }

  private async plan(op: WriteOperation, guard: WriteGuard): Promise<WritePlan<string[] | WriteResult>> {
    if (audienceSharingWrites.has(op.tool)) return this.audienceSharing.plan(op);
    if (['tiktok_create_rule_audience', 'tiktok_create_lookalike_audience', 'tiktok_refresh_lookalike_audiences'].includes(op.tool)) return this.audienceAuthoring.plan(op);
    if (['tiktok_upload_audience_file', 'tiktok_create_customer_audience', 'tiktok_update_customer_audience_users', 'tiktok_rename_custom_audience', 'tiktok_delete_custom_audiences'].includes(op.tool)) return this.customAudiences.plan(op);
    if (/_(catalog|product_set)/.test(op.tool)) return this.catalogs.plan(op);
    const payload = op.payload as never;
    switch (op.tool) {
      case 'tiktok_create_pixel':
      case 'tiktok_update_pixel':
        return this.measurement.plan(op);
      case 'tiktok_send_conversion_events':
      case 'tiktok_create_event_set':
        return this.events.plan(op);
      case 'tiktok_create_saved_audience':
      case 'tiktok_delete_saved_audiences':
        return this.audiences.plan(op);
      case 'tiktok_create_ad_group':
      case 'tiktok_create_ads':
      case 'tiktok_set_ad_group_status':
      case 'tiktok_set_ad_status':
      case 'tiktok_rename_campaign':
      case 'tiktok_rename_ad_group':
      case 'tiktok_delete_entity':
      case 'tiktok_update_ad':
      case 'tiktok_update_targeting':
      case 'tiktok_set_ad_group_budget':
      case 'tiktok_set_ad_group_schedule':
      case 'tiktok_set_ad_group_bidding':
      case 'tiktok_upload_image':
      case 'tiktok_upload_video':
        return this.creatives.plan(op, guard);
      case 'tiktok_create_campaign':
        return this.planCreateCampaign(op.accountId, payload, guard);
      case 'tiktok_set_campaign_status':
        return this.planSetStatus(op.accountId, payload);
      case 'tiktok_set_budget':
        return this.planSetBudget(op.accountId, payload);
      case 'tiktok_api_create':
        return this.planApiCreate(op.accountId, payload, guard);
      case 'tiktok_api_update':
        return this.planApiUpdate(op.accountId, payload);
      case 'tiktok_api_delete':
        return this.planApiDelete(op.accountId, payload);
      default:
        throw new AdportError('PROVIDER_ERROR', `tiktok: unsupported write tool ${op.tool}`);
    }
  }

  private async planApiCreate(
    accountId: string,
    payload: { path: string; body: Record<string, unknown> },
    guard: WriteGuard,
  ): Promise<WritePlan<string[] | WriteResult>> {
    const path = validateTikTokMutationPath(payload.path, 'create');
    const body = structuredClone(payload.body);
    body.advertiser_id = accountId;
    const coercions: string[] = [];
    if (guard.forcePausedCreation) {
      coerceTikTokCreatedStatuses(body, coercions);
      if (ALWAYS_ACTIVE.includes(path)) {
        throw new AdportError('POLICY_VIOLATION', `tiktok: /${path} cannot create anything paused, which your policy (paused_creation) requires`);
      }
      if (['campaign/create', 'adgroup/create', 'campaign/spc/create', 'smart_plus/campaign/create', 'smart_plus/adgroup/create', 'smart_plus/ad/create'].includes(path) && body.operation_status !== 'DISABLE') {
        body.operation_status = 'DISABLE';
        coercions.push('operation_status set to DISABLE by policy (paused_creation)');
      }
      if (path === 'ad/create' && Array.isArray(body.creatives)) {
        for (const [index, creative] of body.creatives.entries()) if (isRecord(creative) && creative.operation_status !== 'DISABLE') {
          creative.operation_status = 'DISABLE'; coercions.push(`creatives[${index}].operation_status set to DISABLE by policy (paused_creation)`);
        }
      }
    }
    return {
      summary: `Create TikTok resource via /${path}`,
      changes: [`+ POST /${path} ${JSON.stringify(body)}`],
      coercions,
      budgetDeltas: collectBudgets(body, key => /budget|^(?:bid_price|conversion_bid_price|deep_cpa_bid)$/i.test(key), UNITS_TO_MICROS),
      execute: async () => collectIds(await this.client.post(path, body), TIKTOK_ID),
    };
  }

  private async planApiUpdate(
    accountId: string,
    payload: { path: string; body: Record<string, unknown> },
  ): Promise<WritePlan<string[] | WriteResult>> {
    const path = validateTikTokMutationPath(payload.path, 'update');
    if (payload.body.operation_status === 'DELETE') {
      throw new AdportError('INVALID_INPUT', 'tiktok: deleting is not an update; use tiktok_delete_entity');
    }
    if (hasField(payload.body, /budget|^(?:bid_price|conversion_bid_price|deep_cpa_bid|roas_bid)$/i)) {
      throw new AdportError('INVALID_INPUT', 'tiktok: budget updates require a typed budget tool for policy checks');
    }
    const body = { ...payload.body, advertiser_id: accountId };
    return {
      summary: `Update TikTok resource via /${path}`,
      changes: [`~ POST /${path} ${JSON.stringify(body)}`],
      coercions: [],
      budgetDeltas: [],
      execute: async () => collectIds(await this.client.post(path, body), TIKTOK_ID),
    };
  }

  private async planApiDelete(
    accountId: string,
    payload: { path: string; body: Record<string, unknown> },
  ): Promise<WritePlan<string[] | WriteResult>> {
    const path = validateTikTokMutationPath(payload.path, 'delete');
    const body = { ...payload.body, advertiser_id: accountId };
    return {
      summary: `Permanently delete TikTok resource via /${path}`,
      changes: [`- POST /${path} ${JSON.stringify(body)}`],
      coercions: [],
      budgetDeltas: [],
      execute: async () => collectIds(await this.client.post(path, body), TIKTOK_ID),
    };
  }

  private async planCreateCampaign(
    accountId: string,
    payload: { campaign_name: string; objective_type: string; app_promotion_type?: string; catalog_enabled?: boolean; budget_mode: string; budget?: number; budget_optimize_on?: boolean; operation_status?: string },
    guard: WriteGuard,
  ): Promise<WritePlan<string[] | WriteResult>> {
    const coercions: string[] = [];
    // TikTok creates campaigns ENABLED by default; DISABLE is its "paused".
    let operationStatus = payload.operation_status ?? 'ENABLE';
    if (guard.forcePausedCreation && operationStatus === 'ENABLE') {
      operationStatus = 'DISABLE';
      coercions.push('operation_status coerced to DISABLE (paused) by policy (paused_creation)');
    }
    if (payload.budget_mode !== 'BUDGET_MODE_INFINITE' && !payload.budget) {
      throw new AdportError('INVALID_INPUT', `tiktok: budget is required for ${payload.budget_mode}`);
    }
    const budgetDeltas: WritePreview['budgetDeltas'] = [];
    if (payload.budget) {
      budgetDeltas.push({
        target: `new campaign "${payload.campaign_name}" ${budgetLabel(payload.budget_mode)}`,
        toMicros: toMicros(payload.budget),
      });
    }
    const smart = usesSmartPlus(payload.objective_type);
    const fields = {
      ...(payload.app_promotion_type ? { app_promotion_type: payload.app_promotion_type } : {}),
      ...(payload.objective_type === 'WEB_CONVERSIONS' ? { sales_destination: 'WEBSITE' } : {}),
      ...(payload.catalog_enabled ? { catalog_enabled: true, catalog_type: 'ECOMMERCE' } : {}),
      // Smart+ shares the campaign budget across ad groups unless this is false.
      ...(smart ? { budget_optimize_on: payload.budget_optimize_on ?? false } : {}),
    };
    return {
      summary: `Create TikTok ${smart ? 'Upgraded Smart+ ' : ''}campaign "${payload.campaign_name}" (${payload.objective_type}, ${operationStatus === 'DISABLE' ? 'paused' : 'active'})`,
      changes: [
        `+ campaign "${payload.campaign_name}" objective=${payload.objective_type} ${payload.budget_mode}` +
          (payload.budget ? ` budget=${payload.budget}` : '') +
          Object.entries(fields).map(([key, value]) => ` ${key}=${value}`).join('') +
          ` operation_status=${operationStatus}`,
      ],
      coercions,
      budgetDeltas,
      execute: async () => {
        const data = await this.client.post<{ campaign_id?: string }>(smart ? 'smart_plus/campaign/create' : 'campaign/create', {
          advertiser_id: accountId,
          ...(smart ? { request_id: newRequestId() } : {}),
          campaign_name: payload.campaign_name,
          objective_type: payload.objective_type,
          ...fields,
          budget_mode: payload.budget_mode,
          ...(payload.budget ? { budget: payload.budget } : {}),
          operation_status: operationStatus,
        });
        return data.campaign_id ? [data.campaign_id] : [];
      },
    };
  }

  private async planSetStatus(
    accountId: string,
    payload: { campaign_ids: string[]; operation_status: 'ENABLE' | 'DISABLE' },
  ): Promise<WritePlan<string[] | WriteResult>> {
    const campaigns = await this.listCampaigns(accountId, payload.campaign_ids);
    if (payload.campaign_ids.some(id => !campaigns.some(campaign => campaign.campaign_id === id && (campaign.advertiser_id === undefined || campaign.advertiser_id === accountId)))) throw new AdportError('INVALID_INPUT', 'tiktok: campaign was not found in the selected advertiser');
    const changes = payload.campaign_ids.map((id) => {
      const campaign = campaigns.find((c) => c.campaign_id === id);
      return `~ campaign ${id} ("${campaign?.campaign_name ?? '?'}") operation_status ${campaign?.operation_status ?? '?'} → ${payload.operation_status}`;
    });
    return {
      summary: `Set ${payload.campaign_ids.length} TikTok campaign(s) → ${payload.operation_status === 'DISABLE' ? 'paused' : 'active'}`,
      changes,
      coercions: [],
      budgetDeltas: [],
      execute: () => updateStatus(this.client, accountId, 'campaign', payload.campaign_ids.map(id => ({ ...campaigns.find(campaign => campaign.campaign_id === id)! })), payload.operation_status),
    };
  }

  private async planSetBudget(
    accountId: string,
    payload: { campaign_id: string; budget: number },
  ): Promise<WritePlan<string[] | WriteResult>> {
    const campaigns = await this.listCampaigns(accountId, [payload.campaign_id]);
    const campaign = campaigns.find(campaign => campaign.campaign_id === payload.campaign_id);
    if (!campaign || (campaign.advertiser_id !== undefined && campaign.advertiser_id !== accountId)) {
      throw new AdportError('PROVIDER_ERROR', `tiktok: campaign ${payload.campaign_id} not found in advertiser ${accountId}`);
    }
    if (campaign.budget_mode === 'BUDGET_MODE_INFINITE') {
      throw new AdportError('PROVIDER_ERROR', `tiktok: campaign "${campaign.campaign_name}" has no budget (BUDGET_MODE_INFINITE)`);
    }
    return {
      summary: `Change TikTok campaign "${campaign.campaign_name}" budget ${campaign.budget} → ${payload.budget} (${campaign.budget_mode})`,
      changes: [
        `~ campaign ${payload.campaign_id} budget ${campaign.budget} → ${payload.budget}`,
        '! TikTok requires the new budget to be ≥105% of already-spent amount; the API rejects violations',
      ],
      coercions: [],
      budgetDeltas: [
        {
          target: `campaign "${campaign.campaign_name}" ${budgetLabel(campaign.budget_mode)}`,
          fromMicros: toMicros(campaign.budget),
          toMicros: toMicros(payload.budget),
        },
      ],
      execute: async () => {
        await this.client.post(isSmartPlus({ ...campaign }) ? 'smart_plus/campaign/update' : 'campaign/update', {
          advertiser_id: accountId,
          campaign_id: payload.campaign_id,
          budget: payload.budget,
        });
        return [payload.campaign_id];
      },
    };
  }
}

function validateTikTokPath(path: string): string {
  const normalized = trimSlashes(path).trim();
  if (!/^[a-z0-9_/-]{3,160}$/.test(normalized) || normalized.includes('..') || normalized.includes('//')) {
    throw new AdportError('INVALID_INPUT', `tiktok: invalid Business API path "${path}"`);
  }
  return normalized;
}

function validateTikTokMutationPath(path: string, kind: 'create' | 'update' | 'delete'): string {
  const normalized = validateTikTokPath(path);
  if (normalized.startsWith('optimizer/rule/')) {
    throw new AdportError('INVALID_INPUT', 'tiktok: automated-rule mutations require a verified direct-advertiser workflow with scheduled-action budget and account checks; raw dispatch cannot enforce these limits');
  }
  if (normalized.startsWith('catalog/')) {
    throw new AdportError('INVALID_INPUT', 'tiktok: catalog changes need the catalog tools, which check that this project has access to the catalog');
  }
  if (normalized.endsWith('campaign/copy/task/create')) {
    throw new AdportError('INVALID_INPUT', 'tiktok: a copy takes over budgets that the request does not name; use campaign_duplicate, which shows and checks them');
  }
  if (!normalized.endsWith(`/${kind}`)) {
    throw new AdportError('INVALID_INPUT', `tiktok: ${kind} tool requires an endpoint ending in /${kind}`);
  }
  return normalized;
}

function coerceTikTokCreatedStatuses(value: unknown, coercions: string[], path = 'body'): void {
  if (Array.isArray(value)) return value.forEach((item, index) => coerceTikTokCreatedStatuses(item, coercions, `${path}[${index}]`));
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'operation_status' && child === 'ENABLE') {
      value[key] = 'DISABLE';
      coercions.push(`${path}.${key} coerced to DISABLE by policy (paused_creation)`);
    } else {
      coerceTikTokCreatedStatuses(child, coercions, `${path}.${key}`);
    }
  }
}
