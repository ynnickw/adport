import { AdportError, NOT_A_CUSTOMER_LIST, batches, listColumn, type CustomerListTarget, type ListKey } from '@adport/core';
import type { SnapchatManagementService } from './management.js';
import { snapchatId } from './schemas.js';

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
/** Snapchat takes up to 100,000 entries in one request. Smaller ones finish within its time limit. */
const BATCH = 25_000;
const SCHEMA: Partial<Record<ListKey, 'EMAIL_SHA256' | 'PHONE_SHA256' | 'MOBILE_AD_ID_SHA256'>> = { email: 'EMAIL_SHA256', phone: 'PHONE_SHA256', mobile_ad_id: 'MOBILE_AD_ID_SHA256' };

/** Follows Snap's page about customer lists, read on 2026-12-23. It hashes phone numbers as digits with country code, without "+". */
export function snapchatCustomerLists(management: SnapchatManagementService): (accountId: string) => CustomerListTarget {
  return accountId => ({
    platform: 'Snapchat', keys: ['email', 'phone', 'mobile_ad_id'], actions: ['add', 'remove'],
    async audience(id) {
      if (!snapchatId.safeParse(id).success) invalid('This is not a Snapchat audience ID. snapchat_audiences shows it.');
      const audience = await management.audience(accountId, id), size = Number(audience.approximate_number_users);
      if (audience.source_type !== 'FIRST_PARTY') invalid(NOT_A_CUSTOMER_LIST);
      return { name: String(audience.name ?? ''), ...(size > 0 ? { size: `About ${size.toLocaleString('en')}` } : {}) };
    },
    async send({ action, newAudience, people, keys, progress }) {
      if (newAudience) progress.audienceId = await management.createCustomerList(accountId, newAudience.name);
      const columns = keys.map(key => ({ schema: SCHEMA[key]!, values: listColumn(people, key) }));
      progress.total = columns.reduce((sum, { values }) => sum + values.length, 0);
      for (const { schema, values } of columns) for (const batch of batches(values, BATCH)) {
        progress.received = (progress.received ?? 0) + await management.changeUsers(progress.audienceId!, action === 'remove', schema, batch);
        progress.sent += batch.length;
      }
    },
  });
}
