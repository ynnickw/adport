import { createHash } from 'node:crypto';
import { AdportError, invalid } from './errors.js';
import type { MediaResolver, MediaSource } from './media.js';
import { LIST_HEADERS, LIST_KEYS, PERSON_LABELS, count, hashed, isHash, normalized, personProblem, phoneNotices, readTable, reasons, showNumber, type ListKey } from './people.js';
import { lastWriteUnconfirmed } from './policy/write-outcome.js';
import type { WriteOperation, WritePreview, WriteResult } from './provider.js';
import type { ReviewField } from './tools/review.js';

export type CustomerListAction = 'add' | 'remove' | 'replace';
export type ListedPerson = Partial<Record<ListKey, string>>;
export interface NewCustomerList { name: string; customer_file_source?: 'USER_PROVIDED_ONLY' | 'PARTNER_PROVIDED_ONLY' | 'BOTH_USER_AND_PARTNER_PROVIDED' }

/** Google takes customer data only with these two answers. Only the user can give them. */
interface GoogleListAnswers { customer_match_terms: 'accepted'; consent: 'granted' | 'not_required' }
/** Microsoft takes customer data only when its terms are accepted. Only the user can do that. */
interface MicrosoftListAnswers { customer_match_terms: 'accepted' }

export interface CustomerListTransfer {
  action: CustomerListAction;
  /** Missing when `newAudience` is to be created. */
  audienceId?: string;
  newAudience?: NewCustomerList;
  people: readonly ListedPerson[];
  /** The kinds of data that at least one person has. */
  keys: readonly ListKey[];
  limitedDataUse: boolean;
  google?: GoogleListAnswers;
  microsoft?: MicrosoftListAnswers;
  /**
   * Kept up to date while sending, so an interrupted upload can say how far it came. `kept` means that a replacement
   * removes the people from before last. `details` and `warnings` are added to the result.
   */
  progress: { audienceId?: string; sent: number; total: number; received?: number; unusable?: number; kept?: boolean; details?: Record<string, unknown>; warnings?: string[] };
}

/** The customer lists of one ad account on one platform. */
export interface CustomerListTarget {
  platform: string;
  /** What the platform matches people by, in the order of its columns. */
  keys: readonly ListKey[];
  /** Data the platform wants readable. Everything else is hashed. */
  plain?: readonly ListKey[];
  /** A list of this platform holds one kind of data only. */
  oneKey?: boolean;
  actions: readonly CustomerListAction[];
  /** Matched people the platform needs before it shows ads to them. */
  minimum?: number;
  /** For example "up to 24 hours". */
  processing?: string;
  /** The form this platform hashes, when it differs from the usual one. `given` is the value as it was entered. */
  spell?(key: ListKey, value: string, given: string): string | undefined;
  /** Has a setting for people in US states with privacy laws. */
  limitedDataUse?: boolean;
  /** Leaves out data that the platform cannot use without other data of the same person. */
  usable?(person: ListedPerson): ListedPerson;
  /** What the platform checked in advance, when it checks anything. */
  checked?: string;
  /** Refuses requests the platform would refuse, and adds what the user should know before they approve. */
  check?(request: Pick<CustomerListRequest, 'action' | 'new_audience' | 'google' | 'microsoft'>): ListReview | void | Promise<ListReview | void>;
  /** Refuses audiences that cannot take the action. `keys` narrows what this audience holds. */
  audience(id: string, action: CustomerListAction): Promise<{ name?: string; size?: string; keys?: readonly ListKey[]; notices?: string[] }>;
  send(transfer: CustomerListTransfer): Promise<void>;
}

interface ListReview { fields?: ReviewField[]; notices?: string[] }

export const NOT_A_CUSTOMER_LIST = 'People can only be added to a customer list. This audience is built from other data.';
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const labels = (keys: readonly ListKey[]) => keys.map(key => PERSON_LABELS[key]);
const either = (words: string[]) => words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words.join('');
const sentence = (words: string[]) => { const all = words.join(', '); return all.charAt(0).toUpperCase() + all.slice(1); };

/** Splits a list into requests of the size a platform takes. */
export function* batches<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let start = 0; start < items.length; start += size) yield items.slice(start, start + size);
}
/** Every different value of one column, for platforms that take one kind of data per request. */
export const listColumn = (people: readonly ListedPerson[], key: ListKey): string[] => [...new Set(people.flatMap(person => person[key] ?? []))];

function valueFor(target: CustomerListTarget, key: ListKey, raw: string, countryCode?: string): string | undefined {
  if (!raw.trim()) return undefined;
  const spell = (value: string) => target.spell ? target.spell(key, value, raw.trim()) : value;
  if (!target.plain?.includes(key)) return hashed(key, raw, countryCode, spell);
  const value = isHash(raw) ? undefined : normalized(key, raw, countryCode);
  return value === undefined ? undefined : spell(value);
}

/** Hashes a list passed in a request, so neither a preview nor a stored approval contains the plain values. */
export function protectPeople(target: CustomerListTarget, people: ReadonlyArray<ListedPerson>, countryCode?: string): ListedPerson[] {
  return people.map((person, index) => Object.fromEntries((Object.entries(person) as Array<[ListKey, string]>).flatMap(([key, raw]) => {
    const value = valueFor(target, key, raw, countryCode);
    if (value === undefined && target.keys.includes(key)) invalid(`Person ${index + 1}, ${PERSON_LABELS[key]}: ${personProblem(key)}.`);
    return value === undefined ? [] : [[key, value]];
  })));
}

interface Prepared { people: ListedPerson[]; keys: ListKey[]; skipped: Map<string, number>; unused: string[] }
const IDENTIFIERS: readonly ListKey[] = ['email', 'phone', 'external_id', 'mobile_ad_id', 'x_handle'];
/** A name alone fits too many people. */
const matchable = (person: ListedPerson) => IDENTIFIERS.some(key => person[key]) || Boolean(person.first_name && person.last_name && (person.zip || person.city || person.company));

function prepare(target: CustomerListTarget, allowed: readonly ListKey[], given: ListedPerson[], unused: string[]): Prepared {
  let keys = allowed.filter(key => given.some(person => person[key]));
  if (target.usable) {
    given = given.map(person => target.usable!(person));
    const useless = keys.filter(key => !given.some(person => person[key]));
    unused = [...unused, ...labels(useless)]; keys = keys.filter(key => !useless.includes(key));
  }
  if (target.oneKey && keys.length > 1) {
    const held = (key: ListKey) => given.filter(person => person[key]).length, best = keys.reduce((first, key) => held(key) > held(first) ? key : first);
    unused = [...unused, ...labels(keys.filter(key => key !== best))];
    keys = [best];
  }
  const skipped = new Map<string, number>(), seen = new Set<string>(), people: ListedPerson[] = [], needed = `without a usable ${either([...labels((target.oneKey && keys.length ? keys : allowed).filter(key => IDENTIFIERS.includes(key))), ...(allowed.includes('company') ? ['name with company'] : [])])}`;
  for (const source of given) {
    const person: ListedPerson = Object.fromEntries(keys.flatMap(key => source[key] ? [[key, source[key]]] : []));
    if (!matchable(person)) { count(skipped, needed); continue; }
    const same = JSON.stringify(keys.map(key => person[key] ?? ''));
    if (seen.has(same)) { count(skipped, 'listed twice'); continue; }
    seen.add(same); people.push(person);
  }
  return { people, keys: keys.filter(key => people.some(person => person[key])), skipped, unused };
}

interface CustomerListRequest extends Partial<MediaSource> {
  audience_id?: string; new_audience?: NewCustomerList; action: CustomerListAction; people?: ListedPerson[];
  columns?: Partial<Record<ListKey, string>>; phone_country_code?: string; limited_data_use?: boolean; google?: GoogleListAnswers; microsoft?: MicrosoftListAnswers;
}

/** One preview and one way to send for every platform. No platform has a dry run for people. */
export async function planCustomerList(target: CustomerListTarget, op: WriteOperation, media: MediaResolver): Promise<WritePreview & { execute(): Promise<WriteResult> }> {
  const input = op.payload as unknown as CustomerListRequest, { action, new_audience: newAudience } = input, { platform } = target, limitedDataUse = input.limited_data_use === true;
  if (!target.actions.includes(action)) invalid(`${platform} cannot ${action} a list in one step. Create a new audience with the new list, or remove and add people.`);
  if (limitedDataUse && !target.limitedDataUse) invalid(`${platform} has no Limited Data Use setting for customer lists.`);
  const chosen = Object.keys(input.columns ?? {}).filter(key => !target.keys.includes(key as ListKey)) as ListKey[];
  if (chosen.length) invalid(`${platform} does not match people by ${either(labels(chosen))}.`);
  const extra = await target.check?.(input) ?? {}, [current, file] = await Promise.all([
    input.audience_id ? target.audience(input.audience_id, action) : undefined,
    input.people ? undefined : media.read(input as MediaSource, { maxBytes: MAX_FILE_BYTES, contentTypes: ['text/csv'] }),
  ]);
  const allowed = target.keys.filter(key => !current?.keys || current.keys.includes(key));
  let given = input.people ?? [], unused = labels(LIST_KEYS.filter(key => !allowed.includes(key) && given.some(person => person[key]))), phones: string[] = [];
  if (file) {
    const table = readTable<ListKey>(file.bytes, Object.fromEntries(allowed.map(key => [key, LIST_HEADERS[key]])) as Record<ListKey, readonly string[]>, input.columns);
    if (!table.columns.size) invalid(`${current?.keys ? 'This audience' : platform} matches people by ${either(labels(allowed))}, and the file has no such column. It has: ${table.unused.join(', ')}. Name the columns with columns, such as {"${allowed[0]}": "Contact"}.`);
    given = table.rows.map(cells => Object.fromEntries([...table.columns].flatMap(([key, index]) => { const value = valueFor(target, key, cells[index]!, input.phone_country_code); return value ? [[key, value]] : []; })));
    unused = table.unused;
    phones = phoneNotices(table, input.phone_country_code);
  }
  const list = prepare(target, allowed, given, unused), total = list.people.length;
  if (!total) invalid(`Nobody in the list can be used${list.skipped.size ? `: ${reasons(list.skipped)}` : ''}.${allowed.includes('phone') && !input.phone_country_code ? ' If phone numbers have no country code, pass phone_country_code.' : ''}`);

  const name = newAudience?.name ?? (current?.name || input.audience_id!), everyone = `${showNumber(total)} ${total === 1 ? 'person' : 'people'}`;
  const digest = createHash('sha256').update(JSON.stringify(list.people.map(person => list.keys.map(key => person[key] ?? '')))).digest('hex');
  const fields: ReviewField[] = [
    ...(newAudience ? [{ label: 'New audience', after: name }] : []),
    { label: { add: 'People to add', remove: 'People to remove', replace: 'New list' }[action], after: everyone },
    ...(action !== 'add' && current?.size ? [{ label: 'In the audience now', after: current.size }] : []),
    { label: 'Matched by', after: sentence(labels(list.keys)) },
    ...(list.skipped.size ? [{ label: 'Left out', after: reasons(list.skipped) }] : []),
    ...(list.unused.length ? [{ label: 'Columns not used', after: list.unused.join(', ') }] : []),
    ...(limitedDataUse ? [{ label: 'Limited Data Use', after: 'On' }] : []), ...extra.fields ?? [],
  ];
  const readable = labels(list.keys.filter(key => target.plain?.includes(key)));
  return {
    summary: `${{ add: 'Add', remove: 'Remove', replace: 'Replace' }[action]} ${everyone} ${{ add: 'to', remove: 'from', replace: 'in' }[action]} ${platform} audience "${name}"`,
    changes: [`${{ add: '+', remove: '-', replace: '~' }[action]} ${total} people, ${action} in ${input.audience_id ? `audience ${input.audience_id}` : `new audience "${name}"`}; prepared list ${digest}${limitedDataUse ? '; Limited Data Use' : ''}${(extra.fields ?? []).map(field => `; ${field.label}: ${String(field.after)}`).join('')}`],
    coercions: [], budgetDeltas: [], serverValidated: false,
    review: {
      provider: op.provider, accountId: op.accountId, kind: action === 'remove' ? 'remove' : newAudience ? 'create' : 'update', subject: name, fields,
      title: { add: 'Add people to audience', remove: 'Remove people from audience', replace: 'Replace people in audience' }[action],
      notices: [
        ...(action === 'replace' ? ['Everyone who is not in this list is removed from the audience.'] : []), ...current?.notices ?? [], ...extra.notices ?? [], ...(list.keys.includes('phone') ? phones : []),
        ...(action !== 'remove' && target.minimum && total < target.minimum && (newAudience || action === 'replace') ? [`${platform} shows ads to a list once it matches at least ${showNumber(target.minimum)} people. This one is shorter.`] : []),
        `Adport hashes ${readable.length ? `everything except the ${either(readable)}` : 'the data'} before it goes to ${platform}. You need the right to use it for ads.`,
        `${platform} needs ${target.processing ?? 'some time'} to update the audience.`,
      ],
    },
    notes: [target.checked ?? `${platform} cannot check a list in advance. It decides when you approve.`],
    execute: async () => {
      const transfer: CustomerListTransfer = {
        action, people: list.people, keys: list.keys, limitedDataUse, ...(input.google ? { google: input.google } : {}), ...(input.microsoft ? { microsoft: input.microsoft } : {}), ...(newAudience ? { newAudience } : {}), ...(input.audience_id ? { audienceId: input.audience_id } : {}),
        progress: { sent: 0, total, ...(input.audience_id ? { audienceId: input.audience_id } : {}) },
      }, { progress } = transfer;
      try { await target.send(transfer); } catch (error) { throw interrupted(platform, transfer, error); }
      const missing = progress.received === undefined ? 0 : progress.total - progress.received;
      return {
        applied: true, resourceIds: progress.audienceId ? [progress.audienceId] : [],
        details: { audience_id: progress.audienceId, people_sent: total, ...(progress.received === undefined ? {} : { entries_received: progress.received }), ...(progress.unusable ? { entries_not_read: progress.unusable } : {}), ...progress.details },
        warnings: [
          ...progress.warnings ?? [],
          ...(progress.unusable ? [`${platform} could not read ${showNumber(progress.unusable)} of the entries.`] : []),
          ...(missing > 0 ? [`${platform} confirmed ${showNumber(progress.received!)} of ${showNumber(progress.total)} entries.`] : []),
        ],
      };
    },
  };
}

function interrupted(platform: string, transfer: CustomerListTransfer, error: unknown): AdportError {
  const reason = error instanceof AdportError ? error.message : `The connection to ${platform} was interrupted.`, { audienceId, sent, total } = transfer.progress;
  const unknown = !(error instanceof AdportError) || lastWriteUnconfirmed();
  const taken = sent ? `took ${showNumber(sent)} of ${showNumber(total)} entries, then stopped` : unknown ? 'did not confirm the upload' : 'took none of the people';
  const next = `${unknown && sent && sent < total ? 'It is not known whether it took the next ones. ' : ''}${nextStep(platform, transfer, unknown)}`;
  return new AdportError('PROVIDER_ERROR', `${platform} ${taken}: ${reason}\n  ${next}`, { ...(audienceId ? { resourceIds: [audienceId] } : {}), entries_sent: sent });
}

function nextStep(platform: string, { action, newAudience, progress: { audienceId, sent, kept } }: CustomerListTransfer, unknown: boolean): string {
  if (action === 'replace' && (sent || unknown)) {
    if (kept) return 'The audience can still hold the people from before. Send the whole list again.';
    return sent
      ? `The audience now holds only the people sent so far. Send the whole list again once ${platform} has finished updating it.`
      : 'The audience may already hold only people from the new list. Send the whole list again.';
  }
  const again = newAudience && audienceId ? `The audience was created. Send the same list again with audience_id ${audienceId}.`
    : newAudience ? 'No new audience was confirmed. Check your audiences before you send the list again.'
    : `${unknown && !sent ? 'The audience may already have changed. ' : ''}You can send the same list again.`;
  return `${again} Nobody is counted twice.`;
}
