import {
  renamePreview,
  AdportError,
  dayStart,
  hasField,
  isRecord,
  addRatios,
  knownTimeZone,
  pickMetrics,
  reportAccounts,
  resolveDateRange,
  trimSlashes,
  type Account,
  type AdProvider, type CopyTarget, type CustomerListTarget,
  type MetricName,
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
  type MediaResolver,
  writePlanFor,
} from '@adport/core';
import type { z } from 'zod';
import { RedditAdsClient, type RedditEnvelope } from './client.js';
import { createCampaign, redditId, renameCampaign, setCampaignBudget, setCampaignStatus } from './schemas.js';
import { RedditCreativeService } from './creatives.js';
import { RedditCatalogService } from './catalogs.js';
import { RedditCatalogContentService } from './catalog-content.js';
import { RedditCatalogFeeds } from './catalog-feeds.js';
import { RedditCatalogProducts } from './catalog-products.js';
import type { RedditCatalogAccessStore } from './catalog-access.js';
import { redditCopies } from './copies.js';
import { redditCustomerLists } from './customer-lists.js';
import { RedditManagementService } from './management.js';
import { changeHistory, type RedditHistoryQuery } from './history.js';
import { readAccountContext, readFundingInstruments } from './account-context.js';

/** Reddit budget, bid, spend, CPC, and CPM fields are integer micros. */
export const REDDIT_MICROS = 1_000_000;

interface RedditBusiness { id: string; name?: string }
interface RedditAdAccount {
  id: string;
  name?: string;
  currency?: string;
  time_zone_id?: string | null;
  admin_approval?: string;
  suspension_reason?: string;
}
type RedditEntity = Pick<RedditCampaign, 'id' | 'name' | 'configured_status' | 'effective_status'>;
export interface RedditCampaign {
  id: string;
  ad_account_id: string;
  name: string;
  configured_status: string;
  effective_status?: string;
  objective?: string;
  funding_instrument_id?: string;
  goal_type?: string;
  goal_value?: number;
  spend_cap?: number;
  is_campaign_budget_optimization?: boolean;
}

// Reddit v3 request enums are uppercase even though response object keys are lowercase.
const BREAKDOWN = { account: undefined, campaign: 'CAMPAIGN_ID', ad_group: 'AD_GROUP_ID', ad: 'AD_ID' } as const;
const COLLECTION = { campaign: 'campaigns', ad_group: 'ad_groups', ad: 'ads' } as const;
const MAX_IDS = 200, HOUR_MS = 3_600_000;

export class RedditAdsProvider implements AdProvider {
  readonly id = 'reddit';
  readonly creatives: RedditCreativeService;
  readonly management: RedditManagementService;
  readonly customerLists: (accountId: string) => CustomerListTarget;
  readonly copies: (accountId: string) => CopyTarget;
  readonly catalogs: RedditCatalogService;
  readonly catalogContent: RedditCatalogContentService;
  readonly catalogProducts: RedditCatalogProducts;
  readonly catalogFeeds: RedditCatalogFeeds;
  constructor(private readonly client: RedditAdsClient, media?: MediaResolver, catalogAccess?: RedditCatalogAccessStore) { this.creatives = new RedditCreativeService(client, media); this.management = new RedditManagementService(client, this.creatives);this.customerLists = redditCustomerLists(client, this.management);this.copies = redditCopies(client, this.creatives);this.catalogs = new RedditCatalogService(client, catalogAccess);this.catalogContent = new RedditCatalogContentService(client, this.catalogs);this.catalogFeeds = new RedditCatalogFeeds(client, this.catalogs);this.catalogProducts = new RedditCatalogProducts(client, this.catalogs); }

  capabilities(): ProviderCapabilities {
    return { serverDryRun: false };
  }

  standardActions(): StandardActions {
    return {
      pauseCampaign: (accountId, campaignId) => ({
        tool: 'reddit_set_campaign_status',
        input: { account_id: accountId, campaign_id: campaignId, configured_status: 'PAUSED' },
      }),
    };
  }

  async listAccounts(): Promise<Account[]> {
    const businesses = await this.client.getPaged<RedditBusiness>('me/businesses', { 'page.size': 100 }, Number.MAX_SAFE_INTEGER);
    const byId = new Map<string, RedditAdAccount>();
    for (const business of businesses) {
      const accounts = await this.client.getPaged<RedditAdAccount>(
        `businesses/${encodeURIComponent(business.id)}/ad_accounts`,
        { 'page.size': 100 },
        Number.MAX_SAFE_INTEGER,
      );
      for (const account of accounts) byId.set(account.id, account);
    }
    return [...byId.values()].map((account) => ({
      provider: this.id,
      id: account.id,
      name: account.name ?? account.id,
      currency: account.currency,
      status: account.suspension_reason ? `SUSPENDED:${account.suspension_reason}` : account.admin_approval,
    }));
  }

  accountContext(accountId: string) { return readAccountContext(this.client, accountId); }
  changeHistory(query: RedditHistoryQuery) { return changeHistory(this.client, query); }
  fundingInstruments(accountId: string) { return readFundingInstruments(this.client, accountId); }

  async report(query: NormalizedQuery): Promise<Report> {
    const accountIds = query.accountIds ?? (await this.listAccounts()).map((account) => account.id);
    const limit = query.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new AdportError('INVALID_INPUT', 'reddit: report limit must be a positive safe integer');
    return reportAccounts(accountIds, limit, async (accountId, room) => {
      const breakdown = BREAKDOWN[query.level];
      const { data: account } = await this.client.get<RedditAdAccount>(`ad_accounts/${encodeURIComponent(accountId)}`);
      const timeZone = knownTimeZone(account.time_zone_id ?? undefined);
      const range = resolveDateRange(query.dateRange, new Date(), timeZone);
      const body = {
        data: {
          ...(breakdown ? { breakdowns: [breakdown] } : {}),
          fields: [
            'SPEND',
            'IMPRESSIONS',
            'CLICKS',
            'CONVERSION_PURCHASE_CLICKS',
            'CONVERSION_PURCHASE_VIEWS',
            'CONVERSION_PURCHASE_TOTAL_VALUE',
          ],
          // Midnight in the time zone of the account, written in UTC. The end is
          // the start of the following day, so the last day counts in full.
          starts_at: fullHour(dayStart(range.start, timeZone)),
          ends_at: fullHour(dayStart(range.end, timeZone, 1)),
          time_zone_id: 'UTC',
        },
      };
      const page = await this.fetchReportPages(accountId, body, room);
      const rows = page.metrics.map(metric => this.toReportRow(metric, account.name ?? accountId, accountId, query, breakdown?.toLowerCase()));
      if (query.level !== 'account') await this.addNames(accountId, query.level, rows);
      return { rows, truncated: page.truncated };
    });
  }

  async rawReport(input: {
    account_id: string;
    breakdowns?: string[];
    fields: string[];
    starts_at: string;
    ends_at: string;
    time_zone_id?: string;
    filter?: string;
    page_size?: number;
  }): Promise<{ metrics: Array<Record<string, unknown>>; metrics_updated_at?: string; truncated: boolean }> {
    const body = {
      data: {
        ...(input.breakdowns?.length ? { breakdowns: input.breakdowns.map(value => value.toUpperCase()) } : {}),
        fields: input.fields.map(value => value.toUpperCase()),
        starts_at: input.starts_at,
        ends_at: input.ends_at,
        time_zone_id: input.time_zone_id ?? 'UTC',
        ...(input.filter ? { filter: input.filter } : {}),
      },
    };
    return this.fetchReportPages(input.account_id, body, input.page_size ?? 200);
  }

  async apiRead(input: {
    account_id: string;
    path: string;
    method?: 'GET' | 'POST';
    params?: Record<string, unknown>;
    body?: Record<string, unknown>;
    limit?: number;
  }): Promise<unknown> {
    const path = validateRedditPath(input.path);
    assertReadScoped(path, input.account_id);
    if (input.method === 'POST') {
      if (!/(?:\/reports|\/history|\/query|\/search)$/.test(path)) {
        throw new AdportError('INVALID_INPUT', 'reddit: read-only POST is limited to documented reports, history, query, and search endpoints');
      }
      return this.client.post(path, input.body ?? {});
    }
    if (!path.startsWith(`ad_accounts/${input.account_id}/`) && path !== `ad_accounts/${input.account_id}`) {
      // A global resource ID alone never proves account authorization.
      const [collection, resourceId] = path.split('/');
      // A post names its profile, not an ad account.
      if (collection === 'structured_posts') await this.creatives.assertPostOwned(input.account_id, resourceId!);
      else await this.assertOwnedResource(path, input.account_id);
    }
    if (input.limit) return this.client.getPaged(path, input.params, input.limit);
    return this.client.get(path, input.params);
  }

  async listCampaigns(accountId: string, ids: string[] = []): Promise<{ campaigns: RedditCampaign[]; truncated: boolean }> {
    const { rows, truncated } = await this.client.list<RedditCampaign>(
      `ad_accounts/${encodeURIComponent(accountId)}/campaigns`,
      { ...(ids.length ? { id: ids } : {}), 'page.size': Math.min(ids.length || 100, 100) },
      ids.length || 1000,
    );
    return { campaigns: rows, truncated: truncated && !ids.length };
  }

  /** The report returns IDs only. An entity that Reddit no longer lists keeps its ID as the name. */
  private async addNames(accountId: string, level: keyof typeof COLLECTION, rows: ReportRow[]): Promise<void> {
    const ids = [...new Set(rows.map(row => row.entity.id))], entities = new Map<string, RedditEntity>();
    for (let start = 0; start < ids.length; start += MAX_IDS) {
      const page = await this.client.getPaged<RedditEntity>(
        `ad_accounts/${encodeURIComponent(accountId)}/${COLLECTION[level]}`,
        { id: ids.slice(start, start + MAX_IDS), 'page.size': MAX_IDS },
        MAX_IDS,
      );
      for (const entity of page) entities.set(entity.id, entity);
    }
    for (const { entity } of rows) {
      const current = entities.get(entity.id);
      if (!current) continue;
      entity.name = current.name;
      entity.status = current.effective_status ?? current.configured_status;
    }
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
    const { execute: _execute, ...preview } = plan;
    return { ...preview, serverValidated: false };
  }

  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
    const result = await plan.execute();
    return Array.isArray(result) ? { applied: true, resourceIds: result } : result;
  }

  private async fetchReportPages(
    accountId: string,
    body: Record<string, unknown>,
    limit: number,
  ): Promise<{ metrics: Array<Record<string, unknown>>; metrics_updated_at?: string; truncated: boolean }> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new AdportError('INVALID_INPUT', 'reddit: report limit must be a positive safe integer');
    const path = `ad_accounts/${encodeURIComponent(accountId)}/reports?page.size=${Math.min(limit, 1000)}`;
    const rows: Array<Record<string, unknown>> = [], seen = new Set<string>();
    let url = this.client.nextUrl(path, path), updatedAt: string | undefined;
    while (true) {
      if (seen.has(url) || seen.size >= 1000) throw new AdportError('PROVIDER_ERROR', 'reddit: report pagination did not terminate');
      seen.add(url);
      // The current v3 report operation is POST-only, including next_url pages.
      const page = await this.client.post<{ metrics?: Array<Record<string, unknown>>; metrics_updated_at?: string }>(url, body);
      if (!isRecord(page.data) || !Array.isArray(page.data.metrics) || page.data.metrics.some(row => !isRecord(row))) throw new AdportError('PROVIDER_ERROR', 'reddit: malformed report metrics');
      rows.push(...page.data.metrics);
      if (updatedAt === undefined && typeof page.data.metrics_updated_at === 'string') updatedAt = page.data.metrics_updated_at;
      const next = page.pagination?.next_url;
      if (rows.length >= limit || !next) return { metrics: rows.slice(0, limit), truncated: rows.length > limit || Boolean(next), ...(updatedAt ? { metrics_updated_at: updatedAt } : {}) };
      url = this.client.nextUrl(next, path);
    }
  }

  private toReportRow(
    raw: Record<string, unknown>,
    accountName: string,
    accountId: string,
    query: NormalizedQuery,
    breakdown?: string,
  ): ReportRow {
    const value = (key: string) => { const v = raw[key]; if (v === null || v === undefined || v === '' || !['number', 'string'].includes(typeof v)) return undefined; const number = Number(v); if (!Number.isFinite(number)) throw new AdportError('PROVIDER_ERROR', `reddit: invalid numeric report field ${key}`); return number; };
    const all: Partial<Record<MetricName, number>> = {};
    for (const [metric, field, divisor] of [['spend', 'spend', REDDIT_MICROS], ['impressions', 'impressions', 1], ['clicks', 'clicks', 1], ['conversion_value', 'conversion_purchase_total_value', 100]] as const) { const v = value(field); if (v !== undefined) all[metric] = v / divisor; }
    const clickConversions = value('conversion_purchase_clicks'), viewConversions = value('conversion_purchase_views');
    if (clickConversions !== undefined && viewConversions !== undefined) all.conversions = clickConversions + viewConversions;
    addRatios(all);
    const entityId = breakdown ? String(raw[breakdown] ?? '') : accountId;
    if (!entityId) throw new AdportError('PROVIDER_ERROR', 'reddit: report row is missing its requested entity breakdown');
    return {
      provider: this.id,
      accountId,
      entity: { level: query.level, id: entityId, name: breakdown ? entityId : accountName },
      metrics: pickMetrics(all, query.metrics),
    };
  }

  private async plan(op: WriteOperation, guard: WriteGuard): Promise<WritePlan<string[] | WriteResult>> {
    if (['reddit_create_catalog_products', 'reddit_update_catalog_products', 'reddit_delete_catalog_products'].includes(op.tool)) return this.catalogProducts.plan(op);
    if (['reddit_create_catalog_feed', 'reddit_update_catalog_feed', 'reddit_set_catalog_feed_schedule_status', 'reddit_delete_catalog_feed'].includes(op.tool)) return this.catalogFeeds.plan(op);
    if (['reddit_create_catalog_product_set', 'reddit_update_catalog_product_set', 'reddit_delete_catalog_product_set'].includes(op.tool)) return this.catalogContent.plan(op);
    if (['reddit_set_catalog_access', 'reddit_create_catalog', 'reddit_rename_catalog', 'reddit_set_catalog_event_sources', 'reddit_delete_catalog'].includes(op.tool)) return this.catalogs.plan(op);
    if (/^reddit_(?:create_(?:customer_audience|pixel_audience|engagement_audience|saved_audience)|update_(?:audience_users|saved_audience)|delete_(?:audience|saved_audience)|send_conversion_events)$/.test(op.tool)) return this.management.plan(op, guard);
    if (/^reddit_(?:create_(?:ad_group|ad|post|text_asset)|upload_asset|import_asset_url|stage_post_copy|update_(?:ad_group|ad|targeting)|set_(?:ad_group_budget|ad_group_bidding|ad_group_schedule|ad_group_status|ad_status)|archive_entity|rename_asset|delete_asset)$/.test(op.tool)) return this.creatives.plan(op, guard);
    redditId.parse(op.accountId);
    const expectedKind = op.tool === 'reddit_api_delete' ? 'remove' : op.tool === 'reddit_create_campaign' || op.tool === 'reddit_api_create' ? 'create' : 'update';
    if (op.provider !== this.id || op.kind !== expectedKind) throw new AdportError('INVALID_INPUT', 'reddit: provider or operation kind mismatch');
    const payload = op.payload as never;
    switch (op.tool) {
      case 'reddit_create_campaign': return this.planCreateCampaign(op.accountId, createCampaign.parse(op.payload), guard);
      case 'reddit_set_campaign_status': return this.planSetStatus(op.accountId, setCampaignStatus.parse(op.payload));
      case 'reddit_rename_campaign': return this.planRename(op.accountId, renameCampaign.parse(op.payload));
      case 'reddit_set_budget': return this.planSetBudget(op.accountId, setCampaignBudget.parse(op.payload));
      case 'reddit_api_create': return this.planApiCreate(op.accountId, payload, guard);
      case 'reddit_api_update': return this.planApiUpdate(op.accountId, payload);
      case 'reddit_api_delete': return this.planApiDelete(op.accountId, payload);
      default: throw new AdportError('PROVIDER_ERROR', `reddit: unsupported write tool ${op.tool}`);
    }
  }

  private async planCreateCampaign(
    accountId: string,
    payload: z.output<typeof createCampaign>,
    guard: WriteGuard,
  ): Promise<WritePlan<string[] | WriteResult>> {
    const requested = payload.configured_status;
    const status = guard.forcePausedCreation ? 'PAUSED' : requested;
    const coercions = requested !== status
      ? ['configured_status coerced to PAUSED by policy (paused_creation)']
      : [];
    const data: Record<string, unknown> = {
      name: payload.name,
      configured_status: status,
      objective: payload.objective,
      funding_instrument_id: payload.funding_instrument_id,
      is_campaign_budget_optimization: payload.budget_micros !== undefined,
      ...(payload.budget_micros ? {
        goal_type: payload.budget_type,
        goal_value: payload.budget_micros,
        conversion_pixel_id: payload.conversion_pixel_id,
      } : {}),
      ...(payload.spend_cap_micros ? { spend_cap: payload.spend_cap_micros } : {}),
    };
    const budgetDeltas: WritePreview['budgetDeltas'] = [];
    if (payload.budget_micros) budgetDeltas.push({ target: `new campaign "${payload.name}" ${payload.budget_type === 'LIFETIME_SPEND' ? 'lifetime' : 'daily'} budget`, toMicros: payload.budget_micros });
    if (payload.spend_cap_micros) budgetDeltas.push({ target: `new campaign "${payload.name}" spend cap`, toMicros: payload.spend_cap_micros });
    return {
      summary: `Create Reddit campaign "${payload.name}" (${payload.objective}, ${status.toLowerCase()})`,
      changes: [`+ POST /ad_accounts/${accountId}/campaigns ${JSON.stringify({ data })}`],
      coercions,
      budgetDeltas,
      execute: async () => verifyReceipt(await this.client.post<RedditCampaign>(`ad_accounts/${encodeURIComponent(accountId)}/campaigns`, { data }), accountId, data),
    };
  }

  private async planSetStatus(
    accountId: string,
    payload: { campaign_id: string; configured_status: 'ACTIVE' | 'PAUSED' },
  ): Promise<WritePlan<string[] | WriteResult>> {
    const campaign = await this.getOwnedCampaign(accountId, payload.campaign_id);
    return {
      summary: `Set Reddit campaign "${campaign.name}" → ${payload.configured_status.toLowerCase()}`,
      changes: [`~ campaign ${campaign.id} configured_status ${campaign.configured_status} → ${payload.configured_status}`],
      coercions: [], budgetDeltas: [],
      execute: async () => verifyReceipt(await this.client.patch<RedditCampaign>(`campaigns/${encodeURIComponent(campaign.id)}`, {
        data: { configured_status: payload.configured_status },
      }), accountId, { id: campaign.id, configured_status: payload.configured_status }),
    };
  }

  private async planRename(accountId: string, payload: { campaign_id: string; name: string }): Promise<WritePlan<string[] | WriteResult>> {
    const campaign = await this.getOwnedCampaign(accountId, payload.campaign_id);
    return {
      ...renamePreview({ provider: 'reddit', platform: 'Reddit', label: 'campaign', id: campaign.id, before: campaign.name, name: payload.name }),
      execute: async () => verifyReceipt(await this.client.patch<RedditCampaign>(`campaigns/${encodeURIComponent(campaign.id)}`, { data: { name: payload.name } }), accountId, { id: campaign.id, name: payload.name }),
    };
  }

  private async planSetBudget(
    accountId: string,
    payload: { campaign_id: string; budget_micros: number; budget_type?: 'DAILY_SPEND' | 'LIFETIME_SPEND' },
  ): Promise<WritePlan<string[] | WriteResult>> {
    const campaign = await this.getOwnedCampaign(accountId, payload.campaign_id);
    if (!campaign.is_campaign_budget_optimization) {
      throw new AdportError('INVALID_INPUT', `reddit: campaign "${campaign.name}" is not a CBO campaign; budget its ad groups instead`);
    }
    if (!['DAILY_SPEND', 'LIFETIME_SPEND'].includes(String(campaign.goal_type)) || !Number.isSafeInteger(campaign.goal_value) || Number(campaign.goal_value) < 0) throw new AdportError('INVALID_INPUT', 'reddit: current CBO budget/type is unavailable');
    if (payload.budget_type && payload.budget_type !== campaign.goal_type) throw new AdportError('INVALID_INPUT', 'reddit: campaign budget type is immutable; the existing type must be preserved');
    return {
      summary: `Change Reddit campaign "${campaign.name}" budget ${campaign.goal_value ?? '?'} → ${payload.budget_micros} micros`,
      changes: [`~ campaign ${campaign.id} ${campaign.goal_type ?? 'goal'} ${campaign.goal_value ?? '?'} → ${payload.budget_micros}`],
      coercions: [],
      budgetDeltas: [{ target: `campaign "${campaign.name}" ${campaign.goal_type === 'LIFETIME_SPEND' ? 'lifetime' : 'daily'} budget`, fromMicros: campaign.goal_value, toMicros: payload.budget_micros }],
      execute: async () => verifyReceipt(await this.client.patch<RedditCampaign>(`campaigns/${encodeURIComponent(campaign.id)}`, {
        data: { goal_value: payload.budget_micros },
      }), accountId, { id: campaign.id, goal_value: payload.budget_micros }),
    };
  }

  private async planApiCreate(
    accountId: string,
    payload: { path: string; body: Record<string, unknown> },
    guard: WriteGuard,
  ): Promise<WritePlan<string[] | WriteResult>> {
    const path = validateRedditPath(payload.path);
    if (!new Set(['campaigns', 'ad_groups', 'ads', 'custom_audiences', 'saved_audiences']).has(path.split('/')[2] ?? '') || path.split('/').length !== 3 || !path.startsWith(`ad_accounts/${accountId}/`)) {
      throw new AdportError('INVALID_INPUT', 'reddit: create path must be under the selected ad account');
    }
    const body = structuredClone(payload.body);
    if (!isRecord(body.data)) throw new AdportError('INVALID_INPUT', 'reddit: native create requires one data object');
    if (body.data.ad_account_id !== undefined && body.data.ad_account_id !== accountId) throw new AdportError('INVALID_INPUT', 'reddit: create body account differs from the selected account');
    if (path.endsWith('/ad_groups')) {
      if (typeof body.data.campaign_id !== 'string') throw new AdportError('INVALID_INPUT', 'reddit: ad-group creation requires campaign_id');
      await this.getOwnedCampaign(accountId, body.data.campaign_id);
    }
    if (path.endsWith('/ads')) {
      if (typeof body.data.ad_group_id !== 'string') throw new AdportError('INVALID_INPUT', 'reddit: ad creation requires ad_group_id');
      const group = (await this.client.get<Record<string, unknown>>(`ad_groups/${encodeURIComponent(body.data.ad_group_id)}`)).data;
      if (!isRecord(group) || group.id !== body.data.ad_group_id || group.ad_account_id !== accountId || typeof group.campaign_id !== 'string') throw new AdportError('INVALID_INPUT', 'reddit: ad-group parent ownership mismatch');
      await this.getOwnedCampaign(accountId, group.campaign_id);
      if (typeof body.data.post_id === 'string') await this.creatives.assertPostOwned(accountId, body.data.post_id);
      if (typeof body.data.profile_id === 'string') await this.creatives.assertProfileAvailable(accountId, body.data.profile_id);
    }
    if (isRecord(body.data.targeting)) await this.creatives.assertTargetingAvailable(accountId, body.data.targeting);
    if (path.endsWith('/custom_audiences')) {
      const config = isRecord(body.data.pixel_audience_config) ? body.data.pixel_audience_config : {};
      if (Array.isArray(config.pixel_ids)) {
        const pixels = await this.client.getPaged<Record<string, unknown>>(`ad_accounts/${accountId}/pixels`, {}, 1000), known = new Set(pixels.map(row => row.id));
        if (config.pixel_ids.some(value => !known.has(value))) throw new AdportError('INVALID_INPUT', 'reddit: retargeting Pixel is not available to this account');
      }
      const engagement = isRecord(body.data.engagement_audience_config) ? body.data.engagement_audience_config : {};
      if (Array.isArray(engagement.campaign_ids)) for (const value of engagement.campaign_ids) await this.getOwnedCampaign(accountId, redditId.parse(value));
    }
    const coercions: string[] = [];
    if (guard.forcePausedCreation) {
      coerceCreatedStatuses(body, coercions, /\/(?:campaigns|ad_groups|ads)$/.test(path));
    }
    return {
      summary: `Create Reddit resource via /${path}`,
      changes: [`+ POST /${path} ${JSON.stringify(body)}`],
      coercions,
      budgetDeltas: collectMicros(body),
      execute: async () => verifyReceipt(await this.client.post(path, body), accountId, body.data as Record<string, unknown>),
    };
  }

  private async planApiUpdate(
    accountId: string,
    payload: { path: string; body: Record<string, unknown> },
  ): Promise<WritePlan<string[] | WriteResult>> {
    const path = validateRedditPath(payload.path);
    const current = await this.assertOwnedResource(path, accountId);
    if (hasField(payload.body, MONEY_KEY)) {
      throw new AdportError('INVALID_INPUT', 'reddit: budget, bid, goal, and spend-cap updates require a typed budget tool for policy checks');
    }
    if (!isRecord(payload.body.data)) throw new AdportError('INVALID_INPUT', 'reddit: native update requires one data object');
    for (const key of ['ad_account_id', 'account_id', 'campaign_id', 'ad_group_id']) if (payload.body.data[key] !== undefined && payload.body.data[key] !== current[key]) throw new AdportError('INVALID_INPUT', 'reddit: parent/account changes require a dedicated tool and cannot be forwarded as generic metadata');
    if (typeof payload.body.data.post_id === 'string') await this.creatives.assertPostOwned(accountId, payload.body.data.post_id);
    if (typeof payload.body.data.profile_id === 'string') await this.creatives.assertProfileAvailable(accountId, payload.body.data.profile_id);
    if (isRecord(payload.body.data.targeting)) await this.creatives.assertTargetingAvailable(accountId, payload.body.data.targeting);
    return {
      summary: `Update Reddit resource via /${path}`,
      changes: [`~ PATCH /${path} ${JSON.stringify(payload.body)}`],
      coercions: [], budgetDeltas: [],
      execute: async () => verifyReceipt(await this.client.patch(path, payload.body), accountId, { ...payload.body.data as Record<string, unknown>, id: path.split('/').at(-1) }),
    };
  }

  private async planApiDelete(accountId: string, payload: { path: string }): Promise<WritePlan<string[] | WriteResult>> {
    const path = validateRedditPath(payload.path);
    await this.assertOwnedResource(path, accountId);
    return {
      summary: `Permanently delete Reddit resource via /${path}`,
      changes: [`- DELETE /${path}`],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        const result = await this.client.delete(path), ids = extractIds(result), expected = path.split('/').at(-1)!;
        if (ids.length && (ids.length !== 1 || ids[0] !== expected)) throw new AdportError('PROVIDER_ERROR', 'reddit: deletion receipt ID mismatch; reconcile before retrying', { resource_ids: ids });
        return [expected];
      },
    };
  }

  private async getOwnedCampaign(accountId: string, campaignId: string): Promise<RedditCampaign> {
    const campaign = (await this.client.get<RedditCampaign>(`campaigns/${encodeURIComponent(campaignId)}`)).data;
    if (!campaign || campaign.id !== campaignId || campaign.ad_account_id !== accountId) {
      throw new AdportError('INVALID_INPUT', `reddit: campaign ${campaignId} does not belong to selected account ${accountId}`);
    }
    return campaign;
  }

  private async assertOwnedResource(path: string, accountId: string): Promise<Record<string, unknown>> {
    const resource = (await this.client.get<Record<string, unknown>>(path)).data;
    if (!isRecord(resource) || String(resource.ad_account_id ?? '') !== accountId) {
      throw new AdportError('INVALID_INPUT', `reddit: /${path} does not prove ownership by selected account ${accountId}`);
    }
    if (resource.id !== path.split('/').at(-1)) throw new AdportError('INVALID_INPUT', 'reddit: resource response ID mismatch');
    return resource;
  }
}

/** Reddit reads reports by the hour, so half-hour time zones start at the full hour before midnight. */
function fullHour(at: number): string {
  return new Date(Math.floor(at / HOUR_MS) * HOUR_MS).toISOString().replace('.000', '');
}

function validateRedditPath(path: string): string {
  const normalized = trimSlashes(path).trim();
  if (!/^[A-Za-z0-9_.~/-]{3,220}$/.test(normalized) || normalized.includes('..') || normalized.includes('//')) {
    throw new AdportError('INVALID_INPUT', `reddit: invalid Ads API v3 path "${path}"`);
  }
  return normalized;
}

function assertReadScoped(path: string, accountId: string): void {
  if (path === `ad_accounts/${accountId}` || path.startsWith(`ad_accounts/${accountId}/`)) return;
  if (/^(campaigns|ad_groups|ads|structured_posts)\/[^/]+$/.test(path)) return;
  throw new AdportError('INVALID_INPUT', 'reddit: read path must be selected-account scoped or a single campaign/ad-group/ad/post resource');
}

function coerceCreatedStatuses(value: Record<string, unknown>, coercions: string[], statusBearingPath: boolean): void {
  const data = isRecord(value.data) ? value.data : value;
  const visit = (item: unknown, path = 'body'): void => {
    if (Array.isArray(item)) return item.forEach((child, index) => visit(child, `${path}[${index}]`));
    if (!isRecord(item)) return;
    for (const [key, child] of Object.entries(item)) {
      if (key === 'configured_status' && child !== 'PAUSED') {
        item[key] = 'PAUSED';
        coercions.push(`${path}.${key} coerced to PAUSED by policy (paused_creation)`);
      } else visit(child, `${path}.${key}`);
    }
  };
  visit(value);
  if (statusBearingPath && data.configured_status === undefined) {
    data.configured_status = 'PAUSED';
    coercions.push('body.data.configured_status set to PAUSED by policy (paused_creation)');
  }
}

const MONEY_KEY = /(?:goal_value|spend_cap|bid_value|budget(?:_micros)?|daily_budget|lifetime_budget)$/i;

function collectMicros(value: unknown, path = 'body'): WritePreview['budgetDeltas'] {
  if (Array.isArray(value)) return value.flatMap((child, index) => collectMicros(child, `${path}[${index}]`));
  if (!isRecord(value)) return [];
  const deltas: WritePreview['budgetDeltas'] = [];
  for (const [key, child] of Object.entries(value)) {
    if (MONEY_KEY.test(key) && child !== null) {
      if (typeof child !== 'number' || !Number.isSafeInteger(child) || child < 0) throw new AdportError('INVALID_INPUT', 'reddit: native monetary create fields must be non-negative safe integer micros');
      deltas.push({ target: `${path}.${key}`, toMicros: Number(child) });
    }
    deltas.push(...collectMicros(child, `${path}.${key}`));
  }
  return deltas;
}

function extractIds(envelope: RedditEnvelope<unknown>): string[] {
  const rows = Array.isArray(envelope.data) ? envelope.data : [envelope.data];
  return rows.filter(isRecord).flatMap(row => typeof row.id === 'string' ? [row.id] : []);
}
function verifyReceipt(envelope: RedditEnvelope<unknown>, account: string, expected: Record<string, unknown>): string[] {
  const ids = extractIds(envelope), row = envelope.data;
  const keys = ['id', 'name', 'configured_status', 'goal_value', 'goal_type', 'spend_cap', 'bid_value', 'campaign_id', 'ad_group_id', 'post_id', 'objective', 'is_campaign_budget_optimization'];
  if (!isRecord(row) || ids.length !== 1 || row.ad_account_id !== account || keys.some(key => expected[key] !== undefined && row[key] !== expected[key])) throw new AdportError('PROVIDER_ERROR', 'reddit: mutation receipt ID/account/status/money mismatch; reconcile before retrying', { resource_ids: ids });
  return ids;
}
