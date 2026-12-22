import { z } from 'zod';
import {
  AdportError, resolveDateRange, type Account, type AdProvider, type DateRange, type EntityLevel, type MetricName,
  type NormalizedQuery, type Report, type ReportRow, type StandardActions,
  type WriteGuard, type WriteOperation, type WritePreview, type WriteResult,
} from '@adport/core';
import type { AmazonAdsClient, AmazonRegion, AmazonScope } from './client.js';
import { AD_GROUP, CAMPAIGN, PRODUCT_AD, TARGETING, type SpResource } from './entities.js';
import {
  profileIdSchema, profileSchema, reportRowSchema, reportStatusSchema,
  type AmazonProfile, type AmazonReportRow, type AmazonReportStatus,
  type listAdGroupsSchema, type listCampaignsSchema, type listProductAdsSchema, type listTargetingSchema, type reportInputSchema,
} from './schemas.js';
import { AmazonWritePlanner, type Plan } from './writes.js';

type Window = z.infer<typeof reportInputSchema>['attribution_window'];
type NativeReportType = z.infer<typeof reportInputSchema>['report_type'];
type ReportKind = NativeReportType | 'adGroups';
interface ProfileEntry { region: AmazonRegion; profile: AmazonProfile }

/** Normalized reports use 7-day click attribution (`purchases7d`, `sales7d`) for every profile. */
export const NORMALIZED_ATTRIBUTION_WINDOW: Window = '7d';
/** Account types that run Sponsored Products; `agency` profiles are DSP-only. */
const SPONSORED_ADS_TYPES = new Set(['seller', 'vendor']);
const MAX_REPORT_DAYS = 31;

export interface AmazonProviderOptions {
  /** How long a report call waits for Amazon to generate a report (default 90 s). */
  reportWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class AmazonAdsProvider implements AdProvider {
  readonly id = 'amazon';
  private profiles?: Promise<Map<string, ProfileEntry>>;

  constructor(private readonly client: Pick<AmazonAdsClient, 'regions' | 'profiles' | 'list' | 'mutate' | 'createReport' | 'getReport' | 'download'>,
    private readonly options: AmazonProviderOptions = {}) {}

  capabilities() { return { serverDryRun: false }; }
  standardActions(): StandardActions {
    return { pauseCampaign: (accountId, campaignId) => ({
      tool: 'amazon_set_campaign_status', input: { account_id: accountId, campaign_id: campaignId, status: 'PAUSED' },
    }) };
  }

  /** Profiles are regional: each API host only returns profiles of its marketplaces. */
  private loadProfiles(): Promise<Map<string, ProfileEntry>> {
    this.profiles ??= (async () => {
      const entries = new Map<string, ProfileEntry>();
      const regions = await Promise.all(this.client.regions.map(async region => ({ region, profiles: await this.client.profiles(region, z.array(profileSchema)) })));
      for (const { region, profiles } of regions) {
        for (const profile of profiles) {
          if (SPONSORED_ADS_TYPES.has(profile.accountInfo.type) && !entries.has(profile.profileId)) entries.set(profile.profileId, { region, profile });
        }
      }
      return entries;
    })().catch(error => { this.profiles = undefined; throw error; });
    return this.profiles;
  }

  async profile(accountId: string): Promise<ProfileEntry> {
    const id = profileIdSchema.parse(accountId);
    let entry = (await this.loadProfiles()).get(id);
    if (!entry) {
      this.profiles = undefined;
      entry = (await this.loadProfiles()).get(id);
    }
    if (!entry) throw new AdportError('INVALID_INPUT', `amazon: profile ${id} is not a seller or vendor profile available to this grant. Use accounts_list to choose one.`);
    return entry;
  }

  private async scope(accountId: string): Promise<AmazonScope & ProfileEntry> {
    const entry = await this.profile(accountId);
    return { ...entry, profileId: entry.profile.profileId };
  }

  async listAccounts(): Promise<Account[]> {
    return [...(await this.loadProfiles()).values()].map(({ profile }) => ({
      provider: this.id, id: profile.profileId, name: profileName(profile), currency: profile.currencyCode, timezone: profile.timezone,
    }));
  }

  async accountMetadata(accountId: string) {
    const { profile } = await this.profile(accountId);
    return { currency: profile.currencyCode, timezone: profile.timezone };
  }

  /** Advertiser and marketplace context shown with list results and previews. */
  async accountContext(accountId: string) {
    const { region, profile } = await this.profile(accountId);
    return {
      account_id: profile.profileId, advertiser: profile.accountInfo.name || profile.accountInfo.id, account_type: profile.accountInfo.type,
      marketplace: { country_code: profile.countryCode, marketplace_id: profile.accountInfo.marketplaceStringId, region: region.toUpperCase() },
      currency: profile.currencyCode, timezone: profile.timezone,
    };
  }

  private async list<T>(resource: SpResource<T>, input: { account_id: string; limit: number; states?: string[]; campaign_id?: string; ad_group_id?: string }) {
    return this.client.list(await this.scope(input.account_id), resource, {
      ...(input.states ? { stateFilter: { include: input.states } } : {}),
      ...(input.campaign_id ? { campaignIdFilter: { include: [input.campaign_id] } } : {}),
      ...(input.ad_group_id ? { adGroupIdFilter: { include: [input.ad_group_id] } } : {}),
    }, input.limit);
  }

  async listCampaigns(input: z.infer<typeof listCampaignsSchema>) {
    const { items, truncated } = await this.list(CAMPAIGN, input);
    return { ...(await this.accountContext(input.account_id)), campaigns: items, truncated };
  }
  async listAdGroups(input: z.infer<typeof listAdGroupsSchema>) {
    const { items, truncated } = await this.list(AD_GROUP, input);
    return { account_id: input.account_id, ad_groups: items, truncated };
  }
  async listProductAds(input: z.infer<typeof listProductAdsSchema>) {
    const { items, truncated } = await this.list(PRODUCT_AD, input);
    return { account_id: input.account_id, product_ads: items, truncated };
  }
  async listTargeting(input: z.infer<typeof listTargetingSchema>) {
    const { items, truncated } = await this.list<unknown>(TARGETING[input.type], input);
    return { account_id: input.account_id, type: input.type, items, truncated };
  }

  // ── Reporting (v3 asynchronous reports) ──────────────────────────────────
  // Reporting v3 stops delivering data on 2027-06-30. Move to POST
  // /adsApi/v1/create/reports (account-ID scoped) before then.

  /** Native report tool: create or resume, poll, download and normalize column names. */
  async nativeReport(input: z.infer<typeof reportInputSchema>) {
    const scope = await this.scope(input.account_id);
    const context = await this.accountContext(input.account_id);
    let window = input.attribution_window;
    if (!input.report_id && (!input.start_date || !input.end_date)) throw new AdportError('INVALID_INPUT', 'amazon: start_date and end_date are required unless report_id is set');
    const outcome = input.report_id
      ? await this.runReport(scope, undefined, input.report_id)
      : await this.runReport(scope, reportRequest(input.report_type, checkedRange({ start: input.start_date!, end: input.end_date! }), input.time_unit, window));
    const configuration = outcome.status.configuration as { reportTypeId: string; groupBy: string[]; timeUnit: string; columns?: unknown };
    const reportType = NATIVE_REPORT_TYPES[configuration.reportTypeId];
    if (!reportType) throw new AdportError('INVALID_INPUT', 'amazon: report_id does not belong to a supported Sponsored Products report');
    window = columnWindow(configuration.columns) ?? window;
    const base = {
      ...context, report_id: outcome.status.reportId, status: outcome.status.status,
      report_type: reportType, time_unit: configuration.timeUnit,
      start_date: outcome.status.startDate, end_date: outcome.status.endDate,
      attribution_window: window, attribution: `Purchases and sales are attributed to ad clicks within ${window.replace('d', '')} day(s).`,
    };
    if (!outcome.rows) return { ...base, rows: [], note: 'Amazon is still generating this report (this can take up to three hours). Call amazon_report again with report_id to resume.' };
    // Highest cost first, so a truncated search-term or targeting report keeps the rows that matter.
    const sorted = configuration.timeUnit === 'SUMMARY' ? [...outcome.rows].sort((a, b) => (numeric(b, 'cost') ?? 0) - (numeric(a, 'cost') ?? 0)) : outcome.rows;
    const rows = sorted.slice(0, input.limit).map(row => nativeRow(row, window, context.currency));
    return { ...base, rows, ...(outcome.rows.length > input.limit ? { truncated: true, total_rows: outcome.rows.length } : {}),
      ...(outcome.rows.length ? {} : { note: 'The report completed with no rows: no Sponsored Products activity in this period.' }) };
  }

  async report(query: NormalizedQuery): Promise<Report> {
    const range = checkedRange(resolveDateRange(query.dateRange));
    const limit = query.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new AdportError('INVALID_INPUT', 'amazon: report limit must be a positive integer');
    const accountIds = query.accountIds ?? (await this.listAccounts()).map(account => account.id);
    const kind: ReportKind = query.level === 'ad' ? 'advertised_products' : query.level === 'ad_group' ? 'adGroups' : 'campaigns';
    const window = NORMALIZED_ATTRIBUTION_WINDOW;
    const rows: ReportRow[] = [];
    for (const accountId of new Set(accountIds)) {
      const scope = await this.scope(accountId);
      const { profile } = scope;
      const outcome = await this.runReport(scope, reportRequest(kind, range, 'SUMMARY', window));
      if (!outcome.rows) {
        throw new AdportError('PROVIDER_ERROR', `amazon: report ${outcome.status.reportId} for profile ${profile.profileId} is still ${outcome.status.status}. Amazon can take up to three hours; resume with amazon_report and this report_id.`, { report_id: outcome.status.reportId });
      }
      const currencyOf = (row: AmazonReportRow) => typeof row.campaignBudgetCurrencyCode === 'string' ? row.campaignBudgetCurrencyCode : profile.currencyCode;
      if (query.level === 'account') {
        const totals = sumRows(outcome.rows, window);
        rows.push({ provider: this.id, accountId: profile.profileId, currency: profile.currencyCode,
          entity: { level: 'account', id: profile.profileId, name: profileName(profile) }, metrics: normalize(totals, window, query.metrics) });
        continue;
      }
      for (const row of outcome.rows) {
        const entity = reportEntity(query.level, row);
        rows.push({ provider: this.id, accountId: profile.profileId, currency: currencyOf(row), entity, metrics: normalize(row, window, query.metrics) });
      }
    }
    return { rows: rows.slice(0, limit), ...(rows.length > limit ? { truncated: true } : {}) };
  }

  private async runReport(scope: AmazonScope, request?: object, reportId?: string): Promise<{ status: AmazonReportStatus; rows?: AmazonReportRow[] }> {
    const sleep = this.options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const deadline = Date.now() + (this.options.reportWaitMs ?? 90_000);
    let status: AmazonReportStatus;
    if (reportId) status = await this.client.getReport(scope, reportId, reportStatusSchema);
    else {
      try {
        status = await this.client.createReport(scope, request, reportStatusSchema);
      } catch (error) {
        // 425: an identical request is still processing; resume that report instead of failing.
        const duplicate = duplicateReportId(error);
        if (!duplicate) throw error;
        status = await this.client.getReport(scope, duplicate, reportStatusSchema);
      }
    }
    for (let delay = 2_000; status.status === 'PENDING' || status.status === 'PROCESSING'; delay = Math.min(delay * 2, 15_000)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { status };
      await sleep(Math.min(delay, remaining));
      try {
        status = await this.client.getReport(scope, status.reportId, reportStatusSchema);
      } catch (error) {
        const retryAfter = rateLimit(error);
        if (retryAfter === undefined) throw error;
        await sleep(Math.min(retryAfter * 1000, Math.max(0, deadline - Date.now())));
      }
    }
    if (status.status === 'FAILED') throw new AdportError('PROVIDER_ERROR', `amazon: report generation failed${status.failureReason ? `: ${status.failureReason.slice(0, 300)}` : ''}`, { report_id: status.reportId });
    if (!status.url) throw new AdportError('PROVIDER_ERROR', 'amazon: completed report has no download URL; request its status again', { report_id: status.reportId });
    const parsed = z.array(reportRowSchema).safeParse(await this.client.download(status.url));
    if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'amazon: report file is not a JSON array of rows', { report_id: status.reportId });
    return { status, rows: parsed.data };
  }

  // ── Guarded writes ────────────────────────────────────────────────────────

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const { execute: _execute, ...preview } = await this.plan(op, guard);
    return { ...preview, serverValidated: false };
  }
  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    return (await this.plan(op, guard)).execute();
  }

  private async plan(op: WriteOperation, guard: WriteGuard): Promise<Plan> {
    if (op.provider !== this.id) throw new AdportError('INVALID_INPUT', 'amazon: provider mismatch');
    return new AmazonWritePlanner(this.client, await this.scope(op.accountId), guard).plan(op);
  }
}

function profileName(profile: AmazonProfile): string {
  return `${profile.accountInfo.name || profile.accountInfo.id} (${profile.countryCode})`;
}

function duplicateReportId(error: unknown): string | undefined {
  if (!(error instanceof AdportError) || !error.details || typeof error.details !== 'object') return undefined;
  const details = error.details as Record<string, unknown>;
  if (details.http_status !== 425 || typeof details.detail !== 'string') return undefined;
  return details.detail.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
}

function rateLimit(error: unknown): number | undefined {
  if (!(error instanceof AdportError) || !error.details || typeof error.details !== 'object') return undefined;
  const details = error.details as Record<string, unknown>;
  if (details.http_status !== 429) return undefined;
  return typeof details.retry_after_seconds === 'number' ? details.retry_after_seconds : 5;
}

function checkedRange(range: DateRange): DateRange {
  const start = Date.parse(`${range.start}T00:00:00Z`), end = Date.parse(`${range.end}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || new Date(start).toISOString().slice(0, 10) !== range.start || new Date(end).toISOString().slice(0, 10) !== range.end) {
    throw new AdportError('INVALID_INPUT', 'amazon: report dates must be valid YYYY-MM-DD dates');
  }
  if (end < start) throw new AdportError('INVALID_INPUT', 'amazon: report end date must not be before the start date');
  if ((end - start) / 86_400_000 + 1 > MAX_REPORT_DAYS) throw new AdportError('INVALID_INPUT', `amazon: Sponsored Products reports cover at most ${MAX_REPORT_DAYS} days per request`);
  return range;
}

const TARGETING_COLUMNS = ['campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'keywordId', 'keyword', 'keywordType', 'matchType', 'targeting', 'keywordBid', 'adKeywordStatus'];
/** Report types, groupings and columns as published under https://advertising.amazon.com/API/docs/en-us/guides/reporting/v3/report-types/overview. */
const REPORTS: Record<ReportKind, { reportTypeId: string; groupBy: string[]; dimensions: string[] }> = {
  campaigns: { reportTypeId: 'spCampaigns', groupBy: ['campaign'], dimensions: ['campaignId', 'campaignName', 'campaignStatus'] },
  adGroups: { reportTypeId: 'spCampaigns', groupBy: ['campaign', 'adGroup'], dimensions: ['campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'adStatus'] },
  advertised_products: { reportTypeId: 'spAdvertisedProduct', groupBy: ['advertiser'], dimensions: ['campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'adId', 'advertisedAsin', 'advertisedSku'] },
  search_terms: { reportTypeId: 'spSearchTerm', groupBy: ['searchTerm'], dimensions: ['searchTerm', ...TARGETING_COLUMNS] },
  targeting: { reportTypeId: 'spTargeting', groupBy: ['targeting'], dimensions: TARGETING_COLUMNS },
};
const NATIVE_REPORT_TYPES: Record<string, NativeReportType | undefined> = {
  spCampaigns: 'campaigns', spAdvertisedProduct: 'advertised_products', spSearchTerm: 'search_terms', spTargeting: 'targeting',
};

export function reportRequest(kind: ReportKind, range: DateRange, timeUnit: 'SUMMARY' | 'DAILY', window: Window) {
  const metrics = ['impressions', 'clicks', 'cost', `purchases${window}`, `sales${window}`, 'campaignBudgetCurrencyCode'];
  const time = timeUnit === 'DAILY' ? ['date'] : ['startDate', 'endDate'];
  const { reportTypeId, groupBy, dimensions } = REPORTS[kind];
  return {
    name: `Adport ${reportTypeId} ${range.start} to ${range.end}`,
    startDate: range.start, endDate: range.end,
    configuration: { adProduct: 'SPONSORED_PRODUCTS', groupBy, columns: [...dimensions, ...metrics, ...time], reportTypeId, timeUnit, format: 'GZIP_JSON' },
  };
}

function columnWindow(columns: unknown): Window | undefined {
  if (!Array.isArray(columns)) return undefined;
  const match = columns.map(String).map(column => /^purchases(1|7|14|30)d$/.exec(column)).find(Boolean);
  return match ? `${match[1]}d` as Window : undefined;
}

const numeric = (row: AmazonReportRow, key: string) => typeof row[key] === 'number' ? row[key] as number : undefined;
const text = (row: AmazonReportRow, key: string) => typeof row[key] === 'string' && row[key] ? row[key] as string : undefined;

function reportEntity(level: Exclude<EntityLevel, 'account'>, row: AmazonReportRow): ReportRow['entity'] {
  const campaignId = text(row, 'campaignId');
  if (level === 'campaign') {
    if (!campaignId) throw new AdportError('PROVIDER_ERROR', 'amazon: campaign report row has no campaignId');
    return { level, id: campaignId, name: text(row, 'campaignName') ?? campaignId, ...(text(row, 'campaignStatus') ? { status: text(row, 'campaignStatus') } : {}) };
  }
  if (level === 'ad_group') {
    const id = text(row, 'adGroupId');
    if (!id) throw new AdportError('PROVIDER_ERROR', 'amazon: ad group report row has no adGroupId');
    return { level, id, name: text(row, 'adGroupName') ?? id, ...(text(row, 'adStatus') ? { status: text(row, 'adStatus') } : {}), ...(campaignId ? { campaignId } : {}) };
  }
  const id = text(row, 'adId');
  if (!id) throw new AdportError('PROVIDER_ERROR', 'amazon: advertised product report row has no adId');
  const product = text(row, 'advertisedAsin') ?? text(row, 'advertisedSku');
  return { level, id, name: product ? `${product}${text(row, 'advertisedSku') && product !== text(row, 'advertisedSku') ? ` (SKU ${text(row, 'advertisedSku')})` : ''}` : id, ...(campaignId ? { campaignId } : {}) };
}

/** An empty completed report means no activity: additive totals are zero, ratios stay absent. */
function sumRows(rows: AmazonReportRow[], window: Window): AmazonReportRow {
  const totals: AmazonReportRow = {};
  for (const key of ['impressions', 'clicks', 'cost', `purchases${window}`, `sales${window}`]) {
    totals[key] = rows.every(row => numeric(row, key) !== undefined) ? rows.reduce((sum, row) => sum + numeric(row, key)!, 0) : null;
  }
  return totals;
}

/** Cost and sales are in the profile currency; null or absent columns stay absent, never zero. */
function normalize(row: AmazonReportRow, window: Window, metrics: MetricName[]): Partial<Record<MetricName, number>> {
  const mapped: Partial<Record<MetricName, number>> = {};
  const fields = { spend: 'cost', impressions: 'impressions', clicks: 'clicks', conversions: `purchases${window}`, conversion_value: `sales${window}` } as const;
  for (const [metric, field] of Object.entries(fields)) {
    const value = numeric(row, field);
    if (value !== undefined) mapped[metric as MetricName] = value;
  }
  for (const [metric, numerator, denominator, factor] of [
    ['ctr', 'clicks', 'impressions', 100], ['cpc', 'spend', 'clicks', 1], ['cpm', 'spend', 'impressions', 1000],
    ['cpa', 'spend', 'conversions', 1], ['roas', 'conversion_value', 'spend', 1],
  ] as const) {
    if (mapped[numerator] !== undefined && mapped[denominator]) mapped[metric] = mapped[numerator]! / mapped[denominator]! * factor;
  }
  return Object.fromEntries(metrics.filter(metric => mapped[metric] !== undefined).map(metric => [metric, mapped[metric]]));
}

function nativeRow(row: AmazonReportRow, window: Window, fallbackCurrency: string) {
  const value = (key: string) => row[key] ?? null;
  return {
    ...(row.date !== undefined ? { date: value('date') } : { start_date: value('startDate'), end_date: value('endDate') }),
    campaign_id: value('campaignId'), campaign_name: value('campaignName'),
    ...(row.campaignStatus !== undefined ? { campaign_status: value('campaignStatus') } : {}),
    ...(row.adGroupId !== undefined ? { ad_group_id: value('adGroupId'), ad_group_name: value('adGroupName') } : {}),
    ...(row.adStatus !== undefined ? { ad_status: value('adStatus') } : {}),
    ...(row.adId !== undefined ? { ad_id: value('adId'), advertised_asin: value('advertisedAsin'), advertised_sku: value('advertisedSku') } : {}),
    ...(row.searchTerm !== undefined ? { search_term: value('searchTerm') } : {}),
    ...(row.keywordId !== undefined ? { keyword_id: value('keywordId'), keyword: value('keyword'), keyword_type: value('keywordType'), match_type: value('matchType'), targeting: value('targeting'), bid: value('keywordBid'), keyword_status: value('adKeywordStatus') } : {}),
    impressions: value('impressions'), clicks: value('clicks'), cost: value('cost'),
    purchases: value(`purchases${window}`), sales: value(`sales${window}`),
    currency: typeof row.campaignBudgetCurrencyCode === 'string' ? row.campaignBudgetCurrencyCode : fallbackCurrency,
  };
}
