import { z } from 'zod';
import {
  AdportError, resolveDateRange, type Account, type AdProvider, type MetricName,
  type NormalizedQuery, type Report, type ReportRow, type StandardActions,
  type WriteGuard, type WriteOperation, type WritePreview, type WriteResult,
} from '@adport/core';
import type { UnityClient } from './client.js';
import {
  applicationSchema, budgetCapReceipt, campaignPageSchema, campaignSchema, campaignUpdateReceipt, reportSchema,
  setBudgetSchema, setCampaignStatusSchema, statsResponseSchema, unityOrganizationId,
  type UnityCampaign, type UnityStatsRow,
} from './schemas.js';

/** Budgets are microdollars and spend is reported in dollars; Unity documents no other billing currency. */
const CURRENCY = 'USD';
/** Statistics are reported in UTC and daily budgets reset at midnight UTC. */
const REPORT_TZ = 'UTC';
const PAGE_SIZE = 100;
const MAX_PAGES = 100;
const STATS_METRICS = 'starts,views,clicks,installs,spend';

export const UNITY_REPORT_DEFINITIONS = {
  currency: 'Spend and CPI are in US dollars; Unity budgets use microdollars.',
  installs: 'Installs are users who installed the app after an ad, as attributed by Unity Ads. MMP-attributed counts can differ.',
  impressions: 'Starts are ad starts, which Unity also calls impressions. Clicks are call-to-action clicks.',
  cpi: 'CPI is spend divided by installs. It is null when spend is unavailable or installs are zero.',
  dates: 'Days are UTC and the end date is inclusive. Unity refreshes statistics hourly; pre-install metrics lag about 85 minutes.',
} as const;

type Plan = Omit<WritePreview, 'serverValidated'> & { execute: () => Promise<WriteResult> };
type Client = Pick<UnityClient, 'advertiser' | 'stats' | 'organizationId'>;
type ReportInput = z.output<typeof reportSchema>;

export class UnityProvider implements AdProvider {
  readonly id = 'unity';
  constructor(private readonly client: Client) {}

  capabilities() { return { serverDryRun: false }; }
  standardActions(): StandardActions {
    return { pauseCampaign: (accountId, campaignId) => ({
      tool: 'unity_set_campaign_status', input: { account_id: accountId, campaign_id: campaignId, status: 'paused' },
    }) };
  }

  /** The service account key is scoped to exactly one organization. */
  assertAccount(accountId: string): string {
    if (unityOrganizationId.safeParse(accountId).data !== this.client.organizationId) {
      throw new AdportError('INVALID_INPUT', 'unity: account_id does not match the organization of the connected service account');
    }
    return this.client.organizationId;
  }

  /** No request: the statistics API allows only 30 requests per 30 minutes. `verifyAccess` checks the key. */
  async listAccounts(): Promise<Account[]> {
    const id = this.client.organizationId;
    return [{ provider: this.id, id, name: `Unity organization ${id}`, currency: CURRENCY, timezone: REPORT_TZ }];
  }

  async accountMetadata(accountId: string) {
    this.assertAccount(accountId);
    return { currency: CURRENCY, timezone: REPORT_TZ };
  }

  /**
   * Probe both APIs once. A 403 means the role is missing; any other failure,
   * including 401, is thrown. At least one role must be granted.
   */
  async verifyAccess(now = new Date()): Promise<{ reporting: boolean; campaignManagement: boolean }> {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const probe = async (call: () => Promise<unknown>) => {
      try { await call(); return true; } catch (error) {
        if (error instanceof AdportError && (error.details as { http_status?: number } | undefined)?.http_status === 403) return false;
        throw error;
      }
    };
    const reporting = await probe(() => this.client.stats([
      ['start', new Date(day.getTime() - 86_400_000).toISOString()], ['end', day.toISOString()], ['scale', 'summary'], ['metrics', 'spend'],
    ], statsResponseSchema));
    const campaignManagement = await probe(() => this.client.advertiser('GET', 'applications', z.array(applicationSchema)));
    if (!reporting && !campaignManagement) {
      throw new AdportError('INVALID_INPUT', 'unity: the service account has no reporting or campaign management role. Assign Advertise Stats API Viewer and the Advertise API roles, then reconnect.');
    }
    return { reporting, campaignManagement };
  }

  async listApps(accountId: string) {
    this.assertAccount(accountId);
    return { items: await this.client.advertiser('GET', 'applications', z.array(applicationSchema)) };
  }

  async listCampaigns(accountId: string, options: { applicationId?: string; status?: 'active' | 'paused'; includeBudget?: boolean; limit?: number } = {}) {
    this.assertAccount(accountId);
    const limit = options.limit ?? 200;
    const { campaigns, truncated } = await this.campaignPages(limit, [
      ...(options.applicationId ? [['filter[appIds]', options.applicationId] as [string, string]] : []),
      ...(options.status ? [['filter[live]', String(options.status === 'active')] as [string, string]] : []),
      ...(options.includeBudget ?? true ? [['includeFields', 'budget'] as [string, string]] : []),
    ]);
    return { items: campaigns.map(campaignView), currency: CURRENCY, ...(truncated ? { truncated: true } : {}) };
  }

  /** Follows offset pagination until `meta.total` rows were read or `limit` is reached. */
  private async campaignPages(limit: number, filters: Array<[string, string]>, stop?: (campaign: UnityCampaign) => boolean)
    : Promise<{ campaigns: UnityCampaign[]; truncated: boolean; found?: UnityCampaign }> {
    const campaigns: UnityCampaign[] = [];
    const seen = new Set<string>();
    for (let offset = 0, page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new AdportError('PROVIDER_ERROR', 'unity: campaign pagination did not terminate; refusing incomplete results');
      const size = Math.min(PAGE_SIZE, limit + 1 - campaigns.length);
      const result = await this.client.advertiser('GET', 'campaigns', campaignPageSchema, {
        params: [['limit', String(size)], ['offset', String(offset)], ...filters],
      });
      if (result.meta.offset !== offset) throw new AdportError('PROVIDER_ERROR', 'unity: campaign list returned the wrong page offset');
      for (const campaign of result.items) {
        if (seen.has(campaign.id)) throw new AdportError('PROVIDER_ERROR', 'unity: campaign list returned overlapping pages');
        seen.add(campaign.id);
        campaigns.push(campaign);
        if (stop?.(campaign)) return { campaigns, truncated: false, found: campaign };
      }
      offset += result.items.length;
      if (campaigns.length > limit) return { campaigns: campaigns.slice(0, limit), truncated: true };
      if (offset >= result.meta.total) return { campaigns, truncated: false };
      if (!result.items.length) throw new AdportError('PROVIDER_ERROR', 'unity: campaign list ended before meta.total rows were returned');
    }
  }

  /** Raw acquisitions report for the native tool: one statistics request. */
  async acquisitionReport(input: ReportInput) {
    this.assertAccount(input.account_id);
    const params: Array<[string, string]> = [
      ...window(input.start_date, input.end_date), ['scale', input.scale], ['metrics', STATS_METRICS],
    ];
    if (input.breakdowns.length) params.push(['breakdowns', input.breakdowns.join(',')]);
    const filters: Array<[string, string[] | undefined]> = [
      ['campaignIds', input.campaign_ids], ['appIds', input.application_ids], ['countries', input.countries], ['platforms', input.platforms],
    ];
    for (const [key, values] of filters) if (values) params.push([key, values.join(',')]);
    const rows = (await this.client.stats(params, statsResponseSchema))?.data ?? [];
    return {
      account_id: input.account_id, currency: CURRENCY,
      date_range: { start: input.start_date, end: input.end_date, timezone: REPORT_TZ },
      scale: input.scale, breakdowns: input.breakdowns,
      rows: rows.slice(0, input.limit).map(nativeRow),
      ...(rows.length > input.limit ? { truncated: true } : {}),
      definitions: UNITY_REPORT_DEFINITIONS,
    };
  }

  async report(query: NormalizedQuery): Promise<Report> {
    const organization = this.client.organizationId;
    for (const id of new Set(query.accountIds ?? [organization])) this.assertAccount(id);
    if (query.level === 'ad_group') throw new AdportError('INVALID_INPUT', 'unity: Unity campaigns have no ad groups; use the campaign level or the ad level (creative packs).');
    const limit = query.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new AdportError('INVALID_INPUT', 'unity: report limit must be a positive integer');
    const range = resolveDateRange(query.dateRange);
    const breakdowns = query.level === 'campaign' ? 'campaign' : query.level === 'ad' ? 'campaign,creativePack' : undefined;
    const response = await this.client.stats([
      ...window(range.start, range.end), ['scale', 'summary'], ['metrics', STATS_METRICS],
      ...(breakdowns ? [['breakdowns', breakdowns] as [string, string]] : []),
    ], statsResponseSchema);
    const data = response?.data ?? [];

    // Sum per entity so an hourly or per-day split can never double-list an entity.
    const totals = new Map<string, { name: string; campaignId?: string; sums: Sums }>();
    for (const row of data) {
      const key = query.level === 'account' ? organization
        : query.level === 'campaign' ? required(row.campaignId, 'campaign id')
        : `${required(row.campaignId, 'campaign id')}/${required(row.creativePackId, 'creative pack id')}`;
      const name = query.level === 'account' ? `Unity organization ${organization}`
        : query.level === 'campaign' ? row.campaignName || key
        : `${row.creativePackName || row.creativePackId} · ${row.campaignName || row.campaignId}`;
      const entry = totals.get(key) ?? { name, ...(query.level === 'ad' ? { campaignId: row.campaignId! } : {}), sums: {} };
      for (const field of ['starts', 'clicks', 'installs', 'spend'] as const) {
        const value = row[field];
        if (typeof value === 'number') entry.sums[field] = (entry.sums[field] ?? 0) + value;
      }
      totals.set(key, entry);
    }
    // No content means no delivery for the organization in the range; campaign and ad rows stay absent.
    if (query.level === 'account' && !totals.size) totals.set(organization, { name: `Unity organization ${organization}`, sums: { starts: 0, clicks: 0, installs: 0, spend: 0 } });
    const rows: ReportRow[] = [...totals].slice(0, limit).map(([id, entry]) => ({
      provider: this.id, accountId: organization, currency: CURRENCY,
      entity: { level: query.level, id, name: entry.name, ...(entry.campaignId ? { campaignId: entry.campaignId } : {}) },
      metrics: normalize(entry.sums, query.metrics),
    }));
    return { rows, ...(totals.size > limit ? { truncated: true } : {}) };
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const { execute: _execute, ...preview } = await this.plan(op, guard);
    return { ...preview, serverValidated: false };
  }
  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    return (await this.plan(op, guard)).execute();
  }

  private async plan(op: WriteOperation, _guard: WriteGuard): Promise<Plan> {
    if (op.provider !== this.id) throw new AdportError('INVALID_INPUT', 'unity: provider mismatch');
    this.assertAccount(op.accountId);
    if (op.tool === 'unity_set_campaign_status' && op.kind === 'update') return this.planStatus(op);
    if (op.tool === 'unity_set_budget' && op.kind === 'update') return this.planBudget(op);
    throw new AdportError('INVALID_INPUT', `unity: unsupported write ${op.tool}`);
  }

  /** Reads the campaign under its application. Without an application ID, finds it in the organization list first. */
  private async readCampaign(campaignId: string, applicationId: string | undefined, includeBudget: boolean): Promise<UnityCampaign> {
    let app = applicationId;
    if (!app) {
      const { found } = await this.campaignPages(PAGE_SIZE * MAX_PAGES, [], campaign => campaign.id === campaignId);
      if (!found) throw new AdportError('INVALID_INPUT', `unity: campaign ${campaignId} was not found in this organization`);
      app = found.applicationId;
    }
    const campaign = await this.client.advertiser('GET', `applications/${encodeURIComponent(app)}/campaigns/${campaignId}`, campaignSchema,
      includeBudget ? { params: [['includeFields', 'budget']] } : {});
    if (campaign.id !== campaignId || campaign.applicationId !== app) throw new AdportError('PROVIDER_ERROR', 'unity: campaign response does not match the requested campaign');
    return campaign;
  }

  private async planStatus(op: WriteOperation): Promise<Plan> {
    const input = setCampaignStatusSchema.parse(op.payload);
    const current = await this.readCampaign(input.campaign_id, input.application_id, false);
    const paused = input.status === 'paused';
    const before = current.paused ? 'paused' : 'active';
    const notes = [
      ...(before === input.status ? [`The campaign is already ${before}; applying sends the same value again.`] : []),
      ...(!paused && current.forcePausedEnabled ? [`Unity force-paused this campaign${current.forcePauseReason ? ` (${current.forcePauseReason})` : ''}. Delivery may stay stopped until that is resolved.`] : []),
    ];
    const path = `applications/${encodeURIComponent(current.applicationId)}/campaigns/${current.id}`;
    return {
      summary: `${paused ? 'Pause' : 'Activate'} Unity campaign "${current.name}"`,
      changes: [`~ ${current.id} paused: ${current.paused} → ${paused}`],
      fieldChanges: [{ field: 'status', before, after: input.status }],
      ...(notes.length ? { notes } : {}),
      coercions: [], budgetDeltas: [],
      execute: async () => {
        const updated = await this.client.advertiser('PATCH', path, campaignUpdateReceipt, { body: { paused } });
        if (updated.id !== current.id || updated.paused !== paused) throw new AdportError('PROVIDER_ERROR', 'unity: campaign status receipt mismatch; reconcile before retrying', { resource_ids: [current.id] });
        return { applied: true, resourceIds: [current.id] };
      },
    };
  }

  private async planBudget(op: WriteOperation): Promise<Plan> {
    const input = setBudgetSchema.parse(op.payload);
    const current = await this.readCampaign(input.campaign_id, input.application_id, true);
    const budget = current.budget;
    if (!budget) throw new AdportError('PROVIDER_ERROR', 'unity: the campaign response did not include its budget; assign the Budgets role and retry');
    if (!budget.dailyLimitType) throw new AdportError('PROVIDER_ERROR', 'unity: could not establish the campaign daily budget type for policy checks');
    if (budget.dailyLimitType === 'countryDaily') {
      throw new AdportError('INVALID_INPUT', 'unity: this campaign uses per-country daily budgets; change them in the Unity dashboard (campaign-level daily budget changes are not supported for it).');
    }
    const previous = budget.dailyLimitType === 'daily' ? micros(budget.daily) : undefined;
    const groups = budget.countryGroupDailyLimits?.length ?? 0;
    const notes = [
      'Daily budgets reset at midnight UTC. Unity may occasionally spend above the daily budget.',
      ...(previous === undefined ? ['The campaign has no campaign-level daily limit now; this sets one.'] : []),
      ...(groups ? [`${groups} multi-country daily limit(s) stay unchanged.`] : []),
    ];
    const path = `applications/${encodeURIComponent(current.applicationId)}/campaigns/${current.id}/budget-cap`;
    return {
      summary: `Change Unity campaign "${current.name}" daily budget`,
      changes: [`~ ${current.id} daily budget: ${previous === undefined ? 'unlimited' : `$${previous / 1e6}`} → $${input.daily_budget_micros / 1e6} (${CURRENCY})`],
      fieldChanges: [{ field: 'daily_budget_micros', before: previous === undefined ? 'unlimited' : String(previous), after: String(input.daily_budget_micros) }],
      notes,
      coercions: [],
      budgetDeltas: [{ target: `campaign ${current.id} daily budget`, currency: CURRENCY, ...(previous !== undefined ? { fromMicros: previous } : {}), toMicros: input.daily_budget_micros }],
      execute: async () => {
        const updated = await this.client.advertiser('PATCH', path, budgetCapReceipt, { body: { daily: String(input.daily_budget_micros) } });
        if (updated.id !== current.id || updated.dailyLimitType !== 'daily' || updated.daily !== String(input.daily_budget_micros)) {
          throw new AdportError('PROVIDER_ERROR', 'unity: campaign budget receipt mismatch; reconcile before retrying', { resource_ids: [current.id] });
        }
        return { applied: true, resourceIds: [current.id] };
      },
    };
  }
}

type Sums = Partial<Record<'starts' | 'clicks' | 'installs' | 'spend', number>>;

/** Inclusive UTC days become the half-open timestamp window Unity expects. */
function window(start: string, end: string): Array<[string, string]> {
  const next = new Date(Date.parse(`${end}T00:00:00.000Z`) + 86_400_000).toISOString();
  return [['start', `${start}T00:00:00.000Z`], ['end', next]];
}

function required(value: string | null | undefined, label: string): string {
  if (!value) throw new AdportError('PROVIDER_ERROR', `unity: report row without ${label}`);
  return value;
}

function micros(value: string): number {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw new AdportError('PROVIDER_ERROR', 'unity: budget amount is out of range');
  return amount;
}

function campaignView(campaign: UnityCampaign) {
  const budget = campaign.budget;
  return {
    campaign_id: campaign.id, name: campaign.name, status: campaign.paused ? 'paused' : 'active',
    application_id: campaign.applicationId, optimization_type: campaign.optimizationType ?? null, billing_type: campaign.billingType ?? null,
    start: campaign.start ?? null, end: campaign.end ?? null,
    force_paused: campaign.forcePausedEnabled ?? false, force_pause_reason: campaign.forcePauseReason ?? null,
    ...(budget ? {
      daily_limit_type: budget.dailyLimitType ?? null,
      daily_budget_micros: budget.dailyLimitType === 'daily' ? micros(budget.daily) : null,
      campaign_limit_type: budget.campaignLimitType,
      total_budget_micros: budget.campaignLimitType === 'total' ? micros(budget.total) : null,
    } : {}),
  };
}

function nativeRow(row: UnityStatsRow) {
  const pick = (value: string | null | undefined) => value ?? null;
  const spend = row.spend ?? null, installs = row.installs ?? null;
  return {
    ...(row.timestamp ? { timestamp: row.timestamp } : {}),
    ...Object.fromEntries(([
      ['campaign_id', row.campaignId], ['campaign_name', row.campaignName], ['app_id', row.appId], ['app_name', row.appName], ['unity_app_id', row.unityAppId],
      ['creative_pack_id', row.creativePackId], ['creative_pack_name', row.creativePackName], ['country', row.country], ['platform', row.platform], ['store', row.store],
    ] as const).filter(([, value]) => value !== undefined).map(([key, value]) => [key, pick(value)])),
    starts: row.starts ?? null, views: row.views ?? null, clicks: row.clicks ?? null, installs, spend,
    cpi: spend !== null && installs ? spend / installs : null,
  };
}

/** Starts are impressions and installs are the conversion; CPI is reported as CPA. Null means unavailable, never zero. */
function normalize(sums: Sums, metrics: MetricName[]): Partial<Record<MetricName, number>> {
  const mapped: Partial<Record<MetricName, number>> = {};
  if (sums.spend !== undefined) mapped.spend = sums.spend;
  if (sums.starts !== undefined) mapped.impressions = sums.starts;
  if (sums.clicks !== undefined) mapped.clicks = sums.clicks;
  if (sums.installs !== undefined) mapped.conversions = sums.installs;
  for (const [metric, numerator, denominator, factor] of [
    ['ctr', 'clicks', 'impressions', 100], ['cpc', 'spend', 'clicks', 1], ['cpm', 'spend', 'impressions', 1000], ['cpa', 'spend', 'conversions', 1],
  ] as const) {
    // A zero denominator leaves the ratio absent rather than reporting a misleading 0.
    if (mapped[numerator] !== undefined && mapped[denominator]) mapped[metric] = mapped[numerator]! / mapped[denominator]! * factor;
  }
  return Object.fromEntries(metrics.filter(metric => mapped[metric] !== undefined).map(metric => [metric, mapped[metric]]));
}
