import { createHash } from 'node:crypto';
import { isRecord } from '../json.js';
import type { WriteOperation, WritePreview } from '../provider.js';

export interface ReviewField {
  label: string;
  before?: unknown;
  after: unknown;
  format?: 'money' | 'text';
  currency?: string;
}

export interface WriteReview {
  provider: string;
  accountId: string;
  kind: WriteOperation['kind'];
  title: string;
  subject?: string;
  fields: ReviewField[];
  notices: string[];
}

const spaced = (value: string) => value.replace(/([a-z])([A-Z])(?=[a-z])/g, (_, before: string, after: string) => `${before} ${after.toLowerCase()}`)
  .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ').replace(/\s+/g, ' ');
/** Names in quotes stay as people wrote them. Only the platform's field names around them become words. */
function words(value: string): string {
  const start = value.search(/["“]/), end = Math.max(value.lastIndexOf('"'), value.lastIndexOf('”'));
  return (start >= 0 && end > start ? spaced(value.slice(0, start)) + value.slice(start, end + 1) + spaced(value.slice(end + 1)) : spaced(value)).trim();
}
/** A platform's field name in words, such as `dailyBudget` as "Daily budget". */
export const fieldLabel = (value: string) => { const text = words(value); return text.charAt(0).toUpperCase() + text.slice(1); };
const operationWords = (op: Pick<WriteOperation, 'tool' | 'provider'>) => op.tool.replace(new RegExp(`^${op.provider}_`), '').replace('adsquad', 'ad_squad');
/** One sentence for a change whose tool has no wording of its own, such as `Create TikTok ad "Spring"`.
 * `name` is the current name of the item, or the new name when the tool creates it. */
export function operationSummary(platform: string, op: WriteOperation, name: unknown = op.kind === 'create' ? op.payload.name : undefined, count = 1): string {
  const [verb = '', ...rest] = operationWords(op).split('_'), { payload } = op;
  const aspect = verb !== 'create' && /^(?:status|budget|bidding|bid|targeting)$/.test(rest.at(-1) ?? '') ? rest.pop() : undefined;
  let entity = rest.join(' ') || (payload.ad_squad_id ? 'ad squad' : 'ad group');
  if (entity === 'entity') entity = words(String(payload.entity)).replace('adsquad', 'ad squad').replace(/s$/, '');
  entity = count > 1 ? `${count} ${platform} ${entity.replace(/s?$/, 's')}` : `${platform} ${entity.replace(/([^s])s$/, '$1')}`;
  const quoted = count === 1 && typeof name === 'string' && name ? ` "${name}"` : '';
  return aspect ? `Change ${aspect} of ${entity}${quoted}` : `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${entity}${quoted}`;
}
const routing = /^(provider|account_id|pending_operation_id|project_id|campaign_id|ad_group_id|ad_set_id|object_id|advertiser_id|organization_id|service|resource|method|path|endpoint|update_mask)$/i;
const budget = /^(?:(?:daily|total|lifetime|shared)[_ ]?)?(?:budget|budget_amount|amount_micros|dailyBudget\.value)(?:[_ ]?(?:micros|cents|amount|value))?$/i;
const status = /^(?:status|entity_status|configured_status|operation_status|delivery)$/i;
const secret = /(?:access_token|refresh_token|authorization|password|client_secret|private_key)/i;
const binding = /^expected_.*hash$/i;
const identifiers = /^(?:records(?:_v2|_sha256)?|user_data|user_identifiers|identifiers|users|hashes|emails?|email_address|email_sha256|maid_sha256|phone_numbers?|caller_id|hashed_(?:email|phone_number|pinner_id|first_name|last_name|street_address)|external_id|ip_address|user_agent|aaid|idfa)$/i;

function reviewValue(value: unknown, adjustedStatus: boolean, key = ''): unknown {
  if (value !== undefined && identifiers.test(key)) {
    const digest = createHash('sha256').update(JSON.stringify(value)).digest('hex');
    return `Protected data (${Array.isArray(value) ? `${value.length} records` : '1 value'}; SHA-256 ${digest})`;
  }
  if (typeof value === 'string' && (/^data:/.test(value) || /base64|file_content|image_data/i.test(key))) return `Attached content (${value.length} characters)`;
  if (Array.isArray(value)) return value.map(item => reviewValue(item, adjustedStatus));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !secret.test(key) && !binding.test(key) && !(adjustedStatus && status.test(key)))
    .map(([key, item]) => [key, reviewValue(item, adjustedStatus, key)]));
  return value;
}

function flatten(value: Record<string, unknown>, prefix = ''): ReviewField[] {
  return Object.entries(value).flatMap(([key, item]): ReviewField[] => {
    if (item === undefined || secret.test(key)) return [];
    // A platform often repeats the parent in the child, such as bidStrategy.bidStrategyType.
    const parent = prefix.slice(prefix.lastIndexOf('.') + 1);
    const path = !prefix ? key : key.toLowerCase().startsWith(parent.toLowerCase()) ? `${prefix.slice(0, -parent.length)}${key}` : `${prefix}.${key}`;
    if (isRecord(item)) return flatten(item, /^(fields|body|payload|update|create)$/.test(key) ? prefix : path);
    return [{ label: fieldLabel(path), after: item, ...(/(?:text|headline|description|message)$/i.test(key) ? { format: 'text' as const } : {}) }];
  });
}

const observedKey = /\b(?:status|configured_status|entity_status|operation_status|bidding_strategy|delivery|name|bid|cpc_bid_ceiling_micros|DailyBudget|dailyBudget\.value|value|startTime|endTime|start_time|end_time)(?:_\w+)?\b/i;
const whitespace = /\s/;

/** Parse one single-line `~ <subject> <key>[:] <before> → <after>` observation
 * in linear time. The first key after `~ ` names the field, also when a name
 * in brackets, such as `("Summer bid")`, contains the same word. The first arrow
 * after it splits the old and new values, and the new value is non-empty. */
export function parseObservedChange(change: string): { key: string; before: string; after: string } | undefined {
  if (change[0] !== '~' || !whitespace.test(change[1] ?? '') || /[\n\r\u2028\u2029]/.test(change)) return undefined;
  const open = change.indexOf('("'), close = change.lastIndexOf('")');
  const outside = open < close && open > 0 ? change.slice(0, open) + ' '.repeat(close + 2 - open) + change.slice(close + 2) : change;
  const key = observedKey.exec(outside.slice(2));
  if (!key) return undefined;
  let start = 2 + key.index + key[0].length;
  while (whitespace.test(change[start] ?? '')) start++;
  if (change[start] === ':') {
    start++;
    while (whitespace.test(change[start] ?? '')) start++;
  }
  const arrow = change.indexOf('→', start);
  if (arrow < 0 || arrow === change.length - 1) return undefined;
  return { key: key[0], before: change.slice(start, arrow).trim(), after: change.slice(arrow + 1).trim() };
}

const unreported = /^(?:\?|unknown|unavailable)$/i;
/** `~ ad 33 headlines ["Old"] → ["New"]` names one list. */
function listChange(change: string, start: number, arrow: number): ReviewField[] | undefined {
  const key = /([A-Za-z_]+):?\s*$/.exec(change.slice(Math.max(0, start - 100), start))?.[1];
  if (!key) return undefined;
  try {
    const [before, after] = [change.slice(start, arrow), change.slice(arrow + 1)].map(text => JSON.parse(text) as unknown);
    return Array.isArray(before) && Array.isArray(after) ? [{ label: fieldLabel(key), before: reviewValue(before, false, key), after: reviewValue(after, false, key) }] : undefined;
  } catch { return undefined; }
}

/** Compare `~ <item>: {…} → {…}` field by field. Undefined means the line holds no JSON,
 * and an empty list that its JSON cannot be compared, so no part of it passes for a value. */
function comparedFields(change: string): ReviewField[] | undefined {
  const start = change.search(/\{"|\[[{"]/);
  if (change[0] !== '~' || start < 0) return undefined;
  const parse = (text: string): Record<string, unknown> | undefined => { try { const value: unknown = JSON.parse(text); return isRecord(value) ? value : undefined; } catch { return undefined; } };
  // An arrow can also be part of a name inside the JSON.
  for (let arrow = change.indexOf('→', start), tries = 0; arrow > 0 && tries < 5; arrow = change.indexOf('→', arrow + 1), tries++) {
    const list = listChange(change, start, arrow);
    if (list) return list;
    const before = parse(change.slice(start, arrow)), next = change.indexOf('{', arrow);
    let after = before && next > 0 ? parse(change.slice(next)) : undefined;
    if (!before || !after) continue;
    const [only, ...more] = Object.keys(after);
    const inner = only && !more.length && !(only in before) ? after[only] : undefined;
    // The platform's envelope around the item, such as `adSquad`. A setting that is new keeps its name.
    if (isRecord(inner) && Object.keys(inner).some(key => key in before)) after = inner;
    const old = new Map(flatten(reviewValue(before, false) as Record<string, unknown>).map(field => [field.label, field.after]));
    return flatten(reviewValue(after, false) as Record<string, unknown>).flatMap(field => {
      const previous = old.get(field.label);
      if (JSON.stringify(previous) === JSON.stringify(field.after)) return [];
      return [{ ...field, ...(previous === undefined || previous === null ? {} : { before: previous }) }];
    });
  }
  return [];
}

/** The current values that a plan reported in its own lines. Applying compares them again,
 * also the parts of a line that the review does not show. */
export const reportedValues = (preview: WritePreview): string[] => preview.review || preview.fieldChanges ? []
  : preview.changes.flatMap(change => parseObservedChange(change)?.before ?? []).filter(before => !unreported.test(before));

/** Adapt the legacy plan's explicitly reported observations; never infer a
 * previous value from a request, a summary, or another account's object. */
function observedFields(changes: string[]): ReviewField[] {
  return changes.flatMap(change => {
    const compared = comparedFields(change);
    if (compared) return compared;
    const observed = parseObservedChange(change);
    if (!observed) return [];
    return [{ label: fieldLabel(observed.key), ...(observed.before && !unreported.test(observed.before) ? { before: observed.before } : {}), after: observed.after }];
  });
}

/** One transport-independent review for every guarded tool, including generic
 * provider writes. Providers can supply richer, observed fields in review. */
export function reviewWrite(op: WriteOperation, preview: WritePreview): WriteReview {
  if (preview.review) return preview.review;
  let title = fieldLabel(operationWords(op).replace(/^api_/, '').replace(/^(.+)_rename$/, 'rename_$1'));
  if (/_api_/.test(op.tool)) {
    const resource = op.payload.service ?? op.payload.resource ?? op.payload.edge ?? op.payload.path;
    if (typeof resource === 'string') title += ` ${resource}`;
  }
  // Tools for several levels name the level in `entity`: say "Delete ad group", not "Delete entity".
  const entity = op.tool.endsWith('_entity') && typeof op.payload.entity === 'string' ? words(op.payload.entity).replace('adsquad', 'ad squad').replace(/s$/, '') : undefined;
  if (entity) title = title.replace(/entity$/, entity);
  const target = entity && typeof op.payload.resource_id === 'string' ? 'resource_id' : ['criterion_id', 'ad_id', 'ad_group_id', 'ad_set_id', 'campaign_id', 'object_id']
    .find(key => typeof op.payload[key] === 'string');
  const subject = preview.summary.match(/"([^"]+)"/)?.[1]
    ?? (op.kind === 'create' && typeof op.payload.name === 'string' ? op.payload.name : undefined)
    ?? (target ? `${fieldLabel(entity ?? target.replace(/_id$/, ''))} ${op.payload[target]}` : undefined);
  const money: ReviewField[] = preview.budgetDeltas.map(delta => ({
    label: fieldLabel(delta.target), format: 'money',
    ...(delta.fromMicros === undefined ? {} : { before: delta.fromMicros }), after: delta.toMicros,
    ...(delta.currency ? { currency: delta.currency } : {}),
  }));
  const structured = preview.fieldChanges?.every(field => typeof field.field === 'string' && typeof field.before === 'string' && typeof field.after === 'string')
    ? preview.fieldChanges.map(field => ({ label: field.field, before: field.before, after: field.after })) : undefined;
  const observed = (structured ?? observedFields(preview.changes)).filter(field => !money.length || !budget.test(field.label));
  const adjustedStatus = preview.coercions.some(note => /status|paused|disable|draft/i.test(note));
  const original = flatten(reviewValue(op.payload, adjustedStatus) as Record<string, unknown>).filter(field => {
    const key = field.label.replaceAll(' ', '_');
    if (entity && key === 'Entity') return false;
    if (op.kind !== 'remove' && routing.test(key)) return false;
    if (money.length && budget.test(field.label.replaceAll(' ', '_'))) return false;
    if (observed.some(item => {
      const shown = item.label.toLowerCase(), asked = field.label.toLowerCase();
      return shown === asked || ((shown.endsWith(` ${asked}`) || asked.endsWith(` ${shown}`)) && JSON.stringify(item.after) === JSON.stringify(field.after));
    })) return false;
    // The provider's coercion is the authoritative final status. Never show
    // a requested ACTIVE beside a plan which will actually create PAUSED.
    if (status.test(key) && preview.coercions.some(note => /status|paused|disable|draft/i.test(note))) return false;
    return field.after !== subject || !/^(?:name|campaign name)$/i.test(field.label);
  });
  const fields = [...money, ...observed, ...original];
  if (!fields.length && op.kind === 'remove') {
    for (const change of preview.changes) if (/^-\s/.test(change)) fields.push({ label: 'Remove', after: change.slice(1).trim() });
  }
  return {
    provider: op.provider, accountId: op.accountId, kind: op.kind, title,
    ...(subject ? { subject } : {}), fields,
    notices: [...(preview.notes ?? []), ...preview.changes.filter(change => /^!\s/.test(change)).map(change => change.replace(/^!\s*/, ''))],
  };
}
