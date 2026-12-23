import { createHash } from 'node:crypto';
import { renamePreview, AdportError, creativeStatusAction, scheduleChanges, type Creative, type MediaResolver, type MediaSource, type WriteGuard, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import type { z } from 'zod';
import type { groupPayload } from './creative-tools.js';
import type { TikTokClient } from './client.js';

type Row = Record<string, unknown>;
type PageInfo = { total_page?: number; total_number?: number };
interface Page { account_id: string; page: number; page_size: number }
interface List { list?: Row[]; page_info?: PageInfo }
interface Plan { summary: string; changes: string[]; coercions: string[]; budgetDeltas: WritePreview['budgetDeltas']; execute: () => Promise<string[] | WriteResult> }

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

  async ads(input: Page & { ad_group_ids?: string[]; ad_ids?: string[] }) {
    const data = await this.client.get<List>('ad/get', { advertiser_id: input.account_id, filtering: { ...(input.ad_group_ids ? { adgroup_ids: input.ad_group_ids } : {}), ...(input.ad_ids ? { ad_ids: input.ad_ids } : {}) }, page: input.page, page_size: input.page_size });
    const creatives: Creative[] = (data.list ?? []).map(row => {
      if (row.advertiser_id !== undefined && String(row.advertiser_id) !== input.account_id) throw new AdportError('PROVIDER_ERROR', 'tiktok: ad response belongs to another advertiser');
      const id = String(row.ad_id), group = String(row.adgroup_id ?? ''), status = String(row.operation_status ?? row.secondary_status ?? '');
      const args = { account_id: input.account_id, ad_group_id: group, ad_id: id };
      return { id, name: String(row.ad_name ?? id), account_id: input.account_id, provider: 'tiktok', type: String(row.ad_format ?? 'TIKTOK_AD'), status,
        ...(row.campaign_id ? { campaign_id: String(row.campaign_id) } : {}), ...(group ? { ad_group_id: group } : {}), headlines: [], descriptions: typeof row.ad_text === 'string' ? [row.ad_text] : [], landing_urls: safeUrl(row.landing_page_url),
        media: [...safeUrl(row.video_url).filter(url => url.startsWith('https:')).map(url => ({ type: 'video' as const, url })), ...safeUrl(row.image_url).filter(url => url.startsWith('https:')).map(url => ({ type: 'image' as const, url }))],
        actions: status === 'DELETE' ? [] : [
          ...(['ENABLE', 'DISABLE'].includes(status) ? [creativeStatusAction('tiktok_set_ad_status', { account_id: input.account_id, ad_ids: [id] }, status, ['ENABLE', 'DISABLE'])] : []),
          ...(group ? [{ label: 'Edit ad copy', tool: 'tiktok_update_ad', arguments: args, fields: [{ key: 'ad_name', label: 'Ad name', type: 'text' as const, value: String(row.ad_name ?? ''), max_length: 512 }, ...(!row.tiktok_item_id && typeof row.ad_text === 'string' ? [{ key: 'ad_text', label: 'Ad text', type: 'text' as const, value: row.ad_text, max_length: 100 }] : [])] }] : []),
        ],
      };
    });
    return { creatives, ads: data.list ?? [], page_info: data.page_info, truncated: truncated(data, input) };
  }

  private async owned(account: string, entity: 'campaign' | 'adgroup' | 'ad', ids: string[]): Promise<Row[]> {
    const key = `${entity}_id`;
    const data = await this.client.get<List>(`${entity}/get`, { advertiser_id: account, filtering: { [`${entity}_ids`]: ids }, page: 1, page_size: Math.max(ids.length, 100) });
    return ids.map(id => {
      const row = data.list?.find(row => String(row[key]) === id);
      if (!row || (row.advertiser_id !== undefined && String(row.advertiser_id) !== account) || row.operation_status === 'DELETE' || String(row.secondary_status ?? '').endsWith('_DELETE')) throw new AdportError('INVALID_INPUT', `tiktok: ${entity} ${id} was not found in the selected advertiser`);
      return row;
    });
  }

  async plan(op: WriteOperation, guard: WriteGuard): Promise<Plan> {
    const p = op.payload;
    const coercions: string[] = [], budgetDeltas: WritePreview['budgetDeltas'] = [];
    let path: string, body: Row, ids: string[] = [];
    const paused = (value: unknown, label: string) => { if (guard.forcePausedCreation && value !== 'DISABLE') { coercions.push(`${label}.operation_status coerced to DISABLE by policy (paused_creation)`); return 'DISABLE'; } return value ?? 'DISABLE'; };
    if (op.tool === 'tiktok_upload_image' || op.tool === 'tiktok_upload_video') return this.upload(op, op.tool.endsWith('_image') ? 'image' : 'video');
    switch (op.tool) {
      case 'tiktok_create_ad_group': {
        const value = p as z.infer<typeof groupPayload>;
        await this.owned(op.accountId, 'campaign', [value.campaign_id]);
        const { targeting, ...fields } = value;
        path = 'adgroup/create'; body = { ...fields, ...targeting, advertiser_id: op.accountId, operation_status: paused(value.operation_status, 'adgroup') };
        for (const field of ['budget', 'bid_price', 'conversion_bid_price'] as const) if (value[field] !== undefined) budgetDeltas.push({ target: `new ad group "${value.adgroup_name}" ${field === 'budget' ? budgetLabel(value.budget_mode) : field}`, toMicros: Math.round(value[field]! * 1_000_000) });
        break;
      }
      case 'tiktok_create_ads': {
        const group = String(p.ad_group_id); await this.owned(op.accountId, 'adgroup', [group]);
        path = 'ad/create'; body = { advertiser_id: op.accountId, adgroup_id: group, creatives: (p.creatives as Row[]).map((creative, index) => ({ ...creative, operation_status: paused(creative.operation_status, `creative[${index}]`) })) };
        break;
      }
      case 'tiktok_set_ad_group_status':
      case 'tiktok_set_ad_status': {
        const entity = op.tool === 'tiktok_set_ad_status' ? 'ad' : 'adgroup';
        ids = p[entity === 'ad' ? 'ad_ids' : 'ad_group_ids'] as string[];
        const current = await this.owned(op.accountId, entity, ids);
        return { summary: `Set ${ids.length} TikTok ${entity}(s) → ${p.operation_status}`, changes: current.map(row => `~ ${row[`${entity}_id`]} status ${row.operation_status ?? 'unknown'} → ${p.operation_status}`), budgetDeltas, coercions, execute: async () => { await this.client.post(`${entity}/status/update`, { advertiser_id: op.accountId, [`${entity}_ids`]: ids, operation_status: p.operation_status, ...(entity === 'adgroup' ? { allow_partial_success: false } : {}) }); return ids; } };
      }
      case 'tiktok_delete_entity': {
        // POST /{campaign,adgroup,ad}/status/update/ with operation_status DELETE; v1.3 has no separate delete endpoint.
        const entity = p.entity === 'ad_group' ? 'adgroup' : p.entity as 'campaign' | 'ad', label = String(p.entity).replace('_', ' '), id = String(p.resource_id);
        const [current] = await this.owned(op.accountId, entity, [id]);
        if (isSmartPlus(current!)) throw new AdportError('INVALID_INPUT', `tiktok: ${label} ${id} belongs to an Upgraded Smart+ campaign; delete it in TikTok Ads Manager`);
        const name = String(current![`${entity}_name`] ?? id), children = { campaign: 'All its ad groups and ads are deleted too.', adgroup: 'All its ads are deleted too.', ad: undefined }[entity];
        return { summary: `Permanently delete TikTok ${label} "${name}"`, budgetDeltas, coercions,
          changes: [`- ${label} ${id} "${name}" (${current!.operation_status ?? current!.secondary_status ?? 'status unknown'})`, ...(children ? [`! ${children}`] : []), '! TikTok cannot restore it. Reports leave out deleted items unless you filter for them.'],
          execute: async () => { await this.client.post(`${entity}/status/update`, { advertiser_id: op.accountId, [`${entity}_ids`]: [id], operation_status: 'DELETE' }); return [id]; } };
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
        // adgroup/update is documented as a full replacement. Hours and languages left out mean "no limit", so both are sent again,
        // and everything else is compared afterwards.
        const kept = Object.fromEntries(['dayparting', 'languages'].filter(key => (current![key] as string | string[] | null | undefined)?.length).map(key => [key, current![key]]));
        return { ...plan, execute: async () => {
          await this.client.post('adgroup/update', { ...fields, ...kept });
          const [after] = await this.owned(op.accountId, entity, [id]);
          const changed = Object.keys(current!).filter(key => !['adgroup_name', 'modify_time', 'secondary_status'].includes(key) && JSON.stringify(after![key]) !== JSON.stringify(current![key]));
          return { applied: true, resourceIds: [id], ...(changed.length ? { warnings: [`These ad group settings read differently after the rename: ${changed.join(', ')}. Check them in TikTok.`] } : {}) };
        } };
      }
      case 'tiktok_update_ad': {
        const [ad] = await this.owned(op.accountId, 'ad', [String(p.ad_id)]);
        if (String(ad!.adgroup_id) !== p.ad_group_id) throw new AdportError('INVALID_INPUT', 'tiktok: ad does not belong to the selected ad group');
        await this.owned(op.accountId, 'adgroup', [String(p.ad_group_id)]);
        const { ad_group_id, ...fields } = p;
        path = 'ad/update'; body = { advertiser_id: op.accountId, adgroup_id: ad_group_id, patch_update: true, creatives: [fields] }; ids = [String(p.ad_id)];
        break;
      }
      case 'tiktok_update_targeting':
      case 'tiktok_set_ad_group_budget':
      case 'tiktok_set_ad_group_bidding': {
        const [current] = await this.owned(op.accountId, 'adgroup', [String(p.ad_group_id)]);
        const fields = op.tool === 'tiktok_update_targeting' ? p.targeting as Row : Object.fromEntries(Object.entries(p).filter(([key]) => key !== 'ad_group_id'));
        for (const key of ['budget', 'bid_price', 'conversion_bid_price']) if (fields[key] !== undefined) {
          if (current![key] === undefined || !Number.isFinite(Number(current![key]))) throw new AdportError('INVALID_INPUT', `tiktok: current ${key} is unavailable; cannot policy-check the change`);
          budgetDeltas.push({ target: `ad group ${p.ad_group_id} ${key === 'budget' ? budgetLabel(current!.budget_mode) : key}`, fromMicros: Math.round(Number(current![key]) * 1_000_000), toMicros: Math.round(Number(fields[key]) * 1_000_000) });
        }
        path = 'adgroup/update'; body = { advertiser_id: op.accountId, adgroup_id: p.ad_group_id, ...fields }; ids = [String(p.ad_group_id)];
        break;
      }
      case 'tiktok_set_ad_group_schedule': {
        const group = String(p.ad_group_id), [current] = await this.owned(op.accountId, 'adgroup', [group]);
        const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
        const openEnded = current!.schedule_type === 'SCHEDULE_FROM_NOW';
        const before = { start: text(current!.schedule_start_time), end: openEnded ? undefined : text(current!.schedule_end_time) };
        const start = p.start_time as string | undefined, end = p.end_time as string | null | undefined;
        if (end === null && current!.budget_mode === 'BUDGET_MODE_TOTAL') throw new AdportError('INVALID_INPUT', 'tiktok: an ad group with a total budget needs an end date');
        const type = (end === undefined ? before.end : end) ? 'SCHEDULE_START_END' : 'SCHEDULE_FROM_NOW';
        // TikTok fixes the start once it has passed, so it is sent only when the change needs it.
        const retyped = type !== current!.schedule_type, nextStart = start ?? before.start;
        if (retyped && !nextStart) throw new AdportError('PROVIDER_ERROR', 'tiktok: current start time is unavailable; provide start_time');
        const changes = scheduleChanges({ provider: 'tiktok', entity: `ad group ${group}`, active: current!.operation_status === 'ENABLE', current: before, change: { start, end }, time: value => Date.parse(`${value.replace(' ', 'T')}Z`) });
        body = { advertiser_id: op.accountId, adgroup_id: group, ...(retyped ? { schedule_type: type } : {}), ...(start || retyped ? { schedule_start_time: nextStart } : {}), ...(end ? { schedule_end_time: end } : {}) };
        return { summary: `Change dates of TikTok ad group "${current!.adgroup_name ?? group}" (UTC)`, changes, budgetDeltas, coercions, execute: async () => { await this.client.post('adgroup/update', body); return [group]; } };
      }
      default: throw new AdportError('PROVIDER_ERROR', `tiktok: unsupported creative tool ${op.tool}`);
    }
    return { summary: `TikTok ${op.tool.replace(/^tiktok_/, '').replaceAll('_', ' ')}`, changes: [`${op.kind === 'create' ? '+' : '~'} POST /${path} ${JSON.stringify(body)}`], budgetDeltas, coercions, execute: async () => {
      const result = await this.client.post<Row>(path, body);
      if (op.kind !== 'create') return ids;
      const created = resourceIds(result, path === 'adgroup/create' ? 'adgroup' : 'ad');
      if (!created.length) throw new AdportError('PROVIDER_ERROR', 'tiktok: creation returned no resource IDs; read configuration before retrying');
      return created;
    } };
  }

  private async upload(op: WriteOperation, type: 'image' | 'video'): Promise<Plan> {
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

function truncated(data: List, input: Page): boolean { return data.page_info?.total_page !== undefined ? input.page < data.page_info.total_page : data.page_info?.total_number !== undefined ? input.page * input.page_size < data.page_info.total_number : (data.list?.length ?? 0) >= input.page_size; }
function isSmartPlus(row: Row): boolean { return String(row.campaign_automation_type ?? '').startsWith('UPGRADED_SMART_PLUS'); }
function safeUrl(value: unknown): string[] { try { const url = new URL(String(value)); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? [url.toString()] : []; } catch { return []; } }
function resourceIds(value: unknown, kind: 'ad' | 'adgroup' | 'image' | 'video'): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap(item => resourceIds(item, kind)))];
  if (!value || typeof value !== 'object') return [];
  return [...new Set(Object.entries(value).flatMap(([key, item]) => key === `${kind}_id` || key === `${kind}_ids` ? (Array.isArray(item) ? item.filter(validId).map(String) : validId(item) ? [String(item)] : []) : resourceIds(item, kind)))];
}
function validId(value: unknown): value is string | number { return typeof value === 'string' && value.length > 0 || typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }

export const budgetLabel = (mode: unknown) => mode === 'BUDGET_MODE_DAY' || mode === 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET' ? 'daily budget' : mode === 'BUDGET_MODE_TOTAL' ? 'total budget' : 'budget';
