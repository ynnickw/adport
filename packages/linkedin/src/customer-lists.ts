import { setTimeout as wait } from 'node:timers/promises';
import { AdportError, NOT_A_CUSTOMER_LIST, batches, type CustomerListTarget, type ListKey, type ListedPerson } from '@adport/core';
import type { LinkedInAdsClient } from './client.js';
import { MINIMUM, people, type LinkedInMatchedAudienceService } from './matched-audiences.js';
import { permitted, requireScope, statusOf } from './permissions.js';

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
/** LinkedIn takes this many people in one request, and this many lists in one ad account. */
const BATCH = 5000, MAX_LISTS = 1000;
const FULL = `This ad account already has ${MAX_LISTS.toLocaleString('en')} audiences, which is all LinkedIn allows. Delete one you no longer need first. linkedin_matched_audiences shows them.`;
/** LinkedIn needs a moment before it takes people for a new audience. */
const READY_AFTER_MS = 5000;
/** The longest text LinkedIn takes. It wants these readable. */
const LENGTHS: Partial<Record<ListKey, number>> = { first_name: 35, last_name: 35, company: 50, job_title: 100 };

function spell(key: ListKey, value: string, given: string): string | undefined {
  if (key === 'email') return value;
  if (key === 'country') return value.toUpperCase();
  // LinkedIn refuses people with an email address in place of a name.
  return given.includes('@') ? undefined : given.normalize('NFC').replace(/\s+/g, ' ').slice(0, LENGTHS[key]).trim() || undefined;
}
/** LinkedIn takes a name only as a pair. */
const usable = ({ first_name, last_name, ...person }: ListedPerson): ListedPerson => first_name && last_name ? { ...person, first_name, last_name } : person;

/**
 * DMP Segments and DMP Segment Users of Marketing 202608, read on 2026-12-24. LinkedIn has no dry run and gives the
 * permission only after a review, so sending is covered by simulated answers only.
 */
export function linkedinCustomerLists(client: LinkedInAdsClient, audiences: LinkedInMatchedAudienceService, sourcePlatform: 'DIRECT_API' | 'PARTNER_API'): (accountId: string) => CustomerListTarget {
  return account => ({
    platform: 'LinkedIn', keys: ['email', 'first_name', 'last_name', 'company', 'job_title', 'country'], plain: ['first_name', 'last_name', 'company', 'job_title', 'country'],
    actions: ['add', 'remove'], minimum: MINIMUM, processing: 'up to 48 hours', spell, usable,
    async check({ new_audience: created }) {
      // LinkedIn shows lists to connections that may not change them, so reading them does not prove the permission.
      const [lists] = await Promise.all([audiences.count(account), requireScope(client, 'rw_dmp_segments')]);
      if (created && lists !== undefined && lists >= MAX_LISTS) invalid(FULL);
      return created ? { fields: [{ label: 'People stay in the audience', after: 'Until no campaign has used it for 90 days' }] } : undefined;
    },
    async audience(id, action) {
      const { name, type, sourcePlatform: source, destinations } = await audiences.segment(account, id), { status, audienceSize } = destinations?.[0] ?? {};
      if (type === 'USER_LIST_UPLOAD' || source === 'LIST_UPLOAD') invalid('This audience was made from a file in LinkedIn Campaign Manager, and LinkedIn does not take other changes for it. Create a new audience with new_audience.');
      if (type !== 'USER') invalid(NOT_A_CUSTOMER_LIST);
      return {
        name, ...(audienceSize === undefined ? {} : { size: `About ${people(audienceSize)}` }),
        ...(action === 'add' && status === 'EXPIRED' ? { notices: ['LinkedIn has deleted the people in this audience, because no campaign used it for 90 days. It starts again with this list.'] } : {}),
      };
    },
    async send({ action, newAudience, people: list, progress }) {
      if (newAudience) {
        progress.audienceId = await permitted(client.create('dmpSegments', { name: newAudience.name, account: `urn:li:sponsoredAccount:${account}`, type: 'USER', sourcePlatform, destinations: [{ destination: 'LINKEDIN' }] }), 'rw_dmp_segments').catch((error: unknown) => {
          throw statusOf(error) === 429 && error instanceof AdportError && error.message.includes('SEGMENT_LIMIT_EXCEEDED') ? new AdportError(error.code, FULL, error.details) : error;
        });
        await wait(READY_AFTER_MS);
      }
      for (const batch of batches(list, BATCH)) {
        const refused = await permitted(client.batchCreate(`dmpSegments/${progress.audienceId}/users`, batch.map(person => ({
          action: action === 'remove' ? 'REMOVE' : 'ADD', ...(person.email ? { userIds: [{ idType: 'SHA256_EMAIL', idValue: person.email }] } : {}),
          ...Object.fromEntries(Object.entries({ firstName: person.first_name, lastName: person.last_name, title: person.job_title, company: person.company, country: person.country }).filter(([, value]) => value)),
        }))), 'rw_dmp_segments');
        progress.unusable = (progress.unusable ?? 0) + refused.length;
        progress.sent += batch.length;
      }
    },
  });
}
