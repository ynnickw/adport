import { AdportError, NOT_A_CUSTOMER_LIST, batches, listColumn, type CustomerListTarget, type ListKey } from '@adport/core';
import type { RedditAdsClient } from './client.js';
import type { RedditManagementService } from './management.js';
import { redditId } from './schemas.js';

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
/** Reddit takes this many rows in one request. */
const BATCH = 2500;
const COLUMNS: Partial<Record<ListKey, string>> = { email: 'EMAIL_SHA256', mobile_ad_id: 'MAID_SHA256' };

/**
 * Reddit matches emails without the part after "+" and without special characters in front of the "@". Its page about match keys wants
 * iPhone IDs in capitals and Android IDs in small letters, which is how phones show them, so IDs keep their case. Read on 2026-12-23.
 */
function spell(key: ListKey, value: string, given: string): string | undefined {
  if (key === 'mobile_ad_id') return given;
  const [user, domain] = value.split('@'), name = user!.split('+')[0]!.replace(/[^\p{L}\p{N}]/gu, '');
  return name ? `${name}@${domain}` : undefined;
}

export function redditCustomerLists(client: RedditAdsClient, management: RedditManagementService): (accountId: string) => CustomerListTarget {
  return accountId => ({
    platform: 'Reddit', keys: ['email', 'mobile_ad_id'], actions: ['add', 'remove'], minimum: 1000, spell,
    async audience(id) {
      if (!redditId.safeParse(id).success) invalid('This is not a Reddit audience ID. reddit_audiences shows it.');
      const audience = await management.audience(accountId, id, true);
      if (audience.type !== 'CUSTOMER_LIST') invalid(NOT_A_CUSTOMER_LIST);
      if (audience.customer_list_config) invalid('Another service fills this customer list. Change it there, or create a new audience.');
      return { name: String(audience.name ?? '') };
    },
    async send({ action, newAudience, people, keys, progress }) {
      if (newAudience) progress.audienceId = await management.createCustomerList(accountId, newAudience.name);
      const columns = keys.map(key => ({ name: COLUMNS[key]!, values: listColumn(people, key) }));
      progress.total = columns.reduce((sum, { values }) => sum + values.length, 0);
      // One kind of data per request: Reddit does not say that a cell may stay empty.
      for (const { name, values } of columns) for (const batch of batches(values, BATCH)) {
        await client.patch(`custom_audiences/${progress.audienceId}/users`, { data: { action_type: action === 'remove' ? 'REMOVE' : 'ADD', column_order: [name], user_data: batch.map(value => [value]) } });
        progress.sent += batch.length;
      }
    },
  });
}
