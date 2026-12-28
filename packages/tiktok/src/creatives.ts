import { createHash } from 'node:crypto';
import { renamePreview, AdportError, creativeStatusAction, operationSummary, scheduleChanges, type Creative, type MediaResolver, type MediaSource, type WriteGuard, type WriteOperation, type WritePlan, type WritePreview, type WriteResult } from '@adport/core';
import type { z } from 'zod';
import type { groupPayload } from './creative-tools.js';
import type { TikTokClient } from './client.js';
import { profileNotices } from './profiles.js';
import { adBody, chooseCallsToAction, closingCampaignNotice, createCallToActionPortfolio, filled, groupBody, isSmartPlus, needsCallToActionPortfolio, newRequestId, recommendedCallsToAction, smartPlusAds, targetingUpdate, updateStatus, type CallToAction, type CreativePayload } from './smart-plus.js';

type Row = Record<string, unknown>;
export type PageInfo = { total_page?: number; total_number?: number };
export interface Page { account_id: string; page: number; page_size: number }
interface List { list?: Row[]; page_info?: PageInfo }

/**
 * adgroup/update is a full replacement. The v1.3 reference, read 2026-12-28, gives these settings another value when they are left out:
 * delivery at all hours (also written as all 0 or all 1), all languages, all ages, an empty retargeting audience, or off.
 */
const RESET_WHEN_LEFT_OUT: Array<{ label: string; fields: string[]; used: (group: Row) => boolean }> = [
  { label: 'delivery hours', fields: ['dayparting'], used: group => /01|10/.test(String(group.dayparting)) },
  { label: 'languages', fields: ['languages'], used: group => filled(group.languages) },
  { label: 'ages', fields: ['age_groups'], used: group => filled(group.age_groups) },
  { label: 'app retargeting audience', fields: ['audience_type', 'audience_ids', 'excluded_audience_ids'], used: group => group.audience_type === 'NEW_CUSTOM_AUDIENCE' },
  { label: 'automated keywords', fields: ['automated_keywords_enabled'], used: group => group.automated_keywords_enabled === true },
  { label: 'deep funnel optimization', fields: ['deep_funnel_optimization_status', 'deep_funnel_event_source', 'deep_funnel_event_source_id', 'deep_funnel_optimization_event'], used: group => group.deep_funnel_optimization_status === 'ON' },
];

/** Contracts checked against TikTok-owned SDK f809c396 and v1.3 OpenAPI files. */
export class TikTokCreativeService {
  constructor(private readonly client: TikTokClient, private readonly media: MediaResolver) {}

  async read(path: string, input: { account_id: string } & Row, post = false) {
    const { account_id, ...params } = input;
    return post ? this.client.post(path, { ...params, advertiser_id: account_id }) : this.client.get(path, { ...params, advertiser_id: account_id });
  }

  async groups(input: Page & { campaign_ids?: string[]; ad_group_ids?: string[] }) {
    const data = await this.client.get<List>('adgroup/get', { advertiser_id: input.account_id, filtering: { ...(input.campaign_ids ? { campaign_ids: input.campaign_ids } : {}), ...(input.ad_group_ids ? { adgroup_ids: input.ad_group_ids } : {}) }, page: input.page, page_size: input.page_size });
    return { ad_groups: data.list ?? [], page_info: data.page_info, truncated: truncated(data, input) };
  }

  async ads(input: Page & { campaign_ids?: string[]; ad_group_ids?: string[]; ad_ids?: string[] }) {
    // ad_ids_v2 finds manual and Upgraded Smart+ ads. ad_ids would match the creatives inside a Smart+ ad instead.
    const data = await this.client.get<List>('ad/get', { advertiser_id: input.account_id, filtering: { ...(input.campaign_ids ? { campaign_ids: input.campaign_ids } : {}), ...(input.ad_group_ids ? { adgroup_ids: input.ad_group_ids } : {}), ...(input.ad_ids ? { ad_ids_v2: input.ad_ids } : {}) }, page: input.page, page_size: input.page_size });
    const rows = data.list ?? [], smartIds = [...new Set(rows.filter(isSmartPlus).map(smartPlusAdId))];
    const smart = new Map((await smartPlusAds(this.client, input.account_id, smartIds)).map(row => [String(row.smart_plus_ad_id), row]));
    const creatives: Creative[] = [...rows.filter(row => !isSmartPlus(row)), ...smartIds.map(id => ({ ...rows.find(row => isSmartPlus(row) && smartPlusAdId(row) === id)!, ...smart.get(id), ad_id: id }))].map((row: Row) => {
      if (row.advertiser_id !== undefined && String(row.advertiser_id) !== input.account_id) throw new AdportError('PROVIDER_ERROR', 'tiktok: ad response belongs to another advertiser');
      const id = String(row.ad_id), group = String(row.adgroup_id ?? ''), status = String(row.operation_status ?? row.secondary_status ?? '');
      const args = { account_id: input.account_id, ad_group_id: group, ad_id: id }, texts = adTexts(row), fromPost = isSmartPlus(row) ? creativeInfos(row).some(info => info.tiktok_item_id) : Boolean(row.tiktok_item_id);
      return { id, name: String(row.ad_name || id), account_id: input.account_id, provider: 'tiktok', type: String(row.ad_format ?? creativeInfos(row)[0]?.ad_format ?? 'TIKTOK_AD'), status,
        ...(row.campaign_id ? { campaign_id: String(row.campaign_id) } : {}), ...(group ? { ad_group_id: group } : {}), headlines: [], descriptions: texts, landing_urls: isSmartPlus(row) ? landingPages(row).flatMap(safeUrl) : safeUrl(row.landing_page_url),
        media: [...safeUrl(row.video_url).filter(url => url.startsWith('https:')).map(url => ({ type: 'video' as const, url })), ...safeUrl(row.image_url).filter(url => url.startsWith('https:')).map(url => ({ type: 'image' as const, url }))],
        actions: status === 'DELETE' ? [] : [
          ...(['ENABLE', 'DISABLE'].includes(status) ? [creativeStatusAction('tiktok_set_ad_status', { account_id: input.account_id, ad_ids: [id] }, status, ['ENABLE', 'DISABLE'])] : []),
          ...(group ? [{ label: 'Edit ad copy', tool: 'tiktok_update_ad', arguments: args, fields: [{ key: 'ad_name', label: 'Ad name', type: 'text' as const, value: String(row.ad_name ?? ''), max_length: 512 }, ...(!fromPost && texts.length === 1 ? [{ key: 'ad_text', label: 'Ad text', type: 'text' as const, value: texts[0]!, max_length: 100 }] : [])] }] : []),
        ],
      };
    });
    return { creatives, ads: rows, ...(smart.size ? { smart_plus_ads: [...smart.values()] } : {}), page_info: data.page_info, truncated: truncated(data, input) };
  }

  private async owned(account: string, entity: 'campaign' | 'adgroup' | 'ad', ids: string[]): Promise<Row[]> {
    const key = `${entity}_id`;
    const data = await this.client.get<List>(`${entity}/get`, { advertiser_id: account, filtering: { [entity === 'ad' ? 'ad_ids_v2' : `${entity}_ids`]: ids }, page: 1, page_size: Math.max(ids.length, 100) });
    let rows = data.list ?? [];
    if (entity === 'ad' && rows.some(isSmartPlus)) {
      // ad/get returns only IDs and names of Upgraded Smart+ ads.
      const details = await smartPlusAds(this.client, account, rows.filter(isSmartPlus).map(smartPlusAdId));
      rows = rows.map(row => isSmartPlus(row) ? { ...row, ...details.find(detail => String(detail.smart_plus_ad_id) === smartPlusAdId(row)), ad_id: smartPlusAdId(row) } : row);
    }
    return ids.map(id => {
      const row = rows.find(row => String(row[key]) === id);
      if (!row || (row.advertiser_id !== undefined && String(row.advertiser_id) !== account) || row.operation_status === 'DELETE' || String(row.secondary_status ?? '').endsWith('_DELETE')) throw new AdportError('INVALID_INPUT', `tiktok: ${entity} ${id} was not found in the selected advertiser${entity === 'ad' ? '. Reports show the creatives of an Upgraded Smart+ ad; take the ad ID from tiktok_ads' : ''}`);
      return row;
    });
  }

  /** TikTok requires a cover with an uploaded video. Its first suggestion is used when none was chosen. */
  private async withCover<T extends { video_id?: string; image_ids?: string[] }>(account: string, creative: T): Promise<T> {
    if (!creative.video_id || creative.image_ids?.length) return creative;
    const data = await this.client.get<{ list?: Array<{ id?: string }> }>('file/video/suggestcover', { advertiser_id: account, video_id: creative.video_id, poster_number: 1 });
    const cover = data.list?.[0]?.id;
    if (!cover) throw new AdportError('INVALID_INPUT', 'tiktok: TikTok has no cover for this video yet. Try again in a few minutes, or pass one cover image in image_ids');
    return { ...creative, image_ids: [cover] };
  }

  async plan(op: WriteOperation, guard: WriteGuard): Promise<WritePlan<string[] | WriteResult>> {
    const p = op.payload;
    const coercions: string[] = [], budgetDeltas: WritePreview['budgetDeltas'] = [];
    const notes: string[] = [];
    let path: string, body: Row, ids: string[] = [], name: unknown, count = 1;
    const paused = (value: unknown, label: string) => { if (guard.forcePausedCreation && value !== 'DISABLE') { coercions.push(`${label}.operation_status coerced to DISABLE by policy (paused_creation)`); return 'DISABLE'; } return value ?? 'DISABLE'; };
    if (op.tool === 'tiktok_upload_image' || op.tool === 'tiktok_upload_video') return this.upload(op, op.tool.endsWith('_image') ? 'image' : 'video');
    switch (op.tool) {
      case 'tiktok_create_ad_group': {
        const value = p as z.infer<typeof groupPayload>, [campaign] = await this.owned(op.accountId, 'campaign', [value.campaign_id]), smart = isSmartPlus(campaign!), shared = campaign!.budget_optimize_on === true;
        const { targeting, targeting_optimization_mode, ...fields } = value;
        if (!smart && !shared && (value.budget === undefined || !value.budget_mode || !value.pacing)) throw new AdportError('INVALID_INPUT', 'tiktok: budget, budget_mode and pacing are required, because this campaign does not share its budget across ad groups');
        if (!smart && targeting_optimization_mode) throw new AdportError('INVALID_INPUT', 'tiktok: targeting_optimization_mode works only in Upgraded Smart+ campaigns');
        path = smart ? 'smart_plus/adgroup/create' : 'adgroup/create'; name = value.adgroup_name;
        // TikTok requires these fields and ignores them when the campaign shares its budget.
        const ignored = !smart && shared ? [...value.budget === undefined ? [] : ['budget'], ...value.budget_mode ? ['budget_mode'] : [], ...value.pacing === 'PACING_MODE_FAST' ? ['pacing'] : []] : [];
        if (ignored.length) coercions.push(`${ignored.join(', ')} not used: this campaign shares its budget across ad groups`);
        body = { ...(smart ? groupBody(value, campaign!, coercions) : { ...fields, ...targeting, ...(shared ? { budget_mode: 'BUDGET_MODE_INFINITE', budget: 0, pacing: 'PACING_MODE_SMOOTH' } : {}) }), advertiser_id: op.accountId, operation_status: paused(value.operation_status, 'adgroup') };
        notes.push(...closingCampaignNotice(campaign!));
        for (const field of ['budget', 'bid_price', 'conversion_bid_price'] as const) if (value[field] !== undefined && !(shared && field === 'budget')) budgetDeltas.push({ target: `new ad group "${value.adgroup_name}" ${field === 'budget' ? budgetLabel(value.budget_mode) : field}`, toMicros: Math.round(value[field]! * 1_000_000) });
        break;
      }
      case 'tiktok_create_ads': {
        const [group] = await this.owned(op.accountId, 'adgroup', [String(p.ad_group_id)]), [campaign] = await this.owned(op.accountId, 'campaign', [String(group!.campaign_id)]);
        const creatives = await Promise.all((p.creatives as CreativePayload[]).map(async (creative, index) => ({ ...await this.withCover(op.accountId, creative), operation_status: paused(creative.operation_status, `creative[${index}]`) }) as CreativePayload));
        notes.push(...await profileNotices(this.client, op.accountId, group!, isSmartPlus(campaign!), creatives));
        if (isSmartPlus(campaign!)) return this.createSmartPlusAds(op.accountId, campaign!, group!, creatives, coercions, notes);
        if (creatives.some(creative => creative.product_set_id)) throw new AdportError('INVALID_INPUT', 'tiktok: product_set_id works only in Upgraded Smart+ campaigns');
        count = creatives.length; name = creatives[0]?.ad_name;
        path = 'ad/create'; body = { advertiser_id: op.accountId, adgroup_id: p.ad_group_id, creatives };
        notes.push(...closingCampaignNotice(campaign!));
        break;
      }
      case 'tiktok_set_ad_group_status':
      case 'tiktok_set_ad_status': {
        const entity = op.tool === 'tiktok_set_ad_status' ? 'ad' : 'adgroup';
        ids = p[entity === 'ad' ? 'ad_ids' : 'ad_group_ids'] as string[];
        const current = await this.owned(op.accountId, entity, ids);
        return { summary: `Set ${ids.length} TikTok ${entity}(s) → ${p.operation_status}`, changes: current.map(row => `~ ${row[`${entity}_id`]} status ${row.operation_status ?? 'unknown'} → ${p.operation_status}`), budgetDeltas, coercions, execute: () => updateStatus(this.client, op.accountId, entity, current, p.operation_status as 'ENABLE' | 'DISABLE') };
      }
      case 'tiktok_delete_entity': {
        // POST [smart_plus/]{campaign,adgroup,ad}/status/update/ with operation_status DELETE; v1.3 has no separate delete endpoint.
        const entity = p.entity === 'ad_group' ? 'adgroup' : p.entity as 'campaign' | 'ad', label = String(p.entity).replace('_', ' '), id = String(p.resource_id);
        const [current] = await this.owned(op.accountId, entity, [id]);
        const name = String(current![`${entity}_name`] ?? id), children = { campaign: 'All its ad groups and ads are deleted too.', adgroup: 'All its ads are deleted too.', ad: undefined }[entity];
        return { summary: `Permanently delete TikTok ${label} "${name}"`, budgetDeltas, coercions,
          changes: [`- ${label} ${id} "${name}" (${current!.operation_status ?? current!.secondary_status ?? 'status unknown'})`, ...(children ? [`! ${children}`] : []), '! TikTok cannot restore it. Reports keep its past results.'],
          execute: () => updateStatus(this.client, op.accountId, entity, [current!], 'DELETE') };
      }
      case 'tiktok_rename_campaign':
      case 'tiktok_rename_ad_group': {
        const entity = op.tool === 'tiktok_rename_campaign' ? 'campaign' : 'adgroup', label = entity === 'campaign' ? 'campaign' : 'ad group';
        const id = String(entity === 'campaign' ? p.campaign_id : p.ad_group_id), name = String(p.name), [current] = await this.owned(op.accountId, entity, [id]);
        const plan = renamePreview({ provider: 'tiktok', platform: 'TikTok', label, id, before: current![`${entity}_name`] as string | undefined, name });
        const fields = { advertiser_id: op.accountId, [`${entity}_id`]: id, [`${entity}_name`]: name };
        // Upgraded Smart+ has its own endpoints; the regular ones refuse it.
        if (isSmartPlus(current!)) return { ...plan, execute: async () => { await this.client.post(`smart_plus/${entity}/update`, fields); return [id]; } };
        if (entity === 'campaign') return { ...plan, execute: async () => { await this.client.post('campaign/update', fields); return [id]; } };
        const update = this.groupUpdate(op.accountId, current!, { adgroup_name: name });
        return { ...plan, changes: [...plan.changes, ...update.notices], execute: update.execute };
      }
      case 'tiktok_update_ad': {
        const [ad] = await this.owned(op.accountId, 'ad', [String(p.ad_id)]);
        if (String(ad!.adgroup_id) !== p.ad_group_id) throw new AdportError('INVALID_INPUT', 'tiktok: ad does not belong to the selected ad group');
        const { ad_group_id, ...fields } = p;
        ids = [String(p.ad_id)]; name = ad!.ad_name;
        // Without patch_update TikTok replaces the whole ad and clears what is left out, and patch_update does not take a landing page.
        if (p.landing_page_url !== undefined && !isSmartPlus(ad!)) throw new AdportError('INVALID_INPUT', 'tiktok: TikTok cannot change only the landing page of an ad in a manual campaign. Create a new ad with tiktok_create_ads and pause this one');
        if (isSmartPlus(ad!)) { path = 'smart_plus/ad/update'; body = { advertiser_id: op.accountId, smart_plus_ad_id: p.ad_id, ...await this.smartPlusAdChange(op.accountId, ad!, p, notes) }; break; }
        path = 'ad/update'; body = { advertiser_id: op.accountId, adgroup_id: ad_group_id, patch_update: true, creatives: [fields] };
        break;
      }
      case 'tiktok_update_targeting':
      case 'tiktok_set_ad_group_budget':
      case 'tiktok_set_ad_group_bidding': {
        const group = String(p.ad_group_id), [current] = await this.owned(op.accountId, 'adgroup', [group]), smart = isSmartPlus(current!);
        if (op.tool === 'tiktok_update_targeting' && smart) {
          const update = await targetingUpdate(this.client, op.accountId, group, p.targeting as Row, p.targeting_optimization_mode as string | undefined);
          return { summary: `Change targeting of TikTok ad group "${current!.adgroup_name ?? group}"`, changes: update.changes, budgetDeltas, coercions, execute: async () => { await this.client.post('smart_plus/adgroup/update', { advertiser_id: op.accountId, adgroup_id: group, ...update.body }); return [group]; } };
        }
        if (p.targeting_optimization_mode) throw new AdportError('INVALID_INPUT', 'tiktok: targeting_optimization_mode works only in Upgraded Smart+ campaigns');
        const fields = op.tool === 'tiktok_update_targeting' ? p.targeting as Row : Object.fromEntries(Object.entries(p).filter(([key]) => key !== 'ad_group_id'));
        if (fields.budget !== undefined && current!.budget_mode === 'BUDGET_MODE_INFINITE') throw new AdportError('INVALID_INPUT', `tiktok: ad group ${group} has no budget of its own; change the campaign budget with tiktok_set_budget`);
        for (const key of ['budget', 'bid_price', 'conversion_bid_price']) if (fields[key] !== undefined) {
          if (current![key] === undefined || !Number.isFinite(Number(current![key]))) throw new AdportError('INVALID_INPUT', `tiktok: current ${key} is unavailable; cannot policy-check the change`);
          budgetDeltas.push({ target: `ad group ${p.ad_group_id} ${key === 'budget' ? budgetLabel(current!.budget_mode) : key}`, fromMicros: Math.round(Number(current![key]) * 1_000_000), toMicros: Math.round(Number(fields[key]) * 1_000_000) });
        }
        name = current!.adgroup_name;
        if (smart && op.tool === 'tiktok_set_ad_group_bidding') notes.push('! TikTok applies this to every ad group in the campaign.');
        if (!smart) {
          const update = this.groupUpdate(op.accountId, current!, fields);
          return { summary: operationSummary('TikTok', op, name), changes: [`~ POST /adgroup/update ${JSON.stringify(update.body)}`, ...update.notices], budgetDeltas, coercions, execute: update.execute };
        }
        path = 'smart_plus/adgroup/update'; body = { advertiser_id: op.accountId, adgroup_id: p.ad_group_id, ...fields }; ids = [group];
        break;
      }
      case 'tiktok_set_ad_group_schedule': {
        const group = String(p.ad_group_id), [current] = await this.owned(op.accountId, 'adgroup', [group]);
        const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
        const openEnded = current!.schedule_type === 'SCHEDULE_FROM_NOW';
        const before = { start: text(current!.schedule_start_time), end: openEnded ? undefined : text(current!.schedule_end_time) };
        const start = p.start_time as string | undefined, end = p.end_time as string | null | undefined;
        if (end === null && current!.budget_mode === 'BUDGET_MODE_TOTAL') throw new AdportError('INVALID_INPUT', 'tiktok: an ad group with a total budget needs an end date');
        if (end === null && isSmartPlus(current!)) {
          const mode = current!.budget_mode === 'BUDGET_MODE_INFINITE' ? (await this.owned(op.accountId, 'campaign', [String(current!.campaign_id)]))[0]!.budget_mode : current!.budget_mode;
          if (mode !== 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET') throw new AdportError('INVALID_INPUT', 'tiktok: an Upgraded Smart+ ad group needs an end date unless its budget is a dynamic daily budget');
        }
        const type = (end === undefined ? before.end : end) ? 'SCHEDULE_START_END' : 'SCHEDULE_FROM_NOW';
        // TikTok fixes the start once it has passed, so it is sent only when the change needs it.
        const retyped = type !== current!.schedule_type, nextStart = start ?? before.start;
        if (retyped && !nextStart) throw new AdportError('PROVIDER_ERROR', 'tiktok: current start time is unavailable; provide start_time');
        const changes = scheduleChanges({ provider: 'tiktok', entity: `ad group ${group}`, active: current!.operation_status === 'ENABLE', current: before, change: { start, end }, time: value => Date.parse(`${value.replace(' ', 'T')}Z`) });
        const change = { ...(retyped ? { schedule_type: type } : {}), ...(start || retyped ? { schedule_start_time: nextStart } : {}), ...(end ? { schedule_end_time: end } : {}) };
        const plan = { summary: `Change dates of TikTok ad group "${current!.adgroup_name ?? group}" (UTC)`, budgetDeltas, coercions };
        if (isSmartPlus(current!)) return { ...plan, changes, execute: async () => { await this.client.post('smart_plus/adgroup/update', { advertiser_id: op.accountId, adgroup_id: group, ...change }); return [group]; } };
        const update = this.groupUpdate(op.accountId, current!, change);
        return { ...plan, changes: [...changes, ...update.notices], execute: update.execute };
      }
      default: throw new AdportError('PROVIDER_ERROR', `tiktok: unsupported creative tool ${op.tool}`);
    }
    return { summary: operationSummary('TikTok', op, name, count), changes: [`${op.kind === 'create' ? '+' : '~'} POST /${path} ${JSON.stringify(body)}`, ...notes], budgetDeltas, coercions, execute: async () => {
      const result = await this.client.post<Row>(path, path === 'smart_plus/adgroup/create' ? { ...body, request_id: newRequestId() } : body);
      if (op.kind !== 'create') return ids;
      const created = resourceIds(result, op.tool === 'tiktok_create_ad_group' ? 'adgroup' : 'ad');
      if (!created.length) throw new AdportError('PROVIDER_ERROR', 'tiktok: creation returned no resource IDs; read configuration before retrying');
      return created;
    } };
  }

  /** Changes a manual ad group. The settings that TikTok would reset are sent again, and everything else is compared afterwards. */
  private groupUpdate(account: string, current: Row, change: Row): { body: Row; notices: string[]; execute: () => Promise<WriteResult> } {
    const id = String(current.adgroup_id), kept: Row = {}, labels: string[] = [];
    for (const { label, fields, used } of RESET_WHEN_LEFT_OUT) {
      const again = used(current) ? fields.filter(key => !(key in change) && filled(current[key])) : [];
      for (const key of again) kept[key] = current[key];
      if (again.length) labels.push(label);
    }
    const body = { advertiser_id: account, adgroup_id: id, ...kept, ...change };
    return {
      body,
      notices: labels.length ? [`! TikTok resets settings that are left out of this request, so the current values are sent again: ${labels.join(', ')}.`] : [],
      execute: async () => {
        await this.client.post('adgroup/update', body);
        const [after] = await this.owned(account, 'adgroup', [id]).catch(() => []);
        if (!after) return { applied: true, resourceIds: [id], warnings: ['TikTok accepted the change, but the ad group could not be read again. Check its settings in TikTok.'] };
        // Without an end date TikTok sets one ten years after the start.
        const openEnded = (change.schedule_type ?? current.schedule_type) === 'SCHEDULE_FROM_NOW';
        const expected = ['modify_time', 'secondary_status', ...Object.keys(change), ...(openEnded ? ['schedule_end_time'] : [])];
        const changed = Object.keys(current).filter(key => !expected.includes(key) && JSON.stringify(after[key]) !== JSON.stringify(current[key]));
        return { applied: true, resourceIds: [id], ...(changed.length ? { warnings: [`These ad group settings read differently after the change: ${changed.join(', ')}. Check them in TikTok.`] } : {}) };
      },
    };
  }

  /** Smart+ creates one ad per request, so a refusal can leave the earlier ones in place. */
  private async createSmartPlusAds(account: string, campaign: Row, group: Row, creatives: CreativePayload[], coercions: string[], notes: string[]): Promise<WritePlan<string[] | WriteResult>> {
    const bodies = creatives.map((creative, index): Row => {
      if (creative.display_name) coercions.push(`creative[${index}].display_name left out: Upgraded Smart+ shows the name of the identity`);
      return { advertiser_id: account, ...adBody(creative, group) };
    });
    const dynamic = creatives.map(creative => needsCallToActionPortfolio(creative, campaign.objective_type));
    const offered = dynamic.some(Boolean) ? await recommendedCallsToAction(this.client, account, campaign, group) : [];
    const texts = creatives.map((creative, index): CallToAction[] | undefined => dynamic[index] ? chooseCallsToAction(offered, creative.call_to_action) : undefined);
    creatives.forEach((creative, index) => { if (!dynamic[index]) bodies[index]!.call_to_action_list = [{ call_to_action: creative.call_to_action }]; });
    return { summary: `Create ${bodies.length} TikTok Upgraded Smart+ ad(s)`, budgetDeltas: [], coercions,
      changes: [...bodies.flatMap((body, index) => [`+ POST /smart_plus/ad/create ${JSON.stringify(body)}`, ...(texts[index] ? [`+ call to action of "${body.ad_name}": ${texts[index]!.length > 1 ? 'TikTok chooses per viewer from ' : ''}${texts[index]!.map(item => `"${item.asset_content.trim()}"`).join(', ')}`] : [])]), ...notes],
      execute: async () => {
        const created: string[] = [], portfolios = new Map<string, string>();
        for (const [index, body] of bodies.entries()) try {
          const content = texts[index], key = JSON.stringify(content);
          if (content && !portfolios.has(key)) portfolios.set(key, await createCallToActionPortfolio(this.client, account, content));
          const result = await this.client.post<Row>('smart_plus/ad/create', content ? { ...body, ad_configuration: { ...body.ad_configuration as Row | undefined, call_to_action_id: portfolios.get(key) } } : body);
          if (!validId(result.smart_plus_ad_id)) throw new AdportError('PROVIDER_ERROR', 'tiktok: creation returned no ad ID; read the ads before retrying');
          created.push(String(result.smart_plus_ad_id));
        } catch (error) {
          if (!created.length) throw error;
          return { applied: true, resourceIds: created, details: { stopped_at: { ad_name: body.ad_name, reason: (error as Error).message } }, warnings: [`${created.length} of ${bodies.length} ads were created. TikTok did not confirm ad ${index + 1}, and the ads after it were not sent. The reason is listed under stopped_at.`] };
        }
        return created;
      } };
  }

  /** TikTok replaces each supplied list as a whole, so media can be exchanged only when the ad has a single creative. */
  private async smartPlusAdChange(account: string, ad: Row, change: Row, notes: string[]): Promise<Row> {
    const infos = creativeInfos(ad), texts = adTexts(ad), fromPost = infos.some(info => info.tiktok_item_id);
    if (change.ad_text !== undefined && fromPost) throw new AdportError('INVALID_INPUT', 'tiktok: this ad uses the text of its TikTok post');
    // ads.tiktok.com/help/article/account-suspensions, read 2026-12-25.
    if (change.landing_page_url !== undefined) notes.push('! TikTok names changed landing pages as a common reason for suspending ad accounts. If this ad has already run, a new ad is safer.');
    if (change.ad_text !== undefined && texts.length > 1) notes.push(`! The new text replaces all ${texts.length} texts of this ad.`);
    const body: Row = { ...(change.ad_name === undefined ? {} : { ad_name: change.ad_name }), ...(change.ad_text === undefined ? {} : { ad_text_list: [{ ad_text: change.ad_text }] }), ...(change.landing_page_url === undefined ? {} : { landing_page_url_list: [{ landing_page_url: change.landing_page_url }] }) };
    if (change.video_id === undefined && change.image_ids === undefined) return body;
    const [info] = infos;
    if (infos.length !== 1 || fromPost) throw new AdportError('INVALID_INPUT', `tiktok: this ad ${fromPost ? 'uses a TikTok post' : `has ${infos.length} creatives`}, so its media cannot be exchanged here; create a new ad or edit it in TikTok Ads Manager`);
    const media = await this.withCover(account, { video_id: change.video_id as string | undefined, image_ids: change.image_ids as string[] | undefined }), video = info!.ad_format === 'SINGLE_VIDEO';
    if (Boolean(media.video_id) && !video || video && media.image_ids!.length !== 1) throw new AdportError('INVALID_INPUT', `tiktok: this is a ${video ? 'video ad; image_ids takes one cover image' : 'carousel; change it with image_ids'}`);
    // The profile, the label for AI-generated content, a smart thumbnail and the name of a carousel are part of the creative and would be lost if they were left out.
    const labelled = info!.aigc_disclosure_type === 'SELF_DISCLOSURE';
    const fields = ['ad_format', 'identity_type', 'identity_id', 'identity_authorized_bc_id', 'video_info', 'music_info', ...(labelled ? ['aigc_disclosure_type'] : []), ...(info!.thumbnail_mode === 'AUTOMATIC' ? ['thumbnail_mode'] : []), ...(video ? [] : ['material_name'])];
    const kept = Object.fromEntries(fields.filter(key => filled(info![key]) && info![key] !== '0').map(key => [key, info![key]]));
    if (labelled) notes.push('! The ad keeps its label for AI-generated content. If the new media is not AI-generated, turn the label off in TikTok Ads Manager.');
    return { ...body, creative_list: [{ creative_info: { ...kept, ...(media.video_id ? { video_info: { video_id: media.video_id } } : {}), image_info: media.image_ids!.map(web_uri => ({ web_uri })) } }] };
  }

  private async upload(op: WriteOperation, type: 'image' | 'video'): Promise<WritePlan<string[] | WriteResult>> {
    const file = await this.media.read(op.payload as unknown as MediaSource, { maxBytes: (type === 'image' ? 10 : 100) * 1024 * 1024, contentTypes: type === 'image' ? ['image/jpeg', 'image/png'] : ['video/mp4', 'video/quicktime'] });
    const signature = createHash('md5').update(file.bytes).digest('hex');
    return { summary: `Upload TikTok ${type} ${file.name} (${file.bytes.byteLength} bytes)`, changes: [`+ ${type} SHA-256=${file.sha256}; advertiser=${op.accountId}`], coercions: [], budgetDeltas: [], execute: async () => {
      const form = new FormData(); form.append('advertiser_id', op.accountId); form.append('file_name', file.name); form.append('upload_type', 'UPLOAD_BY_FILE'); form.append(`${type}_signature`, signature); form.append(`${type}_file`, new Blob([file.bytes], { type: file.contentType }), file.name);
      const result = await this.client.postMultipart<Row>(`file/${type}/ad/upload`, form), ids = resourceIds(result, type);
      if (!ids.length) throw new AdportError('PROVIDER_ERROR', 'tiktok: upload returned no media ID; inspect the asset library before retrying');
      return ids;
    } };
  }
}

/** Whether more pages follow this one. */
export function truncated(data: { list?: unknown[]; page_info?: PageInfo }, input: Omit<Page, 'account_id'>): boolean { return data.page_info?.total_page !== undefined ? input.page < data.page_info.total_page : data.page_info?.total_number !== undefined ? input.page * input.page_size < data.page_info.total_number : (data.list?.length ?? 0) >= input.page_size; }
/** Rows of ad/get name the ad differently for whole ads and for the creatives inside them. */
function smartPlusAdId(row: Row): string { return String(row.smart_plus_ad_id ?? row.ad_id_v2); }
const list = (value: unknown): Row[] => Array.isArray(value) ? value as Row[] : [];
const creativeInfos = (row: Row): Row[] => list(row.creative_list).flatMap(item => item.creative_info ? [item.creative_info as Row] : []);
const landingPages = (row: Row): unknown[] => list(row.landing_page_url_list).map(item => item.landing_page_url);
function adTexts(row: Row): string[] { return (isSmartPlus(row) ? list(row.ad_text_list).map(item => item.ad_text) : [row.ad_text]).filter((text): text is string => typeof text === 'string'); }
function safeUrl(value: unknown): string[] { try { const url = new URL(String(value)); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? [url.toString()] : []; } catch { return []; } }
function resourceIds(value: unknown, kind: 'ad' | 'adgroup' | 'image' | 'video'): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap(item => resourceIds(item, kind)))];
  if (!value || typeof value !== 'object') return [];
  return [...new Set(Object.entries(value).flatMap(([key, item]) => key === `${kind}_id` || key === `${kind}_ids` ? (Array.isArray(item) ? item.filter(validId).map(String) : validId(item) ? [String(item)] : []) : resourceIds(item, kind)))];
}
function validId(value: unknown): value is string | number { return typeof value === 'string' && value.length > 0 || typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }

export const budgetLabel = (mode: unknown) => mode === 'BUDGET_MODE_DAY' || mode === 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET' ? 'daily budget' : mode === 'BUDGET_MODE_TOTAL' ? 'total budget' : 'budget';
