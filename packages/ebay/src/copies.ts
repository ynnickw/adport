import { AdportError, type CopyInto, type CopySource, type CopyTarget } from '@adport/core';
import { z } from 'zod';
import type { EbayClient } from './client.js';
import { adPageSchema, campaignSchema, renameCampaignSchema, type EbayCampaign } from './schemas.js';

type Api = Pick<EbayClient, 'get' | 'post' | 'put' | 'wait'>;
type Amount = z.infer<typeof amount>;
interface Group { id: string; name: string; defaultBid: Amount; paused: boolean }
interface Keyword { group: string; text: string; match: string; bid?: Amount; paused: boolean }
interface Negative { group?: string; text: string; match: string }
interface Listing { group?: string; listing: string; paused: boolean }

const PAGE = 500, LISTINGS_PER_CALL = 500;
/** eBay does not say how many keywords one request may hold. */
const KEYWORDS_PER_CALL = 100;
const MAX_GROUPS = 50, MAX_ROWS = 5000;
const START_IN_MS = 30_000, CHECK_EVERY_MS = 5_000, MAX_CHECKS = 30;
const SYNCING = '35061';

const amount = z.looseObject({ currency: z.string(), value: z.union([z.string(), z.number()]).transform(String) });
const paged = { total: z.number().int().nonnegative().nullish(), next: z.string().nullish() };
const groupPage = z.looseObject({ ...paged, adGroups: z.array(z.looseObject({ adGroupId: z.string(), name: z.string(), adGroupStatus: z.string().nullish(), defaultBid: amount })).nullish() });
const keywordPage = z.looseObject({ ...paged, keywords: z.array(z.looseObject({ adGroupId: z.string(), keywordText: z.string(), matchType: z.string(), keywordStatus: z.string().nullish(), bid: amount.nullish() })).nullish() });
const negativePage = z.looseObject({ ...paged, negativeKeywords: z.array(z.looseObject({ adGroupId: z.string().nullish(), negativeKeywordText: z.string(), negativeKeywordMatchType: z.string(), negativeKeywordStatus: z.string().nullish() })).nullish() });
const rows = z.looseObject({ responses: z.array(z.looseObject({
  statusCode: z.number().int().nullish(), keywordId: z.string().nullish(), listingId: z.string().nullish(), keywordText: z.string().nullish(), negativeKeywordText: z.string().nullish(),
  errors: z.array(z.looseObject({ message: z.string().nullish(), longMessage: z.string().nullish() })).nullish(),
})) });
const maxCpc = z.looseObject({ maxCpc: z.looseObject({ amount }) });

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const micros = (value: string) => Math.round(Number(value) * 1_000_000);
const money = ({ currency, value }: Amount) => ({ currency, value });
const utc = (value: string | number) => new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z');
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
function* chunks<T>(items: T[], size: number) { for (let at = 0; at < items.length; at += size) yield items.slice(at, at + size); }

/**
 * eBay cannot create a paused campaign, and it pauses only running ones. A campaign without listings shows no ads and costs nothing, so the
 * copy is created empty, paused as soon as it runs, and filled only after eBay reports it as paused.
 * eBay's own clone call is no help: it takes only ended General campaigns with rules, and the clone runs from its start date.
 * General campaigns stay out: a listing can be in one General campaign at a time, so the copy could not hold the listings of the original.
 * Sources, read on 2026-12-26: sell_marketing_v1_oas3.json (createCampaign, cloneCampaign, pauseCampaign, createAdGroup, updateAdGroup,
 * bulkCreateKeyword, bulkCreateNegativeKeyword, bulkCreateAdsByListingId) and developer.ebay.com/api-docs/sell/static/marketing/pl-campaign-flow-pla.html and pl-campaign-flow-pls.html.
 */
export function ebayCopies(client: Api, campaign: (accountId: string, id: string) => Promise<EbayCampaign>): (accountId: string) => CopyTarget {
  return accountId => {
    async function all<T extends { total?: number | null; next?: string | null }, R>(path: string, schema: z.ZodType<T>, items: (page: T) => R[], max: number, what: string, params: Record<string, string> = {}): Promise<R[]> {
      const found: R[] = [];
      while (true) {
        const page = await client.get('marketing', path, schema, { params: { ...params, limit: String(PAGE), offset: String(found.length) } }), next = items(page);
        found.push(...next);
        if (found.length > max) invalid(`This eBay campaign has more than ${max} ${what}. Copy it in eBay Seller Hub.`);
        if (page.next == null && !(page.total != null && found.length < page.total)) return found;
        if (!next.length) throw new AdportError('PROVIDER_ERROR', `eBay returned only some of the ${what} of this campaign.`);
      }
    }

    async function content(id: string, smart: boolean, dynamic: boolean) {
      const live = (status?: string | null) => status !== 'ARCHIVED', path = `ad_campaign/${id}`;
      const groups: Group[] = smart ? [] : (await all(`${path}/ad_group`, groupPage, page => page.adGroups ?? [], MAX_GROUPS, 'ad groups')).filter(row => live(row.adGroupStatus))
        .map(row => ({ id: row.adGroupId, name: row.name, defaultBid: money(row.defaultBid), paused: row.adGroupStatus === 'PAUSED' }));
      const known = new Set(groups.map(group => group.id));
      const keywords: Keyword[] = smart ? [] : (await all(`${path}/keyword`, keywordPage, page => page.keywords ?? [], MAX_ROWS, 'keywords')).filter(row => live(row.keywordStatus) && known.has(row.adGroupId))
        .map(row => ({ group: row.adGroupId, text: row.keywordText, match: row.matchType, ...(row.bid && !dynamic ? { bid: money(row.bid) } : {}), paused: row.keywordStatus === 'PAUSED' }));
      const negatives: Negative[] = smart ? [] : (await all('negative_keyword', negativePage, page => page.negativeKeywords ?? [], MAX_ROWS, 'negative keywords', { campaign_ids: id }))
        .filter(row => live(row.negativeKeywordStatus) && (!row.adGroupId || known.has(row.adGroupId)))
        .map(row => ({ ...(row.adGroupId ? { group: row.adGroupId } : {}), text: row.negativeKeywordText, match: row.negativeKeywordMatchType }));
      // eBay keeps one ad for each variation, but takes the listing as a whole.
      const listings = new Map<string, Listing>();
      let mixed = 0;
      for (const ad of await all(`${path}/ad`, adPageSchema, page => page.ads ?? [], MAX_ROWS, 'listings')) {
        if (!live(ad.adStatus) || (!smart && !known.has(ad.adGroupId ?? ''))) continue;
        if (!ad.listingId) throw new AdportError('PROVIDER_ERROR', `eBay did not name the listing of ad ${ad.adId}.`);
        const key = `${ad.adGroupId ?? ''}/${ad.listingId}`, paused = ad.adStatus === 'PAUSED', seen = listings.get(key);
        if (seen && seen.paused !== paused) { mixed++; seen.paused = true; }
        if (!seen) listings.set(key, { ...(smart ? {} : { group: ad.adGroupId! }), listing: ad.listingId, paused });
      }
      return { groups, keywords, negatives, listings: [...listings.values()], mixed };
    }

    /** Runs only on a campaign that eBay reports as paused. */
    async function fill(id: string, { groups, keywords, negatives, listings }: Awaited<ReturnType<typeof content>>) {
      const ids = new Map<string, string>(), missing: string[] = [], path = `ad_campaign/${id}`;
      const send = async <T>(target: string, items: T[], size: number, body: (item: T) => unknown, what: string, name: (item: T) => string): Promise<Array<string | undefined>> => {
        const keys: Array<string | undefined> = [];
        for (const batch of chunks(items, size)) {
          const { data: { responses } } = await client.post('marketing', target, rows, { requests: batch.map(body) });
          if (responses.length !== batch.length) throw new AdportError('PROVIDER_ERROR', `eBay confirmed only ${responses.length} of ${plural(batch.length, what)}.`);
          responses.forEach((row, index) => {
            const failed = (row.statusCode != null && (row.statusCode < 200 || row.statusCode > 299)) || row.errors?.length;
            if (failed) missing.push(`${what} ${name(batch[index]!)}: ${row.errors?.[0]?.longMessage || row.errors?.[0]?.message || `status ${row.statusCode}`}`);
            keys.push(failed ? undefined : row.keywordId ?? '');
          });
        }
        return keys;
      };
      for (const group of groups) {
        const { location } = await client.post('marketing', `${path}/ad_group`, z.unknown(), { name: group.name, defaultBid: group.defaultBid }), created = idFrom(location, 'ad_group');
        ids.set(group.id, created);
        if (group.paused) await client.put('marketing', `${path}/ad_group/${created}`, z.unknown(), { name: group.name, defaultBid: group.defaultBid, adGroupStatus: 'PAUSED' });
      }
      const newKeywords = await send(`${path}/bulk_create_keyword`, keywords, KEYWORDS_PER_CALL, row => ({ adGroupId: ids.get(row.group), keywordText: row.text, matchType: row.match, ...(row.bid ? { bid: row.bid } : {}) }), 'keyword', row => `"${row.text}"`);
      const off = keywords.flatMap((row, index) => row.paused && newKeywords[index] ? [{ id: newKeywords[index]!, text: row.text }] : []);
      await send(`${path}/bulk_update_keyword`, off, KEYWORDS_PER_CALL, row => ({ keywordId: row.id, keywordStatus: 'PAUSED' }), 'paused keyword', row => `"${row.text}"`);
      await send('bulk_create_negative_keyword', negatives, KEYWORDS_PER_CALL, row => ({ campaignId: id, ...(row.group ? { adGroupId: ids.get(row.group) } : {}), negativeKeywordText: row.text, negativeKeywordMatchType: row.match }), 'negative keyword', row => `"${row.text}"`);
      const target = (row: Listing) => ({ ...(row.group ? { adGroupId: ids.get(row.group) } : {}), listingId: row.listing });
      const added = await send(`${path}/bulk_create_ads_by_listing_id`, listings, LISTINGS_PER_CALL, target, 'listing', row => row.listing);
      await send(`${path}/bulk_update_ads_status_by_listing_id`, listings.filter((row, index) => row.paused && added[index] !== undefined), LISTINGS_PER_CALL, row => ({ ...target(row), adStatus: 'PAUSED' }), 'paused listing', row => row.listing);
      if (missing.length) throw new AdportError('PROVIDER_ERROR', `eBay refused ${plural(missing.length, 'part')}. ${missing.slice(0, 5).join('. ')}`);
    }

    async function pause(id: string) {
      for (let check = 0; check < MAX_CHECKS; check++) {
        const { campaignStatus: status } = await client.get('marketing', `ad_campaign/${id}`, campaignSchema);
        if (status === 'PAUSED') return;
        if (['ENDED', 'ENDING_SOON', 'SYSTEM_PAUSED', 'DELETED'].includes(status)) throw new AdportError('PROVIDER_ERROR', `eBay reports it as ${status}.`);
        if (status === 'RUNNING') try { await client.post('marketing', `ad_campaign/${id}/pause`, z.unknown()); continue; } catch (error) {
          if (!(error instanceof AdportError) || (error.details as { provider_code?: string } | undefined)?.provider_code !== SYNCING) throw error;
        }
        await client.wait(CHECK_EVERY_MS);
      }
      throw new AdportError('PROVIDER_ERROR', 'eBay did not start it in time, so it could not be paused.');
    }

    return {
      platform: 'eBay', labels: { campaign: 'campaign' },
      async read(_level, id): Promise<CopySource> {
        const row = await campaign(accountId, id), { fundingModel, biddingStrategy, bidPreferences } = row.fundingStrategy, name = row.campaignName ?? id;
        if (row.campaignStatus === 'DELETED') invalid('This eBay campaign is deleted.');
        if (fundingModel === 'COST_PER_SALE') invalid('General campaigns cannot be copied. On eBay a listing can be in only one General campaign at a time, so the copy would have no listings.');
        if (fundingModel !== 'COST_PER_CLICK') invalid(`Adport cannot copy eBay campaigns with the funding model ${fundingModel}.`);
        if (row.channels?.some(channel => channel !== 'ON_SITE')) invalid('Offsite campaigns cannot be copied. eBay picks their listings itself and cannot create them paused, so the copy would spend right away.');
        const daily = row.budget?.daily?.amount, smart = row.campaignTargetingType === 'SMART', cap = z.array(maxCpc).min(1).safeParse(bidPreferences);
        if (!daily) throw new AdportError('PROVIDER_ERROR', 'eBay did not return the daily budget of this campaign.');
        if (smart && !cap.success) throw new AdportError('PROVIDER_ERROR', 'eBay did not return the highest cost per click of this campaign.');
        return {
          id: row.campaignId, name, active: row.campaignStatus === 'RUNNING',
          budgets: [{ kind: 'daily', micros: micros(daily.value), currency: daily.currency }, ...(smart && cap.success ? [{ kind: 'bid' as const, micros: micros(cap.data[0]!.maxCpc.amount.value), currency: cap.data[0]!.maxCpc.amount.currency }] : [])],
          // Without a start: a copy that waits for its start date could not be paused.
          schedule: { end: row.endDate ?? null },
          notices: ['eBay cannot create a paused campaign. Adport creates the copy empty, pauses it and adds the listings only after that. This can take a few minutes. A later start_time is not possible.'],
          settings: {
            marketplaceId: row.marketplaceId, channels: ['ON_SITE'], campaignTargetingType: smart ? 'SMART' : 'MANUAL', budget: { daily: { amount: money(daily) } },
            fundingStrategy: { fundingModel, ...(smart && cap.success ? { bidPreferences: cap.data.map(entry => ({ maxCpc: { amount: money(entry.maxCpc.amount) } })) } : biddingStrategy ? { biddingStrategy } : {}) },
          },
        };
      },
      // eBay ads are listings and have no level of their own. They are read here because core asks for what is inside only when it is to be copied.
      async children(_level, source) {
        if (!source.active && ['ENDED', 'ENDING_SOON'].includes((await campaign(accountId, source.id)).campaignStatus)) invalid('eBay does not show the listings of an ended campaign. Pass include "nothing" to copy only its settings.');
        const { campaignTargetingType, fundingStrategy } = source.settings as { campaignTargetingType: string; fundingStrategy: { biddingStrategy?: string } };
        const inside = await content(source.id, campaignTargetingType === 'SMART', fundingStrategy.biddingStrategy === 'DYNAMIC'), { groups, keywords, negatives, listings, mixed } = inside;
        const bids = [...groups.map(group => group.defaultBid), ...keywords.flatMap(keyword => keyword.bid ?? [])].sort((a, b) => micros(b.value) - micros(a.value));
        source.settings.content = inside;
        if (bids[0]) source.budgets!.push({ kind: 'bid', micros: micros(bids[0].value), currency: bids[0].currency });
        source.notices!.push(`The copy gets ${plural(listings.length, 'listing')}${campaignTargetingType === 'SMART' ? '' : `, ${plural(groups.length, 'ad group')}, ${plural(keywords.length, 'keyword')} and ${plural(negatives.length, 'negative keyword')}`}.${bids.length > 1 ? ' The bid shown is the highest one.' : ''}`,
          ...(mixed ? [`${plural(mixed, 'listing')} with only some variations paused will be paused as a whole.`] : []));
        return [];
      },
      check(_level, _source, into) {
        if (!renameCampaignSchema.shape.name.safeParse(into.name).success) invalid('eBay takes campaign names of up to 80 characters without < and >. Pass another name for the copy.');
        if (into.start) invalid('eBay pauses only campaigns that have started. Leave out start_time.');
      },
      async create(_level, source, into: CopyInto) {
        const { content: inside, ...settings } = source.settings as Record<string, unknown> & { content?: Awaited<ReturnType<typeof content>> };
        const { location } = await client.post('marketing', 'ad_campaign', z.unknown(), { ...settings, campaignName: into.name, startDate: utc(Date.now() + START_IN_MS), ...(into.end ? { endDate: utc(into.end) } : {}) });
        const id = idFrom(location, 'ad_campaign'), why = (error: unknown) => error instanceof AdportError ? error.message : 'eBay did not answer.';
        try { await pause(id); } catch (error) {
          throw new AdportError('PROVIDER_ERROR', `The new eBay campaign ${id} exists but is not paused. It has no listings, so nothing runs. End it in eBay Seller Hub. ${why(error)}`, { resource_ids: [id] });
        }
        if (inside) try { await fill(id, inside); } catch (error) {
          throw new AdportError('PROVIDER_ERROR', `The new eBay campaign ${id} is paused but not complete. Compare its ad groups, keywords and listings with the original, or end it. ${why(error)}`, { resource_ids: [id] });
        }
        return id;
      },
    };
  };
}

function idFrom(location: string | undefined, resource: string): string {
  const id = location?.match(new RegExp(`/${resource}/([A-Za-z0-9_-]{1,64})/?$`))?.[1];
  if (!id) throw new AdportError('PROVIDER_ERROR', `eBay created the ${resource === 'ad_campaign' ? 'campaign, still empty,' : 'ad group'} but did not return its ID. Check eBay Seller Hub before you try again.`);
  return id;
}
