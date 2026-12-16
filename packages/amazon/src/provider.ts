import { z } from 'zod';
import {
  AdportError, resolveDateRange, type Account, type AdProvider, type DateRange, type EntityLevel, type MetricName,
  type NormalizedQuery, type Report, type ReportRow, type StandardActions,
  type WriteGuard, type WriteOperation, type WritePreview, type WriteResult,
} from '@adport/core';
import type { AmazonAdsClient, AmazonRegion, AmazonScope } from './client.js';
import {
  adGroupSchema, bulkResponseSchema, campaignSchema, keywordSchema, productAdSchema, profileIdSchema, profileSchema, reportRowSchema,
  reportStatusSchema, setBudgetSchema, setCampaignStatusSchema, setKeywordBidsSchema,
  type AmazonCampaign, type AmazonKeyword, type AmazonProfile, type AmazonReportRow, type AmazonReportStatus, type MutationError,
  type listAdGroupsSchema, type listCampaignsSchema, type listKeywordsSchema, type listProductAdsSchema, type reportInputSchema,
} from './schemas.js';

type Plan = Omit<WritePreview, 'serverValidated'> & { execute: () => Promise<WriteResult> };
type Window = z.infer<typeof reportInputSchema>['attribution_window'];
type ReportKind = 'campaigns' | 'adGroups' | 'advertised_products';
interface ProfileEntry { region: AmazonRegion; profile: AmazonProfile }

/** Normalized reports use 7-day click attribution (`purchases7d`, `sales7d`) for every profile. */
export const NORMALIZED_ATTRIBUTION_WINDOW: Window = '7d';
/** Account types that run Sponsored Products; `agency` profiles are DSP-only. */
const SPONSORED_ADS_TYPES = new Set(['seller', 'vendor']);
const MAX_REPORT_DAYS = 31;
const MICROS = 1_000_000;

export interface AmazonProviderOptions {
  /** How long a report call waits for Amazon to generate a report (default 90 s). */
  reportWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class AmazonAdsProvider implements AdProvider {
  readonly id = 'amazon';
  private profiles?: Promise<Map<string, ProfileEntry>>;

  constructor(private readonly client: Pick<AmazonAdsClient, 'regions' | 'profiles' | 'list' | 'update' | 'createReport' | 'getReport' | 'download'>,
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
      for (const region of this.client.regions) {
        for (const profile of await this.client.profiles(region, z.array(profileSchema))) {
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

  async listCampaigns(input: z.infer<typeof listCampaignsSchema>) {
    const scope = await this.scope(input.account_id);
    const { items, truncated } = await this.client.list(scope, 'spCampaign', '/sp/campaigns/list', 'campaigns', filters(input), campaignSchema, input.limit);
    return { ...(await this.accountContext(input.account_id)), campaigns: items, truncated };
  }
  async listAdGroups(input: z.infer<typeof listAdGroupsSchema>) {
    const scope = await this.scope(input.account_id);
    const { items, truncated } = await this.client.list(scope, 'spAdGroup', '/sp/adGroups/list', 'adGroups', filters(input), adGroupSchema, input.limit);
    return { account_id: input.account_id, ad_groups: items, truncated };
  }
  async listProductAds(input: z.infer<typeof listProductAdsSchema>) {
    const scope = await this.scope(input.account_id);
    const { items, truncated } = await this.client.list(scope, 'spProductAd', '/sp/productAds/list', 'productAds', filters(input), productAdSchema, input.limit);
    return { account_id: input.account_id, product_ads: items, truncated };
  }
  async listKeywords(input: z.infer<typeof listKeywordsSchema>) {
    const scope = await this.scope(input.account_id);
    const { items, truncated } = await this.client.list(scope, 'spKeyword', '/sp/keywords/list', 'keywords', filters(input), keywordSchema, input.limit);
    return { account_id: input.account_id, keywords: items, truncated };
  }

  // ── Reporting (v3 asynchronous reports) ──────────────────────────────────
  // Reporting v3 is scheduled for deprecation on 2027-06-30 in favour of the
  // Amazon Ads API v1 reporting interface (`/adsApi/v1/...`, account-ID scoped).

  /** Native report tool: create or resume, poll, download and normalize column names. */
  async nativeReport(input: z.infer<typeof reportInputSchema>) {
    const scope = await this.scope(input.account_id);
    const context = await this.accountContext(input.account_id);
    let kind: ReportKind = input.report_type === 'advertised_products' ? 'advertised_products' : 'campaigns';
    let window = input.attribution_window;
    if (!input.report_id && (!input.start_date || !input.end_date)) throw new AdportError('INVALID_INPUT', 'amazon: start_date and end_date are required unless report_id is set');
    const outcome = input.report_id
      ? await this.runReport(scope, undefined, input.report_id)
      : await this.runReport(scope, reportRequest(kind, checkedRange({ start: input.start_date!, end: input.end_date! }), input.time_unit, window));
    const configuration = outcome.status.configuration as { reportTypeId: string; groupBy: string[]; timeUnit: string; columns?: unknown };
    if (configuration.reportTypeId !== 'spCampaigns' && configuration.reportTypeId !== 'spAdvertisedProduct') throw new AdportError('INVALID_INPUT', 'amazon: report_id does not belong to a Sponsored Products campaign or advertised-product report');
    kind = configuration.reportTypeId === 'spAdvertisedProduct' ? 'advertised_products' : configuration.groupBy.includes('adGroup') ? 'adGroups' : 'campaigns';
    window = columnWindow(configuration.columns) ?? window;
    const base = {
      ...context, report_id: outcome.status.reportId, status: outcome.status.status,
      report_type: kind === 'advertised_products' ? 'advertised_products' : 'campaigns', time_unit: configuration.timeUnit,
      start_date: outcome.status.startDate, end_date: outcome.status.endDate,
      attribution_window: window, attribution: `Purchases and sales are attributed to ad clicks within ${window.replace('d', '')} day(s).`,
    };
    if (!outcome.rows) return { ...base, rows: [], note: 'Amazon is still generating this report (this can take up to three hours). Call amazon_report again with report_id to resume.' };
    const rows = outcome.rows.slice(0, input.limit).map(row => nativeRow(row, window, context.currency));
    return { ...base, rows, ...(outcome.rows.length > input.limit ? { truncated: true } : {}),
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

  private async plan(op: WriteOperation, _guard: WriteGuard): Promise<Plan> {
    if (op.provider !== this.id) throw new AdportError('INVALID_INPUT', 'amazon: provider mismatch');
    if (op.kind !== 'update') throw new AdportError('INVALID_INPUT', `amazon: unsupported write ${op.tool}`);
    const scope = await this.scope(op.accountId);
    if (op.tool === 'amazon_set_campaign_status') return this.planStatus(scope, setCampaignStatusSchema.parse(op.payload));
    if (op.tool === 'amazon_set_budget') return this.planBudget(scope, setBudgetSchema.parse(op.payload));
    if (op.tool === 'amazon_set_keyword_bids') return this.planKeywordBids(scope, setKeywordBidsSchema.parse(op.payload));
    throw new AdportError('INVALID_INPUT', `amazon: unsupported write ${op.tool}`);
  }

  private async campaign(scope: AmazonScope, campaignId: string): Promise<AmazonCampaign> {
    const { items } = await this.client.list(scope, 'spCampaign', '/sp/campaigns/list', 'campaigns', { campaignIdFilter: { include: [campaignId] } }, campaignSchema, 2);
    const current = items.find(campaign => campaign.campaignId === campaignId);
    if (!current || items.length !== 1) throw new AdportError('INVALID_INPUT', `amazon: campaign ${campaignId} was not found in the selected profile`);
    return current;
  }

  private async planStatus(scope: AmazonScope & ProfileEntry, input: z.infer<typeof setCampaignStatusSchema>): Promise<Plan> {
    const current = await this.campaign(scope, input.campaign_id);
    if (current.state !== 'ENABLED' && current.state !== 'PAUSED') throw new AdportError('INVALID_INPUT', `amazon: campaign state ${current.state} cannot be changed to ${input.status}`);
    return {
      summary: `${input.status === 'ENABLED' ? 'Enable' : 'Pause'} Amazon Sponsored Products campaign "${current.name}"`,
      changes: [`~ campaign ${current.campaignId} state: ${current.state} → ${input.status}`],
      fieldChanges: [{ field: 'state', before: current.state, after: input.status }],
      notes: contextNotes(scope),
      coercions: [], budgetDeltas: [],
      execute: async () => {
        const raw = await this.client.update(scope, 'spCampaign', '/sp/campaigns', { campaigns: [{ campaignId: current.campaignId, state: input.status }] });
        const outcome = settle(raw, 'campaigns', 'campaign', 'campaignId', campaignSchema, [current.campaignId]);
        requireAll(outcome, 'campaign state');
        const updated = outcome.succeeded[0]!.entity;
        if (updated && updated.state !== input.status) throw new AdportError('PROVIDER_ERROR', 'amazon: campaign state receipt mismatch; reconcile before retrying', { resource_ids: [current.campaignId] });
        return { applied: true, resourceIds: [current.campaignId] };
      },
    };
  }

  private async planBudget(scope: AmazonScope & ProfileEntry, input: z.infer<typeof setBudgetSchema>): Promise<Plan> {
    const currency = scope.profile.currencyCode;
    checkMoney(input.daily_budget, currency, 'daily_budget');
    const current = await this.campaign(scope, input.campaign_id);
    if (current.budget?.budgetType !== 'DAILY') throw new AdportError('INVALID_INPUT', `amazon: campaign ${current.campaignId} does not use a daily budget (${current.budget?.budgetType ?? 'unknown'})`);
    const from = micros(current.budget.budget), to = micros(input.daily_budget);
    return {
      summary: `Change Amazon Sponsored Products campaign "${current.name}" daily budget`,
      changes: [`~ campaign ${current.campaignId} daily budget: ${current.budget.budget} → ${input.daily_budget} ${currency}`],
      fieldChanges: [{ field: 'daily_budget', before: `${current.budget.budget} ${currency}`, after: `${input.daily_budget} ${currency}` }],
      notes: contextNotes(scope),
      coercions: [],
      budgetDeltas: [{ target: `campaign ${current.campaignId} daily budget`, currency, fromMicros: from, toMicros: to }],
      execute: async () => {
        const raw = await this.client.update(scope, 'spCampaign', '/sp/campaigns', {
          campaigns: [{ campaignId: current.campaignId, budget: { budget: input.daily_budget, budgetType: 'DAILY' } }],
        });
        const outcome = settle(raw, 'campaigns', 'campaign', 'campaignId', campaignSchema, [current.campaignId]);
        requireAll(outcome, 'campaign budget');
        const updated = outcome.succeeded[0]!.entity;
        if (updated?.budget && micros(updated.budget.budget) !== to) throw new AdportError('PROVIDER_ERROR', 'amazon: campaign budget receipt mismatch; reconcile before retrying', { resource_ids: [current.campaignId] });
        return { applied: true, resourceIds: [current.campaignId] };
      },
    };
  }

  private async planKeywordBids(scope: AmazonScope & ProfileEntry, input: z.infer<typeof setKeywordBidsSchema>): Promise<Plan> {
    const currency = scope.profile.currencyCode;
    const ids = input.keywords.map(keyword => keyword.keyword_id);
    if (new Set(ids).size !== ids.length) throw new AdportError('INVALID_INPUT', 'amazon: each keyword_id may appear once');
    for (const keyword of input.keywords) checkMoney(keyword.bid, currency, 'bid');
    const { items } = await this.client.list(scope, 'spKeyword', '/sp/keywords/list', 'keywords', { keywordIdFilter: { include: ids } }, keywordSchema, ids.length + 1);
    const byId = new Map(items.map(keyword => [keyword.keywordId, keyword]));
    const missing = ids.filter(id => !byId.has(id));
    if (missing.length || items.length !== ids.length) throw new AdportError('INVALID_INPUT', `amazon: keyword(s) not found in the selected profile: ${missing.join(', ') || 'unexpected extra rows'}`);
    const current = input.keywords.map(change => ({ change, keyword: byId.get(change.keyword_id)! }));
    const archived = current.filter(({ keyword }) => keyword.state !== 'ENABLED' && keyword.state !== 'PAUSED');
    if (archived.length) throw new AdportError('INVALID_INPUT', `amazon: keyword(s) in state ${archived[0]!.keyword.state} cannot be changed: ${archived.map(({ keyword }) => keyword.keywordId).join(', ')}`);
    const before = (keyword: AmazonKeyword) => keyword.bid === undefined ? 'ad group default' : `${keyword.bid} ${currency}`;
    return {
      summary: `Change ${ids.length} Amazon Sponsored Products keyword bid${ids.length === 1 ? '' : 's'}`,
      changes: current.map(({ change, keyword }) => `~ keyword ${keyword.keywordId} "${keyword.keywordText}" (${keyword.matchType}, ad group ${keyword.adGroupId}) bid: ${before(keyword)} → ${change.bid} ${currency}`),
      fieldChanges: current.map(({ change, keyword }) => ({ field: `bid "${keyword.keywordText}" (${keyword.matchType})`, before: before(keyword), after: `${change.bid} ${currency}` })),
      notes: contextNotes(scope),
      coercions: [],
      budgetDeltas: current.map(({ change, keyword }) => ({
        target: `keyword ${keyword.keywordId} bid`, currency, ...(keyword.bid !== undefined ? { fromMicros: micros(keyword.bid) } : {}), toMicros: micros(change.bid),
      })),
      execute: async () => {
        const raw = await this.client.update(scope, 'spKeyword', '/sp/keywords', { keywords: input.keywords.map(change => ({ keywordId: change.keyword_id, bid: change.bid })) });
        const outcome = settle(raw, 'keywords', 'keyword', 'keywordId', keywordSchema, ids);
        const mismatched = outcome.succeeded.filter(({ id, entity }) => entity?.bid !== undefined && micros(entity.bid) !== micros(input.keywords.find(change => change.keyword_id === id)!.bid));
        if (mismatched.length) throw new AdportError('PROVIDER_ERROR', 'amazon: keyword bid receipt mismatch; reconcile before retrying', { resource_ids: mismatched.map(entry => entry.id) });
        if (!outcome.succeeded.length) throw new AdportError('PROVIDER_ERROR', `amazon: Amazon rejected every keyword bid update: ${outcome.failed.map(failure => failure.reasons.join(', ')).join('; ')}`, { resource_ids: ids, errors: outcome.failed });
        const resourceIds = outcome.succeeded.map(entry => entry.id);
        if (!outcome.failed.length) return { applied: true, resourceIds };
        const reasons = [...new Set(outcome.failed.flatMap(failure => failure.reasons))].join(', ');
        return {
          applied: true, resourceIds,
          warnings: [`${outcome.failed.length} of ${ids.length} keyword bid updates were rejected by Amazon (${reasons}); the others were applied.`],
          details: { failed: outcome.failed },
        };
      },
    };
  }
}

function profileName(profile: AmazonProfile): string {
  return `${profile.accountInfo.name || profile.accountInfo.id} (${profile.countryCode})`;
}

function contextNotes(scope: AmazonScope & ProfileEntry): string[] {
  const { profile } = scope;
  return [
    `Advertiser: ${profile.accountInfo.name || profile.accountInfo.id} (${profile.accountInfo.type})`,
    `Marketplace: ${profile.countryCode} (${profile.accountInfo.marketplaceStringId}), ${scope.region.toUpperCase()} API region`,
    `Profile: ${profile.profileId}; amounts in ${profile.currencyCode}`,
  ];
}

function filters(input: { states?: string[]; campaign_id?: string; ad_group_id?: string }) {
  return {
    ...(input.states ? { stateFilter: { include: input.states } } : {}),
    ...(input.campaign_id ? { campaignIdFilter: { include: [input.campaign_id] } } : {}),
    ...(input.ad_group_id ? { adGroupIdFilter: { include: [input.ad_group_id] } } : {}),
  };
}

const micros = (value: number) => Math.round(value * MICROS);

/** Amounts must be representable in the currency's minor unit (e.g. no decimals for JPY). */
function checkMoney(amount: number, currency: string, field: string) {
  let digits = 2;
  try { digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* keep 2 */ }
  const scaled = amount * 10 ** digits;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) throw new AdportError('INVALID_INPUT', `amazon: ${field} must have at most ${digits} decimal place(s) in ${currency}`);
}

interface Settled<T> { succeeded: Array<{ index: number; id: string; entity?: T }>; failed: Array<{ index: number; id: string; reasons: string[]; messages: string[] }> }

/** Settle a 207 multi-status body item by item against the request order. */
function settle<T>(raw: unknown, collection: 'campaigns' | 'keywords', entityKey: 'campaign' | 'keyword', idKey: 'campaignId' | 'keywordId',
  entity: z.ZodType<T>, requested: string[]): Settled<T> {
  const parsed = bulkResponseSchema(collection, entityKey, idKey, entity).safeParse(raw);
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', `amazon: malformed ${collection} update response; reconcile before retrying`, { resource_ids: requested });
  const body = parsed.data[collection] as { success: Array<Record<string, unknown> & { index: number }>; error: Array<{ index: number; errors: MutationError[] }> };
  const seen = new Set<number>();
  const result: Settled<T> = { succeeded: [], failed: [] };
  for (const item of body.success) {
    const id = requested[item.index];
    const returned = item[idKey];
    if (id === undefined || seen.has(item.index) || (typeof returned === 'string' && returned !== id)) throw new AdportError('PROVIDER_ERROR', `amazon: ${collection} update response does not match the request; reconcile before retrying`, { resource_ids: requested });
    seen.add(item.index);
    result.succeeded.push({ index: item.index, id, ...(item[entityKey] !== undefined ? { entity: item[entityKey] as T } : {}) });
  }
  for (const item of body.error) {
    const id = requested[item.index];
    if (id === undefined || seen.has(item.index)) throw new AdportError('PROVIDER_ERROR', `amazon: ${collection} update response does not match the request; reconcile before retrying`, { resource_ids: requested });
    seen.add(item.index);
    const details = item.errors.flatMap(error => Object.values(error.errorValue).map(value => ({ reason: value.reason ?? error.errorType, message: value.message })));
    result.failed.push({ index: item.index, id, reasons: [...new Set(details.map(detail => detail.reason).filter(reason => /^[A-Za-z0-9_]{1,64}$/.test(reason)))],
      messages: details.flatMap(detail => detail.message ? [detail.message.slice(0, 300)] : []) });
  }
  if (seen.size !== requested.length) throw new AdportError('PROVIDER_ERROR', `amazon: ${collection} update response omitted ${requested.length - seen.size} item(s); reconcile before retrying`, { resource_ids: requested });
  return result;
}

function requireAll<T>(outcome: Settled<T>, label: string) {
  if (!outcome.failed.length) return;
  const failure = outcome.failed[0]!;
  throw new AdportError('PROVIDER_ERROR', `amazon: Amazon rejected the ${label} update (${failure.reasons.join(', ') || 'error'})${failure.messages[0] ? `: ${failure.messages[0]}` : ''}`, { resource_ids: [failure.id], errors: outcome.failed });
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

/** Request bodies follow the official reporting v3 examples (spCampaigns, spAdvertisedProduct). */
export function reportRequest(kind: ReportKind, range: DateRange, timeUnit: 'SUMMARY' | 'DAILY', window: Window) {
  const metrics = ['impressions', 'clicks', 'cost', `purchases${window}`, `sales${window}`, 'campaignBudgetCurrencyCode'];
  const time = timeUnit === 'DAILY' ? ['date'] : ['startDate', 'endDate'];
  const [reportTypeId, groupBy, dimensions] = kind === 'advertised_products'
    ? ['spAdvertisedProduct', ['advertiser'], ['campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'adId', 'advertisedAsin', 'advertisedSku']]
    : kind === 'adGroups'
      ? ['spCampaigns', ['campaign', 'adGroup'], ['campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'adStatus']]
      : ['spCampaigns', ['campaign'], ['campaignId', 'campaignName', 'campaignStatus']];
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
    impressions: value('impressions'), clicks: value('clicks'), cost: value('cost'),
    purchases: value(`purchases${window}`), sales: value(`sales${window}`),
    currency: typeof row.campaignBudgetCurrencyCode === 'string' ? row.campaignBudgetCurrencyCode : fallbackCurrency,
  };
}
