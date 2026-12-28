import { AdportError, asRecord as row, invalid, type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from '@adport/core';
import type { AppleAdsClient } from './client.js';
import { owned } from './native.js';

type Row = Record<string, unknown>;
/** Keywords that fill the new campaign or ad group. The ID of the new object goes into each one. */
interface Part { what: string; path: 'keywords' | 'negative-keywords'; parentKey: 'campaignId' | 'adGroupId'; items: Row[] }
type Source = CopySource & { unsupported?: string };

const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(row) : [];
const list = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];
const pick = (value: unknown, fields: string[]): Row => Object.fromEntries(fields.map(field => [field, row(value)[field]] as const).filter(([, item]) => item !== undefined && item !== null && item !== ''));
const words = (value: unknown) => String(value).replaceAll('_', ' ').toLowerCase();
const gone = (value: Row) => value.deleted === true || value.systemStatus === 'DELETED';

const COLLECTIONS = { campaign: 'campaigns', ad_group: 'adgroups', ad: 'ads' } as const, PAGE = 1000, READ_AT_ONCE = 50, KEYWORDS_AT_ONCE = 100, START_IN_MS = 5 * 60_000, CAMPAIGN_NAME_LENGTH = 200;
const CAMPAIGN_TARGETS = ['supplySource', 'supplyPlacement', 'countryOrRegion'];
const GEO = ['country', 'adminArea', 'locality', 'postalCode'];
const AD_GROUP_TARGETS = [...GEO, 'radius', 'deviceClass', 'minAge', 'maxAge', 'gender', 'appCategory', 'appDownloader', 'daypart', 'locationGroup', 'travelIntent'];

const money = (value: unknown) => { const { amount, currency } = row(value); return Number(amount) > 0 && typeof currency === 'string' ? { amount: String(amount), currency } : undefined; };
const budget = (kind: 'daily' | 'bid', value: ReturnType<typeof money>, label?: string) => value ? [{ kind, ...(label ? { label } : {}), micros: Math.round(Number(value.amount) * 1_000_000), currency: value.currency }] : [];
const highest = (values: unknown[]) => values.flatMap(value => money(value) ?? []).sort((a, b) => Number(b.amount) - Number(a.amount))[0];
/** Keywords are created together with their parent, so the approval names how many there are. */
const contents = (label: string, parts: Part[]) => parts.length ? [`${label} is copied with ${parts.map(({ what, items }) => `${items.length} ${items.length === 1 ? what.slice(0, -1) : what}`).join(' and ')}.`] : [];
function bidding(value: unknown): Row | undefined {
  const { bidStrategyType, bidStrategyGoal, bid } = row(value), limit = money(bid);
  return bidStrategyType ? { bidStrategyType, bidStrategyGoal, ...(limit ? { bid: limit } : {}) } : undefined;
}
function targeting(value: unknown, fields: string[], notices: string[]): Row {
  for (const [field, set] of Object.entries(row(value))) if (!fields.includes(field) && [...list(row(set).include), ...list(row(set).exclude)].length) notices.push(`The targeting "${field}" is not copied.`);
  return Object.fromEntries(fields.flatMap(field => {
    const set = row(row(value)[field]), include = list(set.include), exclude = list(set.exclude);
    return include.length || exclude.length ? [[field, { ...(include.length ? { include } : {}), ...(exclude.length ? { exclude } : {}) }]] : [];
  }));
}
/** Apple reads and writes UTC without an offset. */
const read = (value: unknown) => typeof value === 'string' && value ? new Date(/(Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`).toISOString() : undefined;
const wire = (value: string) => new Date(value).toISOString().slice(0, -1);
const schedule = (value: Row) => { const start = read(value.startTime); return { ...(start ? { start } : {}), end: read(value.endTime) ?? null }; };

/** Apple Ads Platform API v1 reference and Apple's Node SDK 1.125.1, read on 2026-12-26. */
export function appleCopies(client: AppleAdsClient): (accountId: string) => CopyTarget {
  return account => new AppleCopies(client, account);
}

class AppleCopies implements CopyTarget {
  readonly platform = 'Apple Ads';
  readonly labels = { campaign: 'campaign', ad_group: 'ad group', ad: 'ad' };

  constructor(private readonly client: AppleAdsClient, private readonly account: string) {}

  async read(level: CopyLevel, id: string): Promise<CopySource> {
    for (const value of [this.account, id]) if (!/^\d+$/.test(value)) invalid('Apple Ads IDs are numbers.');
    const value = await this.owned(level, id);
    if (level === 'campaign') return this.campaign(value);
    const campaign = await this.owned('campaign', String(value.campaignId)), [source] = level === 'ad_group' ? await this.groups(campaign, [value]) : await this.ads([value], String(campaign.promotedObjectId));
    if (source!.unsupported) invalid(source!.unsupported);
    if (level === 'ad' && this.searchResults(campaign)) source!.notices!.push(SEARCH_ADS);
    return source!;
  }

  async children(level: 'campaign' | 'ad_group', source: CopySource, limit: number) {
    const above = level === 'campaign', child = above ? 'ad_group' as const : 'ad' as const, kept: Source[] = [];
    const found = await this.query(above ? 'adgroups' : 'ads', [{ field: above ? 'campaignId' : 'adGroupId', operator: 'EQUALS', value: [source.id] }]), campaign = above ? await this.owned('campaign', source.id) : {};
    // The core shows the notices of an object after it has read what is inside.
    const notices = source.notices ??= [];
    // Only what can be copied counts toward the limit.
    for (let index = 0; index < found.length && kept.length < limit; index += READ_AT_ONCE) {
      const values = found.slice(index, index + READ_AT_ONCE);
      for (const item of above ? await this.groups(campaign, values) : await this.ads(values, String(source.settings.promotes))) {
        if (item.unsupported) notices.push(`${above ? 'Ad group' : 'Ad'} "${item.name}" is left out. ${item.unsupported}`);
        else kept.push(item);
      }
    }
    if (!above && kept.length && source.settings.searchResults) notices.push(SEARCH_ADS);
    return kept.slice(0, limit).map(item => ({ level: child, source: item }));
  }

  fits(level: 'ad_group' | 'ad', source: CopySource, parent: CopySource): string[] | void {
    const label = level === 'ad' ? 'Ad group' : 'Campaign';
    if (source.settings.promotes !== parent.settings.promotes) invalid(`${label} "${parent.name}" promotes another app or brand. Choose one that promotes the same.`);
    if (level === 'ad') return;
    const from = source.settings.campaign as Row, to = parent.settings.campaign as Row, group = row(source.settings.create);
    for (const [field, name] of [['placement', 'placement'], ['pays', 'pricing'], ['strategy', 'bid strategy']] as const) if (from[field] !== to[field]) invalid(`Campaign "${parent.name}" uses another ${name} (${words(to[field])}) than this ad group (${words(from[field])}). Choose a campaign with the same one.`);
    if (from.countries === to.countries) return;
    if (GEO.some(field => row(group.targeting)[field])) invalid(`This ad group is limited to places in ${from.countries}, and campaign "${parent.name}" runs in ${to.countries}. Choose a campaign with the same countries.`);
    return [`Campaign "${parent.name}" runs in other countries than the original (${to.countries} instead of ${from.countries}).`];
  }

  check(level: CopyLevel, source: CopySource, { name, start, end }: Omit<CopyInto, 'parentId'>): void {
    if (level === 'campaign' && name.length > CAMPAIGN_NAME_LENGTH) invalid(`Apple takes up to ${CAMPAIGN_NAME_LENGTH} characters for the name of a campaign.`);
    if (level === 'ad_group' && !start && end && Date.parse(end) <= Date.now() + START_IN_MS) invalid(`Ad group "${source.name}" would end before it can start. Pass a later end_time.`);
  }

  async create(level: CopyLevel, source: CopySource, into: CopyInto): Promise<string> {
    const settings = row(source.settings.create), automatic = settings.automatedKeywordsRequired === true;
    // An ad group needs a start, except where Apple sets it.
    const start = level === 'ad_group' ? automatic ? undefined : into.start ?? new Date(Date.now() + START_IN_MS).toISOString() : into.start;
    const { result } = await this.client.request<Row>('POST', COLLECTIONS[level], { adAccountId: this.account, body: {
      ...settings, name: into.name, status: into.active ? 'ENABLED' : 'PAUSED', ...(level === 'campaign' ? {} : { [level === 'ad' ? 'adGroupId' : 'campaignId']: Number(into.parentId) }),
      ...(start ? { startTime: wire(start) } : {}), ...(into.end ? { endTime: wire(into.end) } : {}),
    } });
    if (result?.id === undefined || result.id === null) throw new AdportError('PROVIDER_ERROR', `Apple did not return the ID of the new ${this.labels[level]}. Check Apple Ads before you copy it again.`);
    const id = String(result.id), failed: string[] = [];
    for (const part of source.settings.parts as Part[]) for (let index = 0; index < part.items.length; index += KEYWORDS_AT_ONCE) try {
      const answer = await this.client.request<unknown>('POST', `${part.path}/bulk-create`, { adAccountId: this.account, body: {
        allowPartialSuccess: false, items: part.items.slice(index, index + KEYWORDS_AT_ONCE).map((item, correlationId) => ({ correlationId, data: { [part.parentKey]: Number(id), ...item } })),
      } });
      const refused = rows(answer.result).find(item => item.success === false);
      if (refused) throw new Error(String(row(refused.error).message ?? 'Apple refused some of them'));
    } catch (error) { failed.push(`${part.what} (${error instanceof Error ? error.message : 'no answer'})`); break; }
    if (failed.length) throw new AdportError('PROVIDER_ERROR', `Apple created ${this.labels[level]} ${id}, but not all of its parts: ${failed.join('; ')}. Add them there, or delete it and copy again.`, { resourceIds: [id] });
    return id;
  }

  private owned(level: CopyLevel, id: string): Promise<Row> {
    return owned(this.client, this.account, COLLECTIONS[level], id, this.labels[level]);
  }

  private async query(path: string, filters: Row[]): Promise<Row[]> {
    const found: Row[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { result } = await this.client.request<Row[]>('POST', `${path}/query`, { adAccountId: this.account, body: { filters, sorting: [{ field: 'id', order: 'ASC' }], pagination: { offset, pageSize: PAGE } } }), page = rows(result);
      if (page.some(value => value.adAccountId != null && String(value.adAccountId) !== this.account)) throw new AdportError('PROVIDER_ERROR', 'Apple returned something that belongs to another ad account, so nothing was copied.');
      found.push(...page.filter(value => !gone(value)));
      if (page.length < PAGE) return found;
    }
  }

  private searchResults(campaign: Row) { return list(row(row(campaign.targeting).supplyPlacement).include).includes('APPSTORE_SEARCH_RESULTS'); }
  /** What an ad group takes from its campaign. */
  private traits(campaign: Row): Row {
    const at = (field: string) => list(row(row(campaign.targeting)[field]).include).sort().join(', ');
    return { placement: at('supplyPlacement') || 'all of Maps', pays: String(campaign.billingEvent), strategy: String(row(campaign.bidStrategy).bidStrategyType), countries: at('countryOrRegion') };
  }

  private async campaign(value: Row): Promise<CopySource> {
    const id = String(value.id), daily = money(row(value.dailyBudget).value), strategy = bidding(value.bidStrategy), notices: string[] = [], targets = targeting(value.targeting, CAMPAIGN_TARGETS, notices);
    if (!daily) invalid('Apple does not report a daily budget for this campaign, and a new campaign needs one. Set one first.');
    if (!['TAPS', 'IMPRESSIONS'].includes(String(value.billingEvent))) invalid(`Apple no longer creates campaigns that pay for ${words(value.billingEvent)}, so this one cannot be copied.`);
    if (!strategy) invalid('Apple does not report the bid strategy of this campaign, so it cannot be copied.');
    // Apple takes both places in Maps only when none is named.
    if (list(row(targets.supplySource).include).includes('MAPS') && list(row(targets.supplyPlacement).include).length > 1) delete targets.supplyPlacement;
    const shared = rows(value.sharedBudgets).filter(item => item.budgetId), invoice = pick(value.invoiceDetail, ['orderNumber', 'clientName', 'primaryBuyerName', 'primaryBuyerEmail', 'billingEmail']);
    const answers = rows(value.regulationResponses).filter(item => item.regulationType && item.responseValue && item.responseValue !== 'NOT_ANSWERED').map(item => pick(item, ['regulationType', 'responseValue']));
    if (shared.length) notices.push('The copy uses the same budget orders as the original.');
    const negatives = await this.query('negative-keywords', [{ field: 'campaignId', operator: 'EQUALS', value: [id] }, { field: 'adGroupId', operator: 'IS_NULL' }]);
    const parts = this.keywords('negative-keywords', 'campaignId', negatives);
    notices.push(...contents('The campaign', parts));
    return {
      id, name: String(value.name ?? id), active: value.status === 'ENABLED', notices, schedule: schedule(value), budgets: [...budget('daily', daily), ...budget('bid', money(row(value.bidStrategy).bid))],
      settings: {
        promotes: String(value.promotedObjectId), campaign: this.traits(value), parts,
        create: {
          adAccountId: Number(this.account), ...pick(value, ['billingEvent', 'promotedObjectType']), promotedObjectId: String(value.promotedObjectId), dailyBudget: { value: daily }, bidStrategy: strategy, targeting: targets,
          ...(shared.length ? { sharedBudgets: shared.map(item => pick(item, ['budgetId'])) } : {}), ...(Object.keys(invoice).length ? { invoiceDetail: invoice } : {}), ...(answers.length ? { regulationResponses: answers } : {}),
        },
      },
    };
  }

  private async groups(campaign: Row, values: Row[]): Promise<Source[]> {
    if (!values.length) return [];
    const filters = [{ field: 'adGroupId', operator: 'IN', value: values.map(value => String(value.id)) }];
    const [keywords, negatives] = await Promise.all([this.query('keywords', filters), this.query('negative-keywords', filters)]), promotes = String(campaign.promotedObjectId);
    return values.map(value => {
      const id = String(value.id), notices: string[] = [], targets = targeting(value.targeting, AD_GROUP_TARGETS, notices), strategy = bidding(value.bidStrategy), limit = money(row(value.cpaCap).value), own = (item: Row) => String(item.adGroupId) === id;
      if (value.automatedKeywordsRequired === true) notices.push(`Apple sets the start of ad group "${String(value.name)}" itself.`);
      const targeted = keywords.filter(own), bids = targeted.map(item => item.bid).filter(money), parts = [...this.keywords('keywords', 'adGroupId', targeted), ...this.keywords('negative-keywords', 'adGroupId', negatives.filter(own))];
      notices.push(...contents(`Ad group "${String(value.name)}"`, parts), ...(bids.length ? [`The bid shown for ad group "${String(value.name)}" is the highest one, including the bids of its keywords.`] : []));
      return {
        id, name: String(value.name ?? id), active: value.status === 'ENABLED', parentId: String(value.campaignId), notices, schedule: schedule(value), budgets: [...budget('bid', highest([row(value.bidStrategy).bid, ...bids])), ...budget('bid', limit, 'CPA cap')],
        ...(['CPT', 'CPM'].includes(String(value.pricingModel)) ? {} : { unsupported: `Apple no longer creates ad groups with ${String(value.pricingModel)} pricing.` }),
        settings: {
          promotes, campaign: this.traits(campaign), searchResults: this.searchResults(campaign), parts,
          create: { ...pick(value, ['pricingModel', 'automatedKeywordsOptIn', 'automatedKeywordsRequired']), ...(strategy ? { bidStrategy: strategy } : {}), ...(limit ? { cpaCap: { value: limit } } : {}), ...(Object.keys(targets).length ? { targeting: targets } : {}) },
        },
      };
    });
  }

  private keywords(path: Part['path'], parentKey: Part['parentKey'], values: Row[]): Part[] {
    const items = values.map(value => { const bid = path === 'keywords' ? money(value.bid) : undefined; return { ...pick(value, ['text', 'matchType', 'status']), ...(bid ? { bid } : {}) }; });
    return items.length ? [{ what: path.replace('-', ' '), path, parentKey, items }] : [];
  }

  /** An ad only links a creative, which is used again. */
  private async ads(values: Row[], promotes: string): Promise<Source[]> {
    const ids = [...new Set(values.flatMap(value => value.creativeId ? [String(value.creativeId)] : []))];
    const creatives = new Map((ids.length ? await this.query('creatives', [{ field: 'id', operator: 'IN', value: ids }]) : []).map(value => [String(value.id), value]));
    return values.map(value => {
      const id = String(value.id), creative = creatives.get(String(value.creativeId));
      return {
        id, name: String(value.name ?? id), active: value.status === 'ENABLED', parentId: String(value.adGroupId), notices: [], settings: { promotes, create: { creativeId: Number(value.creativeId) }, parts: [] },
        ...(!creative ? { unsupported: 'Its creative was deleted.' } : creative.systemStatus !== 'VALID' ? { unsupported: `Apple only takes creatives that are valid, and this one is ${words(creative.systemStatus)}.` } : {}),
      };
    });
  }
}

const SEARCH_ADS = 'Apple has refused new ads in a search results campaign before. If it does so again, the result says it.';
