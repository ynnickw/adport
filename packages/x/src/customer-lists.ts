import { AdportError, NOT_A_CUSTOMER_LIST, batches, type CustomerListTarget, type ListKey } from '@adport/core';
import type { XAudienceService } from './audiences.js';
import { xId } from './schemas.js';

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
/** X takes this many people in one request, and either all of them or none. */
const BATCH = 2500;
const FIELDS: Partial<Record<ListKey, string>> = { email: 'email', phone: 'phone_number', mobile_ad_id: 'device_id', x_handle: 'handle' };

/** Spelling follows X's pages about audiences and web conversions, read on 2026-12-23: phone numbers in E.164 form with "+", everything in small letters. */
export function xCustomerLists(audiences: XAudienceService): (accountId: string) => CustomerListTarget {
  return accountId => ({
    platform: 'X', keys: ['email', 'phone', 'mobile_ad_id', 'x_handle'], actions: ['add', 'remove'], minimum: 100, processing: '6 to 8 hours',
    spell: (key, value) => key === 'phone' ? `+${value}` : value,
    async audience(id) {
      if (!xId.safeParse(id).success) invalid('This is not an X audience ID. x_custom_audiences shows it.');
      const audience = await audiences.writable(accountId, id);
      if (audience.audience_type !== 'CRM') invalid(NOT_A_CUSTOMER_LIST);
      return { name: audience.name, ...(audience.audience_size ? { size: `About ${audience.audience_size.toLocaleString('en')}` } : {}) };
    },
    async send({ action, newAudience, people, keys, progress }) {
      if (newAudience) progress.audienceId = await audiences.createCustomerList(accountId, newAudience.name);
      for (const batch of batches(people, BATCH)) {
        const users = batch.map(person => Object.fromEntries(keys.flatMap(key => person[key] ? [[FIELDS[key]!, [person[key]]]] : [])));
        progress.received = (progress.received ?? 0) + await audiences.changeUsers(accountId, progress.audienceId!, action === 'remove' ? 'Delete' : 'Update', users);
        progress.sent += batch.length;
      }
    },
  });
}
