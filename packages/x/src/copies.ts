import { AdportError, type CopyInto, type CopySource, type CopyTarget } from '@adport/core';
import { z } from 'zod';
import type { XParams } from './client.js';
import { nativeDirectMedia } from './direct-media-schemas.js';
import type { XAdsEntities } from './entities.js';
import { objective } from './management-tools.js';
import { nativePrerollCta } from './preroll-cta-schemas.js';
import { nativePromotedAccount } from './promoted-account-schemas.js';
import { campaignSchema, lineItemSchema, promotedTweetSchema, xId } from './schemas.js';

type Row = Record<string, unknown>;
type Line = z.infer<typeof lineItemSchema>;
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
/** X takes this many criteria in one batch and this many line item IDs in one filter. */
const CRITERIA = 500, LINES = 200;
const LABELS = { campaign: 'campaign', ad_group: 'line item', ad: 'ad' } as const;

const looseCampaign = campaignSchema.loose(), child = z.looseObject({ id: xId, line_item_id: xId, deleted: z.boolean() });
const criterion = child.extend({ targeting_type: z.string(), targeting_value: z.string(), operator_type: z.string().nullish() }), tag = child.extend({ tracking_tag_type: z.string(), tracking_tag_url: z.string() });
const category = child.extend({ curated_category_id: xId }), scheduled = child.extend({ tweet_id: z.string().nullish() });
/** What belongs to a line item and is not an ad. */
interface Extras { criteria: Row[]; tracking_tags: Row[]; preroll_call_to_actions: Row[]; line_item_curated_categories: Row[] }

const LINE_FIELDS = ['objective', 'product_type', 'placements', 'bid_strategy', 'bid_amount_local_micro', 'daily_budget_amount_local_micro', 'total_budget_amount_local_micro', 'android_app_store_identifier', 'ios_app_store_identifier', 'advertiser_domain', 'categories', 'standard_delivery', 'goal', 'primary_web_event_tag', 'audience_expansion', 'duration_in_days', 'frequency_cap', 'pay_by'];
/** Set by X itself. Anything else that is set and not copied is named in a notice. */
const DERIVED = ['id', 'name', 'account_id', 'campaign_id', 'funding_instrument_id', 'currency', 'entity_status', 'effective_status', 'servable', 'reasons_not_servable', 'created_at', 'updated_at', 'deleted', 'start_time', 'end_time', 'approval_status'];
const filled = (value: unknown): boolean => value !== undefined && value !== null && value !== '' && (!Array.isArray(value) || value.length > 0);
const leftOut = (label: string, row: Row, known: readonly string[]) => Object.entries(row).filter(([key, value]) => filled(value) && !known.includes(key)).map(([key]) => `Not copied: ${key.replaceAll('_', ' ')} of ${label}.`);
const money = (kind: 'daily' | 'total' | 'bid', micros: unknown, currency: string) => typeof micros === 'number' && micros > 0 ? [{ kind, micros, currency }] : [];
/** Query parameters: lists are sent with commas. */
const params = (row: Row): XParams => Object.fromEntries(Object.entries(row).filter(([, value]) => filled(value)).map(([key, value]) => [key, Array.isArray(value) ? value.join(',') : value as string | number | boolean]));
const same = (left: Row, right: Row) => left.targeting_type === right.targeting_type && left.targeting_value === right.targeting_value && (left.operator_type ?? 'EQ') === (right.operator_type ?? 'EQ');

/**
 * X has no copy request, so a copy is created from what it returns. Every path and field follows
 * https://docs.x.com/x-ads-api/campaign-management/reference.md, read on 2026-12-26. Promoted posts, promoted accounts and media creatives
 * cannot be paused or changed. They run as soon as their line item and campaign are on.
 */
export function xCopies(entities: XAdsEntities): (accountId: string) => CopyTarget {
  const { client } = entities;
  return accountId => {
    const base = `accounts/${xId.parse(accountId)}`;
    const open = async () => { if ((await entities.getAccount(accountId)).deleted) invalid('x: the selected ad account is deleted'); };
    const usable = (row: { id: string; deleted: boolean; entity_status: string }, label: string) => { if (row.deleted || !['ACTIVE', 'PAUSED'].includes(row.entity_status)) invalid(`x: ${label} ${row.id} is ${row.deleted ? 'deleted' : row.entity_status === 'DRAFT' ? 'a draft' : row.entity_status.toLowerCase()} and cannot be used for a copy`); };

    /** Campaigns whose payment method cannot pay for a copy. */
    const unpaid = new WeakSet<CopySource>();
    const pays = async (id: string) => { const funding = await entities.getFundingInstrument(accountId, id); return !funding.deleted && funding.able_to_fund && funding.entity_status === 'ACTIVE'; };

    async function campaign(id: string): Promise<CopySource> {
      const { data: row } = await client.request('GET', `${base}/campaigns/${xId.parse(id)}`, z.object({ data: looseCampaign }));
      if (row.id !== id) throw new AdportError('PROVIDER_ERROR', 'x: campaign ID mismatch');
      usable(row, 'campaign');
      if (row.budget_optimization !== 'LINE_ITEM') invalid(`x: campaign "${row.name}" shares its budget between line items. X no longer creates such campaigns, so it cannot be copied.`);
      const payable = await pays(row.funding_instrument_id);
      const source: CopySource = {
        id, name: row.name, active: row.entity_status === 'ACTIVE', budgets: [...money('daily', row.daily_budget_amount_local_micro, row.currency), ...money('total', row.total_budget_amount_local_micro, row.currency)],
        // standard_delivery moved to the line item, and X fills in true or null here.
        notices: leftOut(`campaign "${row.name}"`, { ...row, ...(row.standard_delivery === true ? { standard_delivery: null } : {}) }, [...DERIVED, 'budget_optimization', 'daily_budget_amount_local_micro', 'total_budget_amount_local_micro', 'purchase_order_number']),
        settings: { funding_instrument_id: row.funding_instrument_id, budget_optimization: 'LINE_ITEM', daily_budget_amount_local_micro: row.daily_budget_amount_local_micro, total_budget_amount_local_micro: row.total_budget_amount_local_micro, ...(filled(row.purchase_order_number) ? { purchase_order_number: row.purchase_order_number } : {}) },
      };
      if (!payable) unpaid.add(source);
      return source;
    }

    async function lineItems(lines: Line[]): Promise<CopySource[]> {
      const extras = new Map<string, Extras>(lines.map(line => [line.id, { criteria: [], tracking_tags: [], preroll_call_to_actions: [], line_item_curated_categories: [] }])), waiting = new Map<string, number>();
      const read = async <T extends z.infer<typeof child>>(path: string, schema: z.ZodType<T>, of: Line[], take: (extra: Extras, row: T) => void, filter = true) => {
        for (let start = 0; start < of.length; start += LINES) {
          const wanted = of.slice(start, start + LINES).map(line => line.id);
          for (const row of await client.list(`${base}/${path}`, schema, filter ? { line_item_ids: wanted.join(',') } : {})) if (!row.deleted && wanted.includes(row.line_item_id)) take(extras.get(row.line_item_id)!, row);
        }
      };
      const preroll = lines.filter(line => line.objective === 'PREROLL_VIEWS');
      await Promise.all([
        read('targeting_criteria', criterion, lines, (extra, { targeting_type, targeting_value, operator_type }) => extra.criteria.push({ targeting_type, targeting_value, operator_type: operator_type ?? 'EQ' })),
        read('tracking_tags', tag, lines, (extra, { tracking_tag_type, tracking_tag_url }) => extra.tracking_tags.push({ tracking_tag_type, tracking_tag_url })),
        read('scheduled_promoted_tweets', scheduled, lines, (_extra, row) => { if (!row.tweet_id) waiting.set(row.line_item_id, (waiting.get(row.line_item_id) ?? 0) + 1); }),
        read('preroll_call_to_actions', nativePrerollCta, preroll, (extra, { call_to_action, call_to_action_url }) => extra.preroll_call_to_actions.push({ call_to_action, call_to_action_url })),
        // This list has no filter for line items.
        read('line_item_curated_categories', category, preroll, (extra, { curated_category_id }) => extra.line_item_curated_categories.push({ curated_category_id }), false),
      ]);
      return lines.map(line => {
        const name = line.name ?? `Line item ${line.id}`, label = `line item "${name}"`, { currency } = line, planned = waiting.get(line.id), automatic = line.bid_strategy === 'AUTO';
        if (!objective.safeParse(line.objective).success) invalid(`x: ${label} has the objective ${line.objective}, which X no longer accepts for new line items.`);
        // X charges by its own default unless the goal offers a choice.
        const payable = ['APP_INSTALLS', 'LINK_CLICKS'].includes(String(line.goal)), fields = Object.fromEntries(LINE_FIELDS.filter(key => filled(line[key]) && !(key === 'bid_amount_local_micro' && automatic) && !(key === 'pay_by' && !payable)).map(key => [key, line[key]]));
        // X names the promoting user on every line item. Only some apps may choose it, and only for pre-roll.
        const hidden = { ...line, ...(line.objective === 'PREROLL_VIEWS' ? {} : { advertiser_user_id: null }), ...(line.creative_source === 'MANUAL' ? { creative_source: null } : {}), ...(line.automatic_tweet_promotion === false ? { automatic_tweet_promotion: null } : {}) };
        return {
          id: line.id, name, parentId: line.campaign_id, active: line.entity_status === 'ACTIVE',
          budgets: [...money('daily', line.daily_budget_amount_local_micro, currency), ...money('total', line.total_budget_amount_local_micro, currency), ...(automatic ? [] : money('bid', line.bid_amount_local_micro, currency))],
          schedule: { ...(line.start_time ? { start: line.start_time } : {}), end: line.end_time ?? null },
          notices: [
            ...leftOut(label, hidden, [...DERIVED, ...LINE_FIELDS]), ...(planned ? [`Not copied: ${planned} scheduled post${planned === 1 ? '' : 's'} of ${label} that X has not published yet.`] : []),
            ...(line.end_time ? [] : [`No end is set on ${label}, and X asks for one on new line items. Pass end_time if X refuses the copy.`]),
          ],
          settings: { fields, ...extras.get(line.id)! },
        };
      });
    }

    const post = (row: z.infer<typeof promotedTweetSchema>): CopySource => ({
      id: row.id, name: `Post ${row.tweet_id}`, parentId: row.line_item_id, active: true, settings: { path: 'promoted_tweets', fields: { tweet_ids: row.tweet_id } },
      notices: row.entity_status === 'ACTIVE' ? [] : [`Post ${row.tweet_id} is ${row.entity_status.toLowerCase()}. X cannot create a paused post, so its copy is on.`],
    });
    const promoted = (line: string) => client.list(`${base}/promoted_tweets`, promotedTweetSchema, { line_item_ids: line });

    /** Runs once per line item after it exists. */
    async function complete(id: string, { criteria, tracking_tags, preroll_call_to_actions, line_item_curated_categories }: Extras, app: boolean, activate: boolean) {
      let step = 'targeting';
      try {
        if (criteria.length) {
          // An app store ID makes X add the platform on its own. A TV show needs its places first.
          const present = app ? await client.list(`${base}/targeting_criteria`, criterion, { line_item_ids: id }) : [], missing = criteria.filter(item => !present.some(other => !other.deleted && same(item, other))).sort((left, right) => Number(right.targeting_type === 'LOCATION') - Number(left.targeting_type === 'LOCATION'));
          for (let start = 0; start < missing.length; start += CRITERIA) {
            const part = missing.slice(start, start + CRITERIA), { data } = await client.request('POST', `batch/${base}/targeting_criteria`, z.object({ data: z.array(criterion) }), {}, part.map(item => ({ operation_type: 'Create', params: { line_item_id: id, ...item } })));
            if (data.length !== part.length || data.some((row, index) => row.line_item_id !== id || row.deleted || row.targeting_type !== part[index]!.targeting_type || row.targeting_value !== part[index]!.targeting_value)) throw new AdportError('PROVIDER_ERROR', 'X did not confirm every criterion.');
          }
        }
        for (const [path, label, rows] of [['tracking_tags', 'tracking tags', tracking_tags], ['line_item_curated_categories', 'content categories', line_item_curated_categories], ['preroll_call_to_actions', 'button', preroll_call_to_actions]] as const) {
          step = label;
          for (const row of rows) {
            const { data } = await client.request('POST', `${base}/${path}`, z.object({ data: child }), params({ line_item_id: id, ...row }));
            if (data.line_item_id !== id || data.deleted) throw new AdportError('PROVIDER_ERROR', 'X did not confirm it.');
          }
        }
        if (activate) {
          step = 'status';
          const { data } = await client.request('PUT', `${base}/line_items/${id}`, z.object({ data: lineItemSchema }), { entity_status: 'ACTIVE' });
          if (data.id !== id || data.entity_status !== 'ACTIVE') throw new AdportError('PROVIDER_ERROR', 'X did not turn it on.');
        }
      } catch (error) {
        const missing = step === 'targeting' ? 'targeting and everything after it are' : step === 'button' ? 'button is' : step === 'status' ? 'active status is' : `${step} are`;
        throw new AdportError('PROVIDER_ERROR', `x: line item ${id} was created and is paused, but its ${missing} missing or incomplete. Complete or delete it before you turn on its campaign. ${error instanceof AdportError ? error.message : ''}`.trim(), { resource_ids: [id] });
      }
    }

    return {
      platform: 'X', labels: LABELS, alwaysOn: ['ad'],
      async read(level, id, parents) {
        await open();
        if (level === 'campaign') return campaign(id);
        if (level === 'ad_group') {
          const line = await entities.getLineItem(accountId, id);
          usable(line, 'line item');
          return (await lineItems([line]))[0]!;
        }
        const { data: row } = await client.request('GET', `${base}/promoted_tweets/${xId.parse(id)}`, z.object({ data: promotedTweetSchema }));
        if (row.id !== id) throw new AdportError('PROVIDER_ERROR', 'x: promoted-post ID mismatch');
        if (row.deleted) invalid(`x: promoted post ${id} is deleted and cannot be copied`);
        if (parents.adGroupId && row.line_item_id !== parents.adGroupId) invalid(`x: promoted post ${id} is not in line item ${parents.adGroupId}`);
        return post(row);
      },
      async children(level, source, limit) {
        if (level === 'campaign') {
          const lines = (await client.list(`${base}/line_items`, lineItemSchema, { campaign_ids: source.id })).filter(line => !line.deleted && line.entity_status !== 'DRAFT');
          if (lines.some(line => line.campaign_id !== source.id)) throw new AdportError('PROVIDER_ERROR', 'x: line item of another campaign returned');
          return (await lineItems(lines.slice(0, limit))).map(child => ({ level: 'ad_group' as const, source: child }));
        }
        const type = (source.settings.fields as Row).product_type, filter = { line_item_ids: source.id }, own = <T extends { line_item_id: string; deleted: boolean }>(rows: T[]) => rows.filter(row => !row.deleted && row.line_item_id === source.id);
        const accounts = type === 'PROMOTED_ACCOUNT' ? own(await client.list(`${base}/promoted_accounts`, nativePromotedAccount, filter)).map((row): CopySource => ({ id: row.id, name: `Account ${row.user_id}`, active: true, settings: { path: 'promoted_accounts', fields: { user_id: row.user_id } } })) : [];
        const media = type === 'MEDIA' ? own(await client.list(`${base}/media_creatives`, nativeDirectMedia, filter)).map((row): CopySource => ({
          id: row.id, name: `Media ad ${row.id}`, active: true, settings: { path: 'media_creatives', fields: { account_media_id: row.account_media_id, ...(row.landing_url && !/PREROLL/.test(row.creative_type) ? { landing_url: row.landing_url } : {}) } },
        })) : [];
        const posts = type === 'MEDIA' ? [] : own(await promoted(source.id)).map(post);
        return [...accounts, ...media, ...posts].slice(0, limit).map(child => ({ level: 'ad' as const, source: child }));
      },
      async fits(level, source, parent) {
        if (level === 'ad_group') {
          const wanted = source.settings.fields as Row, other = (await client.list(`${base}/line_items`, lineItemSchema, { campaign_ids: parent.id })).find(line => !line.deleted && (line.product_type !== wanted.product_type || line.objective !== wanted.objective));
          if (other) invalid(`x: all line items of a campaign need the same objective and ad type. Campaign "${parent.name}" uses ${other.objective}, and line item "${source.name}" uses ${String(wanted.objective)}.`);
          return;
        }
        if (source.parentId === parent.id) invalid('x: X does not take the same post twice in one line item. Choose another paused line item with to_ad_group_id, or copy the whole line item with ad_group_duplicate.');
        if (parent.active) invalid(`x: line item "${parent.name}" is on, and X has no paused posts, so the copy would run at once. Pause the line item first, or copy the whole line item with ad_group_duplicate.`);
        if ((parent.settings.fields as Row).product_type === 'MEDIA') invalid(`x: line item "${parent.name}" shows media ads and takes no posts.`);
        const { tweet_ids: tweet } = source.settings.fields as Row;
        if ((await promoted(parent.id)).some(row => !row.deleted && row.tweet_id === tweet)) invalid(`x: line item "${parent.name}" already promotes this post, and X does not take it twice.`);
        return [`X has no paused posts and keeps no name for them. The copy starts when you turn on line item "${parent.name}".`];
      },
      check(level, source, into) {
        if (level === 'ad') return;
        if (into.name.length > 255) invalid(`x: the name of ${LABELS[level]} "${source.name}" is too long for the copy. X takes up to 255 characters.`);
        if (unpaid.has(source)) invalid(`x: the payment method of campaign "${source.name}" can no longer pay for a new campaign. Choose another one in X Ads Manager first.`);
        if (into.end === null && source.schedule?.end) invalid(`x: line item "${source.name}" needs an end on X. Pass end_time with a date.`);
      },
      async create(level, source, into: CopyInto) {
        await open();
        if (level === 'ad') {
          const { path, fields } = source.settings as { path: string; fields: Row }, one = z.looseObject({ id: xId, line_item_id: xId, deleted: z.boolean() });
          const { data } = await client.request('POST', `${base}/${path}`, z.object({ data: z.union([z.array(one).length(1), one]) }), params({ line_item_id: into.parentId, ...fields })), row = Array.isArray(data) ? data[0]! : data;
          if (row.line_item_id !== into.parentId || row.deleted) throw new AdportError('PROVIDER_ERROR', `x: the new ad ${row.id} was not saved as requested. Check it before you retry.`, { resource_ids: [row.id] });
          return row.id;
        }
        if (level === 'campaign') {
          const { data } = await client.request('POST', `${base}/campaigns`, z.object({ data: campaignSchema }), params({ name: into.name, entity_status: 'PAUSED', ...source.settings }));
          if (data.name !== into.name || data.entity_status !== 'PAUSED' || data.daily_budget_amount_local_micro !== source.settings.daily_budget_amount_local_micro || data.total_budget_amount_local_micro !== source.settings.total_budget_amount_local_micro) throw new AdportError('PROVIDER_ERROR', `x: the new campaign ${data.id} was not saved as requested. Check it before you retry.`, { resource_ids: [data.id] });
          return data.id;
        }
        const { fields, ...extras } = source.settings as unknown as { fields: Row } & Extras;
        // Without its targeting a line item would reach everyone, so it is turned on last.
        const { data } = await client.request('POST', `${base}/line_items`, z.object({ data: lineItemSchema }), params({ campaign_id: into.parentId, name: into.name, entity_status: 'PAUSED', ...fields, start_time: into.start ?? new Date(Date.now() + 300_000).toISOString(), end_time: into.end ?? undefined }));
        if (data.campaign_id !== into.parentId || data.entity_status !== 'PAUSED' || (['bid_amount_local_micro', 'daily_budget_amount_local_micro', 'total_budget_amount_local_micro'] as const).some(key => fields[key] !== undefined && data[key] !== fields[key])) throw new AdportError('PROVIDER_ERROR', `x: the new line item ${data.id} was not saved as requested. Check it before you retry.`, { resource_ids: [data.id] });
        await complete(data.id, extras, Boolean(fields.android_app_store_identifier || fields.ios_app_store_identifier), into.active);
        return data.id;
      },
    };
  };
}
