import { createHash } from 'node:crypto';
import { AdportError, concernsNext, invalid } from './errors.js';
import { canonicalize } from './policy/engine.js';
import { namedResources } from './policy/failure.js';
import { followWrite } from './policy/write-outcome.js';
import type { WriteOperation, WritePreview, WriteResult } from './provider.js';
import type { ReviewField } from './tools/review.js';

export type CopyLevel = 'campaign' | 'ad_group' | 'ad';

/** An existing campaign, ad group or ad, read from the platform. */
export interface CopySource {
  id: string;
  name: string;
  /** Its own on or off setting. */
  active: boolean;
  parentId?: string;
  /** `label` tells several bids of one object apart. */
  budgets?: Array<{ kind: 'daily' | 'total' | 'bid'; label?: string; micros: number; currency?: string }>;
  /** Only where this level has dates of its own. ISO 8601; end null when it runs without an end. */
  schedule?: { start?: string; end?: string | null };
  /** What the copy cannot take over, or what the user should know. Shown before approval. */
  notices?: string[];
  /** Children that the platform creates with this object, also when nothing inside is to be copied. */
  included?: Array<{ level: 'ad_group' | 'ad'; source: CopySource }>;
  /** Everything the create request sends besides name, parent, status and dates. */
  settings: Record<string, unknown>;
}

export interface CopyInto {
  name: string;
  parentId?: string;
  active: boolean;
  /** Undefined: start as soon as it is turned on. Never in the past. */
  start?: string;
  end?: string | null;
}

/** How one ad account of a platform reads and creates what can be copied. */
export interface CopyTarget {
  platform: string;
  /** The levels this platform has, in its own words, such as "ad squad". */
  labels: Partial<Record<CopyLevel, string>>;
  /** Fails for an object of another account and for a deleted one. */
  read(level: CopyLevel, id: string, parents: { campaignId?: string; adGroupId?: string }): Promise<CopySource>;
  /** Direct children that are not deleted. Never more than limit. */
  children(level: 'campaign' | 'ad_group', source: CopySource, limit: number): Promise<Array<{ level: 'ad_group' | 'ad'; source: CopySource }>>;
  /** Checks that the copy fits into another parent. The parent belongs to the account and is not deleted. Returns what the user should know. */
  fits?(level: 'ad_group' | 'ad', source: CopySource, parent: CopySource): Promise<string[] | void> | string[] | void;
  /** Checks one part with its final dates before approval, so nothing is refused that could have been known. */
  check?(level: CopyLevel, source: CopySource, into: Omit<CopyInto, 'parentId'>): void;
  /** Levels without a paused state, such as posts on X. */
  alwaysOn?: readonly CopyLevel[];
  /** Creates one object and returns its ID. */
  create(level: CopyLevel, source: CopySource, into: CopyInto): Promise<string>;
}

export interface CopyRequest {
  campaign_id?: string; ad_group_id?: string; ad_id?: string;
  to_campaign_id?: string; to_ad_group_id?: string;
  name?: string; include?: 'nothing' | 'ad_groups' | 'ads'; start_time?: string; end_time?: string | null;
}

/** One approval must stay reviewable, and hosted requests end after five minutes. */
const MAX_COPIES = 50, FINISH_WITHIN_MS = 180_000;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const count = (size: number, label: string) => `${size} ${label}${size === 1 ? '' : 's'}`;
const BUDGETS = { daily: 'daily budget', total: 'total budget', bid: 'bid' } as const;

interface Node { level: CopyLevel; source: CopySource; children: Node[]; into: CopyInto }

export async function planCopy(target: CopyTarget, level: CopyLevel, op: WriteOperation): Promise<WritePreview & { execute(): Promise<WriteResult> }> {
  const input = op.payload as CopyRequest, { platform, labels } = target, label = labels[level];
  if (!label) invalid(`${platform} has no ${level.replace('_', ' ')}s to copy.`);
  const parents = { campaignId: input.campaign_id, adGroupId: input.ad_group_id }, id = level === 'campaign' ? input.campaign_id! : level === 'ad_group' ? input.ad_group_id! : input.ad_id!;
  const source = await target.read(level, id, parents), name = input.name ?? `${source.name} - Copy`, notices: string[] = [];

  let parentId = source.parentId, parent: CopySource | undefined;
  if (level !== 'campaign') {
    const above: CopyLevel = level === 'ad' && labels.ad_group ? 'ad_group' : 'campaign', chosen = above === 'campaign' ? input.to_campaign_id : input.to_ad_group_id;
    if (above === 'campaign' ? input.to_ad_group_id : level === 'ad' && input.to_campaign_id && !input.to_ad_group_id) invalid(`Name the ${labels[above]} for the copy with to_${above}_id.`);
    parentId = chosen ?? source.parentId;
    parent = await target.read(above, parentId!, { campaignId: input.to_campaign_id ?? input.campaign_id });
    notices.push(...await target.fits?.(level, source, parent) ?? []);
    if (parent.active && !target.alwaysOn?.includes(level)) notices.push(`${capital(labels[above]!)} "${parent.name}" is on. The copy can start running as soon as you turn it on.`);
  }

  const start = input.start_time, end = input.end_time, now = Date.now();
  if (start !== undefined && Date.parse(start) <= now) invalid('start_time is in the past.');
  if (end && Date.parse(end) <= now) invalid('end_time is in the past.');
  let total = 0, scheduled = 0;
  const build = async (at: CopyLevel, from: CopySource, into: { name: string; active: boolean; parentId?: string }): Promise<Node> => {
    if (++total > MAX_COPIES) invalid(`One approval copies up to ${MAX_COPIES} objects, and this ${label} has more. Leave out the ads with include, or copy its parts one by one.`);
    const dates: Pick<CopyInto, 'start' | 'end'> = {};
    if (from.schedule) {
      scheduled++;
      const ends = end === undefined ? from.schedule.end : end, starts = start ?? (from.schedule.start && Date.parse(from.schedule.start) > now ? from.schedule.start : undefined);
      if (end === undefined && ends && Date.parse(ends) <= now) invalid(`${capital(labels[at]!)} "${from.name}" has already ended. Pass a later end_time for the copy.`);
      if (starts && ends && Date.parse(ends) <= Date.parse(starts)) invalid(`${capital(labels[at]!)} "${from.name}" would end before it starts. Pass a later end_time for the copy.`);
      if (starts !== undefined) dates.start = starts;
      if (ends !== undefined) dates.end = ends;
    }
    target.check?.(at, from, { name: into.name, active: into.active, ...dates });
    const deeper = at !== 'ad' && (input.include ?? 'ads') !== 'nothing' && !(input.include === 'ad_groups' && (at === 'ad_group' || !labels.ad_group));
    const below = deeper ? await target.children(at, from, MAX_COPIES + 1 - total) : from.included ?? [], children: Node[] = [];
    for (const child of below) children.push(await build(child.level, child.source, { name: child.source.name, active: child.source.active }));
    return { level: at, source: from, children, into: { ...into, ...dates } };
  };
  const root = await build(level, source, { name, active: false, ...(parentId === undefined || level === 'campaign' ? {} : { parentId }) });
  if ((start !== undefined || end !== undefined) && !scheduled) invalid(`${platform} keeps no dates on what is copied here, so start_time and end_time do not apply.`);

  if (level === 'campaign' && input.include === 'ad_groups' && !labels.ad_group) notices.push(`On ${platform}, include "ad_groups" copies only the settings of the campaign and nothing inside.`);

  const paused = !target.alwaysOn?.includes(level), all: Node[] = [], collect = (node: Node) => { all.push(node); node.children.forEach(collect); };
  collect(root);
  const inside = all.slice(1), at = (wanted: CopyLevel) => inside.filter(node => node.level === wanted);
  if (paused) notices.unshift(inside.length ? `The new ${label} starts paused, so nothing runs until you turn it on. What is inside keeps its on or off setting.` : `The new ${label} starts paused.`);
  notices.push(...new Set(all.flatMap(node => node.source.notices ?? [])));
  if (inside.length) notices.push('If a part cannot be copied, the result lists it.');
  // Everything that is taken over, so a change to the original after the preview needs a new approval.
  const fingerprint = createHash('sha256').update(JSON.stringify(canonicalize(all.map(({ level: at, source: { id, name, active, parentId, schedule, settings } }) => [at, id, name, active, parentId, schedule, settings])))).digest('hex');
  const when = (iso: string) => iso.replace('.000', ''), money = (node: Node) => (node.source.budgets ?? []).map(budget => ({ label: BUDGETS[budget.kind], ...budget }));

  return {
    summary: `Copy ${platform} ${label} "${source.name}" to "${name}"${paused ? ' (paused)' : ''}`,
    changes: [
      `+ ${label} "${name}" from ${source.id}${paused ? ', paused' : ''}${parentId && level !== 'campaign' ? `, in ${parentId}` : ''}`,
      ...inside.map(node => `+ ${labels[node.level]} "${node.source.name}" from ${node.source.id}, ${node.source.active || target.alwaysOn?.includes(node.level) ? 'on' : 'paused'}`),
      ...(start === undefined ? [] : [`+ start ${start}`]), ...(end === undefined ? [] : [`+ end ${end ?? 'none'}`]),
    ],
    coercions: [], serverValidated: false, fingerprint,
    budgetDeltas: all.flatMap((node, index) => money(node).map(({ kind, label: what, micros, currency }) => ({ target: `${index ? 'copied' : 'new'} ${labels[node.level]} "${index ? node.source.name : name}" ${what}`, kind, toMicros: micros, ...(currency ? { currency } : {}) }))),
    review: {
      provider: op.provider, accountId: op.accountId, kind: 'create', title: `Copy ${label}`, subject: name, notices,
      fields: [
        { label: 'Copy of', after: source.name }, ...(parent && parentId !== source.parentId ? [{ label: capital(labels[level === 'ad' && labels.ad_group ? 'ad_group' : 'campaign']!), after: parent.name }] : []),
        ...all.flatMap((node, index) => money(node).map(({ label: what, micros, currency }): ReviewField => ({ label: `${capital(what)}${index ? ` of "${node.source.name}"` : ''}`, after: micros, format: 'money', ...(currency ? { currency } : {}) }))),
        ...(level === 'campaign' && labels.ad_group ? [{ label: `${capital(labels.ad_group)}s`, after: String(at('ad_group').length) }] : []), ...(level !== 'ad' && labels.ad ? [{ label: `${capital(labels.ad)}s`, after: String(at('ad').length) }] : []),
        ...(root.into.start ?? start ? [{ label: 'Start', after: when((root.into.start ?? start)!) }] : []), ...(end === undefined ? root.into.end ? [{ label: 'End', after: when(root.into.end) }] : [] : [{ label: 'End', after: end ? when(end) : 'No end date' }]),
      ],
    },
    notes: [`${platform} cannot check a copy in advance. It decides when you approve.`],
    execute: async () => {
      const deadline = Date.now() + FINISH_WITHIN_MS, created: Array<{ level: CopyLevel; id: string; source_id: string; name: string }> = [], failed: Array<{ level: CopyLevel; source_id: string; name: string; message: string }> = [];
      const newId = await target.create(level, source, root.into);
      let unclear = 0;
      // Counted per level: ads that fail say nothing about the next ad group.
      const inARow = { campaign: 0, ad_group: 0, ad: 0 };
      const copyInside = async (node: Node, above: string | undefined): Promise<void> => {
        for (const child of node.children) {
          const entry = { level: child.level, source_id: child.source.id, name: child.source.name };
          const stop = above === undefined ? `Its ${labels[node.level]} was not copied.` : inARow[child.level] >= 3 ? 'Skipped because three copies in a row failed.' : Date.now() > deadline ? 'Skipped because the copy took too long.' : undefined;
          let copied: string | undefined;
          if (stop) failed.push({ ...entry, message: stop });
          else {
            const unconfirmed = followWrite();
            try {
              copied = await target.create(child.level, child.source, { ...child.into, parentId: above! });
              inARow[child.level] = 0;
              created.push({ level: child.level, id: copied, source_id: child.source.id, name: child.source.name });
            } catch (error) {
              const reason = error instanceof AdportError ? error : undefined, open = !reason || reason.code === 'PROVIDER_ERROR' && unconfirmed(), named = namedResources(error).length > 0;
              inARow[child.level] = concernsNext(error, open) ? inARow[child.level] + 1 : 0;
              if (open || named) unclear++;
              // An error that names the new object already says what is wrong with it.
              failed.push({ ...entry, message: `${open && !named ? 'This copy may exist. ' : ''}${reason?.message ?? `${platform} did not confirm it.`}` });
            }
          }
          await copyInside(child, copied);
        }
      };
      await copyInside(root, newId);
      const missing = (['ad_group', 'ad'] as const).flatMap(kind => { const lost = failed.filter(item => item.level === kind).length; return lost ? [`${lost} of ${count(at(kind).length, labels[kind]!)}`] : []; });
      return {
        applied: true, resourceIds: [newId, ...created.map(item => item.id)],
        details: { [`${level}_id`]: newId, name, ...(paused ? { status: 'paused' } : {}), ...(created.length ? { copied: created } : {}), ...(failed.length ? { failed } : {}) },
        ...(missing.length ? { warnings: [`Not copied: ${missing.join(' and ')}. The reasons are in the result.${unclear ? ` ${unclear} of them may exist all the same, so check ${platform} first.` : ''} Copy them into the new ${label} one by one, or delete it and start again.`] } : {}),
      };
    },
  };
}
