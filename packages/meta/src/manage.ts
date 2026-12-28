import { AdportError, asRecord as object, canonicalHash, concernsNext, guardedWriteTool, invalid, scheduleChanges, showTime, type AnyToolDefinition, type ReviewField, type WriteOperation, type WritePreview } from '@adport/core';
import { z } from 'zod';
import { creationFailure, isUnclear, LOOK_FIRST, MetaGraphClient, normalizeAccountId, withinEditLimit, type Row } from './client.js';
import { CENTS_TO_MICROS, count, inParallel, type WritePlan } from './plan.js';
import { accountTimeZone, checkSchedule, time, type Schedule } from './schedule.js';

type Level = 'campaign' | 'ad_set' | 'ad';
const id = z.string().regex(/^\d+$/), name = z.string().trim().min(1).max(400);
const text = (value: unknown): string => typeof value === 'string' ? value : '';

const LEVELS = {
  campaign: { label: 'campaign', payload: 'campaign_id', copied: 'copied_campaign_id', edge: 'campaigns', fields: 'id,account_id,name,status,effective_status,objective,daily_budget,lifetime_budget' },
  ad_set: { label: 'ad set', payload: 'ad_set_id', copied: 'copied_adset_id', edge: 'adsets', fields: 'id,account_id,name,status,effective_status,campaign_id,daily_budget,lifetime_budget,start_time,end_time' },
  ad: { label: 'ad', payload: 'ad_id', edge: 'ads', fields: 'id,account_id,name,status,effective_status,campaign_id,adset_id' },
} as const;
/** What the advertiser can choose for an ad besides its name and status. */
const AD_SETTINGS = ['conversion_domain', 'creative_asset_groups_spec', 'ad_schedule_start_time', 'ad_schedule_end_time'];

/** What a copy takes over and an edit could change between preview and approval. */
const COPIED_FIELDS: Record<Level, string> = {
  campaign: `${LEVELS.campaign.fields},bid_strategy,spend_cap`,
  ad_set: `${LEVELS.ad_set.fields},targeting,optimization_goal,billing_event,bid_strategy,bid_amount,bid_constraints,promoted_object`,
  ad: `${LEVELS.ad.fields},creative{id},tracking_specs,${AD_SETTINGS.join(',')}`,
};

/** One approval must stay reviewable, and hosted requests end after five minutes. */
const MAX_COPIES = 50;
const MAX_LISTED = 500;
const FINISH_WITHIN_MS = 180_000;

/**
 * Rename, reschedule, copy and delete. Contracts checked on 2026-12-23 against the campaign, ad set and ad references,
 * their /copies edges and Meta's Business SDK, and with a paused campaign in a live account. Deletions and copies of
 * campaigns and ad sets have no dry run at Meta.
 */
export class MetaManagementService {
  constructor(private readonly client: MetaGraphClient) {}

  supports(tool: string): boolean { return /^meta_(?:duplicate_(?:campaign|ad_set|ad)|delete_(?:campaign|ad_set|ad)|update_(?:campaign|ad_set)|set_ad_set_schedule)$/.test(tool); }

  plan(op: WriteOperation): Promise<WritePlan> {
    const act = normalizeAccountId(op.accountId);
    if (op.tool === 'meta_set_ad_set_schedule') return this.planSchedule(act, text(op.payload.ad_set_id), op.payload as Schedule);
    const [, action, level] = /^meta_(duplicate|delete|update)_(campaign|ad_set|ad)$/.exec(op.tool) as unknown as [string, string, Level];
    if (action === 'delete') return this.planDelete(act, level, text(op.payload[LEVELS[level].payload]));
    if (action === 'update') return this.planRename(act, level, text(op.payload[LEVELS[level].payload]), text(op.payload.name));
    return this.planDuplicate(act, level, op.payload as DuplicatePayload);
  }

  async owned(act: string, level: Level, objectId: string, fields: string = LEVELS[level].fields): Promise<Row> {
    const { label } = LEVELS[level];
    if (!/^\d+$/.test(objectId)) invalid(`Meta ${label} IDs are numeric.`);
    const row = await this.client.get<Row>(objectId, { fields }).catch(error => {
      if (error instanceof AdportError && /nonexisting field/i.test(error.message)) return invalid(`${objectId} is not a Meta ${label}.`);
      throw error;
    });
    if (text(row.id) !== objectId || normalizeAccountId(text(row.account_id)) !== act) invalid(`This Meta ${label} does not belong to the selected ad account.`);
    // Meta usually refuses fields of another type. When it leaves them out instead, a wrong ID must still not pass.
    if (level === 'campaign' ? !text(row.objective) : !text(row.campaign_id) || level === 'ad' && !text(row.adset_id)) invalid(`${objectId} is not a Meta ${label}.`);
    if (['DELETED', 'ARCHIVED'].includes(text(row.status))) invalid(`Meta ${label} "${text(row.name) || objectId}" is already ${text(row.status).toLowerCase()}.`);
    return row;
  }

  /** Meta leaves deleted and archived objects out unless a request asks for them. */
  private async within(act: string, parent: 'campaign' | 'ad_set', parentId: string, level: 'ad_set' | 'ad', limit: number, fields: string = LEVELS[level].fields): Promise<Row[]> {
    const rows = await this.client.getPaged<Row>(`act_${act}/${LEVELS[level].edge}`, {
      fields, limit: '100', filtering: JSON.stringify([{ field: parent === 'campaign' ? 'campaign.id' : 'adset.id', operator: 'EQUAL', value: parentId }]),
    }, limit);
    const key = parent === 'campaign' ? 'campaign_id' : 'adset_id';
    if (rows.some(row => !/^\d+$/.test(text(row.id)) || normalizeAccountId(text(row.account_id)) !== act || text(row[key]) !== parentId)) throw new AdportError('PROVIDER_ERROR', 'Meta returned objects outside the requested scope.');
    return rows;
  }

  // ---- rename and reschedule -------------------------------------------------

  private async planRename(act: string, level: Level, objectId: string, name: string): Promise<WritePlan> {
    const { label } = LEVELS[level], current = await this.owned(act, level, objectId), before = text(current.name);
    return this.edit(act, label, objectId, before || objectId, { name }, {
      summary: `Rename ${label} "${before || objectId}"`, changes: [`~ ${label} ${objectId} Name: ${before} → ${name}`], fieldChanges: [{ field: 'Name', before, after: name }], notes: [],
    });
  }

  private async planSchedule(act: string, objectId: string, { start_time, end_time }: Schedule): Promise<WritePlan> {
    const current = await this.owned(act, 'ad_set', objectId), title = text(current.name) || objectId;
    const budget = budgetOf(current), active = text(current.status) === 'ACTIVE', before = { start: text(current.start_time) || null, end: text(current.end_time) || null };
    if (end_time === null && budget?.kind === 'lifetime') invalid('An ad set with a lifetime budget needs an end date.');
    if (end_time && Date.parse(end_time) <= Date.now()) invalid('end_time is in the past.');
    const changes = scheduleChanges({ provider: 'meta', entity: `ad set ${objectId}`, active, current: before, change: { start: start_time, end: end_time } });
    const zone = await accountTimeZone(this.client, act), shown = (value?: string | null) => value ? showTime(value, zone) : 'None';
    const warnings = changes.filter(line => line.startsWith('! ')).map(line => line.slice(2));
    const later = end_time !== undefined && before.end && (end_time === null || Date.parse(end_time) > Date.parse(before.end));
    return this.edit(act, 'ad set', objectId, title, {
      ...(start_time === undefined ? {} : { start_time }),
      // Meta's documented value for "no end date" is 0.
      ...(end_time === undefined ? {} : { end_time: end_time ?? 0 }),
    }, {
      summary: `Change dates of ad set "${title}"`, changes,
      fieldChanges: [...(start_time === undefined ? [] : [{ field: 'Start', before: shown(before.start), after: shown(start_time) }]), ...(end_time === undefined ? [] : [{ field: 'End', before: shown(before.end), after: shown(end_time) }])],
      notes: [...warnings, ...(!warnings.length && active && later && budget?.kind === 'daily' ? [`This ad set is on. It keeps using its daily budget ${end_time ? 'until the new end' : 'with no end date'}.`] : []), `Times are in the ad account's time zone (${zone}).`],
    });
  }

  private edit(act: string, label: string, objectId: string, subject: string, fields: Row, preview: { summary: string; changes: string[]; fieldChanges: NonNullable<WritePreview['fieldChanges']>; notes: string[] }): WritePlan {
    return {
      ...preview, coercions: [], budgetDeltas: [], edit: true,
      review: { provider: 'meta', accountId: act, kind: 'update', title: `Update ${label}`, subject, fields: preview.fieldChanges.map(({ field, before, after }) => ({ label: field, before, after })), notices: preview.notes },
      execute: async validateOnly => {
        await this.client.post(objectId, { ...fields, ...(validateOnly ? { execution_options: ['validate_only'] } : {}) });
        return [objectId];
      },
    };
  }

  // ---- delete ----------------------------------------------------------------

  private async planDelete(act: string, level: Level, objectId: string): Promise<WritePlan> {
    const { label } = LEVELS[level], current = await this.owned(act, level, objectId), title = text(current.name) || objectId;
    const [adSets, ads] = await Promise.all([
      level === 'campaign' ? this.within(act, 'campaign', objectId, 'ad_set', MAX_LISTED) : [],
      level === 'ad' ? [] : this.within(act, level, objectId, 'ad', MAX_LISTED),
    ]);
    const size = (rows: Row[]) => rows.length < MAX_LISTED ? String(rows.length) : `${MAX_LISTED} or more`;
    const fields: ReviewField[] = [{ label: 'Status', after: words(text(current.effective_status) || text(current.status)) },
      ...(level === 'campaign' ? [{ label: 'Ad sets deleted with it', after: size(adSets) }] : []), ...(level === 'ad' ? [] : [{ label: 'Ads deleted with it', after: size(ads) }])];
    const notices = [`This cannot be undone. Pause the ${label} instead if you may need it again.`, ...(text(current.effective_status) === 'ACTIVE' ? [`This ${label} is on. Deleting it stops its delivery.`] : [])];
    const warnings: string[] = [];
    let left = 0;
    return {
      summary: `Permanently delete ${label} "${title}"`,
      changes: [`- ${label} ${objectId} "${title}" (${text(current.effective_status) || text(current.status)})`, ...(level === 'campaign' ? [`- ${size(adSets)} ad sets`] : []), ...(level === 'ad' ? [] : [`- ${size(ads)} ads`])],
      coercions: [], budgetDeltas: [], serverValidated: false,
      // More ad sets or ads, or a campaign that was turned on since the preview, needs a new approval.
      fingerprint: canonicalHash([current.status, current.effective_status, ...[adSets, ads].map(rows => rows.map(row => text(row.id)).sort())]),
      review: { provider: 'meta', accountId: act, kind: 'remove', title: `Delete ${label}`, subject: title, fields, notices },
      execute: async () => {
        await this.remove(objectId, label);
        // Nothing is delivered anymore. Meta deletes the ads of an ad set, but kept listing the ad sets of a deleted campaign as paused.
        const deadline = Date.now() + FINISH_WITHIN_MS;
        await inParallel(adSets, async row => {
          try { if (Date.now() < deadline) { await this.remove(text(row.id), 'ad set'); return; } } catch { /* counted below */ }
          left++;
        });
        if (left || adSets.length >= MAX_LISTED) warnings.push(`The campaign is deleted, but ${left ? `${left} of its ${count(adSets.length, 'ad set')}` : 'some of its ad sets'} may still appear in lists. They cannot deliver.`);
        return [objectId];
      },
      resultWarnings: () => warnings,
    };
  }

  private async remove(objectId: string, label: string): Promise<void> {
    const result = await this.client.delete<{ success?: boolean }>(objectId);
    if (result.success === false) throw new AdportError('PROVIDER_ERROR', `Meta did not confirm that the ${label} was deleted.`);
  }

  // ---- copy --------------------------------------------------------------------

  private async planDuplicate(act: string, level: Level, payload: DuplicatePayload): Promise<WritePlan> {
    const { label, payload: key } = LEVELS[level], sourceId = text(payload[key as 'campaign_id']);
    const source = await this.owned(act, level, sourceId, COPIED_FIELDS[level]), title = text(source.name) || sourceId, copyName = payload.name ?? `${title} - Copy`;
    const include = level === 'ad' ? undefined : payload.include ?? 'ads', notices: string[] = [];
    const [adSets, ads] = await Promise.all([
      level === 'campaign' && include !== 'campaign' ? this.within(act, 'campaign', sourceId, 'ad_set', MAX_COPIES + 1, COPIED_FIELDS.ad_set) : [],
      include === 'ads' ? this.within(act, level as 'campaign' | 'ad_set', sourceId, 'ad', MAX_COPIES + 1, COPIED_FIELDS.ad) : [],
    ]);
    if (1 + adSets.length + ads.length > MAX_COPIES) invalid(`One approval copies up to ${MAX_COPIES} objects, and this ${label} has more. Leave out the ads or ad sets with include, or copy its ad sets one by one.`);

    const target: Row = {};
    if (level === 'ad_set') {
      const own = payload.campaign_id === undefined || payload.campaign_id === text(source.campaign_id);
      const campaign = await this.owned(act, 'campaign', payload.campaign_id ?? text(source.campaign_id));
      target.campaign_id = text(campaign.id);
      if (!own) {
        const original = await this.owned(act, 'campaign', text(source.campaign_id));
        if (text(original.objective) !== text(campaign.objective)) invalid(`An ad set only fits into a campaign with the same objective (${text(original.objective)}). Campaign "${text(campaign.name)}" has ${text(campaign.objective)}.`);
        if (Boolean(budgetOf(campaign)) === Boolean(budgetOf(source))) invalid(budgetOf(source)
          ? `Campaign "${text(campaign.name)}" has its own budget, so an ad set with a budget does not fit into it. Create the ad set there without one instead.`
          : `Campaign "${text(campaign.name)}" has no budget, and neither has this ad set. Create the ad set there with a budget instead.`);
      }
      if (text(campaign.status) === 'ACTIVE') notices.push(`Campaign "${text(campaign.name)}" is on. The copy starts delivering as soon as you turn it on.`);
    }
    if (level === 'ad') {
      const adSet = await this.owned(act, 'ad_set', payload.ad_set_id ?? text(source.adset_id));
      target.adset_id = text(adSet.id);
      if (text(adSet.id) !== text(source.adset_id)) notices.push(`The copy goes into ad set "${text(adSet.name)}".`);
    }

    // Every ad set keeps its dates unless new ones are given. Dates in the past would make Meta refuse the copy halfway.
    const scheduled = level === 'ad_set' ? [source] : adSets, given = payload.start_time !== undefined || payload.end_time !== undefined;
    for (const adSet of scheduled) {
      const lifetime = budgetOf(adSet)?.kind === 'lifetime', end = payload.end_time === undefined ? text(adSet.end_time) || null : payload.end_time;
      if (payload.end_time === undefined && end && Date.parse(end) <= Date.now()) invalid(`Ad set "${text(adSet.name)}" has already ended. Pass start_time and end_time for the copy${lifetime ? '' : ', or end_time null for no end date'}.`);
      checkSchedule({ start_time: payload.start_time ?? (text(adSet.start_time) || undefined), end_time: end }, lifetime);
    }
    if (given && !scheduled.length) invalid('There is no ad set to copy, so start_time and end_time do not apply.');
    const zone = given ? await accountTimeZone(this.client, act) : '';
    const times: ReviewField[] = [...(payload.start_time ? [{ label: 'Start', after: `${showTime(payload.start_time, zone)} (${zone})` }] : []),
      ...(payload.end_time === undefined ? [] : [{ label: 'End', after: payload.end_time ? `${showTime(payload.end_time, zone)} (${zone})` : 'No end date' }])];

    const amounts = [source, ...adSets].flatMap((row, index) => amountsOf(row).map(amount => ({ ...amount, inside: index ? text(row.name) : undefined })));
    const budgetDeltas: WritePreview['budgetDeltas'] = amounts.map(({ what, kind, micros, inside }) => ({ target: `${inside === undefined ? `new ${label}` : 'copied ad set'} "${inside ?? copyName}" ${what}`, kind, toMicros: micros }));
    const below = adSets.length + ads.length;
    notices.unshift(below ? `The new ${label} starts paused, so nothing is delivered until you turn it on. What is inside keeps its on or off setting.` : `The new ${label} starts paused.`);
    if (level !== 'ad') notices.push('Meta does not check these copies in advance. If a part cannot be copied, the result lists it.');

    const created: { ad_sets: Row[]; ads: Row[]; failed: Row[]; root?: string } = { ad_sets: [], ads: [], failed: [] };
    const warnings: string[] = [];
    return {
      summary: `Copy ${label} "${title}" to "${copyName}" (PAUSED)`,
      changes: [`+ ${label} "${copyName}" from ${sourceId}, status PAUSED`, ...(Object.values(target).length ? [`+ into ${level === 'ad' ? 'ad set' : 'campaign'} ${Object.values(target)[0]}`] : []),
        ...adSets.map(row => `+ ad set "${text(row.name)}" from ${text(row.id)}, status ${text(row.status)}`), ...ads.map(row => `+ ad "${text(row.name)}" from ${text(row.id)}, status ${text(row.status)}`), ...times.map(({ label: when, after }) => `+ ${when.toLowerCase()} ${after}`)],
      coercions: [], budgetDeltas, serverValidated: level === 'ad',
      // A change to the original after the preview needs a new approval.
      fingerprint: canonicalHash([source, ...[adSets, ads].map(rows => [...rows].sort((a, b) => text(a.id) < text(b.id) ? -1 : 1))].flat().map(({ effective_status: _delivery, ...row }) => ({ ...row, tracking_specs: ownTracking(row) }))),
      review: { provider: 'meta', accountId: act, kind: 'create', title: `Copy ${label}`, subject: copyName, notices, fields: [
        { label: 'Copy of', after: title },
        ...amounts.map(({ what, micros, inside }): ReviewField => ({ label: `${what.charAt(0).toUpperCase()}${what.slice(1)}${inside === undefined ? '' : ` of "${inside}"`}`, after: micros, format: 'money' })),
        ...(level === 'campaign' ? [{ label: 'Ad sets', after: String(adSets.length) }] : []), ...(level === 'ad' ? [] : [{ label: 'Ads', after: String(ads.length) }]), ...times,
      ] },
      execute: async validateOnly => {
        if (level === 'ad') {
          const copied = await this.copyAd(act, source, text(target.adset_id), copyName, 'PAUSED', validateOnly);
          if (copied) created.root = copied;
          return copied ? [copied] : [];
        }
        const deadline = Date.now() + FINISH_WITHIN_MS, dates: Row = { ...(payload.start_time !== undefined ? { start_time: payload.start_time } : {}), ...(payload.end_time !== undefined ? { end_time: payload.end_time ?? 0 } : {}) };
        const root = created.root = await this.copy(level, sourceId, { ...target, ...(level === 'ad_set' ? dates : {}), status_option: 'PAUSED', rename_options: rename(title, copyName) });
        try { await this.confirmPaused(root, copyName); } catch (error) {
          // Children keep their on setting, so they only go into a parent that is known to be paused.
          warnings.push(`The new ${label} exists, but its name and paused status could not be confirmed.${below ? ' Its ad sets and ads were not copied.' : ''} Check it in Ads Manager.`);
          created.failed.push({ type: level, id: root, message: error instanceof AdportError ? error.message : 'Meta did not confirm this copy.' });
          return [root];
        }
        const parents = new Map<string, string>(level === 'ad_set' ? [[sourceId, root]] : []);
        const run = async (kind: 'ad_set' | 'ad', rows: Row[], place: (row: Row) => Row | undefined) => {
          let inARow = 0;
          await inParallel(rows, async row => {
            const into = place(row), entry = { type: kind, source_id: text(row.id), name: text(row.name) };
            if (!into) { created.failed.push({ ...entry, message: 'Its ad set was not copied.' }); return; }
            const stop = inARow >= 3 ? 'Skipped because three copies in a row failed.' : Date.now() > deadline ? 'Skipped because the copy took too long.' : undefined;
            if (stop) { created.failed.push({ ...entry, message: stop }); return; }
            try {
              const copied = kind === 'ad' ? await this.copyAd(act, row, text(into.adset_id), text(row.name), text(row.status) === 'ACTIVE' ? 'ACTIVE' : 'PAUSED')
                : await this.copy(kind, text(row.id), { ...into, status_option: 'INHERITED_FROM_SOURCE', rename_options: { rename_strategy: 'NO_RENAME' } });
              inARow = 0;
              if (kind === 'ad_set') parents.set(text(row.id), copied);
              created[kind === 'ad_set' ? 'ad_sets' : 'ads'].push({ source_id: text(row.id), id: copied, name: text(row.name) });
            } catch (error) {
              const missing = { ...entry, message: creationFailure(error, LEVELS[kind].label) };
              created.failed.push(missing);
              inARow = concernsNext(error, isUnclear(missing)) ? inARow + 1 : 0;
            }
          });
        };
        await run('ad_set', adSets, () => ({ campaign_id: root, ...dates }));
        await run('ad', ads, row => { const adSet = parents.get(text(row.adset_id)); return adSet ? { adset_id: adSet } : undefined; });
        const missing = (kind: string) => created.failed.filter(item => item.type === kind).length;
        const parts = [...(missing('ad_set') ? [`${missing('ad_set')} of ${count(adSets.length, 'ad set')}`] : []), ...(missing('ad') ? [`${missing('ad')} of ${count(ads.length, 'ad')}`] : [])];
        const unclear = created.failed.filter(isUnclear).length;
        if (parts.length) warnings.push(`Not copied: ${parts.join(' and ')}. The reasons are in the result.${unclear ? ` Meta may have copied ${unclear} of them anyway. Check Ads Manager first.` : ''} Copy them into the new ${label} one by one, or delete it and start again.`);
        return [root, ...created.ad_sets, ...created.ads].map(item => typeof item === 'string' ? item : text(item.id));
      },
      resultDetails: () => ({ [key]: created.root, name: copyName, status: 'PAUSED', ...(adSets.length ? { ad_sets: created.ad_sets } : {}), ...(ads.length ? { ads: created.ads } : {}), ...(created.failed.length ? { failed: created.failed } : {}) }),
      resultWarnings: () => warnings,
    };
  }

  /**
   * Meta documents POST /{ad_id}/copies, but refused it for a live ad on 2026-12-23 ("Unsupported request - method type:
   * post"), also as part of a deep copy. A new ad with the same creative keeps the post with its likes and comments.
   */
  private async copyAd(act: string, source: Row, adSetId: string, name: string, status: 'ACTIVE' | 'PAUSED', validateOnly = false): Promise<string> {
    const creative = text(object(source.creative).id);
    if (!creative) invalid(`Meta returned no creative for ad "${text(source.name)}".`);
    const tracking = ownTracking(source);
    const kept = Object.fromEntries(AD_SETTINGS.flatMap(key => source[key] ? [[key, source[key]]] : []));
    const result = await this.client.post<Row>(`act_${act}/ads`, { name, adset_id: adSetId, creative: { creative_id: creative }, status, ...(tracking.length ? { tracking_specs: tracking } : {}), ...kept, ...(validateOnly ? { execution_options: ['validate_only'] } : {}) });
    if (!validateOnly && !/^\d+$/.test(text(result.id))) throw new AdportError('PROVIDER_ERROR', `Meta did not return the ID of the copied ad. ${LOOK_FIRST}`);
    return text(result.id);
  }

  private async copy(level: 'campaign' | 'ad_set', sourceId: string, fields: Row): Promise<string> {
    const result = await this.client.post<Row>(`${sourceId}/copies`, fields), copied = text(result[LEVELS[level].copied]);
    if (!/^\d+$/.test(copied)) throw new AdportError('PROVIDER_ERROR', `Meta did not return the ID of the copied ${LEVELS[level].label}. ${LOOK_FIRST}`);
    return copied;
  }

  private async confirmPaused(copyId: string, copyName: string): Promise<void> {
    const current = await this.client.get<Row>(copyId, { fields: 'id,name,status' });
    if (text(current.name) === copyName && text(current.status) === 'PAUSED') return;
    await withinEditLimit(() => this.client.post(copyId, { name: copyName, status: 'PAUSED' }));
  }
}

/** Meta adds its own tracking to every ad. Only what names a pixel, an app or a data set is a choice of the advertiser. */
const ownTracking = (ad: Row): unknown[] => (Array.isArray(ad.tracking_specs) ? ad.tracking_specs : []).filter(spec => ['fb_pixel', 'application', 'dataset'].some(key => key in object(spec)));
const words = (status: string) => status.charAt(0) + status.slice(1).toLowerCase().replaceAll('_', ' ');

/** Meta reports the budget type that is not used as "0". */
function budgetOf(row: Row): { kind: 'daily' | 'lifetime'; cents: number } | undefined {
  const daily = Number(row.daily_budget), lifetime = Number(row.lifetime_budget);
  return lifetime > 0 ? { kind: 'lifetime', cents: lifetime } : daily > 0 ? { kind: 'daily', cents: daily } : undefined;
}

/** The budget and the bid that a copy takes over. */
function amountsOf(row: Row) {
  const budget = budgetOf(row), bid = Number(row.bid_amount ?? 0);
  return [
    ...(budget ? [{ what: `${budget.kind} budget`, kind: budget.kind === 'daily' ? 'daily' as const : 'total' as const, micros: budget.cents * CENTS_TO_MICROS }] : []),
    ...(bid > 0 ? [{ what: row.bid_strategy === 'COST_CAP' ? 'cost per result' : 'bid', kind: 'bid' as const, micros: bid * CENTS_TO_MICROS }] : []),
  ];
}

/** Meta builds names only from a prefix and a suffix. Any other name is set after the copy. */
function rename(from: string, to: string): Row {
  const at = to.indexOf(from), prefix = to.slice(0, Math.max(at, 0)), suffix = to.slice(at + from.length);
  if (at < 0 || !prefix && !suffix) return { rename_strategy: 'NO_RENAME' };
  return { rename_strategy: 'ONLY_TOP_LEVEL_RENAME', ...(prefix ? { rename_prefix: prefix } : {}), ...(suffix ? { rename_suffix: suffix } : {}) };
}

type DuplicatePayload = Schedule & { campaign_id?: string; ad_set_id?: string; ad_id?: string; name?: string; include?: 'campaign' | 'ad_sets' | 'ad_set' | 'ads' };

const dates = {
  start_time: time.optional().describe('New start for the copied ad sets, ISO 8601 with offset'),
  end_time: time.nullable().optional().describe('New end for the copied ad sets; null for no end date'),
};

export function metaManagementTools(): AnyToolDefinition[] {
  const write = (toolName: string, kind: 'create' | 'update' | 'remove', description: string, payload: z.ZodObject<z.ZodRawShape>) =>
    guardedWriteTool({ name: toolName, namespace: 'meta', provider: 'meta', kind, description, payload, destructive: kind !== 'create' });
  return [
    write('meta_update_campaign', 'update', 'Rename a Meta campaign. Status and budgets have their own tools.', z.object({ campaign_id: id, name })),
    write('meta_update_ad_set', 'update', 'Rename a Meta ad set. Dates, budget, bidding, targeting and status have their own tools. What an ad set optimizes for cannot be changed; create a new one instead.', z.object({ ad_set_id: id, name })),
    write('meta_set_ad_set_schedule', 'update', 'Change ad set start/end times without changing its status. Meta keeps delivery dates on ad sets, not campaigns. Omitted fields stay unchanged; end_time null removes the end date of an ad set with a daily budget. The start is fixed once the ad set has started.',
      z.object({ ad_set_id: id, start_time: time.optional().describe('ISO 8601 with UTC offset, e.g. 2027-01-10T00:00:00+01:00'), end_time: time.nullable().optional().describe('ISO 8601 with UTC offset, or null for no end date') })
        .refine(value => value.start_time !== undefined || value.end_time !== undefined, 'Provide start_time or end_time')),
    write('meta_duplicate_campaign', 'create', 'Copy a Meta campaign with its ad sets and ads, up to 50 objects. The copy is paused; what is inside keeps its on or off setting, budgets, targeting and creatives.',
      z.object({ campaign_id: id, name: name.describe('Name of the new campaign'), include: z.enum(['campaign', 'ad_sets', 'ads']).default('ads').describe('How deep to copy: only the campaign, with ad sets, or with ad sets and ads'), ...dates })),
    write('meta_duplicate_ad_set', 'create', 'Copy a Meta ad set with its ads, in the same campaign or into another one with the same objective. The copy is paused. Use it to test another audience or budget.',
      z.object({ ad_set_id: id, campaign_id: id.optional().describe('Campaign for the copy; the same one when omitted'), name: name.optional().describe('Defaults to the old name with "- Copy"'), include: z.enum(['ad_set', 'ads']).default('ads').describe('Copy only the ad set, or its ads as well'), ...dates })),
    write('meta_duplicate_ad', 'create', 'Copy a Meta ad with its creative, in the same ad set or into another one. The copy is paused.',
      z.object({ ad_id: id, ad_set_id: id.optional().describe('Ad set for the copy; the same one when omitted'), name: name.optional().describe('Defaults to the old name with "- Copy"') })),
    write('meta_delete_campaign', 'remove', 'Permanently delete a Meta campaign with all its ad sets and ads. Prefer pausing when the user may need it again.', z.object({ campaign_id: id })),
    write('meta_delete_ad_set', 'remove', 'Permanently delete a Meta ad set with all its ads. Prefer pausing when the user may need it again.', z.object({ ad_set_id: id })),
    write('meta_delete_ad', 'remove', 'Permanently delete a Meta ad. Its creative stays in the library.', z.object({ ad_id: id })),
  ];
}
