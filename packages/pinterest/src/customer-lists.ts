import { AdportError, NOT_A_CUSTOMER_LIST, batches, listColumn, type CustomerListTarget } from '@adport/core';
import type { PinterestAudienceService } from './audiences.js';
import { pinterestId } from './schemas.js';

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const BATCH = 10_000;

/**
 * On Pinterest an audience is built from a separate customer list, and people are added to that list. Pinterest's help page about
 * audiences, read on 2026-12-23, allows emails or advertising IDs in one list, but no phone numbers.
 */
export function pinterestCustomerLists(audiences: PinterestAudienceService): (accountId: string) => CustomerListTarget {
  return accountId => {
    const listOf = async (id: string) => {
      if (!pinterestId.safeParse(id).success) invalid('This is not a Pinterest audience ID. pinterest_audiences shows it.');
      const { audience } = await audiences.get(accountId, id), list = pinterestId.safeParse(audience.rule?.customer_list_id);
      if (audience.audience_type !== 'CUSTOMER_LIST' || !list.success) invalid(NOT_A_CUSTOMER_LIST);
      return { audience, list: list.data! };
    };
    return {
      platform: 'Pinterest', keys: ['email', 'mobile_ad_id'], oneKey: true, actions: ['add', 'remove'], minimum: 100,
      async audience(id) {
        const { audience, list } = await listOf(id), size = Number(audience.size);
        await audiences.getCustomerList(accountId, list);
        return { name: audience.name ?? '', ...(size > 0 ? { size: `About ${size.toLocaleString('en')}` } : {}) };
      },
      async send({ action, audienceId, newAudience, people, keys, progress }) {
        const values = listColumn(people, keys[0]!);
        let list = audienceId ? (await listOf(audienceId)).list : undefined;
        progress.total = values.length;
        for (const batch of batches(values, BATCH)) {
          if (list) await audiences.changeRecords(accountId, list, action === 'remove' ? 'REMOVE' : 'ADD', batch);
          else list = await audiences.createRecords(accountId, newAudience!.name, keys[0] === 'email' ? 'EMAIL' : 'MAID', batch);
          progress.sent += batch.length;
          if (!progress.audienceId) try { progress.audienceId = await audiences.createFromList(accountId, newAudience!.name, list); } catch (error) {
            throw new AdportError('PROVIDER_ERROR', `The people are in customer list ${list}, but Pinterest did not create the audience. ${error instanceof AdportError ? error.message : ''}`.trim());
          }
        }
      },
    };
  };
}
