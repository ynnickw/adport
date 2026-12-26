import { randomUUID } from 'node:crypto';
import { AdportError, type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from '@adport/core';
import { z } from 'zod';
import type { OpenAIAdsClient } from './client.js';
import { adGroupSchema, adSchema, campaignSchema, openaiId, type OpenAIAccount } from './schemas.js';

type Row = Record<string, unknown>;
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const PATHS = { campaign: 'campaigns', ad_group: 'ad_groups', ad: 'ads' } as const, SCHEMAS = { campaign: campaignSchema, ad_group: adGroupSchema, ad: adSchema } as const;
const LABELS = { campaign: 'campaign', ad_group: 'ad group', ad: 'ad' } as const;
/** Finding the parent of an ad group or ad takes one request per possible parent. OpenAI allows 600 a minute. */
const PARENTS = 200, AT_ONCE = 10;
/** The limits of names and dates in the create requests. */
const nameSchema = z.string().min(3).max(1000).regex(/\S/), LATEST = 4_102_444_800;

const place = z.looseObject({ id: z.string(), type: z.string().nullish(), country_code: z.string().nullish() });
const places = z.looseObject({ countries: z.array(z.string()).nullish(), include: z.array(place).nullish() }), people = z.looseObject({ ids: z.array(z.string()).nullish() });
const tracking = z.looseObject({ query_string_template: z.string().nullish() }).nullish(), crop = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const campaignSettings = z.looseObject({
  mode: z.string().nullish(), product_feed_id: z.string().nullish(), description: z.string().nullish(), conversion_event_setting_ids: z.array(z.string()).nullish(), enable_dynamic_creative: z.boolean().nullish(), landing_page_configuration: tracking,
  targeting: z.looseObject({ locations: places.nullish(), excluded_locations: places.nullish(), custom_audiences: people.nullish(), excluded_custom_audiences: people.nullish(), platforms: z.looseObject({ included: z.array(z.string()).nullish() }).nullish() }).nullish(),
});
const groupSettings = z.looseObject({
  description: z.string().nullish(), context_hints: z.array(z.string()).nullish(), enable_dynamic_creative: z.boolean().nullish(), landing_page_configuration: tracking,
  product_set: z.looseObject({ product_feed_id: z.string(), filters: z.array(z.object({ field: z.string(), operator: z.string(), values: z.array(z.string()) })).nullish() }).nullish(),
  bidding_config: z.looseObject({
    billing_event_type: z.string(), strategy: z.string().nullish(), target_strategy: z.string().nullish(), max_bid_micros: z.number().nullish(), target_micros: z.number().nullish(),
    custom_audience_bid_multipliers: z.array(z.object({ custom_audience_id: z.string(), bid_multiplier_micros: z.number() })).nullish(),
  }),
});
const adSettings = z.looseObject({
  landing_page_configuration: tracking,
  creative: z.looseObject({
    type: z.string(), title: z.string(), body: z.string(), price: z.string().nullish(), target_url: z.string().nullish(), file_id: z.string().nullish(),
    images: z.array(z.looseObject({ file_id: z.string().nullish() })).nullish(), image_crop: crop.nullish(), image_crops: z.array(crop).nullish(),
  }),
});

/** Returned by OpenAI, but set by OpenAI. Anything else that is set and not copied is named in a notice. */
const DERIVED = ['id', 'object', 'name', 'status', 'created_at', 'updated_at', 'start_time', 'end_time', 'campaign_id', 'ad_group_id', 'ad_account_id', 'review_status', 'review', 'review_resume_confirmation', 'appeal', 'serving_issues', 'bid_too_low', 'geographic_targeting_blocked', 'budget_edit_token', 'user_external_id', 'advertiser_phone_verification_required'];
const filled = (value: unknown): boolean => value !== undefined && value !== null && value !== false && value !== '' && (typeof value !== 'object' || Object.values(value).some(filled));
const kept = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([, value]) => filled(value)));
const leftOut = (label: string, row: Row, known: readonly string[]) => Object.entries(row).filter(([key, value]) => filled(value) && !known.includes(key)).map(([key]) => `Not copied: ${key.replaceAll('_', ' ')} of ${label}.`);
const shaped = <T>(schema: z.ZodType<T>, row: Row): T => { const parsed = schema.safeParse(row); if (!parsed.success) throw new AdportError('PROVIDER_ERROR', `openai: OpenAI returned "${String(row.name)}" in a form that cannot be copied`); return parsed.data; };
const iso = (seconds: unknown) => typeof seconds === 'number' && seconds ? new Date(seconds * 1000).toISOString() : undefined;
const seconds = (time: string) => Math.floor(Date.parse(time) / 1000);

/** OpenAI answers a country code with the record of that country. */
function locations(value: z.infer<typeof places> | null | undefined): Row {
  const include = value?.include ?? [], whole = (item: z.infer<typeof place>) => item.type === 'country' && Boolean(item.country_code);
  return kept({ countries: [...new Set([...value?.countries ?? [], ...include.filter(whole).map(item => item.country_code!)])], include: include.filter(item => !whole(item)).map(({ id }) => ({ id })) });
}
const query = (value: z.infer<typeof tracking>) => kept({ query_string_template: value?.query_string_template });

function campaign(row: Row, currency: string): CopySource {
  const data = shaped(campaignSettings, row), base = campaignSchema.parse(row), label = `campaign "${base.name}"`, budget = base.budget;
  if (row.agent_destination_id || row.business_agent_id || data.mode && data.mode !== 'product_feed') invalid(`openai: ${label} promotes an agent or collects leads. OpenAI does not return everything such a campaign needs, so copy it in Ads Manager.`);
  if (filled(row.feed_selection)) invalid(`openai: ${label} advertises hotels, which Adport cannot copy. Copy it in Ads Manager.`);
  const daily = budget.daily_spend_limit_micros, total = budget.lifetime_spend_limit_micros;
  if (!daily && !total) invalid(`openai: ${label} has no budget, and OpenAI needs one for a new campaign.`);
  const targeting = data.targeting, where = locations(targeting?.locations);
  return {
    id: base.id, name: base.name, active: base.status === 'active',
    budgets: [...(daily ? [{ kind: 'daily' as const, micros: daily, currency }] : []), ...(total ? [{ kind: 'total' as const, micros: total, currency }] : [])],
    schedule: { ...(base.start_time ? { start: iso(base.start_time)! } : {}), end: iso(base.end_time) ?? null },
    notices: [
      ...(filled(where) ? [] : [`No places are set on ${label}. OpenAI then uses the default places of the account.`]),
      ...leftOut(label, row, [...DERIVED, 'budget', 'bidding_type', 'objective', 'billing_event_type', 'mode', 'product_feed_id', 'description', 'conversion_event_setting_ids', 'enable_dynamic_creative', 'landing_page_configuration', 'targeting']),
      ...leftOut(`the targeting of ${label}`, targeting ?? {}, ['locations', 'excluded_locations', 'custom_audiences', 'excluded_custom_audiences', 'platforms']),
    ],
    settings: kept({
      description: data.description, budget: daily ? { daily_spend_limit_micros: daily } : { lifetime_spend_limit_micros: total },
      bidding_type: base.bidding_type, objective: base.objective, billing_event_type: base.billing_event_type, mode: data.mode, product_feed_id: data.product_feed_id,
      conversion_event_setting_ids: data.conversion_event_setting_ids, enable_dynamic_creative: data.enable_dynamic_creative, landing_page_configuration: query(data.landing_page_configuration),
      targeting: kept({
        locations: where, excluded_locations: locations(targeting?.excluded_locations), custom_audiences: kept({ ids: targeting?.custom_audiences?.ids }),
        excluded_custom_audiences: kept({ ids: targeting?.excluded_custom_audiences?.ids }), platforms: kept({ included: targeting?.platforms?.included }),
      }),
    }),
  };
}

function adGroup(row: Row, parentId: string, currency: string): CopySource {
  const data = shaped(groupSettings, row), base = adGroupSchema.parse(row), label = `ad group "${base.name}"`, bidding = data.bidding_config;
  if (filled(row.feed_set)) invalid(`openai: ${label} advertises hotels, which Adport cannot copy. Copy it in Ads Manager.`);
  // A target is returned as target_strategy and requested as strategy. automated_bid is only returned: leaving out the strategy asks for it.
  const strategy = bidding.target_strategy ?? (bidding.strategy === 'automated_bid' ? undefined : bidding.strategy), bid = bidding.target_micros ?? bidding.max_bid_micros ?? undefined;
  return {
    id: base.id, name: base.name, parentId, active: base.status === 'active', ...(bid ? { budgets: [{ kind: 'bid', micros: bid, currency }] } : {}),
    notices: [
      ...(bid && bidding.billing_event_type === 'impression' ? [`The bid of ${label} is for one impression. Per 1,000 impressions it is ${Number((bid / 1000).toFixed(4))} ${currency}.`] : []),
      ...(strategy === 'fixed_bid' && bidding.billing_event_type === 'click' ? [`OpenAI may save the maximum bid of ${label} as a target cost.`] : []),
      ...leftOut(label, row, [...DERIVED, 'description', 'context_hints', 'product_set', 'bidding_config', 'enable_dynamic_creative', 'landing_page_configuration']),
      ...leftOut(`the bidding of ${label}`, bidding, ['billing_event_type', 'strategy', 'target_strategy', 'max_bid_micros', 'target_micros', 'custom_audience_bid_multipliers']),
    ],
    settings: kept({
      description: data.description, context_hints: data.context_hints, enable_dynamic_creative: data.enable_dynamic_creative, landing_page_configuration: query(data.landing_page_configuration),
      product_set: data.product_set ? { product_feed_id: data.product_set.product_feed_id, filters: data.product_set.filters ?? [] } : undefined,
      bidding_config: kept({
        billing_event_type: bidding.billing_event_type, strategy, ...(bidding.target_micros ? { target_micros: bidding.target_micros } : { max_bid_micros: bidding.max_bid_micros }),
        custom_audience_bid_multipliers: bidding.custom_audience_bid_multipliers,
      }),
    }),
  };
}

function ad(row: Row, parentId: string): CopySource {
  const data = shaped(adSettings, row), base = adSchema.parse(row), label = `ad "${base.name}"`, { creative } = data, template = creative.type === 'product_ad_template', images = creative.images ?? [];
  const reason = !template && creative.type !== 'chat_card' ? `has the type ${creative.type}` : template ? undefined : !creative.target_url ? 'has no landing page' : images.some(image => !image.file_id) || !images.length && !creative.file_id ? 'has an image that OpenAI does not name' : undefined;
  if (reason) invalid(`openai: ${label} ${reason}, so Adport cannot copy it. Copy it in Ads Manager, or leave out the ads.`);
  const several = images.length > 1, [first, second] = creative.image_crops ?? [];
  // image_crops holds the square crop first and the 16:9 crop second. image_crop repeats the square one when there is one.
  const wide = second ?? (creative.image_crop ? undefined : first), square = creative.image_crop ?? (second ? first : undefined), fixed = (area: z.infer<typeof crop>) => ({ strategy: 'fixed', crop: area });
  return {
    id: base.id, name: base.name, parentId, active: base.status === 'active',
    notices: [
      'OpenAI reviews every new ad as soon as it is created, even when it is paused.',
      ...leftOut(label, row, [...DERIVED, 'creative', 'landing_page_configuration']),
      ...leftOut(`the creative of ${label}`, creative, ['type', 'title', 'body', 'price', 'target_url', 'file_id', 'images', 'image_url', 'image_crop', 'image_crops', ...(template ? ['item_id'] : [])]),
    ],
    settings: kept({
      landing_page_configuration: query(data.landing_page_configuration),
      creative: kept({
        type: creative.type, title: creative.title, body: creative.body,
        ...(template ? { price: creative.price } : several ? { target_url: creative.target_url, file_ids: images.map(image => image.file_id) } : {
          price: creative.price, target_url: creative.target_url, file_id: creative.file_id ?? images[0]?.file_id,
          ...(wide ? { image_layouts: { ...(square ? { '1:1': fixed(square) } : {}), '16:9': fixed(wide) } } : { image_crop: square }),
        }),
      }),
    }),
  };
}

/**
 * OpenAI has no copy request, so a copy is created from what it returns. Campaigns, ad groups and ads follow
 * https://developers.openai.com/ads/openapi.json, read on 2026-12-26. An ad group does not name its campaign and an ad does not name its ad group.
 */
export function openaiCopies(client: OpenAIAdsClient, account: (accountId: string) => Promise<OpenAIAccount>): (accountId: string) => CopyTarget {
  return accountId => {
    const crops = (level: CopyLevel): Record<string, string[]> => level === 'ad' ? { include: ['image_crops'] } : {};
    const get = async (level: CopyLevel, id: string): Promise<Row & { id: string }> => {
      if (!openaiId.safeParse(id).success) invalid(`openai: "${id}" is not an OpenAI Ads ID`);
      const row = await client.get<Row & { id: string; status: string }>(`${PATHS[level]}/${id}`, SCHEMAS[level], crops(level));
      if (row.id !== id) throw new AdportError('PROVIDER_ERROR', `openai: ${LABELS[level]} response does not match the requested ${LABELS[level]}`);
      if (row.status === 'archived') invalid(`openai: ${LABELS[level]} ${id} is archived and can no longer be used`);
      return row;
    };
    const inside = async (level: 'ad_group' | 'ad', parentId: string) => (await client.list(PATHS[level], SCHEMAS[level] as typeof adGroupSchema, { limit: '500', order: 'asc', ...(level === 'ad_group' ? { campaign_id: parentId } : { ad_group_id: parentId }), ...crops(level) })).items;
    const parentOf = async (level: 'ad_group' | 'ad', id: string, given?: string): Promise<string> => {
      const above = level === 'ad' ? 'ad_group' as const : 'campaign' as const, label = LABELS[above];
      const holds = async (parentId: string) => (await inside(level, parentId)).some(item => item.id === id);
      if (given) return await holds((await get(above, given)).id) ? given : invalid(`openai: ${LABELS[level]} ${id} is not in ${label} ${given}`);
      const all = (await client.list(PATHS[above], SCHEMAS[above] as typeof adGroupSchema, { limit: '500', order: 'desc' }, PARENTS)).items.filter(item => item.status !== 'archived');
      for (let start = 0; start < all.length; start += AT_ONCE) {
        const part = all.slice(start, start + AT_ONCE), found = (await Promise.all(part.map(item => holds(item.id)))).indexOf(true);
        if (found >= 0) return part[found]!.id;
      }
      return invalid(`openai: OpenAI does not say which ${label} ${LABELS[level]} ${id} belongs to. Pass ${above}_id.`);
    };
    const parse = (level: CopyLevel, row: Row, parentId: string, currency: string) => level === 'campaign' ? campaign(row, currency) : level === 'ad_group' ? adGroup(row, parentId, currency) : ad(row, parentId);
    return {
      platform: 'OpenAI Ads', labels: LABELS,
      async read(level, id, parents) {
        const { currency_code: currency } = await account(accountId), row = await get(level, id);
        return parse(level, row, level === 'campaign' ? '' : await parentOf(level, id, level === 'ad' ? parents.adGroupId : parents.campaignId), currency);
      },
      async children(level, source, limit) {
        const { currency_code: currency } = await account(accountId), below = level === 'campaign' ? 'ad_group' as const : 'ad' as const;
        return (await inside(below, source.id)).filter(item => item.status !== 'archived').slice(0, limit).map(item => ({ level: below, source: parse(below, item, source.id, currency) }));
      },
      async fits(level, source, parent) {
        if (level === 'ad') {
          if ((source.settings.creative as Row).type !== 'product_ad_template') return;
          if ((await inside('ad', parent.id)).some(item => item.status !== 'archived' && (item.creative as Row | undefined)?.type === 'product_ad_template')) invalid(`openai: ad group "${parent.name}" already has a product ad, and OpenAI allows one per ad group. Choose another ad group with to_ad_group_id.`);
          if (campaign(await get('campaign', parent.parentId!), '').settings.mode !== 'product_feed') invalid('openai: a product ad fits only into a campaign with a product feed.');
          return;
        }
        const from = source.settings.bidding_config as { billing_event_type: string; strategy?: string }, to = parent.settings as { bidding_type?: string; billing_event_type?: string; product_feed_id?: string; budget: Row };
        const { strategy } = from, set = source.settings.product_set as { product_feed_id: string } | undefined, billing = to.billing_event_type ?? (to.bidding_type === 'impressions' ? 'impression' : 'click');
        const goal = strategy === 'target_cpc' || strategy === 'maximize_clicks' ? 'clicks' : strategy === 'target_cpa' || strategy === 'maximize_conversions' ? 'conversions' : undefined;
        if (goal && to.bidding_type && to.bidding_type !== goal || billing !== from.billing_event_type) invalid(`openai: the bidding of ad group "${source.name}" does not fit campaign "${parent.name}", which optimizes for ${to.bidding_type ?? 'something else'}. Choose a campaign with the same goal.`);
        if (strategy?.startsWith('maximize_') && !to.budget.daily_spend_limit_micros) invalid(`openai: ad group "${source.name}" needs a campaign with a daily budget.`);
        if (set && set.product_feed_id !== to.product_feed_id) invalid(`openai: ad group "${source.name}" shows products of another feed than campaign "${parent.name}".`);
      },
      check(level, source, into) {
        const label = `${LABELS[level]} "${source.name}"`;
        if (!nameSchema.safeParse(into.name).success) invalid(`openai: the copy of ${label} needs a name of 3 to 1000 characters.`);
        if ([into.start, into.end].some(time => time && seconds(time) > LATEST)) invalid(`openai: OpenAI takes no dates after January 1, 2100. Change the dates of ${label}.`);
        if (into.start && into.end && seconds(into.end) <= seconds(into.start)) invalid(`openai: ${label} has to end after it starts.`);
      },
      async create(level, source, into: CopyInto) {
        await account(accountId);
        const status = into.active ? 'active' : 'paused', body = {
          ...(level === 'ad_group' ? { campaign_id: into.parentId } : level === 'ad' ? { ad_group_id: into.parentId } : {}), name: into.name, status, ...source.settings,
          ...(into.start ? { start_time: seconds(into.start) } : {}), ...(into.end ? { end_time: seconds(into.end) } : {}),
        };
        const created = await client.post<{ id: string; name: string; status: string }>(PATHS[level], SCHEMAS[level], body, randomUUID());
        if (created.name !== into.name || created.status !== status) throw new AdportError('PROVIDER_ERROR', `openai: the new ${LABELS[level]} ${created.id} was not saved as requested. Check it before you retry.`, { resource_ids: [created.id] });
        return created.id;
      },
    };
  };
}
