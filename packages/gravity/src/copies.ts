import { AdportError, invalid, type CopySource, type CopyTarget } from '@adport/core';
import { z } from 'zod';
import type { GravityClient } from './client.js';
import { AD_LIMITS, adGroupSchema, adSchema, campaignSchema, gravityId, type GravityAdGroup, type GravityCampaign } from './schemas.js';

type Row = Record<string, unknown>;
type Ad = z.infer<typeof adSchema>;
interface Access { account(accountId: string): Promise<unknown>; scope(scope: 'write' | 'spend'): void }

const CAMPAIGN = ['campaign_objective', 'conversion_type', 'billing_model', 'bid_strategy', 'click_goal', 'impression_goal', 'max_cpc', 'max_cpm', 'max_cpa', 'monthly_budget', 'demographics', 'utm_params',
  'allowed_countries', 'geo_targets', 'allowed_devices', 'english_only', 'include_audience_ids', 'exclude_audience_ids', 'ad_unit_ids', 'landing_page'] as const;
const GROUP = ['group_type', 'context', 'negative_context', 'landing_page', 'brand_name', 'image_url', 'max_cpc', 'allowed_countries', 'allowed_devices'] as const;
const AD = ['headline', 'copy', 'cta', 'description', 'landing_page', 'image_url'] as const;
/** The example answers in the docs leave these out, so a missing one does not mean that it is not set. */
const MAY_BE_HIDDEN: Record<string, string> = { geo_targets: 'regions', english_only: 'English only', include_audience_ids: 'included audiences', exclude_audience_ids: 'excluded audiences', demographics: 'demographics', conversion_type: 'conversion event', bid_strategy: 'bid strategy', max_cpa: 'highest cost per conversion' };
const NAME_LIMITS = { campaign: 255, ad_group: 500, ad: 500 } as const;

/** A campaign can carry several bids, and its copy takes all of them. */
const BIDS = { max_cpa: 'highest cost per conversion', max_cpm: 'highest cost per 1,000 impressions', max_cpc: 'highest cost per click' } as const;

const micros = (dollars: number) => Math.round(dollars * 1_000_000);
const isSet = (value: unknown) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length);
const pick = (row: Row, keys: readonly string[]) => Object.fromEntries(keys.filter(key => isSet(row[key]) && !(/^max_/.test(key) && row[key] === 0)).map(key => [key, row[key]]));
/** Gravity returns UTC times without an offset. */
const iso = (value: string) => new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value.replace(' ', 'T')}Z`).toISOString();

/**
 * Fields and limits from https://docs.trygravity.com/api-reference/advertiser/campaigns.md, read on 2026-12-26. Gravity has no copy call.
 * It refuses a campaign without an ad group, so the first ad group travels with the campaign and is not created a second time.
 */
export function gravityCopies(client: Pick<GravityClient, 'get' | 'post' | 'patch'>, access: Access): (accountId: string) => CopyTarget {
  return accountId => {
    let root: string | undefined;
    const groupsOf = new Map<string, GravityAdGroup[]>(), adsOf = new Map<string, GravityAdGroup>(), created = new Map<string, string>();
    const on = (row: { status: string }) => row.status === 'active';

    function campaignSource(row: GravityCampaign, groups: GravityAdGroup[] | undefined): CopySource {
      const type = row.budget_type ?? (typeof row.total_budget === 'number' && typeof row.daily_budget !== 'number' ? 'total' : 'daily'), amount = type === 'total' ? row.total_budget : row.daily_budget;
      const first = groups?.[0];
      const settings: Row = {
        ...pick(row, CAMPAIGN), budget_type: type, ...(typeof amount === 'number' ? { [`${type}_budget`]: amount } : {}),
        ...(first ? { ad_groups: [{ name: first.name, status: first.status, ...pick(first, GROUP) }] } : {}),
      };
      const hidden = Object.keys(MAY_BE_HIDDEN).filter(key => row[key] === undefined && !(key === 'conversion_type' && row.campaign_objective !== 'conversions') && !(key === 'max_cpa' && row.bid_strategy !== 'target_cpa')).map(key => MAY_BE_HIDDEN[key]!);
      return {
        id: row.campaign_id, name: row.name, active: on(row), settings: { ...settings, ...(isSet(row.custom_favicon_url) ? { custom_favicon_url: row.custom_favicon_url } : {}) },
        budgets: [
          ...(typeof amount === 'number' ? [{ kind: type as 'daily' | 'total', micros: micros(amount), currency: 'USD' }] : []),
          ...(Object.keys(BIDS) as Array<keyof typeof BIDS>).flatMap(key => typeof settings[key] === 'number' ? [{ kind: 'bid' as const, label: BIDS[key], micros: micros(settings[key]), currency: 'USD' }] : []),
        ],
        ...(first ? { included: [{ level: 'ad_group' as const, source: groupSource(first) }] } : {}),
        schedule: { ...(row.start_time ? { start: iso(row.start_time) } : {}), end: row.end_time ? iso(row.end_time) : null },
        notices: [
          ...(first ? [`Gravity creates no campaign without an ad group, so "${first.name}" is always copied.`] : []),
          ...(typeof amount === 'number' ? [] : ['This campaign has no daily or total budget, and neither has the copy.']),
          ...(typeof row.monthly_budget === 'number' ? [`The copy keeps the monthly limit of $${row.monthly_budget}.`] : []),
          ...(hidden.length ? [`Gravity did not say whether this campaign uses: ${hidden.join(', ')}. Check these on the copy before you turn it on.`] : []),
        ],
      };
    }

    function groupSource(row: GravityAdGroup): CopySource {
      adsOf.set(row.id, row);
      return {
        id: row.id, name: row.name, active: on(row), parentId: row.campaign_id, settings: { group_type: 'generative', ...pick(row, GROUP) },
        ...(typeof row.max_cpc === 'number' && row.max_cpc > 0 ? { budgets: [{ kind: 'bid' as const, micros: micros(row.max_cpc), currency: 'USD' }] } : {}),
        notices: [
          ...(row.group_type === 'manual' ? [] : ['Gravity writes the ads of generative ad groups itself. The copy gets new ones, not the existing ads.']),
          ...(isSet(row.daily_budget) ? [`Ad group "${row.name}" has an old daily budget that Gravity no longer uses. It is not copied.`] : []),
        ],
      };
    }

    function adSource(row: Ad): CopySource {
      const long = (Object.keys(AD_LIMITS) as Array<keyof typeof AD_LIMITS>).filter(key => (row[key]?.length ?? 0) > AD_LIMITS[key]), name = row.name || row.headline || row.id;
      return {
        id: row.id, name, active: on(row), ...(row.ad_group_id ? { parentId: row.ad_group_id } : {}), settings: pick(row, AD),
        notices: long.length ? [`Ad "${name}" is longer than Gravity allows for new ads (${long.map(key => `${key} up to ${AD_LIMITS[key]} characters`).join(', ')}), so Gravity may refuse the copy.`] : [],
      };
    }

    const need = (sources: Array<{ active: boolean }>) => { if (sources.some(source => source.active)) access.scope('spend'); };
    const live = (row: { status: string }, what: string) => { if (row.status === 'archived') invalid(`This Gravity ${what} is archived.`); };
    const wrong = (what: string): never => { throw new AdportError('PROVIDER_ERROR', `gravity: ${what} response does not match the request`); };

    return {
      platform: 'Gravity', labels: { campaign: 'campaign', ad_group: 'ad group', ad: 'ad' },
      async read(level, id) {
        access.scope('write');
        await access.account(accountId);
        if (!gravityId.safeParse(id).success) invalid('This is not a Gravity ID.');
        // Core reads the object that is copied first, and its parent after that.
        root ??= level;
        if (level === 'campaign') {
          const row = await client.get(`campaigns/${id}`, campaignSchema);
          if (row.campaign_id !== id) wrong('campaign');
          live(row, 'campaign');
          if (root !== 'campaign') return campaignSource(row, undefined);
          const groups = (await client.get('ad-groups', z.array(adGroupSchema), { campaign_id: id })).filter(group => group.status !== 'archived');
          if (groups.some(group => group.campaign_id !== id)) wrong('ad group');
          if (!row.campaign_objective || !row.landing_page) throw new AdportError('PROVIDER_ERROR', 'Gravity did not return the objective and landing page of this campaign.');
          if (!groups.length && !isSet(row.ad_unit_ids)) invalid('This campaign has no ad groups. Gravity creates no campaign without one, so it cannot be copied.');
          need(groups.slice(0, 1).map(group => ({ active: on(group) })));
          groupsOf.set(id, groups);
          return campaignSource(row, groups);
        }
        if (level === 'ad_group') {
          const row = await client.get(`ad-groups/${id}`, adGroupSchema);
          if (row.id !== id) wrong('ad group');
          live(row, 'ad group');
          return groupSource(row);
        }
        const row = await client.get(`ads/${id}`, adSchema);
        if (row.id !== id || !row.ad_group_id) wrong('ad');
        live(row, 'ad');
        if (row.source !== 'manual') invalid('Gravity wrote this ad itself, so it cannot be copied. Copy its ad group instead.');
        return adSource(row);
      },
      async children(level, source, limit) {
        if (level === 'campaign') {
          const inside = (groupsOf.get(source.id) ?? []).slice(0, limit).map(row => ({ level: 'ad_group' as const, source: groupSource(row) }));
          need(inside.map(child => child.source));
          return inside;
        }
        const group = adsOf.get(source.id);
        if (group?.group_type !== 'manual') return [];
        const ads = (group.ads ?? []).filter(ad => ad.status !== 'archived' && ad.source === 'manual');
        // Gravity shows at most 100 ads of an ad group.
        if (ads.length < limit && (group.ads_total ?? 0) > (group.ads?.length ?? 0)) invalid(`Gravity shows only ${group.ads?.length ?? 0} of the ${group.ads_total} ads in "${group.name}". Copy without the ads.`);
        const inside = ads.slice(0, limit).map(ad => ({ level: 'ad' as const, source: adSource(ad) }));
        need(inside.map(child => child.source));
        return inside;
      },
      fits(level, _source, parent) {
        if (level === 'ad' && parent.settings.group_type !== 'manual') invalid(`Gravity writes the ads in "${parent.name}" itself. Choose an ad group with your own ads.`);
      },
      check(level, source, into) {
        // What is inside keeps a name that the platform already accepted.
        if (into.name !== source.name && into.name.length > NAME_LIMITS[level]) invalid(`Gravity takes ${this.labels[level]} names of up to ${NAME_LIMITS[level]} characters. Pass a shorter name for the copy.`);
        if (level === 'campaign' && source.settings.budget_type === 'total' && !into.end) invalid('A Gravity campaign with a total budget needs an end date. Pass end_time for the copy.');
      },
      async create(level, source, into) {
        const body = { name: into.name, status: into.active ? 'active' : 'paused' };
        if (level === 'campaign') {
          const { custom_favicon_url: favicon, ...settings } = source.settings;
          const row = await client.post('campaigns', campaignSchema.extend({ ad_groups: z.array(adGroupSchema).nullish() }), { ...settings, ...body, ...(into.start ? { start_time: into.start } : {}), ...(into.end ? { end_time: into.end } : {}) });
          const first = groupsOf.get(source.id)?.[0], made = row.ad_groups?.[0];
          if (row.status !== 'paused') throw new AdportError('PROVIDER_ERROR', `The new Gravity campaign ${row.campaign_id} is ${row.status}, not paused. Pause it now.`, { resource_ids: [row.campaign_id] });
          if (first && !made) throw new AdportError('PROVIDER_ERROR', `The new Gravity campaign ${row.campaign_id} is paused, but Gravity did not confirm its ad group "${first.name}". Nothing else was copied.`, { resource_ids: [row.campaign_id] });
          if (first) created.set(`${row.campaign_id}/${first.id}`, made!.id);
          if (favicon) try { await client.patch(`campaigns/${row.campaign_id}`, campaignSchema, { custom_favicon_url: favicon }); } catch {
            throw new AdportError('PROVIDER_ERROR', `The new Gravity campaign ${row.campaign_id} is paused, but its own icon and all but its first ad group are missing.`, { resource_ids: [row.campaign_id] });
          }
          return row.campaign_id;
        }
        if (level === 'ad_group') {
          const already = created.get(`${into.parentId}/${source.id}`);
          if (already) return already;
          const row = await client.post('ad-groups', adGroupSchema, { ...source.settings, ...body, campaign_id: into.parentId });
          if (row.campaign_id !== into.parentId || row.status !== body.status) throw new AdportError('PROVIDER_ERROR', `Gravity created ad group ${row.id}, but not as asked. Check it.`, { resource_ids: [row.id] });
          return row.id;
        }
        const row = await client.post(`ad-groups/${into.parentId}/ads`, adSchema, { ...source.settings, ...body });
        if (row.ad_group_id !== into.parentId || row.status !== body.status) throw new AdportError('PROVIDER_ERROR', `Gravity created ad ${row.id}, but not as asked. Check it.`, { resource_ids: [row.id] });
        return row.id;
      },
    };
  };
}
