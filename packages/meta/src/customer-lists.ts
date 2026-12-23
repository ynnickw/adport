import { randomInt } from 'node:crypto';
import { AdportError, LIST_KEYS, NOT_A_CUSTOMER_LIST, batches, type CustomerListTarget, type CustomerListTransfer, type ListKey } from '@adport/core';
import { normalizeAccountId, type MetaGraphClient } from './client.js';

type Row = Record<string, unknown>;
const object = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const number = (value: number) => value.toLocaleString('en');

/** Meta takes this many people in one request. */
const BATCH = 10_000;
/** Values of operation_status. Meta documents all but 300, which it returned for a new list on 2026-12-23. */
const FLAGGED = 471, REPLACING = 414, UPDATING = 300;
/** Meta returned this number as both bounds for a list of 30 people. */
const SMALLEST_SIZE = 1_000;
const SCHEMA: Record<Exclude<ListKey, 'x_handle' | 'company' | 'job_title'>, string> = { email: 'EMAIL', phone: 'PHONE', first_name: 'FN', last_name: 'LN', city: 'CT', state: 'ST', zip: 'ZIP', country: 'COUNTRY', external_id: 'EXTERN_ID', mobile_ad_id: 'MADID' };

/**
 * Requests follow Meta's customer file guide and Business SDK v27.0.2, checked on 2026-12-23. Meta has no dry run for them.
 * Creating, adding, removing, replacing and deleting were tested live on the same day. Tests simulate the answers.
 */
export function metaCustomerLists(client: MetaGraphClient, read: (account: string, id: string) => Promise<{ audience: Row }>): (accountId: string) => CustomerListTarget {
  return accountId => {
    const act = normalizeAccountId(accountId);
    return {
      platform: 'Meta', keys: LIST_KEYS.filter(key => key in SCHEMA), plain: ['mobile_ad_id'], actions: ['add', 'remove', 'replace'], processing: 'up to 24 hours',
      limitedDataUse: true,
      check({ new_audience: audience }) { if (audience && !audience.customer_file_source) invalid('Meta asks who collected the data. Pass new_audience.customer_file_source.'); },
      async audience(id, action) {
        if (!/^\d+$/.test(id)) invalid('A Meta audience ID has only digits. meta_list_custom_audiences shows it.');
        const { audience } = await read(act, id), status = Number(object(audience.operation_status).code), size = Number(audience.approximate_count_lower_bound), upper = Number(audience.approximate_count_upper_bound);
        if (audience.subtype !== 'CUSTOM') invalid(NOT_A_CUSTOMER_LIST);
        if (object(audience.permission_for_actions).can_edit !== true) invalid('Meta does not let this ad account edit the audience.');
        if (status === FLAGGED) invalid('Meta restricted this audience. Resolve it in Audience Manager, or create a new audience.');
        if (status === REPLACING) invalid('Meta is still replacing the people in this audience. Nobody can be added or removed until it is done. Try again later.');
        if (action === 'replace' && status === UPDATING) invalid('Meta is still updating this audience and cannot replace it until it is done. Try again later. You can add or remove people now.');
        if (action === 'replace' && audience.is_value_based === true) invalid('This audience also holds customer values, which this tool cannot replace. Add or remove people instead.');
        return { name: String(audience.name ?? ''), ...(size > 0 ? { size: upper <= SMALLEST_SIZE ? `${number(SMALLEST_SIZE)} or fewer` : upper > size ? `About ${number(size)} to ${number(upper)}` : `About ${number(size)}` } : {}) };
      },
      async send(transfer) {
        const { progress } = transfer;
        if (transfer.newAudience) {
          const { id } = await client.post<Row>(`act_${act}/customaudiences`, { ...transfer.newAudience, subtype: 'CUSTOM' });
          if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new AdportError('PROVIDER_ERROR', 'Meta did not return the ID of the new audience.');
          progress.audienceId = id;
        }
        await sendPeople(client, transfer);
      },
    };
  };
}

async function sendPeople(client: MetaGraphClient, { action, people, keys, limitedDataUse, progress }: CustomerListTransfer): Promise<void> {
  const columns = keys.filter((key): key is keyof typeof SCHEMA => key in SCHEMA), path = progress.audienceId!, sessionId = randomInt(1, 2 ** 47);
  const schema = [...columns.map(key => SCHEMA[key]), ...(limitedDataUse ? ['DATA_PROCESSING_OPTIONS'] : [])];
  let sequence = 0;
  for (const batch of batches(people, BATCH)) {
    const payload = { schema, data: batch.map(person => [...columns.map(key => person[key] ?? ''), ...(limitedDataUse ? [['LDU']] : [])]) };
    const session = { session_id: sessionId, batch_seq: ++sequence, last_batch_flag: progress.sent + batch.length >= people.length, estimated_num_total: people.length };
    const result = action === 'remove' ? await client.delete<Row>(`${path}/users`, { payload }) : await client.post<Row>(`${path}/${action === 'add' ? 'users' : 'usersreplace'}`, { payload, session });
    if (typeof result.num_received !== 'number') throw new AdportError('PROVIDER_ERROR', 'Meta did not confirm that it received the people.');
    // Within a session Meta counts from its start, and each removal counts for itself.
    const received = progress.received ?? 0, unusable = progress.unusable ?? 0, invalidEntries = Number(result.num_invalid_entries) || 0;
    progress.received = action === 'remove' ? received + result.num_received : Math.max(received, result.num_received);
    progress.unusable = action === 'remove' ? unusable + invalidEntries : Math.max(unusable, invalidEntries);
    progress.sent += batch.length;
  }
}
