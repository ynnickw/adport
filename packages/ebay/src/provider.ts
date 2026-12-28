import { writePlanFor } from '@adport/core';
import {
  renamePreview, scheduleChanges,
  AdportError, resolveDateRange, type Account, type AdProvider, type CopyTarget, type MetricName, type NormalizedQuery, type Report, type ReportRow,
  type StandardActions, type WriteGuard, type WriteOperation, type WritePreview, type WriteResult,
} from '@adport/core';
import { z } from 'zod';
import type { EbayClient } from './client.js';
import { ebayCopies } from './copies.js';
import {
  EBAY_MARKETPLACES, PROGRAMS, adPageSchema, adSchema, adStatusResponseSchema, campaignIdSchema, campaignPageSchema, campaignSchema, ebayMarketplace, eligibilitySchema,
  setAdRateSchema, setAdStatusSchema, renameCampaignSchema, setBudgetSchema, setCampaignScheduleSchema, setCampaignStatusSchema, type EbayCampaign, type EbayMarketplace,
} from './schemas.js';
import { campaignReportTask, parseCampaignReport, reportWindow, runReportTask, type CampaignTotals, type FundingModel } from './report.js';

type Plan = Omit<WritePreview, 'serverValidated'> & { execute: () => Promise<WriteResult> };
type Api = Pick<EbayClient, 'get' | 'post' | 'put' | 'delete' | 'download' | 'wait'>;

/** Seller-facing explanations for SellerIneligibleReasonEnum (Account API). */
const INELIGIBLE: Record<string, string> = {
  NOT_ENOUGH_ACTIVITY: 'not enough recent selling activity. New accounts usually become eligible within a few weeks if the seller level is Above Standard or Top Rated.',
  NOT_IN_GOOD_STANDING: 'the account is not in good standing. Below Standard sellers cannot create or edit campaigns and existing campaigns are paused by eBay; improve the seller level in Seller Hub.',
  RESTRICTED: 'this program is invite-only and the account is not approved for it.',
};
const PAGE_SIZE = 500;
const MAX_PAGES = 200;

export interface EligibilityEntry { program: string; label: string; status: string; reason?: string; advice?: string }

export class EbayProvider implements AdProvider {
  readonly id = 'ebay';
  private accounts?: Promise<Account[]>;
  private readonly marketplaces: readonly EbayMarketplace[];
  readonly copies: (accountId: string) => CopyTarget;
  constructor(private readonly client: Api, marketplaces?: readonly string[]) {
    const selected = marketplaces?.length ? marketplaces : Object.keys(EBAY_MARKETPLACES);
    this.marketplaces = [...new Set(selected.map(id => {
      const parsed = ebayMarketplace.safeParse(id.trim().toUpperCase());
      if (!parsed.success) throw new AdportError('INVALID_INPUT', `ebay: unsupported Promoted Listings marketplace ${id.slice(0, 20)}`);
      return parsed.data;
    }))];
    this.copies = ebayCopies(client, (accountId, campaignId) => this.campaign(accountId, campaignId));
  }
  get api() { return this.client; }

  capabilities() { return { serverDryRun: false }; }
  standardActions(): StandardActions {
    return { pauseCampaign: (accountId, campaignId) => ({ tool: 'ebay_set_campaign_status', input: { account_id: accountId, campaign_id: campaignId, status: 'paused' } }) };
  }

  /** The connected seller's marketplaces are the account selection; the marketplace ID is the account ID. */
  assertAccount(accountId: string): EbayMarketplace {
    const parsed = ebayMarketplace.safeParse(accountId);
    if (!parsed.success || !this.marketplaces.includes(parsed.data)) {
      throw new AdportError('INVALID_INPUT', `ebay: account_id must be one of the connected marketplaces (${this.marketplaces.join(', ')})`);
    }
    return parsed.data;
  }

  async eligibility(accountId: string): Promise<EligibilityEntry[]> {
    const marketplace = this.assertAccount(accountId);
    const response = await this.client.get('account', 'advertising_eligibility', eligibilitySchema, {
      marketplaceId: marketplace, params: { program_types: 'PROMOTED_LISTINGS_STANDARD,PROMOTED_LISTINGS_ADVANCED' },
    });
    return (response.advertisingEligibility ?? []).map(entry => ({
      program: entry.programType,
      label: PROGRAMS[entry.programType as keyof typeof PROGRAMS] ?? entry.programType,
      status: entry.status,
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.status !== 'ELIGIBLE' ? { advice: `Ineligible: ${entry.reason ? INELIGIBLE[entry.reason] ?? entry.reason : 'eBay returned no reason'}` } : {}),
    }));
  }

  listAccounts(): Promise<Account[]> {
    this.accounts ??= this.discoverAccounts().catch(error => { this.accounts = undefined; throw error; });
    return this.accounts;
  }

  private async discoverAccounts(): Promise<Account[]> {
    const accounts: Account[] = [];
    const ineligible: string[] = [];
    for (const marketplace of this.marketplaces) {
      const programs = await this.eligibility(marketplace);
      const eligible = programs.filter(program => program.status === 'ELIGIBLE');
      if (!eligible.length) {
        ineligible.push(`${marketplace}: ${programs.map(program => `${program.label} ${program.reason ?? program.status}`).join(', ') || 'no Promoted Listings program returned'}`);
        continue;
      }
      const { name, currency, timezone } = EBAY_MARKETPLACES[marketplace];
      accounts.push({ provider: this.id, id: marketplace, name: `${name} Promoted Listings (${eligible.map(program => program.label).join(', ')})`, currency, timezone, status: 'ELIGIBLE' });
    }
    if (!accounts.length) {
      throw new AdportError('INVALID_INPUT', `ebay: the seller is not eligible for Promoted Listings on any selected marketplace (${ineligible.join('; ')}). `
        + 'eBay requires an Above Standard or Top Rated seller level and recent sales activity; NOT_ENOUGH_ACTIVITY usually resolves within a few weeks.');
    }
    return accounts;
  }

  async accountMetadata(accountId: string) {
    const { currency, timezone } = EBAY_MARKETPLACES[this.assertAccount(accountId)];
    return { currency, timezone };
  }

  /** getCampaigns has no marketplace filter, so every page is read and filtered to the selected marketplace. */
  async listCampaigns(accountId: string, filter: { status?: string; fundingModel?: string } = {}): Promise<EbayCampaign[]> {
    const marketplace = this.assertAccount(accountId);
    const campaigns: EbayCampaign[] = [];
    const seen = new Set<string>();
    for (let page = 0, offset = 0; ; page++) {
      if (page >= MAX_PAGES) throw new AdportError('PROVIDER_ERROR', 'ebay: campaign pagination did not terminate; refusing incomplete results');
      const response = await this.client.get('marketing', 'ad_campaign', campaignPageSchema, { params: {
        limit: String(PAGE_SIZE), offset: String(offset), campaign_status: filter.status, funding_strategy: filter.fundingModel,
      } });
      const items = response.campaigns ?? [];
      for (const campaign of items) {
        if (seen.has(campaign.campaignId)) throw new AdportError('PROVIDER_ERROR', 'ebay: campaign pagination returned overlapping pages');
        seen.add(campaign.campaignId);
        if (campaign.marketplaceId === marketplace) campaigns.push(campaign);
      }
      offset += items.length;
      const more = response.next !== undefined || (response.total !== undefined && offset < response.total);
      if (!more) return campaigns;
      if (!items.length) throw new AdportError('PROVIDER_ERROR', 'ebay: campaign pagination returned an empty intermediate page');
    }
  }

  async listAds(accountId: string, campaignId: string, limit: number) {
    const campaign = await this.campaign(accountId, campaignId);
    const ads: z.infer<typeof adPageSchema>['ads'] & object = [];
    const seen = new Set<string>();
    for (let page = 0, offset = 0; ; page++) {
      if (page >= MAX_PAGES) throw new AdportError('PROVIDER_ERROR', 'ebay: ad pagination did not terminate; refusing incomplete results');
      const response = await this.client.get('marketing', `ad_campaign/${campaign.campaignId}/ad`, adPageSchema, {
        params: { limit: String(Math.min(PAGE_SIZE, limit - ads.length)), offset: String(offset) },
      });
      const items = response.ads ?? [];
      for (const ad of items) {
        if (seen.has(ad.adId)) throw new AdportError('PROVIDER_ERROR', 'ebay: ad pagination returned overlapping pages');
        seen.add(ad.adId);
        ads.push(ad);
      }
      offset += items.length;
      const more = response.next !== undefined || (response.total !== undefined && offset < response.total);
      if (ads.length >= limit || !more) {
        return {
          campaign_id: campaign.campaignId, funding_model: campaign.fundingStrategy.fundingModel,
          items: ads.slice(0, limit), total: response.total ?? null, truncated: more || ads.length > limit,
        };
      }
      if (!items.length) throw new AdportError('PROVIDER_ERROR', 'ebay: ad pagination returned an empty intermediate page');
    }
  }

  private async campaign(accountId: string, campaignId: string): Promise<EbayCampaign> {
    const marketplace = this.assertAccount(accountId);
    const campaign = await this.client.get('marketing', `ad_campaign/${z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).parse(campaignId)}`, campaignSchema);
    if (campaign.campaignId !== campaignId) throw new AdportError('PROVIDER_ERROR', 'ebay: campaign response does not match the requested campaign');
    // Binds every change to the marketplace the caller selected as the account.
    if (campaign.marketplaceId !== marketplace) throw new AdportError('INVALID_INPUT', `ebay: campaign ${campaignId} belongs to ${campaign.marketplaceId}, not ${marketplace}`);
    return campaign;
  }

  async report(query: NormalizedQuery): Promise<Report> {
    if (query.level !== 'account' && query.level !== 'campaign') {
      throw new AdportError('INVALID_INPUT', 'ebay: reports support the account and campaign levels; use ebay_ads to list promoted listings');
    }
    const limit = query.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new AdportError('INVALID_INPUT', 'ebay: report limit must be a positive integer');
    const range = resolveDateRange(query.dateRange);
    const accounts = query.accountIds?.length ? [...new Set(query.accountIds)].map(id => this.assertAccount(id)) : (await this.listAccounts()).map(account => account.id as EbayMarketplace);
    const rows: ReportRow[] = [];
    let truncated = false;
    for (const marketplace of accounts) {
      const campaigns = (await this.listCampaigns(marketplace)).filter(campaign => !['DELETED', 'DRAFT'].includes(campaign.campaignStatus));
      const totals = await this.campaignTotals(marketplace, campaigns, range);
      const { currency } = EBAY_MARKETPLACES[marketplace];
      if (query.level === 'account') {
        if (!totals.size) continue;
        const sum: CampaignTotals = {};
        for (const { totals: values } of totals.values()) for (const [metric, value] of Object.entries(values) as Array<[keyof CampaignTotals, number]>) sum[metric] = (sum[metric] ?? 0) + value;
        rows.push({ provider: this.id, accountId: marketplace, currency, entity: { level: 'account', id: marketplace, name: EBAY_MARKETPLACES[marketplace].name }, metrics: normalize(sum, query.metrics) });
        continue;
      }
      const byId = new Map(campaigns.map(campaign => [campaign.campaignId, campaign]));
      for (const [id, entry] of totals) {
        const campaign = byId.get(id);
        rows.push({
          provider: this.id, accountId: marketplace, currency,
          entity: { level: 'campaign', id, name: campaign?.campaignName || entry.name || id, ...(campaign ? { status: campaign.campaignStatus } : {}) },
          metrics: normalize(entry.totals, query.metrics),
        });
      }
    }
    if (rows.length > limit) { rows.length = limit; truncated = true; }
    return { rows, ...(truncated ? { truncated } : {}) };
  }

  private async campaignTotals(marketplace: EbayMarketplace, campaigns: EbayCampaign[], range: { start: string; end: string }) {
    const window = reportWindow(range, marketplace);
    const merged = new Map<string, { name?: string; totals: CampaignTotals }>();
    for (const model of ['COST_PER_SALE', 'COST_PER_CLICK'] as FundingModel[]) {
      const ids = campaigns.filter(campaign => campaign.fundingStrategy.fundingModel === model).map(campaign => campaign.campaignId);
      if (!ids.length) continue;
      // General reports require campaign IDs (max 1,000 per task); the Priority summary covers all campaigns at once.
      const batches = model === 'COST_PER_SALE' ? Array.from({ length: Math.ceil(ids.length / 1000) }, (_, i) => ids.slice(i * 1000, i * 1000 + 1000)) : [ids];
      for (const batch of batches) {
        const text = await runReportTask(this.client, campaignReportTask(model, marketplace, window, batch));
        for (const [id, entry] of parseCampaignReport(text, model)) {
          if (model === 'COST_PER_CLICK' && !ids.includes(id)) continue;
          merged.set(id, entry);
        }
      }
    }
    return merged;
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const { execute: _execute, ...preview } = await writePlanFor(guard, () => this.plan(op, guard));
    return { ...preview, serverValidated: false };
  }
  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    return (await writePlanFor(guard, () => this.plan(op, guard))).execute();
  }

  private async plan(op: WriteOperation, _guard: WriteGuard): Promise<Plan> {
    if (op.provider !== this.id) throw new AdportError('INVALID_INPUT', 'ebay: provider mismatch');
    this.assertAccount(op.accountId);
    if (op.kind === 'remove' && op.tool === 'ebay_end_campaign') return this.planEnd(op);
    if (op.kind === 'remove' && op.tool === 'ebay_delete_campaign') return this.planDelete(op);
    if (op.kind !== 'update') throw new AdportError('INVALID_INPUT', `ebay: unsupported write ${op.tool}`);
    if (op.tool === 'ebay_set_campaign_status') return this.planStatus(op);
    if (op.tool === 'ebay_set_ad_status') return this.planAdStatus(op);
    if (op.tool === 'ebay_rename_campaign') return this.planRename(op);
    if (op.tool === 'ebay_set_campaign_schedule') return this.planSchedule(op);
    if (op.tool === 'ebay_set_budget') return this.planBudget(op);
    if (op.tool === 'ebay_set_ad_rate') return this.planAdRate(op);
    throw new AdportError('INVALID_INPUT', `ebay: unsupported write ${op.tool}`);
  }

  private async planStatus(op: WriteOperation): Promise<Plan> {
    const input = setCampaignStatusSchema.parse(op.payload);
    const current = await this.campaign(op.accountId, input.campaign_id);
    const from = input.status === 'paused' ? 'RUNNING' : 'PAUSED';
    const target = input.status === 'paused' ? 'PAUSED' : 'RUNNING';
    if (current.campaignStatus === target) throw new AdportError('INVALID_INPUT', `ebay: campaign ${current.campaignId} is already ${target}`);
    if (current.campaignStatus !== from) {
      throw new AdportError('INVALID_INPUT', `ebay: ${input.status === 'paused' ? 'only RUNNING campaigns can be paused' : 'only PAUSED campaigns can be resumed'}; campaign ${current.campaignId} is ${current.campaignStatus}`
        + (current.campaignStatus === 'SYSTEM_PAUSED' ? '. eBay paused it because the seller level dropped to Below Standard; it resumes automatically once the level recovers.' : ''));
    }
    const action = input.status === 'paused' ? 'pause' : 'resume';
    return {
      summary: `${input.status === 'paused' ? 'Pause' : 'Resume'} eBay campaign "${current.campaignName ?? current.campaignId}"`,
      changes: [`~ ${current.campaignId} campaignStatus: ${current.campaignStatus} → ${target}`],
      fieldChanges: [{ field: 'status', before: current.campaignStatus, after: target }],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        await this.client.post('marketing', `ad_campaign/${current.campaignId}/${action}`, z.unknown());
        const after = await this.client.get('marketing', `ad_campaign/${current.campaignId}`, campaignSchema);
        return { applied: true, resourceIds: [current.campaignId],
          ...(after.campaignStatus !== target ? { warnings: [`eBay accepted the ${action} request; the campaign currently reports ${after.campaignStatus}.`] } : {}) };
      },
    };
  }

  private async planAdStatus(op: WriteOperation): Promise<Plan> {
    const input = setAdStatusSchema.parse(op.payload), current = await this.campaign(op.accountId, input.campaign_id), id = input.ad_id;
    // Error 36160: eBay updates the status of single ads only in cost-per-click campaigns.
    if (current.fundingStrategy.fundingModel !== 'COST_PER_CLICK') {
      throw new AdportError('INVALID_INPUT', 'ebay: only ads of Priority (cost-per-click) campaigns can be paused one by one. For a General campaign, pause the campaign with campaign_set_status.');
    }
    const path = `ad_campaign/${current.campaignId}/ad/${id}`, target = input.status === 'paused' ? 'PAUSED' : 'ACTIVE';
    const read = async () => {
      const ad = await this.client.get('marketing', path, adSchema);
      if (ad.adId !== id) throw new AdportError('PROVIDER_ERROR', 'ebay: ad response ID mismatch');
      return ad;
    };
    const ad = await read(), before = ad.adStatus ?? 'unknown';
    if (before === target) throw new AdportError('INVALID_INPUT', `ebay: ad ${id} is already ${target}`);
    if (before === 'ARCHIVED') throw new AdportError('INVALID_INPUT', `ebay: ad ${id} is archived and cannot be changed`);
    return {
      summary: `${input.status === 'paused' ? 'Pause' : 'Activate'} eBay ad ${id}${ad.listingId ? ` for listing ${ad.listingId}` : ''}`,
      changes: [`~ ${id} adStatus: ${before} → ${target}`],
      fieldChanges: [{ field: 'status', before, after: target }],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        const { data: { responses } } = await this.client.post('marketing', `ad_campaign/${current.campaignId}/bulk_update_ads_status`, adStatusResponseSchema, { requests: [{ adId: id, adStatus: target }] });
        const result = responses.find(entry => entry.adId === id) ?? (responses.length === 1 && !responses[0]!.adId ? responses[0] : undefined);
        if (!result) throw new AdportError('PROVIDER_ERROR', `ebay: no result for ad ${id}; read the ad before retrying`);
        if (result.statusCode < 200 || result.statusCode > 299 || result.errors?.length) {
          throw new AdportError('PROVIDER_ERROR', `ebay: ad ${id} was not changed (${result.errors?.[0]?.errorId ? `error ${result.errors[0].errorId}` : `status ${result.statusCode}`})`);
        }
        const after = await read();
        return { applied: true, resourceIds: [id],
          ...(after.adStatus !== target ? { warnings: [`eBay accepted the change; the ad currently reports ${after.adStatus ?? 'no status'}.`] } : {}) };
      },
    };
  }

  private async planSchedule(op: WriteOperation): Promise<Plan> {
    const input = setCampaignScheduleSchema.parse(op.payload), current = await this.campaign(op.accountId, input.campaign_id), id = current.campaignId;
    if (['ENDED', 'ENDING_SOON'].includes(current.campaignStatus)) throw new AdportError('INVALID_INPUT', `ebay: campaign ${id} is ${current.campaignStatus}; eBay no longer changes its dates. Create a new campaign on eBay instead`);
    if (input.start_time && !['SCHEDULED', 'PENDING', 'DRAFT'].includes(current.campaignStatus)) throw new AdportError('INVALID_INPUT', `ebay: campaign ${id} is ${current.campaignStatus}; eBay changes the start only before a campaign has started`);
    for (const value of [input.start_time, input.end_time]) if (value && Date.parse(value) < Date.now()) throw new AdportError('INVALID_INPUT', 'ebay: campaign dates cannot be in the past');
    if (!current.campaignName || !current.startDate) throw new AdportError('PROVIDER_ERROR', `ebay: campaign ${id} has no name or start date, which eBay requires for new dates`);
    // eBay takes UTC seconds: yyyy-MM-ddThh:mm:ssZ.
    const utc = (value: string) => new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const change = { start: input.start_time && utc(input.start_time), end: input.end_time ? utc(input.end_time) : input.end_time };
    const end = change.end === undefined ? current.endDate : change.end;
    // This call replaces name, start and end together: an end date left out is removed.
    const body = { campaignName: current.campaignName, startDate: change.start ?? current.startDate, ...(end ? { endDate: end } : {}) };
    return {
      summary: `Change dates of eBay campaign "${current.campaignName}"`,
      changes: scheduleChanges({ provider: 'ebay', entity: `campaign ${id}`, active: current.campaignStatus === 'RUNNING', current: { start: current.startDate, end: current.endDate }, change }),
      coercions: [], budgetDeltas: [],
      execute: async () => {
        await this.client.post('marketing', `ad_campaign/${id}/update_campaign_identification`, z.unknown(), body);
        const after = await this.client.get('marketing', `ad_campaign/${id}`, campaignSchema), same = (a?: string | null, b?: string | null) => a && b ? Date.parse(a) === Date.parse(b) : !a && !b;
        return { applied: true, resourceIds: [id],
          ...(same(after.startDate, body.startDate) && same(after.endDate, end) ? {} : { warnings: [`eBay accepted the new dates; the campaign is still listed from ${after.startDate ?? 'no start date'} to ${after.endDate ?? 'no end date'}.`] }) };
      },
    };
  }

  private async planRename(op: WriteOperation): Promise<Plan> {
    const input = renameCampaignSchema.parse(op.payload), current = await this.campaign(op.accountId, input.campaign_id), id = current.campaignId;
    if (!current.startDate) throw new AdportError('PROVIDER_ERROR', `ebay: campaign ${id} has no start date, which eBay requires for a new name`);
    // This call replaces name, start and end together: an end date left out would be removed.
    const body = { campaignName: input.name, startDate: current.startDate, ...(current.endDate ? { endDate: current.endDate } : {}) };
    return {
      ...renamePreview({ provider: 'ebay', platform: 'eBay', label: 'campaign', id, before: current.campaignName, name: input.name }),
      execute: async () => {
        await this.client.post('marketing', `ad_campaign/${id}/update_campaign_identification`, z.unknown(), body);
        const after = await this.client.get('marketing', `ad_campaign/${id}`, campaignSchema);
        return { applied: true, resourceIds: [id],
          ...(after.campaignName !== input.name ? { warnings: [`eBay accepted the new name; the campaign is still listed as "${after.campaignName ?? id}".`] } : {}) };
      },
    };
  }

  private async planEnd(op: WriteOperation): Promise<Plan> {
    const current = await this.campaign(op.accountId, campaignIdSchema.parse(op.payload).campaign_id), id = current.campaignId;
    if (!['RUNNING', 'PAUSED'].includes(current.campaignStatus)) throw new AdportError('INVALID_INPUT', `ebay: only RUNNING or PAUSED campaigns can be ended; campaign ${id} is ${current.campaignStatus}`);
    return {
      summary: `Permanently end eBay campaign "${current.campaignName ?? id}"`,
      changes: [`~ ${id} campaignStatus: ${current.campaignStatus} → ENDED`],
      fieldChanges: [{ field: 'status', before: current.campaignStatus, after: 'ENDED' }],
      notes: ['An ended campaign cannot run again. Pause it instead if it may.'],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        await this.client.post('marketing', `ad_campaign/${id}/end`, z.unknown());
        const after = await this.client.get('marketing', `ad_campaign/${id}`, campaignSchema);
        return { applied: true, resourceIds: [id],
          ...(after.campaignStatus !== 'ENDED' ? { warnings: [`eBay accepted the request; the campaign currently reports ${after.campaignStatus}. It can be deleted once it reports ENDED.`] } : {}) };
      },
    };
  }

  private async planDelete(op: WriteOperation): Promise<Plan> {
    const current = await this.campaign(op.accountId, campaignIdSchema.parse(op.payload).campaign_id), id = current.campaignId;
    if (current.campaignStatus !== 'ENDED') throw new AdportError('INVALID_INPUT', `ebay: only ENDED campaigns can be deleted; campaign ${id} is ${current.campaignStatus}. End it first with ebay_end_campaign.`);
    return {
      summary: `Permanently delete eBay campaign "${current.campaignName ?? id}"`,
      changes: [`- campaign ${id} "${current.campaignName ?? id}" (${current.campaignStatus})`],
      notes: ['eBay cannot restore it. The listings themselves stay.'],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        await this.client.delete('marketing', `ad_campaign/${id}`, z.unknown());
        return { applied: true, resourceIds: [id] };
      },
    };
  }

  private async planBudget(op: WriteOperation): Promise<Plan> {
    const input = setBudgetSchema.parse(op.payload);
    const current = await this.campaign(op.accountId, input.campaign_id);
    if (current.fundingStrategy.fundingModel !== 'COST_PER_CLICK') {
      throw new AdportError('INVALID_INPUT', 'ebay: only Priority (cost-per-click) campaigns have a daily budget. General campaigns charge an ad rate; use ebay_set_ad_rate.');
    }
    const amount = current.budget?.daily?.amount;
    if (!amount) throw new AdportError('PROVIDER_ERROR', 'ebay: could not read the current daily budget for policy checks');
    const marketplaceCurrency = EBAY_MARKETPLACES[this.assertAccount(op.accountId)].currency;
    if (amount.currency !== marketplaceCurrency) throw new AdportError('PROVIDER_ERROR', `ebay: the campaign budget is in ${amount.currency}, expected ${marketplaceCurrency}`);
    const previous = toMicros(amount.value);
    if (previous === input.budget_micros) throw new AdportError('INVALID_INPUT', 'ebay: the daily budget already has this value');
    // Error 36167: eBay rejects daily budget changes smaller than 0.50 in the marketplace currency.
    if (Math.abs(previous - input.budget_micros) < 500_000) throw new AdportError('INVALID_INPUT', `ebay: daily budget changes must be at least 0.50 ${amount.currency}`);
    const value = (input.budget_micros / 1_000_000).toFixed(2);
    return {
      summary: `Change eBay campaign "${current.campaignName ?? current.campaignId}" daily budget`,
      changes: [`~ ${current.campaignId} budget.daily: ${amount.value} ${amount.currency} → ${value} ${amount.currency}`],
      fieldChanges: [{ field: 'daily_budget', before: `${amount.value} ${amount.currency}`, after: `${value} ${amount.currency}` }],
      notes: ['eBay allows 15 daily budget changes per campaign per day.'],
      coercions: [],
      budgetDeltas: [{ target: `campaign ${current.campaignId} daily budget`, currency: amount.currency, fromMicros: previous, toMicros: input.budget_micros }],
      execute: async () => {
        await this.client.post('marketing', `ad_campaign/${current.campaignId}/update_campaign_budget`, z.unknown(), { daily: { amount: { currency: amount.currency, value } } });
        const after = await this.client.get('marketing', `ad_campaign/${current.campaignId}`, campaignSchema);
        const applied = after.budget?.daily?.amount;
        return { applied: true, resourceIds: [current.campaignId],
          ...(!applied || toMicros(applied.value) !== input.budget_micros ? { warnings: ['eBay accepted the budget update but did not yet report the new daily budget.'] } : {}) };
      },
    };
  }

  private async planAdRate(op: WriteOperation): Promise<Plan> {
    const input = setAdRateSchema.parse(op.payload);
    const current = await this.campaign(op.accountId, input.campaign_id);
    if (current.fundingStrategy.fundingModel !== 'COST_PER_SALE') {
      throw new AdportError('INVALID_INPUT', 'ebay: the ad rate applies only to General (cost-per-sale) campaigns. Priority campaigns use a daily budget; use campaign_set_budget with provider ebay.');
    }
    if (!current.campaignCriterion) {
      throw new AdportError('INVALID_INPUT', 'ebay: updateAdRateStrategy applies only to rules-based General campaigns; this campaign promotes individually selected listings');
    }
    const strategy = current.fundingStrategy.adRateStrategy ?? 'FIXED';
    if (strategy !== 'FIXED') throw new AdportError('INVALID_INPUT', `ebay: the campaign uses the ${strategy} ad rate strategy; only FIXED ad rates can be set`);
    const before = current.fundingStrategy.bidPercentage;
    const value = input.bid_percentage.toFixed(1);
    if (before !== undefined && before !== null && Number(before) === Number(value)) throw new AdportError('INVALID_INPUT', 'ebay: the campaign already uses this ad rate');
    return {
      summary: `Change eBay campaign "${current.campaignName ?? current.campaignId}" ad rate`,
      changes: [`~ ${current.campaignId} fundingStrategy.bidPercentage: ${before ?? 'unset'}% → ${value}%`],
      fieldChanges: [{ field: 'ad_rate_percent', before: before ? `${before}%` : 'unset', after: `${value}%` }],
      notes: [
        'The ad rate is a percentage of each attributed sale price, charged only when a promoted item sells. It is not a currency budget, so no budget cap applies.',
        'Ads with their own ad rate keep it; the campaign rate is the default for the others.',
      ],
      coercions: [], budgetDeltas: [],
      execute: async () => {
        await this.client.post('marketing', `ad_campaign/${current.campaignId}/update_ad_rate_strategy`, z.unknown(), { adRateStrategy: 'FIXED', bidPercentage: value });
        const after = await this.client.get('marketing', `ad_campaign/${current.campaignId}`, campaignSchema);
        return { applied: true, resourceIds: [current.campaignId],
          ...(Number(after.fundingStrategy.bidPercentage) !== Number(value) ? { warnings: ['eBay accepted the ad rate update but did not yet report the new rate.'] } : {}) };
      },
    };
  }
}

function toMicros(value: string): number {
  if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) throw new AdportError('PROVIDER_ERROR', 'ebay: unrecognized budget amount');
  const [whole, fraction = ''] = value.trim().split('.');
  return Number(whole) * 1_000_000 + Number(fraction.padEnd(2, '0')) * 10_000;
}

/** Ad fees are spend; attributed sales are conversions and their sale amount the conversion value. */
function normalize(totals: CampaignTotals, metrics: MetricName[]): Partial<Record<MetricName, number>> {
  const mapped: Partial<Record<MetricName, number>> = {};
  const fields = { spend: 'ad_fees', impressions: 'impressions', clicks: 'clicks', conversions: 'sales', conversion_value: 'sale_amount' } as const;
  for (const [metric, field] of Object.entries(fields) as Array<[MetricName, keyof CampaignTotals]>) {
    const value = totals[field];
    if (value !== undefined) mapped[metric] = value;
  }
  for (const [metric, numerator, denominator, factor] of [
    ['ctr', 'clicks', 'impressions', 100], ['cpc', 'spend', 'clicks', 1], ['cpm', 'spend', 'impressions', 1000],
    ['cpa', 'spend', 'conversions', 1], ['roas', 'conversion_value', 'spend', 1],
  ] as const) {
    // A missing or zero denominator leaves the ratio absent rather than reporting a misleading 0.
    if (mapped[numerator] !== undefined && mapped[denominator]) mapped[metric] = mapped[numerator]! / mapped[denominator]! * factor;
  }
  return Object.fromEntries(metrics.filter(metric => mapped[metric] !== undefined).map(metric => [metric, mapped[metric]]));
}
