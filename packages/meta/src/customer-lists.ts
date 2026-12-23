import { createHash, randomInt } from 'node:crypto';
import { AdportError, guardedWriteTool, type AnyToolDefinition, type MediaResolver, type MediaSource, type ReviewField, type WriteOperation } from '@adport/core';
import { z } from 'zod';
import { normalizeAccountId, type MetaGraphClient } from './client.js';
import { PERSON_HEADERS, PERSON_KEYS, PERSON_LABELS, count, countryCodeField, fileFields, fromFile, hashed, personFields, readTable, reasons } from './people.js';
import type { WritePlan } from './plan.js';

type Row = Record<string, unknown>;
const object = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const number = (value: number) => value.toLocaleString('en');

/** Meta takes this many people in one request. */
const BATCH = 10_000, MAX_FILE_BYTES = 50 * 1024 * 1024;
const FLAGGED = 471, UPDATING = 414;
/** Lists also match by advertising ID, which Meta wants in plain text. */
const LIST_KEYS = [...PERSON_KEYS, 'mobile_ad_id'] as const;
type ListKey = typeof LIST_KEYS[number];
type Listed = Partial<Record<ListKey, string>>;
const SCHEMA: Record<ListKey, string> = { email: 'EMAIL', phone: 'PHONE', first_name: 'FN', last_name: 'LN', city: 'CT', state: 'ST', zip: 'ZIP', country: 'COUNTRY', external_id: 'EXTERN_ID', mobile_ad_id: 'MADID' };
const LABELS: Record<ListKey, string> = { ...PERSON_LABELS, mobile_ad_id: 'advertising ID' };
const HEADERS: Record<ListKey, readonly string[]> = { ...PERSON_HEADERS, mobile_ad_id: ['mobileadid', 'mobileadvertiserid', 'madid', 'maid', 'idfa', 'gaid', 'aaid', 'advertisingid'] };
const adId = (value: string): string | undefined => { const id = value.trim().toLowerCase(); return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) && !/^[0-]+$/.test(id) ? id : undefined; };

const input = z.object({
  audience_id: z.string().regex(/^\d+$/).optional().describe('An existing customer list'),
  new_audience: z.object({ name: z.string().trim().min(1).max(255), description: z.string().max(4096).optional(), customer_file_source: z.enum(['USER_PROVIDED_ONLY', 'PARTNER_PROVIDED_ONLY', 'BOTH_USER_AND_PARTNER_PROVIDED']) }).optional().describe('Creates a new customer list first'),
  action: z.enum(['add', 'remove', 'replace']).default('add').describe('replace removes everyone else from the audience'),
  ...fileFields,
  columns: z.partialRecord(z.enum(LIST_KEYS), z.string().min(1).max(200)).optional().describe('Header of a column with an unusual name'),
  phone_country_code: countryCodeField,
  people: z.array(z.object({ ...personFields, mobile_ad_id: z.string().transform((value, context) => adId(value) ?? (context.addIssue({ code: 'custom', message: 'This is not an advertising ID' }), z.NEVER)).optional() }).strict()).min(1).max(1000).optional().describe('Only for short lists. Prefer a file'),
  limited_data_use: z.boolean().optional().describe('Limited Data Use for people in US states with privacy laws'),
}).superRefine((value, context) => {
  const issue = (message: string) => context.addIssue({ code: 'custom', message });
  if (Boolean(value.audience_id) === Boolean(value.new_audience)) issue('Pass either audience_id or new_audience');
  if (value.new_audience && value.action !== 'add') issue('A new audience is empty. Use action add');
  if (Number(Boolean(value.media_id)) + Number(Boolean(value.file_path)) + Number(Boolean(value.people)) !== 1) issue('Pass one of media_id, file_path or people');
  if (fromFile(value) && !value.expected_sha256) issue('A file needs expected_sha256');
});
type Input = z.infer<typeof input>;

interface Prepared { people: Listed[]; keys: ListKey[]; rows: number; skipped: Map<string, number>; unused: string[] }
/** A name alone fits too many people. */
const matchable = (person: Listed): boolean => Boolean(person.email || person.phone || person.external_id || person.mobile_ad_id || (person.first_name && person.last_name && (person.zip || person.city)));

export function prepareFile(bytes: Uint8Array, columns: Input['columns'], countryCode: string | undefined): Prepared {
  const table = readTable<ListKey>(bytes, HEADERS, columns), skipped = new Map<string, number>();
  if (!table.columns.size) invalid(`No column in the file can be matched with people. It has: ${table.unused.join(', ')}. Name the columns with columns, such as {"email": "Contact"}.`);
  const people = table.rows.map(cells => {
    const person: Listed = {};
    for (const [key, index] of table.columns) { const value = key === 'mobile_ad_id' ? adId(cells[index]!) : hashed(key, cells[index]!, countryCode); if (value) person[key] = value; }
    return person;
  });
  return prepare(people, skipped, table.unused);
}

function prepare(people: Listed[], skipped: Map<string, number>, unused: string[]): Prepared {
  const seen = new Set<string>(), kept: Listed[] = [];
  for (const person of people) {
    if (!matchable(person)) { count(skipped, 'without a usable email, phone or ID'); continue; }
    const key = JSON.stringify(LIST_KEYS.map(item => person[item] ?? ''));
    if (seen.has(key)) { count(skipped, 'listed twice'); continue; }
    seen.add(key); kept.push(person);
  }
  return { people: kept, keys: LIST_KEYS.filter(key => kept.some(person => person[key])), rows: people.length, skipped, unused };
}

/**
 * Adds, removes and replaces the people of a customer list. Requests follow Meta's customer file guide and Business SDK v27.0.2,
 * checked on 2026-12-23. Meta has no dry run for them, so answers to these writes are simulated in tests.
 */
export class MetaCustomerListService {
  constructor(private readonly client: MetaGraphClient, private readonly media: MediaResolver, private readonly audience: (account: string, id: string) => Promise<{ audience: Row }>) {}

  supports(tool: string): boolean { return tool === 'meta_upload_customer_list'; }

  async plan(op: WriteOperation): Promise<WritePlan> {
    const act = normalizeAccountId(op.accountId), payload = op.payload as unknown as Input, { action } = payload;
    const [current, list] = await Promise.all([payload.audience_id ? this.editable(act, payload.audience_id, action) : undefined, this.read(payload)]);
    if (!list.people.length) invalid(`Nobody in the list can be used: ${reasons(list.skipped)}.${payload.phone_country_code ? '' : ' If phone numbers have no country code, pass phone_country_code.'}`);
    const name = payload.new_audience?.name ?? (String(current?.name ?? '') || payload.audience_id!), total = list.people.length, everyone = `${number(total)} ${total === 1 ? 'person' : 'people'}`, verb = { add: 'Add', remove: 'Remove', replace: 'Replace' }[action];
    const digest = createHash('sha256').update(JSON.stringify(list.people.map(person => LIST_KEYS.map(key => person[key] ?? '')))).digest('hex');
    const size = Number(current?.approximate_count_lower_bound), upper = Number(current?.approximate_count_upper_bound);
    const fields: ReviewField[] = [
      ...(payload.new_audience ? [{ label: 'New audience', after: name }] : []),
      { label: { add: 'People to add', remove: 'People to remove', replace: 'New list' }[action], after: everyone },
      ...(action !== 'add' && size > 0 ? [{ label: 'In the audience now', after: upper > size ? `About ${number(size)} to ${number(upper)}` : `About ${number(size)}` }] : []),
      { label: 'Matched by', after: sentence(list.keys.map(key => LABELS[key])) },
      ...(list.skipped.size ? [{ label: 'Left out', after: reasons(list.skipped) }] : []),
      ...(list.unused.length ? [{ label: 'Columns not used', after: list.unused.join(', ') }] : []),
      ...(payload.limited_data_use ? [{ label: 'Limited Data Use', after: 'On' }] : []),
    ];
    let details: Row = {};
    const warnings: string[] = [];
    return {
      summary: `${verb} ${everyone} ${{ add: 'to', remove: 'from', replace: 'in' }[action]} Meta audience "${name}"`, coercions: [], budgetDeltas: [], serverValidated: false,
      changes: [`${action === 'remove' ? '-' : action === 'add' ? '+' : '~'} ${total} people, ${action} in ${payload.audience_id ? `audience ${payload.audience_id}` : `new audience "${name}"`}; prepared list ${digest}${payload.limited_data_use ? '; Limited Data Use' : ''}`],
      review: { provider: 'meta', accountId: act, kind: action === 'remove' ? 'remove' : payload.new_audience ? 'create' : 'update', title: { add: 'Add people to audience', remove: 'Remove people from audience', replace: 'Replace people in audience' }[action], subject: name, fields, notices: [
        ...(action === 'replace' ? ['Everyone who is not in this list is removed from the audience.'] : []),
        `Adport hashes ${list.keys.includes('mobile_ad_id') ? 'everything except advertising IDs' : 'the data'} before it goes to Meta. You need the right to use it for ads.`,
        'Meta needs up to 24 hours to update the audience.',
      ] },
      notes: ['Meta cannot check a list in advance. It decides when you approve.'],
      execute: async () => {
        const audienceId = payload.audience_id ?? await this.create(act, payload.new_audience!), result = await this.send(audienceId, payload, list);
        details = { audience_id: audienceId, people_sent: total, people_received: result.received, ...(result.unusable ? { people_meta_could_not_read: result.unusable } : {}) };
        if (result.unusable) warnings.push(`Meta could not read ${number(result.unusable)} of the entries.`);
        return [audienceId];
      },
      resultDetails: () => details, resultWarnings: () => warnings,
    };
  }

  private async read(payload: Input): Promise<Prepared> {
    if (payload.people) return prepare(payload.people, new Map(), []);
    const file = await this.media.read(payload as MediaSource, { maxBytes: MAX_FILE_BYTES, contentTypes: ['text/csv'] });
    return prepareFile(file.bytes, payload.columns, payload.phone_country_code);
  }

  private async editable(act: string, id: string, action: Input['action']): Promise<Row> {
    const { audience } = await this.audience(act, id), status = Number(object(audience.operation_status).code);
    if (audience.subtype !== 'CUSTOM') invalid('People can only be added to a customer list. This audience is built from other data.');
    if (object(audience.permission_for_actions).can_edit !== true) invalid('Meta does not let this ad account edit the audience.');
    if (status === FLAGGED) invalid('Meta restricted this audience. Resolve it in Audience Manager, or create a new audience.');
    if (action === 'replace' && status === UPDATING) invalid('Meta is still updating this audience. Try again when it is ready.');
    if (action === 'replace' && audience.is_value_based === true) invalid('This audience also holds customer values, which this tool cannot replace. Add or remove people instead.');
    return audience;
  }

  private async create(act: string, audience: NonNullable<Input['new_audience']>): Promise<string> {
    const { id } = await this.client.post<Row>(`act_${act}/customaudiences`, { ...audience, subtype: 'CUSTOM' });
    if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new AdportError('PROVIDER_ERROR', 'Meta did not return the ID of the new audience. Look at meta_list_custom_audiences before trying again.');
    return id;
  }

  private async send(audienceId: string, { action, new_audience, limited_data_use: limited }: Input, { people, keys }: Prepared): Promise<{ received: number; unusable: number }> {
    const schema = [...keys.map(key => SCHEMA[key]), ...(limited ? ['DATA_PROCESSING_OPTIONS'] : [])], sessionId = randomInt(1, 2 ** 47);
    let received = 0, unusable = 0, sent = 0;
    for (let start = 0; start < people.length; start += BATCH) {
      const batch = people.slice(start, start + BATCH), payload = { schema, data: batch.map(person => [...keys.map(key => person[key] ?? ''), ...(limited ? [['LDU']] : [])]) };
      const session = { session_id: sessionId, batch_seq: start / BATCH + 1, last_batch_flag: start + BATCH >= people.length, estimated_num_total: people.length };
      try {
        const result = action === 'remove' ? await this.client.delete<Row>(`${audienceId}/users`, { payload }) : await this.client.post<Row>(`${audienceId}/${action === 'add' ? 'users' : 'usersreplace'}`, { payload, session });
        if (typeof result.num_received !== 'number') throw new AdportError('PROVIDER_ERROR', 'Meta did not confirm that it received the people.');
        // Within a session Meta counts from its start, and each removal counts for itself.
        received = action === 'remove' ? received + result.num_received : Math.max(received, result.num_received);
        unusable = action === 'remove' ? unusable + (Number(result.num_invalid_entries) || 0) : Math.max(unusable, Number(result.num_invalid_entries) || 0);
      } catch (error) {
        const reason = error instanceof AdportError ? error.message : 'The connection to Meta was interrupted.';
        throw new AdportError('PROVIDER_ERROR', `${sent ? `Meta took ${number(sent)} of ${number(people.length)} people, then stopped` : 'Meta took none of the people'}: ${reason}\n  ${action === 'replace' && sent ? 'The audience now holds only the people sent so far. Send the whole list again once Meta has finished updating it.' : `${new_audience ? `The audience was created. Send the same list again with audience_id ${audienceId}.` : 'You can send the same list again.'} Nobody is counted twice.`}`, { resourceIds: [audienceId], people_sent: sent });
      }
      sent += batch.length;
    }
    return { received, unusable };
  }
}

const sentence = (words: string[]): string => { const all = words.join(', '); return all.charAt(0).toUpperCase() + all.slice(1); };

export function metaCustomerListTools(): AnyToolDefinition[] {
  return [guardedWriteTool({
    name: 'meta_upload_customer_list', namespace: 'meta', provider: 'meta', kind: 'update', destructive: true, catalog: { category: 'audiences', exposure: 'standard' }, sensitiveInputs: ['people'], payload: input,
    description: 'Add people to a Meta customer list, remove them or replace the list, from a CSV with emails, phone numbers or names. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents. Values may be plain or already SHA-256.',
  })];
}
