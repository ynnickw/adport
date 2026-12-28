import { AdportError, type CopySource, type CopyTarget } from '@adport/core';
import type { SpotifyAdsClient } from './client.js';
import { draftResponse } from './creative-schemas.js';
import type { SpotifyCreativeService } from './creatives.js';
import { adSchema, adSetSchema, campaignSchema, spotifyId } from './schemas.js';

type Row = Record<string, unknown>;
const GROUP = ['category', 'budget', 'bid_strategy', 'bid_micro_amount', 'targets', 'pacing', 'frequency_caps', 'asset_format', 'delivery_goal', 'promotion', 'mobile_app_id', 'dataset_id', 'video_delivery_formats', 'slot_positions'] as const;
const TARGETS = ['age_ranges', 'artist_ids', 'geo_targets', 'genders', 'genre_ids', 'interest_ids', 'platforms', 'podcast_episode_topic_ids', 'sensitive_topic_exclusions', 'language', 'playlist_ids', 'placements', 'audience_ids', 'audience_ids_exclusions', 'user_day_parts'] as const;
const GEO = ['country_code', 'country_codes', 'city_ids', 'postal_code_ids', 'region_ids'] as const;
const AD = ['advertiser_name', 'tagline', 'assets', 'call_to_action', 'third_party_tracking'] as const;
const ENTITY = { campaign: 'campaigns', ad_group: 'ad_sets', ad: 'ads' } as const;

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const isSet = (value: unknown) => value !== undefined && value !== null && value !== '' && value !== 'UNSET' && !(Array.isArray(value) && !value.length);
const pick = (value: unknown, keys: readonly string[]) => { const row = (value ?? {}) as Row; return Object.fromEntries(keys.filter(key => isSet(row[key])).map(key => [key, row[key]])); };
const unknown = (value: unknown, keys: readonly string[]) => Object.entries((value ?? {}) as Row).filter(([key, item]) => isSet(item) && !keys.includes(key)).map(([key]) => key);
/** Spotify takes UTC times in whole seconds. */
const time = (value: string | number) => new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * CreateCampaignRequest, AdSetCreateRequest and CreateAdRequest in Spotify's v3 OpenAPI file, read on 2026-12-26. Spotify has no copy call for published objects.
 * Ad sets and ads can be created with delivery OFF. A campaign takes no status when it is created, so it is created empty, which cannot run, and paused before anything goes in.
 * A draft is no way around this: publishing one always turns the campaign on.
 */
export function spotifyCopies(client: Pick<SpotifyAdsClient, 'mutate' | 'get'>, creatives: Pick<SpotifyCreativeService, 'get' | 'page'>): (accountId: string) => CopyTarget {
  return accountId => {
    let root: string | undefined;
    const base = `ad_accounts/${accountId}`;

    function campaignSource(value: Row): CopySource {
      const row = campaignSchema.parse(value) as Row & { id: string; name: string; status: string };
      return {
        id: row.id, name: row.name, active: ['ACTIVE', 'ACTIVE_RESTRICTED'].includes(row.status), settings: pick(row, ['purchase_order', 'objective', 'delivery_goal_group']),
        notices: [
          'Spotify creates campaigns switched on. Adport creates this one empty and pauses it before it adds anything.',
          ...(row.objective === 'UNSET' ? ['Spotify shows no objective for this campaign, as it does for reserved ones. The copy is a normal auction campaign.'] : []),
        ],
      };
    }

    function groupSource(value: Row, copied: boolean): CopySource {
      const row = adSetSchema.parse(value) as Row & ReturnType<typeof adSetSchema.parse>, { micro_amount, type } = row.budget, currency = (value.budget as Row).currency as string | undefined;
      if (copied) {
        if (row.bid_strategy === 'UNSET' || row.cost_model === 'FCPM') invalid(`Ad set "${row.name}" is reserved at a fixed price. Spotify needs a new price for that, so it cannot be copied.`);
        if (row.asset_format === 'MULTI') invalid(`Ad set "${row.name}" mixes ad formats. Spotify's API creates no such ad sets, so it cannot be copied.`);
      }
      const auto = row.bid_strategy === 'AUTOBID', bid = !auto && typeof row.bid_micro_amount === 'number' && row.bid_micro_amount > 0 ? row.bid_micro_amount : undefined, targets = (row.targets ?? {}) as Row;
      const { bid_micro_amount: _bid, ...picked } = pick(row, GROUP), geo = pick(targets.geo_targets, GEO), { geo_targets: _geo, ...others } = pick(targets, TARGETS);
      const left = [...unknown(targets, TARGETS), ...unknown(targets.geo_targets, GEO)];
      return {
        id: row.id, name: row.name, active: row.delivery === 'ON', parentId: row.campaign_id,
        settings: { ...picked, budget: { micro_amount, type }, ...(bid ? { bid_micro_amount: bid } : {}), targets: { ...others, ...(Object.keys(geo).length ? { geo_targets: geo } : {}) } },
        budgets: [{ kind: type === 'DAILY' ? 'daily' : 'total', micros: micro_amount, ...(currency ? { currency } : {}) }, ...(bid ? [{ kind: 'bid' as const, micros: bid, ...(currency ? { currency } : {}) }] : [])],
        schedule: { ...(row.start_time ? { start: row.start_time } : {}), end: row.end_time ?? null },
        notices: [
          ...(auto ? [`Spotify sets the bid of ad set "${row.name}" itself. The copy gets a new one.`] : []),
          ...(isSet(row.cost_modifiers) || Number(row.base_rate_micro_amount) > 0 ? [`The base rate and price adjustments of ad set "${row.name}" are not copied.`] : []),
          ...(row.skad_enabled === true ? [`SKAdNetwork tracking of ad set "${row.name}" is not copied. Spotify's API cannot turn it on.`] : []),
          ...(left.length ? [`Targeting of ad set "${row.name}" that is not copied: ${left.join(', ')}.`] : []),
        ],
      };
    }

    function adSource(value: Row): CopySource {
      const row = adSchema.parse(value) as Row & ReturnType<typeof adSchema.parse>, start = row.start_time as string | null | undefined, end = row.end_time as string | null | undefined;
      if (isSet(row.catalog)) invalid(`Ad "${row.name}" shows a catalog, which Adport cannot copy. Copy without the ads.`);
      const settings = pick(row, AD), action = pick(row.call_to_action, ['key', 'language', 'clickthrough_url']);
      return {
        id: row.id, name: row.name, active: row.delivery === 'ON', parentId: row.ad_set_id,
        settings: { ...settings, assets: pick(row.assets, ['asset_id', 'companion_asset_id', 'logo_asset_id', 'canvas_asset_id']), call_to_action: action },
        ...(start || end ? { schedule: { ...(start ? { start } : {}), end: end ?? null } } : {}),
        notices: [
          ...(row.status === 'REJECTED' ? [`Spotify rejected ad "${row.name}". It reviews the copy again.`] : []),
          ...(action.key || !isSet((row.call_to_action as Row | undefined)?.text) ? [] : [`Spotify does not say which button ad "${row.name}" uses. The copy gets "Learn more".`]),
          ...(isSet(row.weight) ? [`The weight of ad "${row.name}" is not copied.`] : []),
        ],
      };
    }

    async function inside(entity: 'ad_sets' | 'ads', filter: Row, parent: [string, string], limit: number): Promise<Row[]> {
      const rows: Row[] = [];
      for (let offset = 0; ;) {
        const page = await creatives.page({ account_id: accountId, limit: 50, offset }, entity, entity, filter), found = page[entity] as Row[];
        if (found.some(row => row[parent[0]] !== parent[1])) throw new AdportError('PROVIDER_ERROR', 'spotify: the list contains objects of another parent');
        rows.push(...found.filter(row => row.status !== 'ARCHIVED'));
        if (rows.length >= limit || !page.truncated) return rows.slice(0, limit);
        offset = page.next_offset!;
      }
    }

    return {
      platform: 'Spotify', labels: { campaign: 'campaign', ad_group: 'ad set', ad: 'ad' },
      async read(level, id) {
        if (!spotifyId.safeParse(id).success) invalid('This is not a Spotify ID.');
        // Core reads the object that is copied first, and its parent after that.
        root ??= level;
        const row = await creatives.get(accountId, ENTITY[level], id, false);
        if (row.status === 'ARCHIVED') invalid(`This Spotify ${this.labels[level]} is archived.`);
        return level === 'campaign' ? campaignSource(row) : level === 'ad_group' ? groupSource(row, root === 'ad_group') : adSource(row);
      },
      async children(level, source, limit) {
        return level === 'campaign'
          ? (await inside('ad_sets', { campaign_ids: [source.id] }, ['campaign_id', source.id], limit)).map(row => ({ level: 'ad_group' as const, source: groupSource(row, true) }))
          : (await inside('ads', { ad_set_ids: [source.id] }, ['ad_set_id', source.id], limit)).map(row => ({ level: 'ad' as const, source: adSource(row) }));
      },
      async fits(level, source, parent) {
        if (parent.id === source.parentId) return;
        const from = await client.get(`${base}/${level === 'ad' ? 'ad_sets' : 'campaigns'}/${source.parentId}`, draftResponse) as Row, to = parent.settings;
        if (level === 'ad' && to.asset_format !== from.asset_format) invalid(`This ad is made for ${String(from.asset_format)} ad sets, and "${parent.name}" takes ${String(to.asset_format)}.`);
        if (level === 'ad_group' && (['objective', 'delivery_goal_group'] as const).some(key => (isSet(from[key]) ? from[key] : undefined) !== to[key])) return [`Campaign "${parent.name}" has another goal than the campaign of this ad set. Spotify may refuse the copy.`];
      },
      check(level, source, into) {
        // What is inside keeps a name that the platform already accepted.
        if (into.name !== source.name && (into.name.length < 2 || into.name.length > 200 || into.name !== into.name.trim())) invalid(`Spotify takes ${this.labels[level]} names of 2 to 200 characters without spaces at the start or end. Pass another name for the copy.`);
        if (level === 'ad_group' && (source.settings.budget as Row).type === 'LIFETIME' && !into.end) invalid(`Ad set "${source.name}" has a total budget, so Spotify needs an end date. Pass end_time for the copy.`);
      },
      async create(level, source, into) {
        const label = this.labels[level]!;
        const post = async (body: Row) => client.mutate(`${base}/${ENTITY[level]}`, 'POST', { ...source.settings, ...body, name: into.name }, draftResponse) as Promise<Row & { id: string }>;
        if (level === 'campaign') {
          const row = await post({});
          try {
            const paused = row.status === 'PAUSED' ? row : await client.mutate(`${base}/campaigns/${row.id}`, 'PATCH', { status: 'PAUSED' }, draftResponse);
            if (paused.id === row.id && paused.status === 'PAUSED') return row.id;
          } catch { /* reported below */ }
          throw new AdportError('PROVIDER_ERROR', `Spotify created campaign ${row.id}, but did not confirm that it is paused. It is empty, so nothing runs. Nothing else was copied.`, { resource_ids: [row.id] });
        }
        const delivery = into.active ? 'ON' : 'OFF', end = into.end ? { end_time: time(into.end) } : {};
        const row = level === 'ad_group'
          ? await post({ campaign_id: into.parentId, delivery, start_time: time(into.start ?? Date.now() + 5 * 60_000), ...end })
          : await post({ ad_set_id: into.parentId, delivery, ...(into.start ? { start_time: time(into.start) } : {}), ...end });
        if (row[level === 'ad_group' ? 'campaign_id' : 'ad_set_id'] !== into.parentId || row.delivery !== delivery) throw new AdportError('PROVIDER_ERROR', `Spotify created ${label} ${row.id}, but not as asked. Check that it is ${into.active ? 'on' : 'off'}.`, { resource_ids: [row.id] });
        return row.id;
      },
    };
  };
}
