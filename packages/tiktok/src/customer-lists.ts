import { createHash } from 'node:crypto';
import { AdportError, NOT_A_CUSTOMER_LIST, listColumn, type CustomerListTarget, type CustomerListTransfer, type ListKey } from '@adport/core';
import { z } from 'zod';
import type { TikTokClient } from './client.js';
import { audienceId, audienceNativeId } from './custom-audience-schemas.js';
import type { TikTokCustomAudiences } from './custom-audiences.js';

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
/** Audiences made from one kind of data only take that kind. New ones can hold all of them. */
const TYPES: Record<string, readonly ListKey[]> = {
  MULTIPLE_TYPES: ['email', 'phone', 'mobile_ad_id'], EMAIL_SHA256: ['email'], PHONE_SHA256: ['phone'], FIRST_SHA256: ['mobile_ad_id'], IDFA_SHA256: ['mobile_ad_id'], GAID_SHA256: ['mobile_ad_id'],
};
const COLUMNS: Partial<Record<ListKey, string>> = { email: 'email_sha256', phone: 'phone_sha256', mobile_ad_id: 'maid_sha256' };
const ACTIONS = { add: 'APPEND', remove: 'REMOVE', replace: 'REPLACE' } as const;

function csv(type: string, { people, keys }: Pick<CustomerListTransfer, 'people' | 'keys'>): string {
  if (type !== 'MULTIPLE_TYPES') return `${listColumn(people, keys[0]!).join('\n')}\n`;
  return `${[keys.map(key => COLUMNS[key]), ...people.map(person => keys.map(key => person[key] ?? ''))].map(row => row.join(',')).join('\n')}\n`;
}

/**
 * File format, actions and audience types as in custom-audiences.ts. TikTok's guide for customer files, read on 2026-12-23, asks for
 * lowercase emails, phone numbers in E.164 form with "+" and advertising IDs in one case.
 */
export function tiktokCustomerLists(client: TikTokClient, audiences: TikTokCustomAudiences): (accountId: string) => CustomerListTarget {
  return accountId => {
    const owned = async (id: string) => {
      if (!audienceId.safeParse(id).success) invalid('A TikTok audience ID has only digits. tiktok_custom_audiences shows it.');
      const audience = (await audiences.inspect(accountId, [id]))[0]!, keys = TYPES[audience.calculate_type ?? ''];
      if (audience.type !== 'Customer File Audience') invalid(NOT_A_CUSTOMER_LIST);
      if (audience.is_creator !== true || audience.owner_id !== accountId) invalid('This audience belongs to another TikTok account. Only its owner can change it.');
      if (audience.is_valid !== true || audience.is_expiring === true || audience.native_error_reported) invalid('This audience is not ready. TikTok may still be processing it, or it expired. Look at tiktok_get_custom_audience.');
      if (!keys) invalid('This audience holds data in an older format that Adport does not create. Create a new audience instead.');
      return { ...audience, keys, calculate_type: audience.calculate_type! };
    };
    return {
      platform: 'TikTok', keys: TYPES.MULTIPLE_TYPES!, actions: ['add', 'remove', 'replace'], minimum: 1000, processing: 'up to 48 hours',
      spell: (key, value) => key === 'phone' ? `+${value}` : value,
      async audience(id) {
        const audience = await owned(id);
        return { name: audience.name, keys: audience.keys, ...(audience.cover_num ? { size: `About ${audience.cover_num.toLocaleString('en')}` } : {}) };
      },
      async send(transfer) {
        const { action, audienceId: current, newAudience, progress } = transfer, type = current ? (await owned(current)).calculate_type : 'MULTIPLE_TYPES', bytes = new TextEncoder().encode(csv(type, transfer)), form = new FormData();
        form.append('advertiser_id', accountId); form.append('calculate_type', type); form.append('file_signature', createHash('md5').update(bytes).digest('hex'));
        form.append('file', new Blob([bytes], { type: 'text/csv' }), 'customers.csv');
        const { file_path } = z.object({ file_path: z.string().min(1).max(4096) }).parse(await client.postMultipart('dmp/custom_audience/file/upload', form));
        if (newAudience) {
          const created = await client.post('dmp/custom_audience/create', { advertiser_id: accountId, custom_audience_name: newAudience.name, calculate_type: type, file_paths: [file_path], audience_enhancement: false, audience_sub_type: 'NORMAL' });
          progress.audienceId = z.object({ custom_audience_id: audienceNativeId }).parse(created).custom_audience_id;
        } else await client.post('dmp/custom_audience/update', { advertiser_id: accountId, custom_audience_id: current, file_paths: [file_path], action: ACTIONS[action] });
        progress.sent = progress.total;
      },
    };
  };
}
