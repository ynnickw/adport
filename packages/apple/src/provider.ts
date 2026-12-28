import {
  renamePreview,
  AdportError,
  earlierEnds,
  isRecord,
  LocalMediaResolver,
  type MediaResolver,
  type MediaSource,
  addRatios,
  reportAccounts,
  pickMetrics,
  providerFailure,
  resolveDateRange,
  roundMetrics,
  toMicros,
  type Account,
  type AdProvider,
  type CopyTarget,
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
  writePlanFor,
} from '@adport/core';
import type { z } from 'zod';
import { AppleAdsClient, type AppleEnvelope } from './client.js';
import { AppleNativeService, owned } from './native.js';
import { AppleMapsService } from './maps.js';
import { appleCopies } from './copies.js';
import type {
  applyRecommendationsPayload,
  createAdGroupPayload,
  createCampaignPayload,
  createKeywordPayload,
  dismissRecommendationsPayload,
  setBidPayload,
  uploadAssetPayload,
} from './tools.js';

/** Apple Money amounts are strings in whole currency units. */
interface Money {
  amount: string;
  currency: string;
}

interface AppleCampaign {
  id: number;
  adAccountId?: number;
  name: string;
  status: 'ENABLED' | 'PAUSED';
  systemStatus?: string;
  displayStatus?: string;
  dailyBudget?: { value?: Money };
  promotedObjectId?: string;
  promotedObjectType?: string;
  billingEvent?: string;
  targeting?: Record<string, unknown>;
  startTime?: string;
  endTime?: string;
}

interface AppleScheduled {
  id?: number | string;
  name?: string;
  status?: string | null;
  adAccountId?: number | string | null;
  campaignId?: number | null;
  startTime?: string | null;
  endTime?: string | null;
  deleted?: boolean | null;
}

interface SpendRow {
  impressions?: number;
  taps?: number;
  ttr?: number;
  totalInstalls?: number;
  localSpend?: Money;
  tapInstallCPI?: Money;
  tapInstallRate?: number;
}

interface ReportingRow {
  totalMetrics?: SpendRow;
  metadata?: { id?: number; name?: string; status?: string; campaignId?: number; adGroupId?: number };
}

interface AppleRecommendation {
  id?: string;
  campaignId?: number;
  campaignName?: string;
  dailyBudget?: Money;
  suggestedDailyBudgetAmount?: Money;
  bidStrategy?: { bidAmount?: Money };
  recommendedTargetCPA?: Money;
}

interface AppleSharedBudget {
  id?: number;
  name?: string;
  value?: Money;
  adAccountIds?: number[];
}

interface AppleBiddableResource {
  id?: number;
  name?: string;
  bid?: Money;
  bidStrategy?: { bidStrategyType?: string; bidStrategyGoal?: string; bid?: Money };
}

const APPLE_READ_GET_ROOTS = /^(?:acls|me|advertiser-resources|ad-accounts\/[^/?]+|adgroups\/[^/?]+|ads\/[^/?]+|apps\/[^/?]+|assets\/[^/?]+|business-brands\/[^/?]+|business-categories\/[^/?]+|campaigns\/[^/?]+(?:\/legacy-app-limited-status-reason-details)?|change-history\/[^/?]+|creatives\/[^/?]+|keywords\/[^/?]+|location-groups\/[^/?]+|locations\/[^/?]+|negative-keywords\/[^/?]+|orgs\/[^/?]+|product-pages\/[^/?]+|rejection-reasons\/apps\/[^/?]+|shared-budgets\/[^/?]+|search\/(?:apps|geo))(?:\?.*)?$/;
const APPLE_READ_POST_ROOTS = /^(?:(?:adgroups|ads|assets|business-brands|business-categories|campaigns|change-history|creatives|eligibilities\/apps|insights\/apps\/(?:impression-share|search-term-popularity)|keywords|location-groups|locations|metadata\/apps\/supported-languages|negative-keywords|product-pages(?:\/locale-details)?|recommendations\/(?:daily-budgets|target-cpas)|rejection-reasons\/(?:apps|business-brands)|reports\/(?:apps|business-brands)\/(?:adgroups|ads|campaigns|keywords|searchterms)|shared-budgets|suggestions\/(?:categories|keywords|phrases|target-cpas))\/query|apps\/[^/?]+\/locale-details\/query|search\/geo)$/;
const APPLE_CREATE_PATHS = /^(?:ad-accounts|adgroups|ads|campaigns|creatives|keywords|keywords\/bulk-create|location-groups|negative-keywords|negative-keywords\/bulk-create|shared-budgets)$/;
const APPLE_UPDATE_PATHS = /^(?:ad-accounts|adgroups|ads|campaigns|creatives|keywords|location-groups|negative-keywords|shared-budgets)\/[^/?]+$|^(?:keywords|negative-keywords)\/bulk-update$/;
const APPLE_DELETE_PATHS = /^(?:adgroups|ads|assets|campaigns|creatives|keywords|location-groups|negative-keywords|shared-budgets)\/[^/?]+$/;

/** Apple reads and writes UTC date-times without an offset. */
const appleTime = (value: string) => value.replace(/Z$/, '');
const utcMs = (value: string) => Date.parse(value.endsWith('Z') ? value : `${value}Z`);
function assertEndAfterStart(entity: string, start?: string | null, end?: string | null): void {
  if (start && end && utcMs(end) <= utcMs(start)) throw new AdportError('INVALID_INPUT', `apple: ${entity} end must be after its start`);
}

const APP_REPORTS = 'reports/apps', MAPS_REPORTS = 'reports/business-brands';
const REPORT_ENTITY = { account: 'campaigns', campaign: 'campaigns', ad_group: 'adgroups', ad: 'ads' } as const;
const MAX_CAMPAIGNS = 10_000, MAX_REPORT_PAGE = 5000;
const reportRoot = (campaign: AppleCampaign): string => campaign.promotedObjectType === 'BUSINESS_BRAND' ? MAPS_REPORTS : APP_REPORTS;

export class AppleAdsProvider implements AdProvider {
  readonly id = 'apple';
  readonly native: AppleNativeService;
  readonly maps: AppleMapsService;
  readonly copies: (accountId: string) => CopyTarget;

  constructor(private readonly client: AppleAdsClient, private readonly media: MediaResolver = new LocalMediaResolver()) {
    this.native = new AppleNativeService(client);
    this.maps = new AppleMapsService(client);
    this.copies = appleCopies(client);
  }

  capabilities(): ProviderCapabilities {
    // The Platform API has no validate-only mode. Previews remain client-side.
    return { serverDryRun: false };
  }

  standardActions(): StandardActions {
    return {
      pauseCampaign: (accountId, campaignId) => ({
        tool: 'apple_set_campaign_status',
        input: { account_id: accountId, campaign_id: campaignId, status: 'PAUSED' },
      }),
    };
  }

  /** v1 exposes one ACL entry per ad account. */
  async listAccounts(): Promise<Account[]> {
    const envelope = await this.client.request<{
      acls?: Array<{ adAccount?: { id?: number; name?: string; orgId?: number }; roles?: string[] }>;
    }>('GET', 'acls');
    const accounts: Account[] = (envelope.result?.acls ?? []).flatMap((acl) => (acl.adAccount?.id === undefined ? [] : [{
      provider: this.id,
      id: String(acl.adAccount.id),
      name: acl.adAccount.name ?? String(acl.adAccount.id),
      status: acl.roles?.join(',') || undefined,
    }]));
    for (const account of accounts) {
      Object.assign(account, await this.accountMetadata(account.id));
    }
    return accounts;
  }

  async accountMetadata(accountId: string): Promise<Pick<Account, 'currency' | 'timezone'>> {
    try {
      const detail = await this.client.request<{ currency?: string; timezone?: string }>('GET', `ad-accounts/${accountId}`, { adAccountId: accountId });
      return { currency: detail.result?.currency, timezone: detail.result?.timezone };
    } catch (error) {
      // A role without access to the details of one ad account must not hide the others.
      if (providerFailure(error) === 'permission') return {};
      throw error;
    }
  }

  async listCampaigns(adAccountId: string, limit = 100, offset = 0): Promise<AppleCampaign[]> {
    const envelope = await this.client.request<AppleCampaign[]>('POST', 'campaigns/query', {
      adAccountId,
      body: { pagination: { offset, pageSize: Math.min(limit, 1000), fetchTotalCount: false } },
    });
    return envelope.result ?? [];
  }

  async getCampaign(adAccountId: string, campaignId: string): Promise<AppleCampaign> {
    const envelope = await this.client.request<AppleCampaign>('GET', `campaigns/${campaignId}`, { adAccountId });
    const campaign = envelope.result;
    if (!campaign) {
      throw new AdportError('PROVIDER_ERROR', `apple: campaign ${campaignId} not found in ad account ${adAccountId}`);
    }
    return campaign;
  }

  /**
   * Safe low-level access to the documented read surface. Apple uses POST for
   * selectors and reports, so method alone cannot determine mutability.
   */
  async apiRead(input: {
    account_id?: string;
    method: 'GET' | 'POST';
    path: string;
    body?: Record<string, unknown>;
  }): Promise<unknown> {
    const path = normalizeApiPath(input.path);
    const allowed = input.method === 'GET' ? APPLE_READ_GET_ROOTS.test(path) : APPLE_READ_POST_ROOTS.test(path);
    if (!allowed) {
      throw new AdportError('INVALID_INPUT', `apple: unsupported read path "${path}"`);
    }
    const envelope = await this.client.request(input.method, path, {
      ...(input.account_id ? { adAccountId: input.account_id } : {}),
      ...(input.body ? { body: input.body } : {}),
    });
    return envelope;
  }

  async report(query: NormalizedQuery): Promise<Report> {
    const range = resolveDateRange(query.dateRange);
    const accountIds = query.accountIds ?? (await this.listAccounts()).map((a) => a.id);
    return reportAccounts(accountIds, query.limit ?? 200, async (adAccountId, room) => {
      const campaigns = await this.reportedCampaigns(adAccountId);
      let truncated = campaigns.length >= MAX_CAMPAIGNS;
      const reports = query.level === 'ad_group' || query.level === 'ad'
        // Apple requires a campaignId filter for every child report.
        ? campaigns.map(campaign => ({ root: reportRoot(campaign), campaignId: String(campaign.id) }))
        // App Store and Apple Maps results come from separate reports.
        : [...new Set([APP_REPORTS, ...campaigns.map(reportRoot)])].map(root => ({ root, campaignId: undefined }));
      const providerRows: ReportRow[] = [];
      // An account row adds up all campaigns, whatever the limit.
      const limit = query.level === 'account' ? MAX_CAMPAIGNS : room;
      const rowQuery = query.level === 'account' ? { ...query, metrics: ['spend', 'impressions', 'clicks', 'conversions', ...query.metrics] satisfies MetricName[] } : query;
      for (const { root, campaignId } of reports) {
        if (providerRows.length >= limit) { truncated = true; break; }
        const page = await this.reportRows(adAccountId, `${root}/${REPORT_ENTITY[query.level]}/query`, limit - providerRows.length, {
          sorting: [{ field: 'id', order: 'ASC' }],
          ...(campaignId ? { filters: [{ field: 'campaignId', operator: 'EQUALS', value: [campaignId] }] } : {}),
          // ORTZ is the reporting time zone of the ad account.
          timeRange: { start: range.start, end: range.end, timeZone: 'ORTZ' },
          options: { includeRows: ['GRAND_TOTAL'] },
        });
        truncated ||= page.truncated;
        providerRows.push(...page.rows.map(row => this.toReportRow(row, adAccountId, rowQuery)));
      }
      if (query.level !== 'account' || !providerRows.length) return { rows: providerRows, truncated };
      const row = aggregateAccountRows(providerRows, this.id, adAccountId);
      return { rows: [{ ...row, metrics: pickMetrics(row.metrics, query.metrics) }], truncated };
    });
  }

  private async reportedCampaigns(adAccountId: string): Promise<AppleCampaign[]> {
    const campaigns: AppleCampaign[] = [];
    while (campaigns.length < MAX_CAMPAIGNS) {
      const page = await this.listCampaigns(adAccountId, 1000, campaigns.length);
      campaigns.push(...page);
      if (page.length < 1000) break;
    }
    return campaigns;
  }

  private async reportRows(adAccountId: string, path: string, limit: number, body: Record<string, unknown>): Promise<{ rows: ReportingRow[]; truncated: boolean }> {
    const rows: ReportingRow[] = [];
    while (true) {
      const pageSize = Math.min(limit - rows.length, MAX_REPORT_PAGE);
      const envelope = await this.client.request<{ rows?: ReportingRow[] }>('POST', path, {
        adAccountId, body: { pagination: { offset: rows.length, pageSize }, ...body },
      });
      const page = envelope.result?.rows ?? [], total = envelope.pagination?.totalCount;
      rows.push(...page);
      const more = total === undefined ? page.length >= pageSize : total > rows.length;
      if (!more || !page.length || rows.length >= limit) return { rows: rows.slice(0, limit), truncated: more };
    }
  }

  private toReportRow(row: ReportingRow, adAccountId: string, query: NormalizedQuery): ReportRow {
    const total = row.totalMetrics ?? {};
    const spend = total.localSpend?.amount === undefined ? undefined : Number(total.localSpend.amount);
    const impressions = total.impressions;
    // Apple has taps, not clicks; installs are the conversion event, which Maps reports lack. No revenue metric exists.
    const clicks = total.taps;
    const conversions = total.totalInstalls;
    const all = availableMetrics({ spend, impressions, clicks, conversions });
    return {
      provider: this.id,
      accountId: adAccountId,
      ...(total.localSpend?.currency ? { currency: total.localSpend.currency } : {}),
      entity: {
        level: query.level === 'account' ? 'campaign' : query.level,
        id: String(row.metadata?.id ?? ''),
        name: row.metadata?.name ?? '',
        status: row.metadata?.status,
      },
      metrics: pickMetrics(all, query.metrics),
    };
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const { execute: _execute, ...preview } = await writePlanFor(guard, () => this.plan(op, guard));
    return { ...preview, serverValidated: false };
  }

  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    const plan = await writePlanFor(guard, () => this.plan(op, guard));
    const resourceIds = await plan.execute();
    return { applied: true, resourceIds };
  }

  private async plan(op: WriteOperation, guard: WriteGuard): Promise<WritePlan> {
    const payload = op.payload as never;
    switch (op.tool) {
      case 'apple_create_brand_campaign':
      case 'apple_create_brand_ad_group':
      case 'apple_create_brand_creative':
      case 'apple_create_location_group':
      case 'apple_update_location_group':
        return this.maps.plan(op, guard);
      case 'apple_update_targeting':
      case 'apple_update_ad':
      case 'apple_update_creative':
      case 'apple_update_brand_creative_copy':
      case 'apple_set_search_match':
      case 'apple_delete_resource':
        return this.native.plan(op);
      case 'apple_set_campaign_status':
      case 'apple_set_ad_group_status':
      case 'apple_set_keyword_status':
      case 'apple_set_ad_status': {
        const entity = {
          apple_set_campaign_status: { path: 'campaigns', id: 'campaign_id', label: 'campaign' },
          apple_set_ad_group_status: { path: 'adgroups', id: 'ad_group_id', label: 'ad group' },
          apple_set_keyword_status: { path: 'keywords', id: 'keyword_id', label: 'keyword' },
          apple_set_ad_status: { path: 'ads', id: 'ad_id', label: 'ad' },
        }[op.tool];
        const id = String(op.payload[entity.id]);
        const status = String(op.payload.status);
        const path = `${entity.path}/${id}`;
        const current = await owned<{ id?: unknown; name?: string; text?: string; status?: string }>(this.client, op.accountId, entity.path, id, entity.label);
        return {
          summary: `Set ${entity.label} "${current.name ?? current.text ?? id}" status ${current.status ?? 'unknown'} → ${status}`,
          changes: [`~ ${entity.label} ${id} status ${current.status ?? 'unknown'} → ${status}`],
          coercions: [], budgetDeltas: [],
          execute: async () => {
            await this.client.request('PUT', path, { adAccountId: op.accountId, body: { status } });
            return [id];
          },
        };
      }
      case 'apple_create_keywords': {
        const p = op.payload as { ad_group_id: string; keywords: Array<{ text: string; match_type: string; bid?: number; currency?: string; status?: string }> };
        return this.planApiCreate(op.accountId, { path: 'keywords/bulk-create', body: {
          allowPartialSuccess: false,
          items: p.keywords.map((k, correlationId) => ({ correlationId, data: {
            adGroupId: Number(p.ad_group_id), text: k.text, matchType: k.match_type, status: k.status ?? 'PAUSED',
            ...(k.bid === undefined ? {} : { bid: { amount: String(k.bid), currency: k.currency } }),
          } })),
        } }, guard);
      }
      case 'apple_create_negative_keywords': {
        const p = op.payload as { campaign_id?: string; ad_group_id?: string; keywords: Array<{ text: string; match_type: string }> };
        // Negative keywords restrict delivery; pausing them would silently disable exclusions.
        return this.planApiCreate(op.accountId, { path: 'negative-keywords/bulk-create', body: {
          allowPartialSuccess: false,
          items: p.keywords.map((k, correlationId) => ({ correlationId, data: {
            ...(p.ad_group_id ? { adGroupId: Number(p.ad_group_id) } : { campaignId: Number(p.campaign_id) }),
            text: k.text, matchType: k.match_type, status: 'ENABLED',
          } })),
        } }, guard);
      }
      case 'apple_set_campaign_schedule':
        return this.planSetSchedule(op.accountId, 'campaign', String(op.payload.campaign_id), payload);
      case 'apple_set_ad_group_schedule':
        return this.planSetSchedule(op.accountId, 'ad group', String(op.payload.ad_group_id), payload);
      case 'apple_rename_campaign':
        return this.planRename(op.accountId, 'campaign', String(op.payload.campaign_id), String(op.payload.name));
      case 'apple_rename_ad_group':
        return this.planRename(op.accountId, 'ad group', String(op.payload.ad_group_id), String(op.payload.name));
      case 'apple_create_creative': {
        const p = op.payload as { name: string; adam_id: string; product_page_id?: string };
        return this.planApiCreate(op.accountId, { path: 'creatives', body: {
          name: p.name, creativeType: p.product_page_id ? 'CUSTOM_PRODUCT_PAGE' : 'DEFAULT_PRODUCT_PAGE', creativeSpec: {},
          destination: { destinationType: 'APP_STORE_PRODUCT_PAGE', parameters: { adamId: p.adam_id, ...(p.product_page_id ? { productPageId: p.product_page_id } : {}) } },
        } }, guard);
      }
      case 'apple_create_ad': {
        const p = op.payload as { name: string; ad_group_id: string; creative_id: string; status?: string };
        return this.planApiCreate(op.accountId, { path: 'ads', body: { name: p.name, adGroupId: Number(p.ad_group_id), creativeId: Number(p.creative_id), status: p.status ?? 'PAUSED' } }, guard);
      }
      case 'apple_create_campaign':
        return this.planCreateCampaign(op.accountId, payload, guard);
      case 'apple_create_ad_group':
        return this.planCreateAdGroup(op.accountId, payload, guard);
      case 'apple_create_keyword':
        return this.planCreateKeyword(op.accountId, payload, guard);
      case 'apple_set_budget':
        return this.planSetBudget(op.accountId, payload);
      case 'apple_api_create':
        return this.planApiCreate(op.accountId, payload, guard);
      case 'apple_api_update':
        return this.planApiUpdate(op.accountId, payload);
      case 'apple_api_delete':
        return this.planApiDelete(op.accountId, payload);
      case 'apple_upload_asset':
        return this.planUploadAsset(op.accountId, payload);
      case 'apple_apply_recommendations':
        return this.planApplyRecommendations(op.accountId, payload);
      case 'apple_dismiss_recommendations':
        return this.planDismissRecommendations(op.accountId, payload);
      case 'apple_set_bid':
        return this.planSetBid(op.accountId, payload);
      case 'apple_set_shared_budget':
        return this.planSetSharedBudget(op.accountId, payload);
      default:
        throw new AdportError('PROVIDER_ERROR', `apple: unsupported write tool ${op.tool}`);
    }
  }

  private async planCreateCampaign(
    adAccountId: string,
    payload: z.input<typeof createCampaignPayload>,
    guard: WriteGuard,
  ): Promise<WritePlan> {
    assertEndAfterStart('campaign', payload.start_time, payload.end_time);
    const coercions: string[] = [];
    const status = creationStatus(payload.status, guard, coercions);
    const body = {
      adAccountId: Number(adAccountId),
      name: payload.name,
      promotedObjectType: 'APPSTORE_APP',
      promotedObjectId: String(payload.adam_id),
      dailyBudget: { value: { amount: String(payload.daily_budget), currency: payload.currency } },
      billingEvent: 'TAPS',
      bidStrategy: { bidStrategyType: 'MANUAL_CPT', bidStrategyGoal: 'TAP' },
      targeting: {
        supplySource: { include: ['APPSTORE'] },
        countryOrRegion: { include: payload.countries_or_regions },
        supplyPlacement: { include: [payload.placement ?? 'APPSTORE_SEARCH_RESULTS'] },
      },
      status,
      ...(payload.start_time ? { startTime: appleTime(payload.start_time) } : {}),
      ...(payload.end_time ? { endTime: appleTime(payload.end_time) } : {}),
    };
    return {
      summary: `Create Apple Ads campaign "${payload.name}" (${status}), daily budget ${payload.daily_budget} ${payload.currency}`,
      changes: [
        `+ campaign "${payload.name}" app=${payload.adam_id} regions=[${payload.countries_or_regions.join(', ')}] status=${status}${body.startTime ? ` start=${body.startTime}` : ''}${body.endTime ? ` end=${body.endTime}` : ''}`,
      ],
      coercions,
      budgetDeltas: [
        { target: `new campaign "${payload.name}" daily budget`, toMicros: toMicros(payload.daily_budget) },
      ],
      execute: async () => {
        const envelope = await this.client.request<AppleCampaign>('POST', 'campaigns', { adAccountId, body });
        return envelope.result?.id ? [String(envelope.result.id)] : [];
      },
    };
  }

  private async ownedParent(adAccountId: string, entity: 'campaign' | 'ad group', id: string) {
    const collection = entity === 'campaign' ? 'campaigns' : 'adgroups';
    return { path: `${collection}/${id}`, current: await owned<AppleScheduled>(this.client, adAccountId, collection, id, entity) };
  }

  private async planRename(adAccountId: string, entity: 'campaign' | 'ad group', id: string, name: string): Promise<WritePlan> {
    const { path, current } = await this.ownedParent(adAccountId, entity, id);
    return {
      ...renamePreview({ provider: 'apple', platform: 'Apple Ads', label: entity, id, before: current.name, name }),
      execute: async () => {
        await this.client.request('PUT', path, { adAccountId, body: { name } });
        return [id];
      },
    };
  }

  private async planSetSchedule(
    adAccountId: string,
    entity: 'campaign' | 'ad group',
    id: string,
    payload: { start_time?: string; end_time?: string | null },
  ): Promise<WritePlan> {
    const { path, current } = await this.ownedParent(adAccountId, entity, id);
    const body = {
      ...(payload.start_time === undefined ? {} : { startTime: appleTime(payload.start_time) }),
      ...(payload.end_time === undefined ? {} : { endTime: payload.end_time === null ? null : appleTime(payload.end_time) }),
    };
    const next = { ...current, ...body };
    assertEndAfterStart(entity, next.startTime, next.endTime);
    const noEnd = entity === 'campaign' ? '(no end date)' : '(campaign end date)';
    const now = Date.now();
    // Apple answers END_TIME_CANNOT_BE_MODIFIED. Say so before anyone approves it. Ended ad groups can still be extended.
    if (entity === 'campaign' && body.endTime !== undefined && current.endTime && utcMs(current.endTime) <= now) {
      throw new AdportError('INVALID_INPUT', `apple: campaign "${current.name ?? id}" ended ${current.endTime}. Apple does not allow changing the end date after a campaign has ended. Create a new campaign to continue.`);
    }
    const parent = entity === 'ad group' ? await this.earlierCampaignEnd(adAccountId, next) : undefined;
    const restarts = !parent?.ended && current.status === 'ENABLED' && current.endTime && utcMs(current.endTime) <= now
      && (!next.endTime || utcMs(next.endTime) > now) && (!next.startTime || utcMs(next.startTime) <= now);
    return {
      summary: `Change schedule of Apple ${entity} "${current.name ?? id}"`,
      changes: [
        ...(body.startTime === undefined ? [] : [`~ ${entity} ${id} startTime ${current.startTime ?? '(unset)'} → ${body.startTime}`]),
        ...(body.endTime === undefined ? [] : [`~ ${entity} ${id} endTime ${current.endTime ?? noEnd} → ${body.endTime ?? noEnd}`]),
        ...(restarts ? [`! This ${entity} has ended but is still ENABLED, so the new end date can restart delivery and spend immediately.`] : []),
        ...(parent ? parent.notices : await this.earlierAdGroupEnds(adAccountId, id, next.endTime)),
      ],
      coercions: [],
      budgetDeltas: [],
      execute: async () => {
        await this.client.request('PUT', path, { adAccountId, body });
        return [id];
      },
    };
  }

  /** Ad groups with their own end date stop then, even when the campaign runs longer. */
  private async earlierAdGroupEnds(adAccountId: string, campaignId: string, campaignEnd?: string | null): Promise<string[]> {
    const { result } = await this.client.request<AppleScheduled[] | undefined>('POST', 'adgroups/query', {
      adAccountId,
      body: { filters: [{ field: 'campaignId', operator: 'EQUALS', value: [campaignId] }], pagination: { offset: 0, pageSize: 1000 } },
    });
    const groups = (result ?? []).filter(group => !group.deleted).map(group => ({ id: String(group.id), name: group.name, end: group.endTime }));
    return earlierEnds(groups, campaignEnd, 'ad group', 'apple_set_ad_group_schedule', utcMs);
  }

  private async earlierCampaignEnd(adAccountId: string, group: AppleScheduled): Promise<{ ended: boolean; notices: string[] }> {
    if (!group.campaignId) return { ended: false, notices: [] };
    const campaign = await this.getCampaign(adAccountId, String(group.campaignId));
    if (campaign.endTime && utcMs(campaign.endTime) <= Date.now()) {
      return { ended: true, notices: [`! Campaign "${campaign.name}" (${campaign.id}) ended ${campaign.endTime}, so this ad group will not run. Apple does not allow extending an ended campaign. Create a new campaign instead.`] };
    }
    const stopsFirst = campaign.endTime && group.endTime && utcMs(campaign.endTime) < utcMs(group.endTime);
    return { ended: false, notices: stopsFirst ? [`! Campaign "${campaign.name}" (${campaign.id}) ends ${campaign.endTime}, so this ad group stops then. Change it with apple_set_campaign_schedule.`] : [] };
  }

  private async planCreateAdGroup(
    adAccountId: string,
    payload: z.input<typeof createAdGroupPayload>,
    guard: WriteGuard,
  ): Promise<WritePlan> {
    const coercions: string[] = [];
    const status = creationStatus(payload.status, guard, coercions);
    const body = {
      campaignId: Number(payload.campaign_id),
      name: payload.name,
      pricingModel: 'CPT',
      status,
      bidStrategy: {
        bidStrategyType: 'MANUAL_CPT',
        bidStrategyGoal: 'TAP',
        bid: { amount: String(payload.bid), currency: payload.currency },
      },
      ...(payload.device_classes?.length
        ? { targeting: { deviceClass: { include: payload.device_classes } } }
        : {}),
      ...(payload.automated_keywords_opt_in !== undefined
        ? { automatedKeywordsOptIn: payload.automated_keywords_opt_in }
        : {}),
      startTime: appleTime(payload.start_time),
      ...(payload.end_time ? { endTime: appleTime(payload.end_time) } : {}),
    };
    return {
      summary: `Create Apple Ads ad group "${payload.name}" (${status}), bid ${payload.bid} ${payload.currency}`,
      changes: [`+ ad group "${payload.name}" campaign=${payload.campaign_id} status=${status}`],
      coercions,
      budgetDeltas: [{
        target: `new ad group "${payload.name}" bid`,
        toMicros: toMicros(payload.bid),
      }],
      execute: async () => {
        const envelope = await this.client.request<{ id?: number }>('POST', 'adgroups', { adAccountId, body });
        return envelope.result?.id ? [String(envelope.result.id)] : [];
      },
    };
  }

  private async planCreateKeyword(
    adAccountId: string,
    payload: z.input<typeof createKeywordPayload>,
    guard: WriteGuard,
  ): Promise<WritePlan> {
    const coercions: string[] = [];
    const status = creationStatus(payload.status, guard, coercions);
    if ((payload.bid === undefined) !== (payload.currency === undefined)) {
      throw new AdportError('INVALID_INPUT', 'apple: keyword bid and currency must be provided together');
    }
    const body = {
      adGroupId: Number(payload.ad_group_id),
      text: payload.text,
      matchType: payload.match_type,
      status,
      ...(payload.bid !== undefined && payload.currency
        ? { bid: { amount: String(payload.bid), currency: payload.currency } }
        : {}),
    };
    return {
      summary: `Create Apple Ads ${payload.match_type.toLowerCase()} keyword "${payload.text}" (${status})`,
      changes: [`+ keyword "${payload.text}" adGroup=${payload.ad_group_id} match=${payload.match_type} status=${status}`],
      coercions,
      budgetDeltas: payload.bid === undefined ? [] : [{
        target: `new keyword "${payload.text}" bid`,
        toMicros: toMicros(payload.bid),
      }],
      execute: async () => {
        const envelope = await this.client.request<{ id?: number }>('POST', 'keywords', { adAccountId, body });
        return envelope.result?.id ? [String(envelope.result.id)] : [];
      },
    };
  }

  private async planSetBudget(
    adAccountId: string,
    payload: { campaign_id: string; daily_budget: number },
  ): Promise<WritePlan> {
    const current = await this.getCampaign(adAccountId, payload.campaign_id);
    const fromAmount = current.dailyBudget?.value ? Number(current.dailyBudget.value.amount) : undefined;
    const currency = current.dailyBudget?.value?.currency ?? (await this.accountMetadata(adAccountId)).currency;
    if (!currency) throw new AdportError('PROVIDER_ERROR', 'Apple does not report the currency of this campaign or its ad account. Set the budget in Apple Ads.');
    return {
      summary: `Change Apple campaign "${current.name}" daily budget ${fromAmount ?? '(unset)'} → ${payload.daily_budget} ${currency}`,
      changes: [`~ campaign ${payload.campaign_id} dailyBudget.value ${fromAmount ?? '(unset)'} → ${payload.daily_budget}`],
      coercions: [],
      budgetDeltas: [
        {
          target: `campaign "${current.name}" daily budget`,
          ...(fromAmount !== undefined ? { fromMicros: toMicros(fromAmount) } : {}),
          toMicros: toMicros(payload.daily_budget),
        },
      ],
      execute: async () => {
        await this.client.request('PUT', `campaigns/${payload.campaign_id}`, {
          adAccountId,
          body: { dailyBudget: { value: { amount: String(payload.daily_budget), currency } } },
        });
        return [payload.campaign_id];
      },
    };
  }

  private async planApiCreate(
    adAccountId: string,
    payload: { path: string; body: Record<string, unknown> },
    guard: WriteGuard,
  ): Promise<WritePlan> {
    const path = validateMutationPath(payload.path, 'create');
    const body = structuredClone(payload.body);
    const coercions: string[] = [];
    if (guard.forcePausedCreation && !path.startsWith('negative-keywords')) {
      coerceCreatedStatuses(body, coercions);
      pauseMissingStatuses(path, body, coercions);
    }
    const reach = path === 'shared-budgets' ? budgetReach(adAccountId, body.adAccountIds) : {};
    const budgetDeltas = collectCreatedMoney(body);
    return {
      summary: `Create Apple Ads ${resourceName(path)}`,
      changes: [`+ POST /${path} ${JSON.stringify(body)}`],
      ...reach,
      coercions,
      budgetDeltas,
      execute: async () => {
        const envelope = await this.client.request<unknown>('POST', path, { ...writeContext(path, adAccountId), body });
        assertAllAccepted(envelope, path);
        return extractResourceIds(envelope.result);
      },
    };
  }

  private async planApiUpdate(
    adAccountId: string,
    payload: { path: string; body: Record<string, unknown> },
  ): Promise<WritePlan> {
    const path = validateMutationPath(payload.path, 'update');
    if (containsMoneyField(payload.body)) {
      throw new AdportError(
        'INVALID_INPUT',
        'apple: monetary updates require a typed budget or bid tool so current and proposed values can be policy-checked',
      );
    }
    const reach = await this.sharedBudgetReach(adAccountId, path, payload.body.adAccountIds);
    return {
      summary: `Update Apple Ads ${resourceName(path)}`,
      changes: [`~ PUT /${path} ${JSON.stringify(payload.body)}`],
      ...reach,
      coercions: [],
      budgetDeltas: [],
      execute: async () => {
        const method = path.endsWith('/bulk-update') ? 'POST' : 'PUT';
        const envelope = await this.client.request<unknown>(method, path, { ...writeContext(path, adAccountId), body: payload.body });
        assertAllAccepted(envelope, path);
        return extractResourceIds(envelope.result, path);
      },
    };
  }

  private async planApiDelete(adAccountId: string, payload: { path: string }): Promise<WritePlan> {
    const path = validateMutationPath(payload.path, 'delete');
    const reach = await this.sharedBudgetReach(adAccountId, path);
    return {
      summary: `Delete Apple Ads ${resourceName(path)}`,
      changes: [`- DELETE /${path}`],
      ...reach,
      coercions: [],
      budgetDeltas: [],
      execute: async () => {
        await this.client.request('DELETE', path, writeContext(path, adAccountId));
        return [path.split('/').at(-1)!];
      },
    };
  }

  private async planUploadAsset(
    adAccountId: string,
    payload: z.input<typeof uploadAssetPayload>,
  ): Promise<WritePlan> {
    const file = await this.media.read(payload as MediaSource, { maxBytes: 20 * 1024 * 1024, contentTypes: ['image/png', 'image/jpeg', 'image/heic'] });
    return {
      summary: `Upload Apple Ads asset ${file.name} (${file.bytes.byteLength} bytes)`,
      changes: [`+ asset sha256=${file.sha256} promotedObject=${payload.promoted_object_id}`],
      coercions: [],
      budgetDeltas: [],
      execute: async () => {
        const form = new FormData();
        form.append('file', new Blob([file.bytes], { type: file.contentType }), file.name);
        form.append('promotedObjectId', payload.promoted_object_id);
        form.append('promotedObjectType', payload.promoted_object_type);
        const envelope = await this.client.request<unknown>('POST', 'assets/upload', { adAccountId, form });
        return extractResourceIds(envelope.result);
      },
    };
  }

  private async planApplyRecommendations(
    adAccountId: string,
    payload: z.input<typeof applyRecommendationsPayload>,
  ): Promise<WritePlan> {
    const apiCategory = payload.category === 'daily_budget' ? 'daily-budgets' : 'target-cpas';
    const byId = new Map<string | undefined, AppleRecommendation>();
    const pageSize = 1000;
    for (let offset = 0; payload.recommendations.some((item) => !byId.has(item.id)); offset += pageSize) {
      const { result } = await this.native.recommendations('recommendations', {
        account_id: adAccountId, category: apiCategory, promoted_object_id: payload.promoted_object_id, promoted_object_type: payload.promoted_object_type, offset, limit: pageSize,
      }) as AppleEnvelope<AppleRecommendation[] | undefined>;
      for (const recommendation of result ?? []) byId.set(recommendation.id, recommendation);
      if ((result?.length ?? 0) < pageSize) break;
    }
    const budgetDeltas: WritePreview['budgetDeltas'] = [];
    const requestBody = payload.recommendations.map((item) => {
      const recommendation = byId.get(item.id);
      if (!recommendation) {
        throw new AdportError('INVALID_INPUT', `apple: recommendation ${item.id} was not returned by the current v1 query`);
      }
      const current = payload.category === 'daily_budget'
        ? recommendation.dailyBudget
        : recommendation.bidStrategy?.bidAmount;
      const suggested = payload.category === 'daily_budget'
        ? recommendation.suggestedDailyBudgetAmount
        : recommendation.recommendedTargetCPA;
      const amount = item.applied_amount ?? Number(suggested?.amount);
      const currency = item.currency ?? suggested?.currency ?? current?.currency;
      if (!Number.isFinite(amount) || amount <= 0 || !currency) {
        throw new AdportError('INVALID_INPUT', `apple: recommendation ${item.id} has no usable proposed Money value`);
      }
      budgetDeltas.push({
        target: `${payload.category} recommendation ${item.id}${recommendation.campaignName ? ` ("${recommendation.campaignName}")` : ''}`,
        kind: payload.category === 'daily_budget' ? 'daily' : 'bid',
        ...(current?.amount !== undefined ? { fromMicros: toMicros(Number(current.amount)) } : {}),
        toMicros: toMicros(amount),
      });
      return {
        id: item.id,
        promotedObjectId: payload.promoted_object_id,
        promotedObjectType: payload.promoted_object_type,
        ...(payload.category === 'daily_budget'
          ? { appliedDailyBudget: { amount: String(amount), currency } }
          : { appliedTargetCPA: { amount: String(amount), currency } }),
      };
    });
    return {
      summary: `Apply ${requestBody.length} Apple Ads ${payload.category.replace('_', ' ')} recommendation(s)`,
      changes: requestBody.map((item) => `~ apply recommendation ${item.id}`),
      coercions: [],
      budgetDeltas,
      execute: async () => {
        const applied = await this.client.request<unknown[]>('POST', `recommendations/${apiCategory}/apply`, {
          adAccountId,
          body: requestBody,
        });
        return extractResourceIds(applied.result).length > 0
          ? extractResourceIds(applied.result)
          : requestBody.map((item) => item.id);
      },
    };
  }

  private async planDismissRecommendations(
    adAccountId: string,
    payload: z.input<typeof dismissRecommendationsPayload>,
  ): Promise<WritePlan> {
    const apiCategory = payload.category === 'daily_budget' ? 'daily-budgets' : 'target-cpas';
    const body = payload.recommendation_ids.map((id) => ({
      id,
      promotedObjectId: payload.promoted_object_id,
      promotedObjectType: payload.promoted_object_type,
    }));
    return {
      summary: `Dismiss ${body.length} Apple Ads ${payload.category.replace('_', ' ')} recommendation(s)`,
      changes: body.map((item) => `~ dismiss recommendation ${item.id}`),
      coercions: [],
      budgetDeltas: [],
      execute: async () => {
        await this.client.request('POST', `recommendations/${apiCategory}/dismiss`, { adAccountId, body });
        return payload.recommendation_ids;
      },
    };
  }

  private async planSetBid(
    adAccountId: string,
    payload: z.input<typeof setBidPayload>,
  ): Promise<WritePlan> {
    const collection = payload.resource_type === 'ad_group' ? 'adgroups' : `${payload.resource_type}s`;
    const envelope = await this.client.request<AppleBiddableResource>('GET', `${collection}/${payload.resource_id}`, {
      adAccountId,
    });
    const current = envelope.result;
    if (!current) throw new AdportError('PROVIDER_ERROR', `apple: ${payload.resource_type} ${payload.resource_id} not found`);
    const currentMoney = payload.resource_type === 'keyword' ? current.bid : current.bidStrategy?.bid;
    const currency = payload.currency ?? currentMoney?.currency;
    if (!currency) {
      throw new AdportError('INVALID_INPUT', 'apple: currency is required when the resource has no existing bid');
    }
    const money = { amount: String(payload.amount), currency };
    const body = payload.resource_type === 'keyword'
      ? { bid: money }
      : { bidStrategy: { ...current.bidStrategy, bid: money } };
    return {
      summary: `Change Apple ${payload.resource_type.replace('_', ' ')} "${current.name ?? payload.resource_id}" bid ${currentMoney?.amount ?? '(unset)'} → ${payload.amount} ${currency}`,
      changes: [`~ ${collection}/${payload.resource_id} bid ${currentMoney?.amount ?? '(unset)'} → ${payload.amount}`],
      coercions: [],
      budgetDeltas: [{
        target: `${payload.resource_type} ${payload.resource_id} bid`,
        ...(currentMoney?.amount !== undefined ? { fromMicros: toMicros(Number(currentMoney.amount)) } : {}),
        toMicros: toMicros(payload.amount),
      }],
      execute: async () => {
        await this.client.request('PUT', `${collection}/${payload.resource_id}`, { adAccountId, body });
        return [payload.resource_id];
      },
    };
  }

  private sharedBudget(adAccountId: string, id: string): Promise<AppleSharedBudget> {
    return owned<AppleSharedBudget>(this.client, adAccountId, 'shared-budgets', id, 'shared budget');
  }

  private async sharedBudgetReach(adAccountId: string, path: string, newAccountIds?: unknown): Promise<BudgetReach> {
    const [collection, id] = path.split('/');
    return collection === 'shared-budgets' ? budgetReach(adAccountId, (await this.sharedBudget(adAccountId, id!)).adAccountIds, newAccountIds) : {};
  }

  private async planSetSharedBudget(
    adAccountId: string,
    payload: { shared_budget_id: string; amount: number; currency?: string },
  ): Promise<WritePlan> {
    const current = await this.sharedBudget(adAccountId, payload.shared_budget_id);
    const reach = budgetReach(adAccountId, current.adAccountIds);
    const currency = payload.currency ?? current.value?.currency;
    if (!currency) throw new AdportError('INVALID_INPUT', 'apple: currency is required when the shared budget has no existing value');
    return {
      summary: `Change Apple shared budget "${current.name ?? payload.shared_budget_id}" ${current.value?.amount ?? '(unset)'} → ${payload.amount} ${currency}`,
      changes: [`~ shared-budgets/${payload.shared_budget_id} value ${current.value?.amount ?? '(unset)'} → ${payload.amount}`],
      ...reach,
      coercions: [],
      budgetDeltas: [{
        target: `shared budget ${payload.shared_budget_id}`,
        ...(current.value?.amount !== undefined ? { fromMicros: toMicros(Number(current.value.amount)) } : {}),
        toMicros: toMicros(payload.amount),
      }],
      execute: async () => {
        const path = `shared-budgets/${payload.shared_budget_id}`;
        await this.client.request('PUT', path, {
          ...writeContext(path, adAccountId),
          body: { value: { amount: String(payload.amount), currency } },
        });
        return [payload.shared_budget_id];
      },
    };
  }
}

/** Apple answers 403 when a new ad account or a change to a shared budget names an ad account in the header. Both belong to the organization. */
function writeContext(path: string, adAccountId: string): { adAccountId?: string } {
  return path === 'ad-accounts' || path.startsWith('shared-budgets') ? {} : { adAccountId };
}

type BudgetReach = Pick<WritePlan, 'notes' | 'affectedAccountIds'>;

/** Changes to shared budgets are sent without an ad account, so Apple does not check which ones they reach. */
function budgetReach(adAccountId: string, accountIds: unknown, newAccountIds: unknown = []): BudgetReach {
  if (!Array.isArray(accountIds) || !accountIds.map(String).includes(adAccountId)) {
    throw new AdportError('INVALID_INPUT', 'apple: adAccountIds of the shared budget must include the selected ad account');
  }
  const others = [...new Set([accountIds, newAccountIds].flat().map(String))].filter((id) => id !== adAccountId);
  return others.length ? { affectedAccountIds: others, notes: [`This shared budget also covers ad accounts ${others.join(', ')}.`] } : {};
}

function normalizeApiPath(path: string): string {
  const normalized = path.replace(/^\/+/, '').trim();
  if (!normalized || normalized.includes('://') || normalized.includes('..') || normalized.includes('#')) {
    throw new AdportError('INVALID_INPUT', 'apple: path must be a relative API path without traversal or fragments');
  }
  return normalized;
}

function validateMutationPath(path: string, operation: 'create' | 'update' | 'delete'): string {
  const normalized = normalizeApiPath(path);
  const allowed = operation === 'create'
    ? APPLE_CREATE_PATHS.test(normalized)
    : operation === 'update'
      ? APPLE_UPDATE_PATHS.test(normalized)
      : APPLE_DELETE_PATHS.test(normalized);
  if (!allowed) {
    throw new AdportError('INVALID_INPUT', `apple: unsupported mutation path "${normalized}"`);
  }
  return normalized;
}

function creationStatus(requested: string | undefined, guard: WriteGuard, coercions: string[]): string {
  const status = requested ?? 'ENABLED';
  if (!guard.forcePausedCreation || status !== 'ENABLED') return status;
  coercions.push('status coerced to PAUSED by policy (paused_creation)');
  return 'PAUSED';
}

function coerceCreatedStatuses(value: unknown, coercions: string[], path = 'body'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => coerceCreatedStatuses(item, coercions, `${path}[${index}]`));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'status' || key === 'campaignStatus' || key === 'adGroupStatus') && child === 'ENABLED') {
      value[key] = 'PAUSED';
      coercions.push(`${path}.${key} coerced to PAUSED by policy (paused_creation)`);
    } else {
      coerceCreatedStatuses(child, coercions, `${path}.${key}`);
    }
  }
}

/** Apple does not document what it does without a status, and its own examples start such ad groups and keywords. */
function pauseMissingStatuses(path: string, body: Record<string, unknown>, coercions: string[]): void {
  const pause = (item: Record<string, unknown>, itemPath: string) => {
    if (item.status === 'PAUSED') return;
    item.status = 'PAUSED';
    coercions.push(`${itemPath}.status set to PAUSED by policy (paused_creation)`);
  };
  if (/^(?:campaigns|adgroups|ads|keywords)$/.test(path)) pause(body, 'body');
  if (path !== 'keywords/bulk-create') return;
  if (!Array.isArray(body.items)) throw new AdportError('INVALID_INPUT', 'apple: keywords/bulk-create needs an items array');
  for (const [index, item] of body.items.entries()) {
    if (!isRecord(item) || !isRecord(item.data)) throw new AdportError('INVALID_INPUT', `apple: items[${index}] needs a data object`);
    pause(item.data, `body.items[${index}].data`);
  }
}

/** With allowPartialSuccess, Apple answers 200 and names refused items only in the result. */
function assertAllAccepted({ result, error }: AppleEnvelope<unknown>, path: string): void {
  const items = Array.isArray(result) ? result : [], accepted = items.filter((item) => !isRecord(item) || item.success !== false);
  if (accepted.length === items.length && !error) return;
  throw new AdportError(
    'PROVIDER_ERROR',
    accepted.length < items.length
      ? `Apple refused ${items.length - accepted.length} of ${items.length} ${resourceName(path)}. The others may have changed, so read them again before you retry.`
      : 'Apple refused this change. Read the current values again before you retry.',
    { resourceIds: extractResourceIds(accepted), result: result ?? error },
  );
}

function isMoneyKey(key: string): boolean {
  return /(budget|bidAmount|cpaGoal)/i.test(key) && !/Ids?$/.test(key);
}

function isMoneyRecord(value: unknown): value is Record<string, unknown> & { amount: string | number } {
  return isRecord(value) && (typeof value.amount === 'string' || typeof value.amount === 'number') &&
    (value.currency === undefined || typeof value.currency === 'string');
}

function containsMoneyField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsMoneyField);
  if (!isRecord(value)) return false;
  if (isMoneyRecord(value)) return true;
  return Object.entries(value).some(([key, child]) => isMoneyKey(key) || containsMoneyField(child));
}

function collectCreatedMoney(value: unknown, path = 'body'): WritePreview['budgetDeltas'] {
  const deltas: WritePreview['budgetDeltas'] = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => deltas.push(...collectCreatedMoney(item, `${path}[${index}]`)));
    return deltas;
  }
  if (!isRecord(value)) return deltas;
  if (isMoneyRecord(value)) {
    const amount = Number(value.amount);
    return Number.isFinite(amount) && amount >= 0
      ? [{ target: path, toMicros: toMicros(amount) }]
      : [];
  }
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (isMoneyKey(key) && !isMoneyRecord(child)) {
      const amount = isRecord(child) ? Number(child.amount) : Number(child);
      if (Number.isFinite(amount) && amount >= 0) {
        deltas.push({ target: childPath, toMicros: toMicros(amount) });
      }
    }
    deltas.push(...collectCreatedMoney(child, childPath));
  }
  return deltas;
}

/** `negative-keywords/99` as "negative keyword 99". */
function resourceName(path: string): string {
  const [collection = '', id] = path.replace(/\/bulk-[a-z]+$/, '').split('/'), words = collection.replaceAll('-', ' ').replace('adgroup', 'ad group');
  return id ? `${words.replace(/s$/, '')} ${id}` : words;
}

function extractResourceIds(value: unknown, fallback?: string): string[] {
  const ids: string[] = [];
  const visit = (item: unknown) => {
    if (Array.isArray(item)) return item.forEach(visit);
    if (!isRecord(item)) return;
    if (item.id !== undefined) ids.push(String(item.id));
    for (const child of Object.values(item)) visit(child);
  };
  visit(value);
  return ids.length > 0 ? [...new Set(ids)] : fallback ? [fallback.split('/').at(-1)!] : [];
}

function aggregateAccountRows(rows: ReportRow[], provider: string, accountId: string): ReportRow {
  const sum = (metric: MetricName) => rows.every(row => row.metrics[metric] !== undefined)
    ? rows.reduce((value, row) => value + row.metrics[metric]!, 0) : undefined;
  const metrics = availableMetrics({ spend: sum('spend'), impressions: sum('impressions'), clicks: sum('clicks'), conversions: sum('conversions') });
  return { provider, accountId, ...(rows[0]?.currency ? { currency: rows[0].currency } : {}), entity: { level: 'account', id: accountId, name: accountId }, metrics };
}

function availableMetrics(values: Partial<Record<MetricName, number>>): Partial<Record<MetricName, number>> {
  const known = Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'number' && Number.isFinite(value)));
  return roundMetrics(addRatios(roundMetrics(known)));
}
