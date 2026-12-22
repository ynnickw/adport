import { AdportError, type BudgetDelta, type WriteGuard, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import { z } from 'zod';
import type { AmazonAdsClient, AmazonRegion, AmazonScope } from './client.js';
import { AD_GROUP, CAMPAIGN, KEYWORD, NEGATIVES, PRODUCT_AD, TARGET, type SpResource } from './entities.js';
import {
  addKeywordsSchema, addNegativesSchema, addTargetsSchema, bulkOutcomeSchema, createAdGroupSchema, createAdSchema, createCampaignSchema,
  removeNegativesSchema, setAdGroupBidSchema, setAdGroupStatusSchema, setAdStatusSchema, setBudgetSchema, setCampaignStatusSchema,
  setTargetingBidsSchema, setTargetingStatusSchema, type AmazonCampaign, type AmazonProfile,
} from './schemas.js';

export type WriteScope = AmazonScope & { region: AmazonRegion; profile: AmazonProfile };
export type WriteClient = Pick<AmazonAdsClient, 'list' | 'mutate'>;
export type Plan = Omit<WritePreview, 'serverValidated'> & { execute: () => Promise<WriteResult> };
type Status = 'ENABLED' | 'PAUSED';
type Predicate = { type: string; value?: string };
type FieldChanges = NonNullable<WritePreview['fieldChanges']>;

const PAUSED_COERCION = 'status coerced to PAUSED by policy (paused_creation)';

/** Plans one guarded write against the current Amazon state. The policy engine plans again before it applies. */
export class AmazonWritePlanner {
  constructor(private readonly client: WriteClient, private readonly scope: WriteScope, private readonly guard: WriteGuard) {}

  plan(op: WriteOperation): Promise<Plan> {
    const handler = HANDLERS[op.tool];
    if (!handler || handler.kind !== op.kind) throw new AdportError('INVALID_INPUT', `amazon: unsupported write ${op.tool}`);
    return handler.plan(this, op.payload);
  }

  private get currency() { return this.scope.profile.currencyCode; }
  private money(amount: number) { return `${amount} ${this.currency}`; }

  // ── Current state ─────────────────────────────────────────────────────────

  /** Reads exactly the requested entities; anything missing or archived stops the write. */
  private async current<T extends { state: string }>(resource: SpResource<T>, label: string, ids: string[]): Promise<T[]> {
    if (new Set(ids).size !== ids.length) throw new AdportError('INVALID_INPUT', `amazon: each ${label} ID may appear once`);
    const { items } = await this.client.list(this.scope, resource, { [resource.idFilter]: { include: ids } }, ids.length + 1);
    const byId = new Map(items.map(item => [(item as Record<string, unknown>)[resource.idKey] as string, item]));
    const missing = ids.filter(id => !byId.has(id));
    if (missing.length || items.length !== ids.length) throw new AdportError('INVALID_INPUT', `amazon: ${label} ${missing.join(', ') || 'lookup returned unexpected rows and'} was not found in the selected profile`);
    const entities = ids.map(id => byId.get(id)!);
    const fixed = entities.findIndex(entity => entity.state !== 'ENABLED' && entity.state !== 'PAUSED');
    if (fixed >= 0) throw new AdportError('INVALID_INPUT', `amazon: ${label} ${ids[fixed]} in state ${entities[fixed]!.state} cannot be changed`);
    return entities;
  }

  /** Bids an entity inherits, so percentage caps also apply when its own bid is first set. */
  private async defaultBids(items: Array<{ adGroupId: string; bid?: number }>): Promise<Map<string, number>> {
    const ids = [...new Set(items.filter(item => item.bid === undefined).map(item => item.adGroupId))];
    if (!ids.length) return new Map();
    return new Map((await this.current(AD_GROUP, 'ad group', ids)).map(group => [group.adGroupId, group.defaultBid]));
  }

  private async adGroupParent(adGroupId: string) {
    const [group] = await this.current(AD_GROUP, 'ad group', [adGroupId]);
    const [campaign] = await this.current(CAMPAIGN, 'campaign', [group!.campaignId]);
    return { group: group!, campaign: campaign!, notes: [`Ad group: "${group!.name}" (${group!.state})`, campaignNote(campaign!), ...this.context()] };
  }

  private async negativeParent(input: { campaign_id?: string; ad_group_id?: string }) {
    if (input.ad_group_id) {
      const { group, notes } = await this.adGroupParent(input.ad_group_id);
      return { ids: { campaignId: group.campaignId, adGroupId: group.adGroupId }, where: `ad group "${group.name}"`, notes };
    }
    const [campaign] = await this.current(CAMPAIGN, 'campaign', [input.campaign_id!]);
    return { ids: { campaignId: campaign!.campaignId }, where: `campaign "${campaign!.name}"`, notes: [campaignNote(campaign!), ...this.context()] };
  }

  private context(): string[] {
    const { profile, region } = this.scope;
    return [
      `Advertiser: ${profile.accountInfo.name || profile.accountInfo.id} (${profile.accountInfo.type})`,
      `Marketplace: ${profile.countryCode} (${profile.accountInfo.marketplaceStringId}), ${region.toUpperCase()} API region`,
      `Profile: ${profile.profileId}; amounts in ${profile.currencyCode}`,
    ];
  }

  // ── Mutations ─────────────────────────────────────────────────────────────

  /** Sends one bulk mutation and settles the 207 body item by item. */
  private async send<T>(resource: SpResource<T>, action: 'create' | 'update' | 'archive', body: unknown, items: string[], label: string, accept: (entity: T, index: number) => boolean = () => true): Promise<WriteResult> {
    const raw = await this.client.mutate(this.scope, resource as SpResource, action, body);
    const outcome = settle(raw, resource, items, action !== 'create');
    const mismatched = outcome.succeeded.filter(({ entity, index }) => entity !== undefined && !accept(entity, index));
    if (mismatched.length) throw new AdportError('PROVIDER_ERROR', `amazon: ${label} receipt mismatch; read the current state before trying again`, { resource_ids: mismatched.map(entry => entry.id) });
    const reasons = [...new Set(outcome.failed.flatMap(failure => failure.reasons))].join(', ') || 'no reason given';
    if (!outcome.succeeded.length) {
      const message = outcome.failed[0]?.messages[0];
      throw new AdportError('PROVIDER_ERROR', `amazon: Amazon rejected the ${label} ${action} (${reasons})${message ? `: ${message}` : ''}`, { ...(action === 'create' ? {} : { resource_ids: items }), errors: outcome.failed });
    }
    const resourceIds = outcome.succeeded.map(entry => entry.id);
    if (!outcome.failed.length) return { applied: true, resourceIds };
    return {
      applied: true, resourceIds,
      warnings: [`${outcome.failed.length} of ${items.length} ${label} ${action}s were rejected by Amazon (${reasons}); the others were applied.`],
      details: { failed: outcome.failed },
    };
  }

  async setStatus<T extends { state: string }>(resource: SpResource<T>, label: string, ids: string[], status: Status, describe: (entity: T) => string): Promise<Plan> {
    const entities = await this.current(resource, label, ids);
    const verb = status === 'ENABLED' ? 'Enable' : 'Pause';
    return {
      summary: ids.length === 1 ? `${verb} Amazon Sponsored Products ${label} ${describe(entities[0]!)}` : `${verb} ${ids.length} Amazon Sponsored Products ${label}s`,
      changes: entities.map((entity, index) => `~ ${label} ${ids[index]} state: ${entity.state} → ${status}`),
      fieldChanges: entities.map(entity => ({ field: ids.length === 1 ? 'state' : `state ${describe(entity)}`, before: entity.state, after: status })),
      notes: this.context(), coercions: [], budgetDeltas: [],
      execute: () => this.send(resource, 'update', { [resource.collection]: ids.map(id => ({ [resource.idKey]: id, state: status })) }, ids, `${label} state`, entity => entity.state === status),
    };
  }

  async setBudget(input: z.infer<typeof setBudgetSchema>): Promise<Plan> {
    checkMoney(input.daily_budget, this.currency, 'daily_budget');
    const [current] = await this.current(CAMPAIGN, 'campaign', [input.campaign_id]);
    const { budget, campaignId, name } = current!;
    if (budget?.budgetType !== 'DAILY') throw new AdportError('INVALID_INPUT', `amazon: campaign ${campaignId} does not use a daily budget (${budget?.budgetType ?? 'unknown'})`);
    // Amazon distributes the budget of these campaigns and rejects marketplace-level changes.
    if (current!.marketplaceBudgetAllocation === 'AUTO') throw new AdportError('INVALID_INPUT', `amazon: campaign ${campaignId} belongs to a global campaign that allocates its budget; change the budget in the Amazon Ads console`);
    return {
      summary: `Change Amazon Sponsored Products campaign "${name}" daily budget`,
      changes: [`~ campaign ${campaignId} daily budget: ${budget.budget} → ${this.money(input.daily_budget)}`],
      fieldChanges: [{ field: 'daily_budget', before: this.money(budget.budget), after: this.money(input.daily_budget) }],
      notes: this.context(), coercions: [],
      budgetDeltas: [{ target: `campaign ${campaignId} daily budget`, currency: this.currency, fromMicros: micros(budget.budget), toMicros: micros(input.daily_budget) }],
      execute: () => this.send(CAMPAIGN, 'update', { campaigns: [{ campaignId, budget: { budget: input.daily_budget, budgetType: 'DAILY' } }] }, [campaignId], 'campaign budget',
        entity => !entity.budget || micros(entity.budget.budget) === micros(input.daily_budget)),
    };
  }

  async setAdGroupBid(input: z.infer<typeof setAdGroupBidSchema>): Promise<Plan> {
    checkMoney(input.default_bid, this.currency, 'default_bid');
    const [group] = await this.current(AD_GROUP, 'ad group', [input.ad_group_id]);
    const { adGroupId, name, defaultBid } = group!;
    return {
      summary: `Change Amazon Sponsored Products ad group "${name}" default bid`,
      changes: [`~ ad group ${adGroupId} default bid: ${defaultBid} → ${this.money(input.default_bid)}`],
      fieldChanges: [{ field: 'default_bid', before: this.money(defaultBid), after: this.money(input.default_bid) }],
      notes: this.context(), coercions: [],
      budgetDeltas: [{ target: `ad group ${adGroupId} default bid`, currency: this.currency, fromMicros: micros(defaultBid), toMicros: micros(input.default_bid) }],
      execute: () => this.send(AD_GROUP, 'update', { adGroups: [{ adGroupId, defaultBid: input.default_bid }] }, [adGroupId], 'ad group bid', entity => micros(entity.defaultBid) === micros(input.default_bid)),
    };
  }

  async setBids<T extends { state: string; adGroupId: string; bid?: number }>(resource: SpResource<T>, label: string, bids: Array<{ id: string; bid: number }>, describe: (entity: T) => string): Promise<Plan> {
    for (const { bid } of bids) checkMoney(bid, this.currency, 'bid');
    const ids = bids.map(({ id }) => id);
    const entities = await this.current(resource, label, ids);
    const inherited = await this.defaultBids(entities);
    const rows = entities.map((entity, index) => ({ entity, ...bids[index]!, from: entity.bid ?? inherited.get(entity.adGroupId)!,
      before: entity.bid === undefined ? `${this.money(inherited.get(entity.adGroupId)!)} (ad group default)` : this.money(entity.bid) }));
    return {
      summary: `Change ${ids.length} Amazon Sponsored Products ${label} bid${ids.length === 1 ? '' : 's'}`,
      changes: rows.map(row => `~ ${label} ${row.id} ${describe(row.entity)} in ad group ${row.entity.adGroupId} bid: ${row.before} → ${this.money(row.bid)}`),
      fieldChanges: rows.map(row => ({ field: `bid ${describe(row.entity)}`, before: row.before, after: this.money(row.bid) })),
      notes: this.context(), coercions: [],
      budgetDeltas: rows.map(row => ({ target: `${label} ${row.id} bid`, currency: this.currency, fromMicros: micros(row.from), toMicros: micros(row.bid) })),
      execute: () => this.send(resource, 'update', { [resource.collection]: bids.map(({ id, bid }) => ({ [resource.idKey]: id, bid })) }, ids, `${label} bid`,
        (entity, index) => entity.bid === undefined || micros(entity.bid) === micros(bids[index]!.bid)),
    };
  }

  // ── Creation ──────────────────────────────────────────────────────────────

  private creationStatus(requested: Status): { status: Status; coercions: string[] } {
    return requested === 'ENABLED' && this.guard.forcePausedCreation ? { status: 'PAUSED', coercions: [PAUSED_COERCION] } : { status: requested, coercions: [] };
  }

  private async create<T extends { state: string }>(resource: SpResource<T>, label: string, input: {
    rows: Array<Record<string, unknown>>; items: string[]; status: Status; summary: string; notes: string[]; coercions?: string[]; budgetDeltas?: BudgetDelta[]; fieldChanges?: FieldChanges;
  }): Promise<Plan> {
    const { rows, items, status, summary, notes, coercions = [], budgetDeltas = [] } = input;
    const duplicate = items.find((item, index) => items.indexOf(item) !== index);
    if (duplicate) throw new AdportError('INVALID_INPUT', `amazon: ${label} ${duplicate} appears more than once`);
    return {
      summary, changes: items.map(item => `+ ${label} ${item} (${status})`), notes, coercions, budgetDeltas,
      ...(input.fieldChanges ? { fieldChanges: input.fieldChanges } : {}),
      execute: () => this.send(resource, 'create', { [resource.collection]: rows.map(row => ({ ...row, state: status })) }, items, label, entity => entity.state === status),
    };
  }

  async createCampaign(input: z.infer<typeof createCampaignSchema>): Promise<Plan> {
    checkMoney(input.daily_budget, this.currency, 'daily_budget');
    if (this.scope.profile.accountInfo.type === 'vendor' && input.name.length > 116) throw new AdportError('INVALID_INPUT', 'amazon: vendor campaign names have at most 116 characters');
    const { status, coercions } = this.creationStatus(input.status);
    return this.create(CAMPAIGN, 'campaign', {
      items: [`"${input.name}"`], status, coercions, notes: this.context(),
      summary: `Create Amazon Sponsored Products campaign "${input.name}" with a daily budget of ${this.money(input.daily_budget)}`,
      budgetDeltas: [{ target: `new campaign "${input.name}" daily budget`, currency: this.currency, toMicros: micros(input.daily_budget) }],
      fieldChanges: [
        { field: 'daily_budget', before: '(new)', after: this.money(input.daily_budget) }, { field: 'targeting_type', before: '(new)', after: input.targeting_type },
        { field: 'bidding_strategy', before: '(new)', after: input.bidding_strategy }, { field: 'state', before: '(new)', after: status },
        ...(input.start_date ? [{ field: 'start_date', before: '(new)', after: input.start_date }] : []), ...(input.end_date ? [{ field: 'end_date', before: '(new)', after: input.end_date }] : []),
      ],
      rows: [{
        name: input.name, targetingType: input.targeting_type, budget: { budget: input.daily_budget, budgetType: 'DAILY' }, dynamicBidding: { strategy: input.bidding_strategy },
        ...(input.start_date ? { startDate: input.start_date } : {}), ...(input.end_date ? { endDate: input.end_date } : {}),
      }],
    });
  }

  async createAdGroup(input: z.infer<typeof createAdGroupSchema>): Promise<Plan> {
    checkMoney(input.default_bid, this.currency, 'default_bid');
    const [campaign] = await this.current(CAMPAIGN, 'campaign', [input.campaign_id]);
    const { status, coercions } = this.creationStatus(input.status);
    return this.create(AD_GROUP, 'ad group', {
      items: [`"${input.name}"`], status, coercions, notes: [campaignNote(campaign!), ...this.context()],
      summary: `Create Amazon Sponsored Products ad group "${input.name}" in campaign "${campaign!.name}"`,
      budgetDeltas: [{ target: `new ad group "${input.name}" default bid`, currency: this.currency, toMicros: micros(input.default_bid) }],
      fieldChanges: [{ field: 'default_bid', before: '(new)', after: this.money(input.default_bid) }, { field: 'state', before: '(new)', after: status }],
      rows: [{ campaignId: input.campaign_id, name: input.name, defaultBid: input.default_bid }],
    });
  }

  async createAd(input: z.infer<typeof createAdSchema>): Promise<Plan> {
    const { type, subType } = this.scope.profile.accountInfo;
    const bySku = type === 'seller' && subType !== 'KDP_AUTHOR';
    if (bySku !== Boolean(input.sku)) throw new AdportError('INVALID_INPUT', `amazon: this ${type} profile advertises products by ${bySku ? 'SKU; provide sku' : 'ASIN; provide asin'}`);
    const { group, notes } = await this.adGroupParent(input.ad_group_id);
    const { status, coercions } = this.creationStatus(input.status);
    const product = input.sku ? `SKU ${input.sku}` : `ASIN ${input.asin}`;
    return this.create(PRODUCT_AD, 'product ad', {
      items: [product], status, coercions, notes, summary: `Advertise ${product} in Amazon Sponsored Products ad group "${group.name}"`,
      rows: [{ campaignId: group.campaignId, adGroupId: group.adGroupId, ...(input.sku ? { sku: input.sku } : { asin: input.asin }) }],
    });
  }

  async addKeywords(input: z.infer<typeof addKeywordsSchema>): Promise<Plan> {
    return this.addTargeting(KEYWORD, 'keyword', input, input.keywords.map(keyword => ({
      item: `"${keyword.text}" (${keyword.match_type})`, bid: keyword.bid, row: { keywordText: keyword.text, matchType: keyword.match_type },
    })));
  }

  async addTargets(input: z.infer<typeof addTargetsSchema>): Promise<Plan> {
    return this.addTargeting(TARGET, 'target', input, input.targets.map(target => ({
      item: describeExpression(target.expression), bid: target.bid, row: { expressionType: 'MANUAL', expression: target.expression },
    })));
  }

  private async addTargeting<T extends { state: string }>(resource: SpResource<T>, label: string, input: { ad_group_id: string; status: Status }, entries: Array<{ item: string; bid?: number; row: Record<string, unknown> }>): Promise<Plan> {
    for (const { bid } of entries) if (bid !== undefined) checkMoney(bid, this.currency, 'bid');
    const { group, campaign, notes } = await this.adGroupParent(input.ad_group_id);
    if (campaign.targetingType === 'AUTO') throw new AdportError('INVALID_INPUT', `amazon: campaign ${campaign.campaignId} uses automatic targeting; ${label}s need a campaign with targeting type MANUAL`);
    const { status, coercions } = this.creationStatus(input.status);
    return this.create(resource, label, {
      items: entries.map(entry => entry.item), status, coercions, notes,
      summary: `Add ${entries.length} ${label}${entries.length === 1 ? '' : 's'} to Amazon Sponsored Products ad group "${group.name}"`,
      budgetDeltas: entries.map(entry => ({ target: `new ${label} ${entry.item} bid`, currency: this.currency, toMicros: micros(entry.bid ?? group.defaultBid) })),
      fieldChanges: entries.map(entry => ({ field: `${label} ${entry.item}`, before: '(new)', after: entry.bid === undefined ? `${this.money(group.defaultBid)} (ad group default)` : this.money(entry.bid) })),
      rows: entries.map(entry => ({ campaignId: group.campaignId, adGroupId: group.adGroupId, ...entry.row, ...(entry.bid !== undefined ? { bid: entry.bid } : {}) })),
    });
  }

  // ── Negatives: they only exclude traffic, so they start ENABLED under every policy ──

  async addNegatives(input: z.infer<typeof addNegativesSchema>): Promise<Plan> {
    const { ids, where, notes } = await this.negativeParent(input);
    if (input.keywords) {
      return this.create(input.ad_group_id ? NEGATIVES.ad_group_negative_keywords : NEGATIVES.campaign_negative_keywords, 'negative keyword', {
        items: input.keywords.map(keyword => `"${keyword.text}" (${keyword.match_type})`), status: 'ENABLED', notes,
        summary: `Add ${input.keywords.length} negative keyword${input.keywords.length === 1 ? '' : 's'} to Amazon Sponsored Products ${where}`,
        rows: input.keywords.map(keyword => ({ ...ids, keywordText: keyword.text, matchType: `NEGATIVE_${keyword.match_type}` })),
      });
    }
    const products = input.products!;
    return this.create(input.ad_group_id ? NEGATIVES.ad_group_negative_products : NEGATIVES.campaign_negative_products, 'negative product', {
      items: products.map(product => describeExpression([product])), status: 'ENABLED', notes,
      summary: `Exclude ${products.length} product${products.length === 1 ? '' : 's or brands'} from Amazon Sponsored Products ${where}`,
      rows: products.map(product => ({ ...ids, expression: [product] })),
    });
  }

  async removeNegatives(input: z.infer<typeof removeNegativesSchema>): Promise<Plan> {
    const resource: SpResource<{ state: string; keywordText?: string; matchType?: string; expression?: Predicate[] }> = NEGATIVES[input.type];
    const ids = input.ids;
    const entities = await this.current(resource, 'negative', ids);
    return {
      summary: `Remove ${ids.length} Amazon Sponsored Products negative${ids.length === 1 ? '' : 's'}`,
      changes: entities.map((entity, index) => `- negative ${ids[index]} ${entity.expression ? describeExpression(entity.expression) : `"${entity.keywordText}" (${entity.matchType})`}`),
      notes: ['Ads can match this traffic again. Amazon archives negatives permanently; add them again to restore them.', ...this.context()],
      coercions: [], budgetDeltas: [],
      execute: () => this.send(resource, 'archive', { [resource.idFilter]: { include: ids } }, ids, 'negative'),
    };
  }
}

type Handler = { kind: WriteOperation['kind']; plan: (planner: AmazonWritePlanner, payload: unknown) => Promise<Plan> };
const handler = <S extends z.ZodType>(kind: WriteOperation['kind'], schema: S, plan: (planner: AmazonWritePlanner, input: z.output<S>) => Promise<Plan>): Handler =>
  ({ kind, plan: async (planner, payload) => plan(planner, schema.parse(payload)) });
const keywordName = (keyword: { keywordText: string; matchType: string }) => `"${keyword.keywordText}" (${keyword.matchType})`;
const targetName = (target: { expression: Predicate[]; resolvedExpression?: Predicate[] }) => describeExpression(target.resolvedExpression?.length ? target.resolvedExpression : target.expression);

const HANDLERS: Record<string, Handler | undefined> = {
  amazon_set_campaign_status: handler('update', setCampaignStatusSchema, (p, i) => p.setStatus(CAMPAIGN, 'campaign', [i.campaign_id], i.status, entity => `"${entity.name}"`)),
  amazon_set_ad_group_status: handler('update', setAdGroupStatusSchema, (p, i) => p.setStatus(AD_GROUP, 'ad group', [i.ad_group_id], i.status, entity => `"${entity.name}"`)),
  amazon_set_ad_status: handler('update', setAdStatusSchema, (p, i) => p.setStatus(PRODUCT_AD, 'product ad', [i.ad_id], i.status, entity => entity.sku ?? entity.asin ?? entity.adId)),
  amazon_set_targeting_status: handler('update', setTargetingStatusSchema, (p, i) => i.type === 'keywords'
    ? p.setStatus(KEYWORD, 'keyword', i.ids, i.status, keywordName) : p.setStatus(TARGET, 'target', i.ids, i.status, targetName)),
  amazon_set_budget: handler('update', setBudgetSchema, (p, i) => p.setBudget(i)),
  amazon_set_ad_group_bid: handler('update', setAdGroupBidSchema, (p, i) => p.setAdGroupBid(i)),
  amazon_set_targeting_bids: handler('update', setTargetingBidsSchema, (p, i) => i.type === 'keywords'
    ? p.setBids(KEYWORD, 'keyword', i.bids, keywordName) : p.setBids(TARGET, 'target', i.bids, targetName)),
  amazon_create_campaign: handler('create', createCampaignSchema, (p, i) => p.createCampaign(i)),
  amazon_create_ad_group: handler('create', createAdGroupSchema, (p, i) => p.createAdGroup(i)),
  amazon_create_ad: handler('create', createAdSchema, (p, i) => p.createAd(i)),
  amazon_add_keywords: handler('create', addKeywordsSchema, (p, i) => p.addKeywords(i)),
  amazon_add_targets: handler('create', addTargetsSchema, (p, i) => p.addTargets(i)),
  amazon_add_negatives: handler('create', addNegativesSchema, (p, i) => p.addNegatives(i)),
  amazon_remove_negatives: handler('remove', removeNegativesSchema, (p, i) => p.removeNegatives(i)),
};

function campaignNote(campaign: AmazonCampaign): string {
  return `Campaign: "${campaign.name}" (${campaign.state})`;
}

function describeExpression(expression: Predicate[]): string {
  return expression.map(({ type, value }) => value === undefined ? type : `${type}=${value}`).join(' & ');
}

const micros = (value: number) => Math.round(value * 1_000_000);

/** Amounts must be representable in the currency's minor unit (e.g. no decimals for JPY). */
function checkMoney(amount: number, currency: string, field: string) {
  let digits = 2;
  try { digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* keep 2 */ }
  const scaled = amount * 10 ** digits;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) throw new AdportError('INVALID_INPUT', `amazon: ${field} must have at most ${digits} decimal place(s) in ${currency}`);
}

interface Settled<T> {
  succeeded: Array<{ index: number; id: string; entity?: T }>;
  failed: Array<{ index: number; id?: string; item?: string; reasons: string[]; messages: string[] }>;
}

/** Settle a 207 multi-status body item by item against the request order. `items` are IDs for changes and labels for creations. */
function settle<T>(raw: unknown, resource: SpResource<T>, items: string[], byId: boolean): Settled<T> {
  const fail = (problem: string): never => {
    throw new AdportError('PROVIDER_ERROR', `amazon: ${resource.collection} response ${problem}. The change may have been applied; read the current state before trying again.`, byId ? { resource_ids: items } : undefined);
  };
  const parsed = z.object({ [resource.collection]: bulkOutcomeSchema }).safeParse(raw);
  if (!parsed.success) return fail('is malformed');
  const body = parsed.data[resource.collection]!;
  const seen = new Set<number>();
  const claim = (index: number) => {
    if (items[index] === undefined || seen.has(index)) fail('does not match the request');
    seen.add(index);
    return items[index]!;
  };
  const result: Settled<T> = { succeeded: [], failed: [] };
  for (const entry of body.success) {
    const item = claim(entry.index);
    const returned = typeof entry[resource.receiptKey] === 'string' ? entry[resource.receiptKey] as string : undefined;
    if (byId ? returned !== undefined && returned !== item : !returned) fail('does not match the request');
    const entity = resource.schema.safeParse(entry[resource.entityKey]);
    result.succeeded.push({ index: entry.index, id: byId ? item : returned!, ...(entity.success ? { entity: entity.data } : {}) });
  }
  for (const entry of body.error) {
    const item = claim(entry.index);
    const details = entry.errors.flatMap(error => {
      const values = Object.values(error.errorValue ?? {}).filter((value): value is Record<string, unknown> => typeof value === 'object' && value !== null);
      return (values.length ? values : [{}]).map(value => ({ reason: String(value.reason ?? error.errorType ?? ''), message: typeof value.message === 'string' ? value.message.slice(0, 300) : undefined }));
    });
    result.failed.push({ index: entry.index, ...(byId ? { id: item } : { item }), reasons: [...new Set(details.map(detail => detail.reason).filter(reason => /^[A-Za-z0-9_]{1,64}$/.test(reason)))],
      messages: details.flatMap(detail => detail.message ? [detail.message] : []) });
  }
  if (seen.size !== items.length) fail(`omitted ${items.length - seen.size} item(s)`);
  return result;
}
