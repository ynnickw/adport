import {
  LocalMediaResolver, renamePreview,
  AdportError, addRatios, dayStart, earlierEnds, pickMetrics, reportAccounts, resolveDateRange, scheduleChanges, type Account, type AdProvider, type CopyTarget, type CustomerListTarget, type MetricName,
  type NormalizedQuery, type Report, type ReportRow, type StandardActions,
  type WriteGuard, type WriteOperation, type WritePreview, type WriteResult, type MediaResolver,
  writePlanFor,
} from '@adport/core';
import { SnapchatAdsClient } from './client.js';
import { SnapchatCreativeService, type SnapchatPlan } from './creatives.js';
import { SnapchatEventService } from './events.js';
import { changeHistory, type SnapchatHistoryQuery } from './history.js';
import { snapchatCopies } from './copies.js';
import { snapchatCustomerLists } from './customer-lists.js';
import { SnapchatManagementService } from './management.js';
import {
  accountSchema, adSquadSchema, campaignSchema, createCampaignSchema, entitySchema, organizationSchema,
  renameCampaignSchema, setBudgetSchema, setScheduleSchema, setStatusSchema, snapchatId, statSchema, type SnapchatCampaign,
} from './schemas.js';

const MICROS = 1_000_000;
const FIELDS = 'spend,impressions,swipes,conversion_purchases,conversion_purchases_value';
const BREAKDOWN = { account: 'campaign', campaign: 'campaign', ad_group: 'adsquad', ad: 'ad' } as const;
const COLLECTION = { campaign: 'campaigns', adsquad: 'adsquads', ad: 'ads' } as const;

export class SnapchatAdsProvider implements AdProvider {
  readonly id = 'snapchat';
  readonly creatives: SnapchatCreativeService;
  readonly management: SnapchatManagementService;
  private readonly events: SnapchatEventService;
  readonly customerLists: (accountId: string) => CustomerListTarget;
  readonly copies: (accountId: string) => CopyTarget;
  constructor(private readonly client: SnapchatAdsClient, media: MediaResolver = new LocalMediaResolver()) { this.creatives = new SnapchatCreativeService(client, media); this.management = new SnapchatManagementService(client, this.creatives); this.customerLists = snapchatCustomerLists(this.management); this.copies = snapchatCopies(client, this.creatives); this.events = new SnapchatEventService(client, this.management, media); }
  changeHistory(query: SnapchatHistoryQuery) { return changeHistory(this.client, this.creatives, query); }
  capabilities() { return { serverDryRun: false }; }
  standardActions(): StandardActions {
    return { pauseCampaign: (accountId, campaignId) => ({
      tool: 'snapchat_set_campaign_status', input: { account_id: accountId, campaign_id: campaignId, status: 'PAUSED' },
    }) };
  }

  async listAccounts(): Promise<Account[]> {
    const organizations = await this.client.collection('me/organizations', 'organizations', 'organization', organizationSchema);
    const accounts = new Map<string, Account>();
    for (const organization of organizations) {
      const rows = await this.client.collection(`organizations/${organization.id}/adaccounts`, 'adaccounts', 'adaccount', accountSchema);
      for (const account of rows) accounts.set(account.id, {
        provider: this.id, id: account.id, name: account.name, currency: account.currency, status: account.status,
      });
    }
    return [...accounts.values()];
  }

  async listCampaigns(accountId: string) {
    return this.client.collection(`adaccounts/${snapchatId.parse(accountId)}/campaigns`, 'campaigns', 'campaign', campaignSchema, { limit: '1000' });
  }

  async report(query: NormalizedQuery): Promise<Report> {
    const accountIds = query.accountIds ?? (await this.listAccounts()).map(a => a.id);
    const limit = query.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new AdportError('INVALID_INPUT', 'snapchat: report limit must be a positive integer');
    return reportAccounts(accountIds, limit, async id => {
      const rows: ReportRow[] = [];
      const accountId = snapchatId.parse(id);
      const accounts = await this.client.collection(`adaccounts/${accountId}`, 'adaccounts', 'adaccount', accountSchema);
      const account = accounts.find(a => a.id === accountId);
      if (!account) throw new AdportError('PROVIDER_ERROR', 'snapchat: requested account missing from response');
      const range = resolveDateRange(query.dateRange, new Date(), account.timezone);
      const breakdown = BREAKDOWN[query.level];
      // Account-level /stats only supports spend. Aggregate the campaign
      // breakdown for complete account metrics; never sum already-derived ratios.
      const totals = await this.client.collection(`adaccounts/${accountId}/stats`, 'total_stats', 'total_stat', statSchema, {
        granularity: 'TOTAL', breakdown, fields: FIELDS,
        start_time: accountMidnight(range.start, account.timezone),
        end_time: accountMidnight(range.end, account.timezone, 1),
        swipe_up_attribution_window: '28_DAY', view_attribution_window: '1_DAY',
      });
      const stats = totals.flatMap(total => {
        if (total.id !== accountId || !total.breakdown_stats || !Array.isArray(total.breakdown_stats[breakdown])) {
          throw new AdportError('PROVIDER_ERROR', 'snapchat: malformed or incorrectly scoped report breakdown');
        }
        return total.breakdown_stats[breakdown]!;
      });
      if (query.level === 'account') {
        const sums: Record<string, number> = {};
        for (const field of FIELDS.split(',')) {
          if (stats.length && stats.every(row => row.stats[field] !== undefined)) sums[field] = stats.reduce((sum, row) => sum + row.stats[field]!, 0);
        }
        rows.push({ provider: this.id, accountId, entity: { level: 'account', id: accountId, name: account.name, status: account.status }, metrics: normalize(sums, query.metrics) });
      } else if (stats.length) {
        // Stats return IDs only. An entity that Snapchat no longer lists keeps its ID as the name.
        const entities = await this.client.collection(`adaccounts/${accountId}/${COLLECTION[breakdown]}`, COLLECTION[breakdown], breakdown, entitySchema, { limit: '1000' });
        const byId = new Map(entities.map(entity => [entity.id, entity]));
        for (const stat of stats) {
          const { name, status } = byId.get(stat.id) ?? {};
          rows.push({ provider: this.id, accountId, entity: { level: query.level, id: stat.id, name: name ?? stat.id, status }, metrics: normalize(stat.stats, query.metrics) });
        }
      }
      return { rows };
    });
  }

  async previewWrite(op: WriteOperation, guard: WriteGuard): Promise<WritePreview> {
    const { execute: _execute, ...preview } = await writePlanFor(guard, () => this.plan(op, guard));
    return { ...preview, serverValidated: false };
  }
  async applyWrite(op: WriteOperation, guard: WriteGuard): Promise<WriteResult> {
    return (await writePlanFor(guard, () => this.plan(op, guard))).execute();
  }

  private async ownedCampaign(accountId: string, campaignId: string) {
    const current = campaignSchema.safeParse(await this.creatives.owned(accountId, 'campaigns', campaignId));
    if (!current.success) throw new AdportError('PROVIDER_ERROR', 'snapchat: malformed campaign response; reconcile returned IDs before retrying');
    return current.data;
  }

  /** Send one campaign write. Anything but one confirmed campaign means that its outcome has to be checked first. */
  private async confirmedWrite(accountId: string, path: string, method: 'POST' | 'PATCH', body: unknown, label: string, matches: (row: SnapchatCampaign) => boolean): Promise<WriteResult> {
    const { items, warnings } = await this.client.mutation(`adaccounts/${accountId}/${path}`, method, body, 'campaigns', 'campaign', campaignSchema), ids = items.map(c => c.id);
    if (items.length !== 1 || items[0]!.ad_account_id !== accountId || !matches(items[0]!)) throw new AdportError('PROVIDER_ERROR', `snapchat: campaign ${label} receipt mismatch; reconcile before retrying`, { resource_ids: ids, warnings });
    return { applied: true, resourceIds: ids, ...(warnings.length ? { details: { warnings } } : {}) };
  }

  private async planRename(accountId: string, op: WriteOperation): Promise<SnapchatPlan> {
    const { campaign_id: id, name } = renameCampaignSchema.parse(op.payload), current = await this.ownedCampaign(accountId, id);
    return {
      ...renamePreview({ provider: 'snapchat', platform: 'Snapchat', label: 'campaign', id, before: current.name, name }),
      execute: () => this.confirmedWrite(accountId, `campaigns/${id}`, 'PATCH', [{ op: 'replace', path: '/name', value: name }], 'name', c => c.id === id && c.name === name),
    };
  }

  private async planSchedule(accountId: string, op: WriteOperation): Promise<SnapchatPlan> {
    const { campaign_id: id, ...dates } = setScheduleSchema.parse(op.payload);
    const current = await this.ownedCampaign(accountId, id);
    const squads = await this.client.collection(`campaigns/${id}/adsquads`, 'adsquads', 'adsquad', adSquadSchema);
    const patch = (['start_time', 'end_time'] as const).flatMap(field => {
      const value = dates[field];
      if (value === undefined || (value === null && !current[field])) return [];
      return [value === null ? { op: 'remove', path: `/${field}` } : { op: current[field] ? 'replace' : 'add', path: `/${field}`, value }];
    });
    if (!patch.length) throw new AdportError('INVALID_INPUT', 'snapchat: campaign already has no end date');
    const sameTime = (actual: string | null | undefined, expected: string | null | undefined) => expected === undefined
      || (expected === null ? !actual : Boolean(actual) && Date.parse(actual!) === Date.parse(expected));
    return {
      summary: `Change dates of Snapchat campaign "${current.name}"`,
      changes: [
        ...scheduleChanges({ provider: 'snapchat', entity: `campaign ${id}`, active: current.status === 'ACTIVE', current: { start: current.start_time, end: current.end_time }, change: { start: dates.start_time, end: dates.end_time } }),
        ...earlierEnds(squads.map(squad => ({ id: squad.id, name: squad.name, end: squad.end_time })), dates.end_time === undefined ? current.end_time : dates.end_time, 'ad squad', 'snapchat_update_adsquad'),
      ],
      coercions: [], budgetDeltas: [],
      execute: () => this.confirmedWrite(accountId, `campaigns/${id}`, 'PATCH', patch, 'schedule', c => c.id === id && sameTime(c.start_time, dates.start_time) && sameTime(c.end_time, dates.end_time)),
    };
  }

  private async plan(op: WriteOperation, guard: WriteGuard): Promise<SnapchatPlan> {
    const accountId = snapchatId.parse(op.accountId);
    if (op.provider !== this.id) throw new AdportError('INVALID_INPUT', 'snapchat: provider mismatch');
    if (op.tool === 'snapchat_create_campaign' && op.kind === 'create') {
      const input = createCampaignSchema.parse(op.payload);
      if (input.end_time && Date.parse(input.end_time) <= Date.parse(input.start_time)) {
        throw new AdportError('INVALID_INPUT', 'snapchat: end_time must be after start_time');
      }
      const status = guard.forcePausedCreation ? 'PAUSED' : input.status;
      const body = { campaigns: [{ ...input, ad_account_id: accountId, status, buy_model: 'AUCTION' }] };
      return {
        summary: `Create Snapchat campaign "${input.name}"`,
        changes: [`+ ${JSON.stringify(body)}`],
        coercions: status !== input.status ? ['status coerced to PAUSED by policy (paused_creation)'] : [],
        budgetDeltas: ['daily_budget_micro', 'lifetime_spend_cap_micro'].flatMap(field => {
          const value = input[field as 'daily_budget_micro' | 'lifetime_spend_cap_micro'];
          return value === undefined ? [] : [{ target: `new campaign ${field}`, toMicros: value }];
        }),
        execute: () => this.confirmedWrite(accountId, 'campaigns', 'POST', body, 'creation', c => c.status === status && c.name === input.name
          && (input.daily_budget_micro === undefined || c.daily_budget_micro === input.daily_budget_micro)
          && (input.lifetime_spend_cap_micro === undefined || c.lifetime_spend_cap_micro === input.lifetime_spend_cap_micro)),
      };
    }
    if (op.tool === 'snapchat_set_campaign_schedule' && op.kind === 'update') return this.planSchedule(accountId, op);
    if (op.tool === 'snapchat_send_conversion_events' && op.kind === 'create') return this.events.plan(op);
    if (op.tool === 'snapchat_rename_campaign' && op.kind === 'update') return this.planRename(accountId, op);
    if (op.kind !== 'update' || !['snapchat_set_campaign_status', 'snapchat_set_budget'].includes(op.tool)) {
      if (/^snapchat_(?:create_(?:customer_audience|website_audience|mobile_audience|engagement_audience|profile_audience|lookalike|custom_conversion)|update_audience|add_audience_users|remove_audience_users|clear_audience_users|delete_audience|rename_pixel|set_adsquad_measurement|delete_custom_conversion)$/.test(op.tool)) return this.management.plan(op);
      return this.creatives.plan(op, guard);
    }
    const input = op.tool === 'snapchat_set_budget' ? setBudgetSchema.parse(op.payload) : setStatusSchema.parse(op.payload);
    const current = await this.ownedCampaign(accountId, input.campaign_id);
    const field = 'budget_micros' in input ? input.field : 'status';
    const value = 'budget_micros' in input ? input.budget_micros : input.status;
    const previous = current[field];
    const patch = [{ op: previous === undefined ? 'add' : 'replace', path: `/${field}`, value }];
    return {
      summary: `Change ${field.replace(/_micro$/, '').replaceAll('_', ' ')} of Snapchat campaign "${current.name}"`,
      changes: [`~ ${current.id} ${field}: ${previous ?? 'unset'} → ${value}`], coercions: [],
      budgetDeltas: typeof value === 'number' ? [{ target: `campaign ${current.id} ${field}`, ...(typeof previous === 'number' ? { fromMicros: previous } : {}), toMicros: value }] : [],
      execute: () => this.confirmedWrite(accountId, `campaigns/${current.id}`, 'PATCH', patch, 'update', c => c.id === current.id && c[field] === value),
    };
  }
}

function normalize(raw: Record<string, number>, metrics: MetricName[]): Partial<Record<MetricName, number>> {
  const mapped: Partial<Record<MetricName, number>> = {};
  const fields = { spend: ['spend', MICROS], impressions: ['impressions', 1], clicks: ['swipes', 1], conversions: ['conversion_purchases', 1], conversion_value: ['conversion_purchases_value', MICROS] } as const;
  for (const [metric, [field, divisor]] of Object.entries(fields)) {
    if (raw[field] !== undefined) mapped[metric as MetricName] = raw[field]! / divisor;
  }
  return pickMetrics(addRatios(mapped), metrics);
}

/** Snap TOTAL stats require account-local day boundaries, including DST changes. When the clocks skip midnight, the day starts at its first existing time. */
export function accountMidnight(date: string, timezone: string, plusDays = 0): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AdportError('INVALID_INPUT', 'snapchat: invalid report date');
  const target = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 10) !== date) throw new AdportError('INVALID_INPUT', 'snapchat: invalid report date');
  return new Date(dayStart(date, timezone, plusDays)).toISOString();
}
