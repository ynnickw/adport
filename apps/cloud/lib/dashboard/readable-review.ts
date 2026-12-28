import type { ReviewField } from '@adport/core';
import { formatDate, formatMoney, formatNumber } from '@/components/ui/ui';
import { outsideQuotes, readableText, sentence, splitNotes, statusLabel } from './readable-summary';

export type ReadableValue = string | string[];
export interface ReadableRow { label: string; before?: ReadableValue; after: ReadableValue }
interface ReadableGroup { title: string; rows: ReadableRow[]; references: ReadableRow[] }
interface ReadableReview {
  rows: ReadableRow[];
  /** Several items of one change, such as each ad, with their own rows. */
  groups: ReadableGroup[];
  /** IDs and checksums. They complete the review, but nobody reads them first. */
  references: ReadableRow[];
  /** What the change does, when no field says it. */
  statements: string[];
  /** What the plan itself marks with an exclamation mark. */
  warnings: string[];
  notes: string[];
  /** How the platform checks and applies the change, for people who look into it. */
  technical: string[];
}
type Row = Record<string, unknown>;
type Leaf = { label: string; before?: unknown; after: unknown; format?: ReviewField['format']; currency?: string };

const isObject = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const NAME_KEYS = ['name', 'ad_name', 'adgroup_name', 'campaign_name', 'text', 'title', 'headline', 'keyword', 'term', 'Name', 'Text'];
const nameOf = (value: Row) => { const key = [...NAME_KEYS, ...('match_type' in value ? ['value'] : [])].find(key => typeof value[key] === 'string' && value[key]); return key ? { key, text: String(value[key]) } : undefined; };

/** A field name in words, with the usual spelling of short forms. */
function readableLabel(label: string): string {
  const text = label.replace(/^(?:Body|Payload|Updates?|Fields|Promoted object|Targeting(?! optimization)) (?=\S)/i, '').replace(/^Is (?=[a-z])/, '').replace(/^budget optimize on$/i, 'Campaign budget optimization').replace(/^object store url$/i, 'Store page').replace(/^(?:operation|configured|entity|intended) status$/i, 'Status').replace(/\badsquad/gi, 'ad squad').replace(/\badgroup/gi, 'ad group').replace(/\badset/gi, 'ad set')
    .replace(/\s+(?:in )?(?:local )?micros?(?: currency)?$/i, '').replace(/\bsha256\b/i, 'checksum').replace(/^adam id/i, 'App ID').replace(/([a-z])(\d)$/, '$1 $2');
  return text.split(/("[^"]*"|“[^”]*”)/).map((part, index) => index % 2 ? part : part.replace(/[A-Za-z0-9_]+/g, (token, at: number) => {
    const known = sentence(token);
    return known !== `${token.charAt(0).toUpperCase()}${token.slice(1).toLowerCase()}` ? known : at === 0 && index === 0 ? token.charAt(0).toUpperCase() + token.slice(1) : token;
  })).join('').replace(/^[a-z](?![A-Z])/, first => first.toUpperCase());
}
/** A platform's own field name, such as `lifetime_spend_limit_micros`, with spaces. Names in quotes stay as they are. */
const spacedLabel = (label: string) => /^[A-Za-z][\w.]*$/.test(label) && /_|[a-z][A-Z]/.test(label)
  ? sentenceCase(label.replace(/^Is(?=[A-Z])/, '').replace(/(?<=[a-z])Enabled$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/[_.]/g, ' ').replace(/ ([A-Z])(?=[a-z])/g, (_, letter: string) => ` ${letter.toLowerCase()}`)) : label;
const labelFor = (parent: string, key: string) => {
  const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ').toLowerCase();
  return parent ? `${parent} ${words}` : words.charAt(0).toUpperCase() + words.slice(1);
};

const written = /\b(?:names?|texts?|headlines?|titles?|descriptions?|cop(?:y|ies)|messages?|captions?|keywords?|codes?|urls?|template|suffix|path\d?|notes?|comment|body|brand|sku|currency|value|email|file|terms?|quer(?:y|ies)|search themes?)$/i;
/** Fields whose values are the platform's own constants, however it spells them. */
const constant = /\b(?:types?|fields?|mode|goal|strategy|events?|objective|placements?|positions?|platforms?|format|action|state|method|model|category|operator|operand|association|gender|criterion|dimension|classification|counting|source|level|unit)$/i;
const statusLike = /\b(?:status|statuses|delivery)$/i;
const reference = /\b(?:ids?|urns?|hash|sha[- ]?256|checksum|fingerprint|digest|resource names?|token|etag|snapshot|file path)$/i;
const opaque = (value: unknown): boolean => Array.isArray(value) ? value.length > 0 && value.every(opaque)
  : typeof value === 'number' || (typeof value === 'string' && !/\s/.test(value.trim()) && (/\d/.test(value) || /^(?:urn:|[a-f0-9-]{16,}$)/i.test(value)));

const unreadable = /^(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
const protectedData = /^Protected data \((\d+ \w+); SHA-256 [a-f0-9]{64}\)$/;
/** Constants that stay unclear when only their spelling changes. */
const MEANING: Record<string, string> = { TT_USER: 'TikTok account', BC_AUTH_TT: 'TikTok account of the Business Center', AUTH_CODE: 'Creator with an authorization code', CUSTOMIZED_USER: 'Custom name and picture' };
const SHORT = new Set(['WEB', 'APP', 'ALL', 'ANY', 'ON', 'OFF', 'LOW', 'DAY', 'NEW', 'AND', 'OR', 'NOT']);

const wallClock = (value: string) => {
  const [, day, time, zone] = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(value) ?? [];
  if (!day || Number.isNaN(Date.parse(day))) return undefined;
  const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(day));
  return !time || (time === '00:00' && !zone) ? date : `${date}, ${time}${zone ? ` UTC${zone === 'Z' ? '' : zone}` : ''}`;
};
const displayName = (type: 'region' | 'language', code: string) => { try { return new Intl.DisplayNames('en', { type, fallback: 'code' }).of(code); } catch { return undefined; } };

function scalar(label: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'None';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    if (/\b(?:time|date|at)$/i.test(label) && value > 1e9) return formatDate(new Date(value > 1e11 ? value : value * 1000));
    return /\bpercent(?:age)?$/i.test(label) ? `${formatNumber(value)}%` : String(value);
  }
  const text = String(value), isWritten = written.test(label);
  if (!isWritten) {
    if (Object.hasOwn(MEANING, text)) return MEANING[text]!;
    if (/^(?:true|false)$/i.test(text)) return text.toLowerCase() === 'true' ? 'Yes' : 'No';
    if (text === 'null' || text === '(none)') return 'None';
  }
  if (statusLike.test(label) && /^[A-Za-z_]+$/.test(text)) return statusLabel(text);
  const hidden = protectedData.exec(text);
  if (hidden) return `Customer data, not shown (${hidden[1]})`;
  if (/^[01]{336}$/.test(text)) { const slots = text.replaceAll('0', '').length; return slots === 336 ? 'All hours' : `${slots / 2} of 168 hours a week`; }
  const age = /^AGE_(?:RANGE_)?(\d+)_(\d+|UP)$/.exec(text);
  if (age) return age[2] === 'UP' || Number(age[2]) > 99 ? `${age[1]}+` : `${age[1]}–${age[2]}`;
  const date = isWritten ? undefined : wallClock(text);
  if (date) return date;
  if (/^[A-Z]{2}$/i.test(text) && /\b(?:countr(?:y|ies)|regions?|geos?|(?:geo)?locations?)(?: codes?)?$/i.test(label)) return displayName('region', text.toUpperCase()) ?? text;
  if (/^[a-z]{2}(?:[-_][A-Za-z]{2})?$/.test(text) && /\b(?:languages?|locales?)(?: codes?)?$/i.test(label)) return displayName('language', text.replace('_', '-')) ?? text;
  if (isWritten) return text;
  if (SHORT.has(text)) return sentence(text);
  if (constant.test(label) && /^(?:[A-Z][a-z]+){2,}$/.test(text) && sentence(text) !== text) return sentence(text.replace(/([a-z])([A-Z])/g, '$1_$2'));
  if (!(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(text) || (constant.test(label) && /^[a-z]+(?:_[a-z]+)+$/.test(text))) || (text.length < 4 && !text.includes('_')) || /\d{4}/.test(text)) return text;
  // The value often repeats its own field: "Budget mode: BUDGET_MODE_DAY".
  const words = text.split('_'), name = label.toUpperCase().split(' ').slice(-3);
  while (words.length > 1 && name.includes(words[0]!.toUpperCase()) && !/^\d/.test(words[1]!)) { words.shift(); if (words.length > 1 && /^(?:MODE|TYPE)$/.test(words[0]!)) words.shift(); }
  return sentence(words.join('_'));
}

/** One object in one line, its name first: "red shoes · Phrase". */
function line(label: string, value: unknown): string {
  if (Array.isArray(value)) return value.map(item => line(label, item)).join(', ') || 'None';
  if (!isObject(value)) return scalar(label, value);
  const name = nameOf(value), told = Object.entries(value).filter(([key, item]) => key !== name?.key && item !== null && item !== undefined), clear = told.filter(([, item]) => !unreadable.test(String(item)));
  return [...(name ? [name.text] : []), ...(name || clear.length ? clear : told).map(([key, item]) => {
    const text = line(labelFor('', key), item);
    return isObject(item) ? text : typeof item === 'string' && /^[A-Z][A-Z_]{3,}$/.test(item) && name ? text : `${readableLabel(labelFor('', key))}: ${text}`;
  })].join(' · ') || 'None';
}

function display(leaf: Leaf, value: unknown, currency?: string): ReadableValue {
  const money = leaf.format === 'money' || (/\bmicros?(?: currency)?$/i.test(leaf.label) && Number.isFinite(Number(value)) && value !== null && value !== '');
  if (money && (typeof value === 'number' || typeof value === 'string')) {
    const amount = Number(value) / 1e6, unit = leaf.currency ?? currency;
    return unit ? formatMoney(amount, unit) : `${new Intl.NumberFormat('en', { maximumFractionDigits: 6 }).format(amount)} (currency unavailable)`;
  }
  // Some plans report a list, or an old and a new value, as JSON.
  if (typeof value === 'string' && (/^[[{]/.test(value) || leaf.before !== undefined && /^(?:".*"|null|true|false)$/.test(value) && [leaf.before, leaf.after].every(item => /^(?:".*"|null|true|false|-?[\d.]+|)$/.test(String(item))))) { try { return display(leaf, JSON.parse(value), currency); } catch { return value; } }
  if (!Array.isArray(value)) return isObject(value) ? line(leaf.label, value) : scalar(leaf.label, value);
  const items = value.map(item => line(leaf.label, item));
  return !items.length ? 'None' : items.every(item => item.length <= 40) && items.length <= 12 && value.every(item => !isObject(item)) ? items.join(', ') : items;
}

const leaves = (value: unknown): number => Array.isArray(value) ? value.reduce<number>((sum, item) => sum + leaves(item), 0) : isObject(value) ? Object.values(value).reduce<number>((sum, item) => sum + leaves(item), 0) : 1;

/** Open what a person would otherwise have to read as nested data. */
function open(field: Leaf, groups: Array<{ title: string; leaves: Leaf[] }>, top = true): Leaf[] {
  const { after, before } = field;
  // The item as it is now, next to only the values that change.
  if (isObject(after) && before !== undefined && top) {
    const { attributes, ...others } = after, next = isObject(attributes) ? { ...attributes, ...others } : after, old = isObject(before) ? before : undefined;
    groups.push({ title: field.label.replace(/[A-Z]{4,}$/, word => word.toLowerCase()), leaves: [...(old || !before ? [] : [{ label: 'Current item', after: before }]), ...Object.entries(next).flatMap(([key, item]): Leaf[] =>
      old && key in old ? [{ label: labelFor('', key), before: old[key], after: item }] : open({ label: labelFor('', key), after: item }, groups, false))] });
    return [];
  }
  if (isObject(after) && before === undefined && Object.keys(after).length) return Object.entries(after).flatMap(([key, item]) => open({ label: labelFor(top ? field.label : '', key), after: item }, groups, top));
  if (!Array.isArray(after) || !after.length || !after.every(isObject) || before !== undefined) return [field];
  if (after.length === 1 && leaves(after[0]) === 1) return open({ label: field.label.replace(/s$/, ''), after: after[0] }, groups);
  if (after.length === 1 && leaves(after[0]) > 2) return open({ label: '', after: after[0] }, groups, false);
  if (after.length > 1 && top && after.some(item => leaves(item) > 5)) {
    const singular = field.label.replace(/ies$/, 'y').replace(/s$/, '');
    after.forEach((item, index) => groups.push({ title: nameOf(item)?.text ?? `${readableLabel(singular)} ${index + 1}`, leaves: open({ label: '', after: item }, groups, false).filter(leaf => leaf.after !== nameOf(item)?.text) }));
    return [];
  }
  return [field];
}

const measure = /\b((?:(?:effective|configured average|average|inherited|daily|lifetime|total|shared|conversion)[ _]+)*(?:budget|spend[ _]limit|spend[ _]cap|total cap|pool|configuration upper bound|unit ?cost|cpa[ _]goal[ _]value|bid)\b.*)$/i;
/** `campaign 9 dailyBudget` as "Daily budget". Several amounts keep the item they belong to. */
function moneyLabels(fields: Leaf[]): Map<Leaf, string> {
  const split = fields.map(field => {
    const label = outsideQuotes(field.label, part => part.replace(/([a-z])([A-Z])/g, (_, end: string, start: string) => `${end} ${start.toLowerCase()}`).replaceAll('_', ' ')), found = measure.exec(label);
    return { field, item: found ? label.slice(0, found.index).trim() : '', name: readableLabel(found ? found[1]! : label).replace(/^Bid (?:value|price|amount)$/i, 'Bid').replace(/^Unit cost$/i, 'Bid').replace(/\b(DAILY|LIFETIME)\b/, word => word.toLowerCase()) };
  });
  const same = new Set(split.map(part => part.item)).size === 1;
  // One amount for each item of a list: the list itself shows which.
  const listed = split.length > 1 && split.every(part => /\[\d+\]/.test(part.item) && part.name === split[0]!.name && part.field.after === split[0]!.field.after && part.field.before === split[0]!.field.before);
  if (listed) return new Map([[split[0]!.field, `${sentenceCase(split[0]!.name)} for each`]]);
  return new Map(split.map(({ field, item, name }) => [field, sentenceCase(same || !item ? name : readableLabel(`${item.replace(/\[(\d+)\]/g, (_, index: string) => ` ${Number(index) + 1}`)} ${name.charAt(0).toLowerCase()}${name.slice(1)}`))]));
}
const sentenceCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const raw = /[[{]["{[\]]|\{\}|\b(?:POST|PUT|PATCH|DELETE|GET) \/?[\w/]/;
/** What an amount is for, without the campaign that the heading already names. */
export const amountLabel = (target: string) => { const leaf: Leaf = { label: spacedLabel(target), after: 0 }; return moneyLabels([leaf]).get(leaf)!; };

const isBid = (label: string) => /^(?!.*\bbudget\b).*\b(?:bid|bidding|cost|cp[acmv]|price)\b/i.test(amountLabel(label.replace(/["“].*["”]/, '')));
/** A budget and a bid can have the same amount without being the same setting. */
export const sameSetting = (label: string, other: string) => isBid(label) === isBid(other);

/** A line a person can read: no request, no JSON, no checksum. */
const isReadable = (value: string) => !raw.test(value) && !/\b[a-f0-9]{32,}\b/i.test(value);

/** The status a created item starts with, as the plan itself will send it. */
function startingStatus(changes: string[]): string | undefined {
  for (const change of changes) {
    const found = /"(?:operation_status|configured_status|entity_status|intendedStatus|status)":\s*"([A-Za-z_]+)"/i.exec(change)?.[1]
      ?? /\bstatus[= ]([A-Z]{5,})\b/.exec(change)?.[1] ?? /\((PAUSED|DISABLED?|DRAFT|ACTIVE|ENABLED?|Paused|Active|paused|active)\)/.exec(change)?.[1];
    if (found) return statusLabel(found);
  }
  return undefined;
}

/** Settings that only the plan names, such as `channel=SEARCH` or `locations unrestricted`. */
function plannedSettings(changes: string[], rows: ReadableRow[]): Leaf[] {
  const labels = rows.map(row => row.label.toLowerCase()), values = new Set(rows.flatMap(row => [row.after].flat()).map(plain));
  return changes.filter(change => change.startsWith('+ ') && isReadable(change)).flatMap((change): Leaf[] => {
    const all = /^\+ (locations|languages) unrestricted$/.exec(change)?.[1];
    if (all) return [{ label: sentenceCase(all), after: 'All' }];
    return change.slice(2).split(/;\s*/).flatMap(part => {
      const found = [...part.matchAll(/(?:^|\s)([A-Za-z]\w*)=([^\s;,()[\]"]+)/g)].map(([, key, value]) => ({ key: key!, value: value!.replace(/\.$/, '') })), words = /^([A-Za-z][A-Za-z ]+)=/.exec(part)?.[1];
      return found.map(({ key, value }, index) => ({ label: labelFor('', !index && words ? words : key), after: value }));
    });
  }).filter(({ label, after }, index, list) => !/status|budget|^(?:app|application|store|start|end|name|campaign|ad group|account|from|bid amount)$/i.test(label) && !opaque(after)
    && !labels.some(known => known === label.toLowerCase() || known.startsWith(`${label.toLowerCase()} `) || label.toLowerCase().startsWith(`${known} `)) && !values.has(plain(scalar(label, after))) && list.findIndex(item => item.label === label) === index);
}

const paused = /status(?:es)?\b.*\b(?:coerced|set) to (?:non-serving )?(PAUSED|DISABLE|DRAFT)\b/i;
/** What the project's own rules changed about a request. */
export function readableCoercions(coercions: string[]): string[] {
  return [...new Set(coercions.map(note => {
    const status = paused.exec(note)?.[1]?.toUpperCase();
    return status ? `Starts ${status === 'DRAFT' ? 'as a draft' : 'paused'}, because this project starts new campaigns and ads paused.` : readableText(note);
  }))];
}

const plain = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value) ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** Values without the IDs around them. */
const contents = (value: unknown, key = ''): string[] => Array.isArray(value) ? value.flatMap(item => contents(item, key))
  : isObject(value) ? Object.entries(value).flatMap(([name, item]) => contents(item, labelFor('', name))) : value === null || value === undefined || reference.test(key) ? [] : [plain(value)];
/** A request often repeats what the comparison with the current state already shows, under a longer or shorter name. */
function withoutRepeats(leaves: Leaf[]): Leaf[] {
  const compared = leaves.filter(leaf => leaf.before !== undefined), told = new Set(compared.flatMap(leaf => contents(leaf.after)));
  return leaves.filter((leaf, index) => {
    if (leaf.before !== undefined || leaf.format === 'money') return true;
    if (Array.isArray(leaf.after) && leaf.after.some(isObject)) { const values = contents(leaf.after); return !values.length || !values.every(value => told.has(value)); }
    const label = plain(readableLabel(leaf.label)), value = plain(leaf.after), last = /[a-z]+$/i.exec(leaf.label)?.[0].toLowerCase();
    return !leaves.some((other, at) => {
      if (other === leaf || plain(other.after) !== value || (other.before === undefined && at > index)) return false;
      const name = plain(readableLabel(other.label));
      return name === label || name.endsWith(label) || label.endsWith(name) || (other.before !== undefined && (name.startsWith(label) || other.label.toLowerCase().endsWith(` ${last}`)));
    });
  });
}

/** `- campaign 188 "Winter" (DISABLE)` below a heading that names it: only the state is new, and the ID stands in the details. */
function withoutName(change: string, headline: string): string {
  const start = change.indexOf(' "'), words = change.slice(0, start).split(' ');
  if (start < 0 || words.length < 3 || !/\d/.test(words.at(-1)!)) return change;
  const label = words.slice(1, -1).join(' '), named = change.slice(start), state = / \((\w+)\)$/.exec(named);
  return state && words[0] === '-' && headline.includes(named.slice(0, state.index)) ? `The ${label} is currently ${statusLabel(state[1]!).toLowerCase()}.` : `${words[0]} ${label}${named}`;
}

/** One proposed change in the words a person uses, for every platform. */
export function readableReview({ fields: given, changes = [], notices = [], kind, headline = '', subject, currency, shown }: {
  fields: ReviewField[]; changes?: string[]; notices?: string[]; kind?: string; subject?: string; currency?: string;
  /** The sentence above the change. What it says is not repeated. */
  headline?: string;
  /** An amount that is already shown large. */
  shown?: { label: string; after: number };
}): ReadableReview {
  const grouped: Array<{ title: string; leaves: Leaf[] }> = [], fields = given.map(field => ({ ...field, label: spacedLabel(field.label) }));
  const amounts = fields.filter(field => field.format === 'money'), labels = moneyLabels(amounts), known = amounts.find(field => field.currency)?.currency ?? currency ?? fields.map(field => field.after).find((value, index): value is string => typeof value === 'string' && /^[A-Z]{3}$/.test(value) && /\bcurrency(?: code)?$/i.test(fields[index]!.label));
  const isRepeated = (leaf: Leaf) => leaf.format !== 'money' && /\b(?:bid|budget|amount|cap|limit|price|cost|cpc|value|goal|micros?|currency)\b/i.test(leaf.label)
    && amounts.some(({ label, before, after }) => sameSetting(label, leaf.label) && [1, 1e4, 1e6].some(scale => typeof after === 'number' && Math.round(Number(leaf.after) * scale) === after
      && (leaf.before === undefined || Math.round(Number(leaf.before) * scale) === before)));
  const isKnownCurrency = (leaf: Leaf) => /\bcurrency(?: code)?$/i.test(leaf.label) && leaf.after === known && amounts.length > 0;
  const isTitle = (leaf: Leaf) => leaf.before === undefined && leaf.after === subject && /\b(?:name|text|keyword)$/i.test(leaf.label);
  const toRow = (leaf: Leaf): ReadableRow => {
    const before = leaf.before === undefined ? undefined : display(leaf, leaf.before, known), after = display(leaf, leaf.after, known);
    // What stays as it is needs no arrow.
    return { label: labels.get(leaf) ?? readableLabel(leaf.label), ...(before === undefined || String(before) === String(after) ? {} : { before }), after };
  };
  const isFieldName = (leaf: Leaf) => leaf.label === 'Field' && amounts.length > 0 && /^[a-z_]+$/.test(String(leaf.after));
  const useful = (leaf: Leaf) => !isFieldName(leaf) && !isRepeated(leaf) && !isKnownCurrency(leaf) && !isTitle(leaf);
  const isUnreadable = (value: unknown): boolean => {
    const items = Array.isArray(value) ? value : isObject(value) ? Object.values(value) : undefined;
    return items ? items.length > 0 && items.every(isUnreadable) : unreadable.test(String(value));
  };
  const isReference = (leaf: Leaf) => isUnreadable(leaf.after) || leaf.before === undefined && (/^expected\b/i.test(leaf.label) || /^customers\/\d+\/\w+\/\S+$/.test(String(leaf.after)) || (reference.test(leaf.label) && opaque(leaf.after)));
  // `Campaign status: "PAUSED"` is one value, not a sentence.
  const stated = new Map(changes.flatMap((change): Array<[string, Leaf]> => { const [, label, value] = /^([A-Z][A-Za-z -]{1,30}): ("(?:[^"\\]|\\.)*"|true|false|\d{1,9})$/.exec(change) ?? []; return value === undefined ? [] : [[change, { label: label!, after: JSON.parse(value) as unknown }]]; }));
  const all = withoutRepeats([...fields, ...stated.values()].filter(field => !(shown && field.format === 'money' && field.after === shown.after && sameSetting(field.label, shown.label))).flatMap(field => field.format === 'money' ? labels.has(field) ? [field] : [] : open(field.before === '(new)' ? { label: field.label, after: field.after } : field, grouped)).filter(useful));
  const rows = all.filter(leaf => !isReference(leaf)).map(toRow), references = all.filter(isReference).map(toRow);
  const groups = grouped.map(group => {
    const items = withoutRepeats(group.leaves.filter(useful));
    return { title: group.title, rows: items.filter(leaf => !isReference(leaf)).map(toRow), references: items.filter(isReference).map(toRow) };
  });
  const status = kind === 'create' && ![...rows, ...groups.flatMap(group => group.rows)].some(row => statusLike.test(row.label)) ? startingStatus(changes) : undefined;
  if (status) rows.push({ label: 'Status', after: status });
  if (kind === 'create') rows.splice(status ? rows.length - 1 : rows.length, 0, ...plannedSettings(changes, [...rows, ...groups.flatMap(group => group.rows)]).map(toRow));
  const urgent = changes.filter(change => /^!\s/.test(change)).map(change => change.replace(/^!\s*/, '')), told = new Set([...notices, ...urgent]);
  // The fields already show what a line in the form "Name: old → new" or "EXACT: red shoes" repeats.
  const sentences = changes.filter(change => /^[^+~!-]/.test(change) && !stated.has(change) && !told.has(change) && isReadable(change) && !/^[A-Z]{4,}[: ]/.test(change) && !(fields.length && change.includes(' → ')));
  const empty = !rows.length && !groups.length, isAmount = (change: string) => shown !== undefined && /budget|(?:^|[^a-z])(?:cap|limit|bid|spend)(?![a-z])/i.test(change) && change.includes('→');
  const statements = empty ? changes.filter(change => /^[+~-]/.test(change) && isReadable(change) && !isAmount(change) && !/\w\/\d/.test(change)) : [];
  if (empty && !fields.length) statements.push(...sentences.splice(0));
  // With nothing else to go by, an ID is still better than no answer.
  if (empty && !statements.length && !shown) rows.push(...references.splice(0));
  const unique = (texts: string[]) => [...new Set(texts.map(readableText))], warnings = unique(urgent);
  const split = splitNotes([...notices, ...sentences]);
  return { rows, groups, references, statements: unique(statements.map(change => withoutName(change, headline))), warnings, notes: unique(split.notes).filter(note => !warnings.includes(note)), technical: unique(split.technical) };
}
