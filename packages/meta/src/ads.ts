import { AdportError, creativesOutput, defineTool, guardedWriteTool, type AnyToolDefinition, type Creative, type ReviewField, type WriteGuard, type WriteOperation } from '@adport/core';
import { z } from 'zod';
import { readable } from './audience-review.js';
import { MetaGraphClient, normalizeAccountId } from './client.js';
import type { MetaAdsProvider } from './provider.js';
import { inParallel, PAUSED_BY_POLICY, type WritePlan } from './plan.js';

type Row = Record<string, unknown>;
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const object = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const count = (value: number, one: string) => `${value} ${one}${value === 1 ? '' : 's'}`;
const unique = (values: Array<string | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value)))];
/** Meta calls uploads without a file name "untitled" or "bytes". */
const named = (value: unknown, fallback: string) => /^(untitled|bytes)?$/i.test(text(value)) ? fallback : text(value);
const several = (values: string[]) => values.length > 1 ? values.map((value, index) => `${index + 1}. ${value}`).join('\n') : values[0] ?? '';

/** Meta's limit per ad set, and what stays reviewable in one approval. */
const MAX_ADS = 50;
/** Meta's limit for alternative texts of one kind in one ad. */
const MAX_OPTIONS = 5;
/** Hosted requests end after five minutes. */
const FINISH_WITHIN_MS = 180_000;

const id = z.string().regex(/^\d+$/), account = z.string().regex(/^(act_)?\d+$/);
const webUrl = z.string().url().refine(value => ['http:', 'https:'].includes(new URL(value).protocol), 'Use an http or https link');
const callToAction = z.string().regex(/^[A-Z][A-Z0-9_]+$/);
const medium = z.object({
  image_hash: z.string().min(1).max(200).optional().describe('From meta_list_images or meta_upload_image'),
  video_id: id.optional().describe('From meta_list_videos or meta_upload_video'),
  thumbnail_hash: z.string().min(1).max(200).optional().describe('Image for a video; its own preview image when omitted'),
  label: z.string().trim().min(1).max(100).optional().describe('Used in the ad name'),
}).refine(value => Boolean(value.image_hash) !== Boolean(value.video_id), 'Choose image_hash or video_id')
  .refine(value => !value.thumbnail_hash || Boolean(value.video_id), 'thumbnail_hash belongs to a video');
const copy = z.object({
  primary_text: z.string().trim().min(1).max(5000),
  headline: z.string().trim().min(1).max(255),
  description: z.string().trim().min(1).max(255).optional(),
});
type Medium = z.infer<typeof medium>;
type Copy = z.infer<typeof copy>;

const createAdsInput = z.object({
  ad_set_ids: z.array(id).min(1).max(10).describe('The same ads go into each ad set'),
  name: z.string().trim().min(1).max(250).describe('Name of the ad, or the start of every name'),
  page_id: id.describe('Facebook Page the ads run under. meta_list_pages with account_id shows Pages in use'),
  instagram_user_id: id.optional(),
  link: webUrl.optional().describe('Where the ad leads. App ad sets use the store link when omitted'),
  call_to_action: callToAction.optional().describe('Such as SHOP_NOW or SIGN_UP. Defaults to LEARN_MORE, or INSTALL_MOBILE_APP for apps'),
  url_tags: z.string().trim().min(1).max(1000).optional().describe('Such as utm_source=meta&utm_campaign=spring'),
  media: z.array(medium).min(1).max(MAX_ADS),
  texts: z.array(copy).min(1).max(MAX_ADS),
  combine: z.enum(['separate', 'text_options', 'flexible']).default('separate')
    .describe('separate: one ad for every image or video with every text. text_options: one ad per image or video, Meta picks the text for each person. flexible: one ad with everything, Meta picks the mix; sales and app campaigns only'),
  status: z.enum(['ACTIVE', 'PAUSED']).default('PAUSED'),
});
type CreateAds = z.infer<typeof createAdsInput>;

/** Everything one ad shows. The same shape creates an ad and previews it. */
interface Content { page_id: string; instagram_user_id?: string; link: string; call_to_action: string }
interface Asset { medium: Medium; kind: 'image' | 'video'; name: string; label: string; url?: string; thumbnail?: string }
interface AdSet { id: string; name: string; objective: string; on: boolean; store?: string }
interface Spec { name: string; creative: Row; extra: Row }

/** Names people use, with Meta's own format behind them. The list follows Meta's ad_format enum, checked on 2026-12-23. */
const PLACEMENTS = {
  facebook_feed: ['Facebook feed', 'MOBILE_FEED_STANDARD'], facebook_feed_desktop: ['Facebook feed, desktop', 'DESKTOP_FEED_STANDARD'],
  facebook_story: ['Facebook story', 'FACEBOOK_STORY_MOBILE'], facebook_reels: ['Facebook reels', 'FACEBOOK_REELS_MOBILE'],
  facebook_marketplace: ['Facebook Marketplace', 'MARKETPLACE_MOBILE'], facebook_right_column: ['Facebook right column', 'RIGHT_COLUMN_STANDARD'],
  instagram_feed: ['Instagram feed', 'INSTAGRAM_STANDARD'], instagram_story: ['Instagram story', 'INSTAGRAM_STORY'],
  instagram_reels: ['Instagram reels', 'INSTAGRAM_REELS'], instagram_explore: ['Instagram explore', 'INSTAGRAM_EXPLORE_CONTEXTUAL'],
  messenger_story: ['Messenger story', 'MESSENGER_MOBILE_STORY_MEDIA'], audience_network: ['Audience Network', 'MOBILE_INTERSTITIAL'],
} as const;
type Placement = keyof typeof PLACEMENTS;
const PLACEMENT_NAMES = Object.keys(PLACEMENTS) as [Placement, ...Placement[]];

const previewInput = z.object({
  account_id: account, ad_id: id.optional(), creative_id: id.optional(),
  draft: copy.extend({ page_id: id, instagram_user_id: id.optional(), link: webUrl, call_to_action: callToAction.default('LEARN_MORE'), media: medium }).optional()
    .describe('An ad that does not exist yet'),
  placements: z.array(z.enum(PLACEMENT_NAMES)).min(1).max(PLACEMENT_NAMES.length).default(['facebook_feed', 'instagram_feed', 'instagram_story', 'instagram_reels']),
}).refine(value => [value.ad_id, value.creative_id, value.draft].filter(Boolean).length === 1, 'Choose ad_id, creative_id or draft');
const previewOutput = creativesOutput.extend({
  previews: z.array(z.object({ placement: z.enum(PLACEMENT_NAMES), label: z.string(), url: z.string().url() })),
  share_link: z.string().url().optional().describe("Meta's own link to this ad, for people without access to the account"),
  valid_hours: z.number(),
  warnings: z.array(z.object({ provider: z.string(), message: z.string() })).optional(),
});

/**
 * Many ads at once, flexible ads and previews. Contracts checked on 2026-12-23 against Meta's flexible ad format, asset feed
 * and ad preview guides and its Business SDK, and with dry runs in a live account: an ad takes its creative inline, and
 * optimization_type DEGREES_OF_FREEDOM offers several texts in a normal ad set.
 */
export class MetaAdService {
  constructor(private readonly client: MetaGraphClient, private readonly access: {
    page: (pageId: string) => Promise<void>;
    /** Reads one of the account's own ads or creatives and refuses all others. */
    owned: (id: string, account: string, fields?: string) => Promise<Row>;
    card: (content: Row, account: string, ad?: Row) => Creative;
    creativeFields: string;
  }) {}

  supports(tool: string): boolean { return tool === 'meta_create_ads'; }

  // ---- many ads at once --------------------------------------------------------

  async plan(op: WriteOperation, guard: WriteGuard): Promise<WritePlan> {
    const act = normalizeAccountId(op.accountId), payload = op.payload as unknown as CreateAds, { combine, texts } = payload;
    if (new Set(payload.ad_set_ids).size !== payload.ad_set_ids.length) invalid('An ad set is listed twice.');
    const media = payload.media.map(item => item.image_hash ?? item.video_id);
    if (new Set(media).size !== media.length) invalid('An image or video is listed twice.');
    const perAdSet = combine === 'flexible' ? 1 : combine === 'text_options' ? media.length : media.length * texts.length, total = perAdSet * payload.ad_set_ids.length;
    if (total > MAX_ADS) invalid(`This would create ${total} ads. One approval creates up to ${MAX_ADS}. Use fewer images, texts or ad sets, or offer the texts as options with combine text_options.`);

    const [adSets, assets] = await Promise.all([this.adSets(act, payload.ad_set_ids, perAdSet), this.assets(act, payload.media), this.access.page(payload.page_id)]);
    if (combine === 'flexible') {
      const other = adSets.find(adSet => !['OUTCOME_SALES', 'OUTCOME_APP_PROMOTION'].includes(adSet.objective));
      if (other) invalid(`Meta offers flexible ads only in sales and app campaigns, and ad set "${other.name}" is in a ${readable(other.objective.replace('OUTCOME_', '')).toLowerCase()} campaign. Use combine text_options or separate instead.`);
    }
    const stores = unique(adSets.map(adSet => adSet.store)), link = payload.link ?? (stores.length === 1 && adSets.every(adSet => adSet.store) ? stores[0]! : invalid('Pass the link the ads lead to.'));
    const content: Content = { page_id: payload.page_id, instagram_user_id: payload.instagram_user_id, link, call_to_action: payload.call_to_action ?? (stores.length ? 'INSTALL_MOBILE_APP' : 'LEARN_MORE') };
    const specs = this.specs(payload, content, assets), status = guard.forcePausedCreation ? 'PAUSED' : payload.status;

    const images = assets.filter(asset => asset.kind === 'image'), videos = assets.filter(asset => asset.kind === 'video'), notices: string[] = [];
    if (status === 'ACTIVE') for (const adSet of adSets.filter(item => item.on)) notices.push(`Ad set "${adSet.name}" is on. The new ads start there as soon as Meta has reviewed them.`);
    if (combine === 'flexible' && unique(texts.map(item => item.description)).length > 1) notices.push('Meta mixes only primary texts and headlines in a flexible ad. The first description is used for all of them.');
    const parts = [images.length ? count(images.length, 'image') : '', videos.length ? count(videos.length, 'video') : ''].filter(Boolean).join(' and ');
    const how = combine === 'separate' ? (total > 1 ? ` (${[parts, count(texts.length, 'text'), ...(adSets.length > 1 ? [count(adSets.length, 'ad set')] : [])].join(' × ')})` : '') : '';
    const created: Row[] = [], failed: Row[] = [];
    return {
      summary: `Create ${count(total, 'Meta ad')} "${payload.name}" (${status})`,
      changes: adSets.flatMap(adSet => specs.map(spec => `+ ad "${spec.name}" in ad set ${adSet.id} "${adSet.name}", status ${status}: ${JSON.stringify({ ...this.stable(spec.creative), ...spec.extra })}`)),
      coercions: status !== payload.status ? [PAUSED_BY_POLICY] : [], budgetDeltas: [], bulk: true,
      review: { provider: 'meta', accountId: act, kind: 'create', title: total === 1 ? 'Create ad' : 'Create ads', subject: payload.name, notices, fields: [
        { label: 'New ads', after: `${total}${how}` },
        ...(combine === 'separate' ? [] : [{ label: 'Meta chooses', after: combine === 'flexible' ? 'The image or video and the text for each person' : 'The text for each person' }]),
        { label: adSets.length > 1 ? 'Ad sets' : 'Ad set', after: adSets.map(adSet => adSet.name).join(', ') },
        { label: 'Facebook Page', after: payload.page_id },
        ...(images.length ? [{ label: images.length > 1 ? 'Images' : 'Image', after: images.map(asset => asset.name).join(', ') }] : []),
        ...(videos.length ? [{ label: videos.length > 1 ? 'Videos' : 'Video', after: videos.map(asset => asset.name).join(', ') }] : []),
        ...this.textFields(texts, combine),
        { label: 'Link', after: link }, ...(payload.url_tags ? [{ label: 'Added to the link', after: payload.url_tags }] : []),
        { label: 'Button', after: readable(content.call_to_action) }, { label: 'Status', after: readable(status) },
      ] },
      execute: async validateOnly => {
        if (validateOnly) { await this.check(act, specs, adSets, combine === 'separate' ? texts.length : 1); return []; }
        await this.create(act, specs, adSets, status, created, failed);
        return created.map(row => text(row.id));
      },
      resultDetails: () => ({ status, ads: created, ...(failed.length ? { failed } : {}) }),
      resultWarnings: () => failed.length ? [`Meta created ${created.length} of ${count(total, 'ad')}. The others and their reasons are in the result.`] : [],
    };
  }

  private specs({ name, media, texts, combine, url_tags }: CreateAds, content: Content, assets: Asset[]): Spec[] {
    const spec = (title: string, asset: Asset, item: Copy, creative: Row = {}, extra: Row = {}): Spec =>
      ({ name: title, creative: { name: title, object_story_spec: story(content, asset, item), ...(url_tags ? { url_tags } : {}), ...creative }, extra });
    const titled = (asset: Asset) => assets.length > 1 ? `${name} - ${asset.label}` : name;
    const options = { bodies: unique(texts.map(item => item.primary_text)), titles: unique(texts.map(item => item.headline)), descriptions: unique(texts.map(item => item.description)) };
    if (combine === 'separate') return assets.flatMap(asset => texts.map((item, index) => spec(texts.length > 1 ? `${titled(asset)} - Text ${index + 1}` : titled(asset), asset, item)));

    if (options.bodies.length > MAX_OPTIONS || options.titles.length > MAX_OPTIONS || options.descriptions.length > MAX_OPTIONS) invalid(`Meta chooses between up to ${MAX_OPTIONS} primary texts, ${MAX_OPTIONS} headlines and ${MAX_OPTIONS} descriptions in one ad.`);
    if (combine === 'text_options') {
      if (Object.values(options).every(values => values.length < 2)) invalid('text_options needs at least two different primary texts, headlines or descriptions.');
      const feed = { optimization_type: 'DEGREES_OF_FREEDOM', ...Object.fromEntries(Object.entries(options).filter(([, values]) => values.length).map(([kind, values]) => [kind, values.map(value => ({ text: value }))])) };
      return assets.map(asset => spec(titled(asset), asset, texts[0]!, { asset_feed_spec: feed }));
    }
    if (media.length + options.bodies.length + options.titles.length < 4) invalid('A flexible ad needs a choice: pass several images or videos, or several texts.');
    // Meta compares the first image, or without images the first video, with the creative of the ad.
    const images = assets.filter(asset => asset.kind === 'image'), videos = assets.filter(asset => asset.kind === 'video'), first = images[0] ?? videos[0]!;
    const group = {
      ...(images.length ? { images: images.map(asset => ({ hash: asset.medium.image_hash })) } : {}),
      ...(videos.length ? { videos: videos.map(asset => ({ video_id: asset.medium.video_id, ...(asset.medium.thumbnail_hash ? { image_hash: asset.medium.thumbnail_hash } : {}) })) } : {}),
      texts: [...options.bodies.map(value => ({ text: value, text_type: 'primary_text' })), ...options.titles.map(value => ({ text: value, text_type: 'headline' }))],
      call_to_action: button(content),
    };
    return [spec(name, first, texts[0]!, {}, { creative_asset_groups_spec: { groups: [group] } })];
  }

  /** A full dry run of one ad takes Meta about ten seconds, so each ad set is checked with one ad, and each image, video and text once. */
  private async check(act: string, specs: Spec[], adSets: AdSet[], texts: number): Promise<void> {
    const assets = specs.length / texts, first = specs[0]!, dry = { execution_options: ['validate_only'] }, problems = new Map<string, string>();
    const others = Array.from({ length: Math.max(assets, texts) }, (_, index) => specs[(index % assets) * texts + index % texts]!).slice(1);
    const attempt = async (what: string, request: Promise<unknown>) => {
      try { await request; } catch (error) {
        if (!(error instanceof AdportError)) throw error;
        const reason = error.message.replace(/ \[fbtrace_id: [^\]]*\]$/, '');
        if (!problems.has(reason)) problems.set(reason, what);
      }
    };
    await inParallel([
      ...adSets.map(adSet => () => attempt(`${first.name} (ad set ${adSet.name})`, this.client.post(`act_${act}/ads`, { name: first.name, adset_id: adSet.id, status: 'PAUSED', creative: first.creative, ...first.extra, ...dry }))),
      ...others.map(spec => () => attempt(spec.name, this.client.post(`act_${act}/adcreatives`, { ...spec.creative, ...dry }))),
    ], run => run(), 8);
    if (problems.size) throw new AdportError('PROVIDER_ERROR', [...problems].slice(0, 5).map(([reason, what]) => `Meta refused "${what}": ${reason}`).join('\n'));
  }

  private async create(act: string, specs: Spec[], adSets: AdSet[], status: string, created: Row[], failed: Row[]): Promise<void> {
    const deadline = Date.now() + FINISH_WITHIN_MS, done = new Map<string, Row>(), key = (adSet: AdSet, spec: Spec) => `${adSet.id}:${specs.indexOf(spec)}`;
    let inARow = 0;
    await inParallel(specs, async spec => {
      let creative: Row = spec.creative;
      for (const [index, adSet] of adSets.entries()) {
        const entry = { name: spec.name, ad_set_id: adSet.id }, stop = inARow >= 3 ? 'Skipped because three ads in a row failed.' : Date.now() > deadline ? 'Skipped because the earlier ads took too long.' : undefined;
        if (stop) { failed.push({ ...entry, message: stop }); continue; }
        try {
          const result = await this.client.post<Row>(`act_${act}/ads`, { name: spec.name, adset_id: adSet.id, status, creative, ...spec.extra }), adId = text(result.id);
          if (!/^\d+$/.test(adId)) throw new AdportError('PROVIDER_ERROR', 'Meta did not return the ID of the new ad. Look for it in Ads Manager before trying again.');
          inARow = 0;
          done.set(key(adSet, spec), { id: adId, ...entry });
          // The same creative in every ad set keeps likes and comments together. Without its ID, each ad set gets its own.
          if (!creative.creative_id && index < adSets.length - 1) {
            const own = text(object((await this.client.get<Row>(adId, { fields: 'creative{id}' }).catch(() => ({}) as Row)).creative).id);
            if (own) creative = { creative_id: own };
          }
        } catch (error) { inARow++; failed.push({ ...entry, message: error instanceof AdportError ? error.message : 'Meta did not confirm this ad. Look for it in Ads Manager before trying again.' }); }
      }
    }, 5);
    for (const adSet of adSets) for (const spec of specs) { const row = done.get(key(adSet, spec)); if (row) created.push(row); }
    if (!created.length) throw new AdportError('PROVIDER_ERROR', `Meta created none of the ads. ${text(failed[0]?.message)}`);
  }

  private textFields(texts: Copy[], combine: CreateAds['combine']): ReviewField[] {
    const field = (label: string, after: string): ReviewField => ({ label, after, format: 'text' });
    if (combine === 'separate' && texts.length > 1) return texts.map((item, index) => field(`Text ${index + 1}`, [item.primary_text, item.headline, item.description].filter(Boolean).join('\n')));
    const descriptions = unique(texts.map(item => item.description));
    return [field('Primary text', several(unique(texts.map(item => item.primary_text)))), field('Headline', several(unique(texts.map(item => item.headline)))),
      ...(descriptions.length ? [field('Description', several(combine === 'flexible' ? descriptions.slice(0, 1) : descriptions))] : [])];
  }

  /** Links to a video thumbnail change with every request. */
  private stable(creative: Row): Row {
    const spec = object(creative.object_story_spec), { image_url: _changes, ...video } = object(spec.video_data);
    return spec.video_data ? { ...creative, object_story_spec: { ...spec, video_data: video } } : creative;
  }

  private async adSets(act: string, ids: string[], adding: number): Promise<AdSet[]> {
    const [rows, ads] = await Promise.all([
      Promise.all(ids.map(adSetId => this.client.get<Row>(adSetId, { fields: 'id,account_id,name,status,is_dynamic_creative,promoted_object,campaign{id,name,status,objective}' }).catch(error => {
        if (error instanceof AdportError && /nonexisting field/i.test(error.message)) return invalid(`${adSetId} is not a Meta ad set.`);
        throw error;
      }))),
      this.client.getPaged<Row>(`act_${act}/ads`, { fields: 'id,adset_id', limit: '100', filtering: JSON.stringify([{ field: 'adset.id', operator: 'IN', value: ids }]) }, ids.length * MAX_ADS),
    ]);
    return rows.map((row, index) => {
      const name = text(row.name) || ids[index]!, campaign = object(row.campaign), existing = ads.filter(ad => text(ad.adset_id) === ids[index]).length;
      if (text(row.id) !== ids[index] || normalizeAccountId(text(row.account_id)) !== act) invalid('This Meta ad set does not belong to the selected ad account.');
      if (['DELETED', 'ARCHIVED'].includes(text(row.status))) invalid(`Ad set "${name}" is ${text(row.status).toLowerCase()}.`);
      if (row.is_dynamic_creative === true) invalid(`Ad set "${name}" uses Meta's older dynamic creative, which takes a single ad. Choose another ad set.`);
      if (existing + adding > MAX_ADS) invalid(`An ad set holds up to ${MAX_ADS} ads. "${name}" has ${existing}, so ${count(adding, 'more ad')} would not fit.`);
      return { id: ids[index]!, name, objective: text(campaign.objective), on: text(row.status) === 'ACTIVE' && text(campaign.status) === 'ACTIVE', store: text(object(row.promoted_object).object_store_url) || undefined };
    });
  }

  private async assets(act: string, media: readonly Medium[]): Promise<Asset[]> {
    const hashes = unique(media.flatMap(item => [item.image_hash, item.thumbnail_hash])), videoIds = unique(media.map(item => item.video_id));
    const [images, videos] = await Promise.all([
      hashes.length ? this.client.getPaged<Row>(`act_${act}/adimages`, { hashes: JSON.stringify(hashes), fields: 'hash,name,url,status', limit: '100' }, hashes.length * 2) : [],
      videoIds.length ? this.client.getPaged<Row>(`act_${act}/advideos`, { filtering: JSON.stringify([{ field: 'id', operator: 'IN', value: videoIds }]), fields: 'id,title,picture,source,status{video_status},thumbnails{uri,is_preferred}', limit: '100' }, videoIds.length * 2) : [],
    ]);
    const image = (hash: string) => images.find(row => text(row.hash) === hash && text(row.status) !== 'DELETED') ?? invalid(`Image ${hash} is not in the library of this ad account. meta_list_images shows what is there.`);
    return media.map((item, index) => {
      const number = media.slice(0, index + 1).filter(other => Boolean(other.video_id) === Boolean(item.video_id)).length, kind = item.video_id ? 'video' as const : 'image' as const, label = item.label ?? `${readable(kind)} ${number}`;
      if (item.image_hash) { const row = image(item.image_hash); return { medium: item, kind, label, name: item.label ?? named(row.name, label), url: text(row.url) || undefined }; }
      const row = videos.find(found => text(found.id) === item.video_id) ?? invalid(`Video ${item.video_id} is not in the library of this ad account. meta_list_videos shows what is there.`);
      const state = text(object(row.status).video_status), frames = object(row.thumbnails).data, choices = (Array.isArray(frames) ? frames : []).map(object);
      if (state && state !== 'ready') invalid(state === 'processing' ? `Meta is still processing video "${text(row.title) || item.video_id}". Try again in a few minutes.` : `Meta could not process video "${text(row.title) || item.video_id}". Upload it again.`);
      if (item.thumbnail_hash) image(item.thumbnail_hash);
      const thumbnail = text((choices.find(choice => choice.is_preferred === true) ?? choices[0])?.uri) || text(row.picture);
      if (!item.thumbnail_hash && !thumbnail) invalid(`Video "${text(row.title) || item.video_id}" has no preview image yet. Pass thumbnail_hash.`);
      return { medium: item, kind, label, name: item.label ?? named(row.title, label), url: text(row.source) || undefined, thumbnail };
    });
  }

  // ---- previews ------------------------------------------------------------------

  /** Meta renders the ad itself. The links open without a login and stop working after 24 hours. */
  async preview({ account_id, ad_id, creative_id, draft, placements }: z.infer<typeof previewInput>): Promise<z.infer<typeof previewOutput>> {
    const act = normalizeAccountId(account_id);
    let path = `${ad_id ?? creative_id}/previews`, params: Record<string, string> = {}, card: Creative, share: string | undefined;
    if (draft) {
      const [[asset]] = await Promise.all([this.assets(act, [draft.media]), this.access.page(draft.page_id)]);
      path = `act_${act}/generatepreviews`;
      params = { creative: JSON.stringify({ object_story_spec: story(draft, asset!, draft) }) };
      const picture = asset!.kind === 'image' ? asset!.url : asset!.thumbnail;
      card = { id: 'draft', provider: 'meta', account_id: act, name: 'New ad', status: 'Draft', type: asset!.kind === 'video' ? 'VIDEO' : 'LINK', headlines: [draft.headline], descriptions: [draft.primary_text, draft.description].filter((value): value is string => Boolean(value)),
        landing_urls: [draft.link], media: picture?.startsWith('https:') ? [{ type: 'image', url: picture, alt: draft.headline }] : [], actions: [] };
    } else if (ad_id) {
      const ad = await this.access.owned(ad_id, act, `id,account_id,name,status,campaign_id,adset_id,preview_shareable_link,creative{${this.access.creativeFields}}`);
      share = facebookLink(text(ad.preview_shareable_link));
      card = this.access.card(object(ad.creative), act, ad);
    } else card = this.access.card(await this.access.owned(creative_id!, act, this.access.creativeFields), act);

    const wanted = [...new Set(placements)], errors: AdportError[] = [], warnings: Array<{ provider: string; message: string }> = [], links = new Map<Placement, string>();
    await inParallel(wanted, async placement => {
      const [label, format] = PLACEMENTS[placement];
      try {
        const { data } = await this.client.get<{ data?: Row[] }>(path, { ...params, ad_format: format });
        const source = /<iframe[^>]*\ssrc="([^"]+)"/.exec(text(data?.[0]?.body))?.[1]?.replaceAll('&amp;', '&'), link = facebookLink(source ?? '');
        if (!link) throw new AdportError('PROVIDER_ERROR', 'Meta returned no preview.');
        links.set(placement, link);
      } catch (error) {
        if (!(error instanceof AdportError)) throw error;
        errors.push(error); warnings.push({ provider: 'meta', message: `${label}: ${error.message}` });
      }
    }, 4);
    if (!links.size) throw errors[0]!;
    return { creatives: [card], truncated: false, valid_hours: 24, ...(share ? { share_link: share } : {}), ...(warnings.length ? { warnings } : {}),
      previews: wanted.flatMap(placement => links.has(placement) ? [{ placement, label: PLACEMENTS[placement][0], url: links.get(placement)! }] : []) };
  }
}

const button = ({ call_to_action, link }: Content): Row => ({ type: call_to_action, value: { link } });

function story(content: Content, asset: Asset, item: Copy): Row {
  const { medium } = asset;
  return { page_id: content.page_id, ...(content.instagram_user_id ? { instagram_user_id: content.instagram_user_id } : {}), ...(medium.video_id
    ? { video_data: { video_id: medium.video_id, ...(medium.thumbnail_hash ? { image_hash: medium.thumbnail_hash } : { image_url: asset.thumbnail }), message: item.primary_text, title: item.headline, ...(item.description ? { link_description: item.description } : {}), call_to_action: button(content) } }
    : { link_data: { image_hash: medium.image_hash, link: content.link, message: item.primary_text, name: item.headline, ...(item.description ? { description: item.description } : {}), call_to_action: button(content) } }) };
}

/** Only links that lead to Meta are passed on. */
function facebookLink(value: string): string | undefined {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && (url.hostname === 'fb.me' || url.hostname === 'facebook.com' || url.hostname.endsWith('.facebook.com')) ? url.href : undefined; } catch { return undefined; }
}

export function metaAdTools(provider: MetaAdsProvider): AnyToolDefinition[] {
  return [
    guardedWriteTool({ name: 'meta_create_ads', namespace: 'meta', provider: 'meta', kind: 'create', destructive: false, catalog: { category: 'creatives', exposure: 'standard' }, payload: createAdsInput,
      description: 'Create one or many Meta ads from images, videos and texts with one approval, up to 50. Also creates flexible ads, where Meta picks the best mix. Upload media first. Offer meta_preview_ad with a draft before the user approves.' }),
    defineTool({ name: 'meta_preview_ad', namespace: 'meta', catalog: { category: 'creatives', exposure: 'standard' }, annotations: { readOnly: true }, presentation: 'creatives', input: previewInput, output: previewOutput,
      description: 'Show how a Meta ad looks in the feed, in stories and in reels, rendered by Meta. Works for an existing ad or creative and for a draft, without creating anything. Give the user the links; they work for 24 hours.',
      handler: input => provider.ads.preview(input) }),
  ];
}
