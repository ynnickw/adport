import { AdportError, type CopySource, type CopyTarget } from '@adport/core';
import { z } from 'zod';
import type { LinkedInAdsClient } from './client.js';
import { creativeUrn } from './creative-tools.js';
import { decimalToMicros, type LinkedInAdsProvider } from './provider.js';
import { groupSchema, linkedinId, moneySchema, NON_DISCRIMINATION_NOTICE, NON_POLITICAL_CONSENT } from './schemas.js';

type Row = Record<string, unknown>;
type Campaign = Awaited<ReturnType<LinkedInAdsProvider['getCampaign']>>;
type Ad = Awaited<ReturnType<LinkedInAdsProvider['creatives']['owned']>>;

const CAMPAIGN = ['campaignGroup', 'type', 'objectiveType', 'format', 'costType', 'unitCost', 'optimizationTargetType', 'optimizationPreference', 'dailyBudget', 'totalBudget', 'pacingStrategy', 'locale', 'targetingCriteria', 'associatedEntity',
  'audienceExpansionEnabled', 'offsiteDeliveryEnabled', 'offsitePreferences', 'connectedTelevisionOnly', 'creativeSelection', 'politicalIntent'] as const;
/** Read-only fields, and those that the copy gets another way. */
const CAMPAIGN_KNOWN = [...CAMPAIGN, 'id', 'name', 'account', 'status', 'runSchedule', 'test', 'servingStatuses', 'version', 'versionTag', 'changeAuditStamps', 'targeting', 'accountInfo', 'associatedEntityInfo', 'campaignGroupInfo'];
const CONTENT: Record<string, readonly string[]> = {
  textAd: ['headline', 'description', 'landingPage', 'image'], documentAd: ['reference', 'gatedLeadgenPreviewPageCount'], eventAd: ['post', 'event', 'hidePreviewVideo'], thirdPartyVastTagVideoAd: ['vastTagUrl'],
  spotlight: ['headline', 'description', 'callToAction', 'landingPage', 'logo', 'backgroundImage', 'organizationName', 'showMemberProfilePhoto'],
  follow: ['headline', 'description', 'callToAction', 'logo', 'organizationName', 'showMemberProfilePhoto'], jobs: ['headline', 'buttonLabel', 'logo', 'organizationName', 'showMemberProfilePhoto'],
};
const DERIVED = ['contentAuthor', 'directSponsoredContent', 'preEventRegistrationImage'];
const GONE = ['ARCHIVED', 'CANCELED', 'CANCELLED', 'PENDING_DELETION', 'REMOVED'];
const STATEMENT = `The copy repeats this statement to LinkedIn: ${NON_POLITICAL_CONSENT}`;

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const isSet = (value: unknown) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length);
const pick = (value: unknown, keys: readonly string[]) => { const row = value as Row; return Object.fromEntries(keys.filter(key => isSet(row[key])).map(key => [key, row[key]])); };
const last = (urn: string) => urn.split(':').at(-1)!;
const runSchedule = z.object({ start: z.number(), end: z.number().nullish() });
const sharedGroup = groupSchema.extend({ buyingType: z.string().nullish(), totalBudget: z.unknown().optional(), runSchedule: runSchedule.partial().nullish() });

/**
 * Campaigns, creatives and campaign groups in LinkedIn's Marketing API docs (create-and-manage-campaigns, -creatives and -campaign-groups), read on 2026-12-26. LinkedIn has no copy call.
 * The new campaign stays in its campaign group, and new ads show the same post, form or text.
 */
export function linkedinCopies(client: Pick<LinkedInAdsClient, 'get' | 'create' | 'createCreative' | 'setCampaignConversion'>, provider: LinkedInAdsProvider): (accountId: string) => CopyTarget {
  return accountId => {
    let root: string | undefined, draftAccount = false;
    const drafts = new Set<string>(), unnamed = new Set<string>(), account = `urn:li:sponsoredAccount:${accountId}`;
    // Core reads everything again when the copy is approved.
    const mark = (set: Set<string>, id: string, on: boolean) => { if (on) set.add(id); else set.delete(id); };

    async function campaignSource(row: Campaign): Promise<CopySource> {
      const id = String(row.id);
      if (row.politicalIntent === 'POLITICAL') invalid('This is a political campaign. Adport does not create those.');
      if (row.politicalIntent !== 'NOT_POLITICAL') invalid('LinkedIn needs to know whether a new campaign is political, and this campaign does not say. Answer that in Campaign Manager first.');
      if (!row.targetingCriteria) invalid('This campaign uses an old kind of targeting that LinkedIn no longer accepts. Set its audience again first.');
      if (!row.campaignGroup) invalid('This campaign has no campaign group, which LinkedIn needs for a new one.');
      const group = await client.get(`adAccounts/${accountId}/adCampaignGroups/${last(row.campaignGroup)}`, sharedGroup);
      if (group.account !== account || String(group.id) !== last(row.campaignGroup)) throw new AdportError('PROVIDER_ERROR', 'linkedin: campaign group account/ID mismatch');
      if (GONE.includes(group.status)) invalid(`The campaign group "${group.name}" is archived or deleted, so it takes no new campaign.`);
      if (group.buyingType === 'RESERVATION') invalid('This campaign has reserved ad space, which cannot be copied.');
      const shared = group.budgetOptimization?.budgetOptimizationStrategy === 'DYNAMIC', settings = { offsiteDeliveryEnabled: false, ...pick(row, CAMPAIGN) } as Row;
      if (shared) for (const key of ['dailyBudget', 'totalBudget', 'pacingStrategy']) delete settings[key];
      else if (!row.dailyBudget && !row.totalBudget && row.status !== 'DRAFT') invalid('LinkedIn did not return a budget for this campaign, so it cannot be copied.');
      const dates = runSchedule.safeParse(row.runSchedule).data, bid = moneySchema.safeParse(row.unitCost).data, notices: string[] = [];
      let conversions: string[] | undefined;
      try { conversions = (await provider.measurement.campaignConversions({ account_id: accountId, campaign_id: id, complete_snapshot: true })).elements.map(item => last(item.conversion)); }
      catch (error) { if (!(error instanceof AdportError)) throw error; }
      const draft = draftAccount || row.status === 'DRAFT';
      mark(drafts, id, draft);
      const others = Object.keys(row).filter(key => !CAMPAIGN_KNOWN.includes(key) && isSet(row[key]) && row[key] !== false), files = (row.offsitePreferences as { publisherRestrictionFiles?: Row } | undefined)?.publisherRestrictionFiles;
      if (draft) notices.push(draftAccount ? 'This ad account is still a draft in LinkedIn, so the copy is a draft too.' : 'The original is a draft, so the copy is a draft too.');
      if (shared) notices.push(`The copy has no budget of its own. It shares the budget of campaign group "${group.name}".`);
      else if (isSet(group.totalBudget)) notices.push(`The copy also counts towards the total budget of campaign group "${group.name}".`);
      if (group.runSchedule?.end && group.runSchedule.end <= Date.now()) notices.push(`Campaign group "${group.name}" has ended. The copy cannot run before you change that.`);
      if (!conversions) notices.push('LinkedIn did not show which conversions this campaign uses. Link them to the copy yourself.');
      if (Object.values(files ?? {}).some(isSet)) notices.push('This campaign uses lists of websites and apps. LinkedIn refuses the copy if one of them is an old list for all placements.');
      if (others.length) notices.push(`Not copied: ${others.join(', ')}.`);
      return {
        id, name: row.name, active: row.status === 'ACTIVE', settings: { ...settings, ...(conversions?.length ? { conversions } : {}) },
        budgets: shared ? [] : [
          ...([['daily', row.dailyBudget], ['total', row.totalBudget]] as const).flatMap(([kind, money]) => money ? [{ kind, micros: decimalToMicros(money.amount), currency: money.currencyCode }] : []),
          // LinkedIn ignores the amount when it bids by itself.
          ...(bid && Number(bid.amount) > 0 && !String(row.optimizationTargetType).startsWith('MAX_') ? [{ kind: 'bid' as const, micros: decimalToMicros(bid.amount), currency: bid.currencyCode }] : []),
        ],
        schedule: { ...(dates ? { start: new Date(dates.start).toISOString() } : {}), end: dates?.end ? new Date(dates.end).toISOString() : null },
        notices: [...notices, STATEMENT, NON_DISCRIMINATION_NOTICE],
      };
    }

    function adSource(row: Ad, objective: unknown): CopySource {
      const content = row.content ?? {}, copy = (content.textAd ?? {}) as Row, named = typeof row.name === 'string' && row.name.trim() !== '', name = named ? String(row.name) : typeof copy.headline === 'string' ? copy.headline : `Ad ${last(row.id)}`;
      const kinds = Object.keys(content).filter(key => isSet(content[key])), kind = kinds[0];
      if (kinds.length !== 1 || !kind || kind !== 'reference' && !CONTENT[kind]) invalid(`LinkedIn's API cannot create this kind of ad${kind ? ` (${kinds.join(', ')})` : ''}.`);
      if (kind === 'documentAd' && objective === 'LEAD_GENERATION') invalid('LinkedIn does not allow the same document in two lead ads. Upload it again for a new ad.');
      mark(unnamed, row.id, !named);
      mark(drafts, row.id, row.intendedStatus === 'DRAFT');
      const lost = kind === 'reference' ? [] : Object.keys(content[kind] as Row).filter(key => !CONTENT[kind]!.includes(key) && !DERIVED.includes(key) && isSet((content[kind] as Row)[key]) && (content[kind] as Row)[key] !== false);
      return {
        id: row.id, name, active: row.intendedStatus === 'ACTIVE', parentId: last(row.campaign),
        settings: { content: { [kind]: kind === 'reference' ? content.reference : pick(content[kind], CONTENT[kind]!) }, ...(row.leadgenCallToAction ? { leadgenCallToAction: pick(row.leadgenCallToAction, ['destination', 'label']) } : {}) },
        notices: [
          ...(!['reference', 'documentAd', 'eventAd'].includes(kind) ? [] : ['New ads show the same post or message as the originals. If you change it, both change.']),
          ...((row.review as Row | undefined)?.status === 'REJECTED' ? [`LinkedIn rejected ad "${name}". It reviews the copy again.`] : []),
          ...(lost.length ? [`Not copied from ad "${name}": ${lost.join(', ')}.`] : []), STATEMENT, NON_DISCRIMINATION_NOTICE,
        ],
      };
    }

    return {
      platform: 'LinkedIn', labels: { campaign: 'campaign', ad: 'ad' },
      async read(level, id) {
        // Core reads the object that is copied first, and its parent after that.
        root ??= level;
        if (level === 'ad') {
          const urn = linkedinId.safeParse(id).success ? `urn:li:sponsoredCreative:${id}` : id;
          if (!creativeUrn.safeParse(urn).success) invalid('This is not a LinkedIn ad ID.');
          const row = await provider.creatives.owned(accountId, urn);
          if (GONE.includes(row.intendedStatus)) invalid('This LinkedIn ad is archived or deleted.');
          return adSource(row, (await provider.getCampaign(accountId, last(row.campaign))).objectiveType);
        }
        if (!linkedinId.safeParse(id).success) invalid('This is not a LinkedIn campaign ID.');
        draftAccount = (await provider.getAccount(accountId)).status === 'DRAFT';
        const row = await provider.getCampaign(accountId, id);
        if (GONE.includes(row.status)) invalid('This LinkedIn campaign is archived or deleted.');
        return root === 'campaign' ? campaignSource(row) : { id, name: row.name, active: row.status === 'ACTIVE', settings: pick(row, CAMPAIGN) };
      },
      async children(_level, source, limit) {
        const ads: Array<{ level: 'ad'; source: CopySource }> = [];
        for (let token: string | undefined; ;) {
          const page = await provider.creatives.list({ account_id: accountId, campaign_ids: [source.id], statuses: ['ACTIVE', 'PAUSED', 'DRAFT'], page_size: 100, include_media: false, ...(token ? { page_token: token } : {}) });
          for (const row of page.items) {
            if (ads.length >= limit) return ads;
            try { ads.push({ level: 'ad', source: adSource(row, source.settings.objectiveType) }); }
            catch (error) {
              if (!(error instanceof AdportError)) throw error;
              source.notices!.push(`Ad "${String(row.name ?? last(row.id))}" is not copied. ${error.message}`);
            }
          }
          token = page.next_page_token;
          if (!token) return ads;
        }
      },
      async fits(_level, source, parent) {
        if (parent.id === source.parentId) return;
        const from = await provider.getCampaign(accountId, source.parentId!) as Row, to = parent.settings;
        if (from.type !== to.type || isSet(to.format) && from.format !== to.format) invalid(`"${parent.name}" takes another ad format than this ad has.`);
        if ((from.objectiveType === 'LEAD_GENERATION') !== (to.objectiveType === 'LEAD_GENERATION')) invalid('Ads with a lead form only fit into campaigns that collect leads, and other ads do not.');
        if (from.associatedEntity !== to.associatedEntity) invalid(`"${parent.name}" advertises for another company page.`);
      },
      check(level, source, into) {
        // What is inside keeps a name that the platform already accepted.
        if (into.name !== source.name && into.name.length > 200) invalid(`LinkedIn takes ${this.labels[level]} names of up to 200 characters. Pass a shorter name for the copy.`);
        if (source.settings.totalBudget && !source.settings.dailyBudget && !into.end) invalid('This campaign has only a total budget, so LinkedIn needs an end date. Pass end_time for the copy.');
      },
      async create(level, source, into) {
        const draft = drafts.has(source.id) && !into.active;
        if (level === 'ad') return client.createCreative(`adAccounts/${accountId}/creatives`, {
          campaign: `urn:li:sponsoredCampaign:${into.parentId}`, intendedStatus: into.active ? 'ACTIVE' : draft ? 'DRAFT' : 'PAUSED', ...(unnamed.has(source.id) && into.name === source.name ? {} : { name: into.name }), ...source.settings,
        });
        const { conversions = [], ...settings } = source.settings as Row & { conversions?: string[] };
        const id = await client.create(`adAccounts/${accountId}/adCampaigns`, {
          account, ...settings, name: into.name, status: draft ? 'DRAFT' : 'PAUSED',
          runSchedule: { start: into.start ? Date.parse(into.start) : Date.now() + 5 * 60_000, ...(into.end ? { end: Date.parse(into.end) } : {}) },
        });
        for (const conversion of conversions) try { await client.setCampaignConversion(id, conversion, true); } catch {
          throw new AdportError('PROVIDER_ERROR', `The new LinkedIn campaign ${id} is ${draft ? 'a draft' : 'paused'}, but conversion ${conversion} could not be linked to it. Its ads are not copied.`, { resource_ids: [id] });
        }
        return id;
      },
    };
  };
}
