import { AdportError, NOT_A_CUSTOMER_LIST, batches, type CustomerListTarget, type ListKey, type ListedPerson } from '@adport/core';
import type { GoogleAudiences } from './audiences.js';
import { normalizeCustomerId, type GoogleAdsRestClient } from './client.js';

type Row = Record<string, unknown>;
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
/** Google takes this many people in one request. */
const BATCH = 10_000;
/** Google matches a name only together with the postal code and the country. */
const ADDRESS: readonly ListKey[] = ['first_name', 'last_name', 'zip', 'country'];
/** Nobody's address. It lets Google check the access to a list without any customer data. */
const NOBODY = { userIdentifiers: [{ emailAddress: '0'.repeat(64) }] };
export const NEEDS_PERMISSION = 'Google customer lists need one more permission. In Adport Cloud, open Connections, choose "Manage" next to Google and then "Enable conversions and customer lists". On the command line, run "adport connect google --data-manager".';
const REASONS: Record<string, string> = {
  SERVICE_DISABLED: 'The Data Manager API is not enabled in the Google Cloud project of this connection. Enable it there, wait a few minutes and try again.',
  ACCESS_TOKEN_SCOPE_INSUFFICIENT: NEEDS_PERMISSION,
  TERMS_AND_CONDITIONS_NOT_SIGNED: "Google has no accepted Customer Match terms for this account. Open Audience manager in Google Ads and accept them there.",
};

async function asked<T>(request: Promise<T>): Promise<T> {
  try { return await request; } catch (error) {
    if (!(error instanceof AdportError)) throw error;
    if (error.code === 'NOT_CONNECTED') throw new AdportError('NOT_CONNECTED', NEEDS_PERMISSION, { missing_permission: 'datamanager' });
    const { reasons = [], ...details } = (error.details ?? {}) as { reasons?: string[] }, known = reasons.map(reason => REASONS[reason]).find(Boolean);
    throw known ? new AdportError(error.code, known, { ...details, reasons }) : error;
  }
}

/** Google's rules for customer data, read on 2026-12-23. Dots and everything after "+" do not count in Gmail addresses. */
function spell(key: ListKey, value: string, given: string): string | undefined {
  switch (key) {
    case 'email': { const [user, domain] = value.split('@') as [string, string]; return /^(?:gmail|googlemail)\.com$/.test(domain) ? `${user.replace(/\+.*$/, '').replaceAll('.', '')}@${domain}` : value; }
    case 'phone': return `+${value}`;
    case 'first_name': case 'last_name': return given.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim() || undefined;
    case 'country': return value.toUpperCase();
    default: return given;
  }
}

const userData = (person: ListedPerson): Row => ({ userIdentifiers: [
  ...(person.email ? [{ emailAddress: person.email }] : []), ...(person.phone ? [{ phoneNumber: person.phone }] : []),
  ...(person.country ? [{ address: { givenName: person.first_name, familyName: person.last_name, regionCode: person.country, postalCode: person.zip } }] : []),
] });
const members = (people: readonly ListedPerson[]) => ({ audienceMembers: people.map(person => ({ compositeData: { userData: userData(person) } })), encoding: 'HEX' });

/**
 * Data Manager API v1, its Customer Match guides and references read on 2026-12-23. Google has a dry run for the access and
 * for a new list, and none that says how many people match.
 */
export function googleCustomerLists(client: GoogleAdsRestClient, audiences: GoogleAudiences): (accountId: string) => CustomerListTarget {
  return accountId => {
    const account = normalizeCustomerId(accountId);
    return {
      platform: 'Google', keys: ['email', 'phone', ...ADDRESS], plain: ['zip', 'country'], actions: ['add', 'remove', 'replace'], minimum: 100, processing: 'up to 24 hours', spell,
      checked: 'Google checked your access and the audience, but not the people in the list.',
      usable: person => ADDRESS.every(key => person[key]) ? person : Object.fromEntries(Object.entries(person).filter(([key]) => !ADDRESS.includes(key as ListKey))),
      async check({ action, new_audience: created, google }) {
        if (action !== 'remove' && !google) invalid(`Google asks two things before it takes customer data. Ask the user, then pass both answers as google. 1. Do they accept Google's Customer Match policy for this ad account (https://support.google.com/adspolicy/answer/6299717)? 2. Did everyone in the list agree to the use of their data for ads, or does nobody in it live in the EEA, the UK or Switzerland?`);
        if ((await client.dataManagerAccess()).scope_status === 'MISSING') throw new AdportError('NOT_CONNECTED', NEEDS_PERMISSION, { missing_permission: 'datamanager' });
        if (created) await asked(client.createCustomerList(account, created.name, true));
        return {
          ...(action !== 'remove' ? { fields: [
            { label: 'Consent', after: google!.consent === 'granted' ? 'Everyone agreed to ads with their data' : 'Not required. Nobody lives in the EEA, the UK or Switzerland' },
            { label: 'Customer Match policy of Google', after: 'You accept it for this account' },
          ] } : {}),
          ...(action === 'replace' ? { notices: ['Google adds the new people first and then removes the others. The audience can be empty for a short time.'] } : {}),
        };
      },
      async audience(id) {
        const audience = await audiences.read(account, id);
        if (audience.kind !== 'customer list') invalid(NOT_A_CUSTOMER_LIST);
        if (!audience.can_add_people) invalid('This customer list takes no contact data from this account. It may be closed, shared by another account, or made for customer IDs or advertising IDs.');
        await asked(client.audienceMembers(account, id, 'remove', { audienceMembers: [{ compositeData: { userData: NOBODY } }], encoding: 'HEX' }, true));
        return { name: audience.name, ...(audience.people_on_search ? { size: `About ${audience.people_on_search.toLocaleString('en')} on Google Search` } : {}) };
      },
      async send({ action, newAudience, people, google, progress }) {
        if (newAudience) {
          const created = await asked(client.createCustomerList(account, newAudience.name, false)), id = String(created.id ?? '');
          if (!/^[1-9]\d*$/.test(id)) throw new AdportError('PROVIDER_ERROR', 'Google did not return the ID of the new audience.');
          progress.audienceId = id;
        }
        const list = progress.audienceId!, requests: string[] = [], warnings = new Set<string>();
        const call = async (method: 'ingest' | 'remove' | 'removeAll', input: Row, validateOnly = false) => {
          const { body, sentAt } = await asked(client.audienceMembers(account, list, method, input, validateOnly));
          if (!validateOnly) {
            if (typeof body.requestId !== 'string' || !body.requestId) throw new AdportError('PROVIDER_ERROR', 'Google did not confirm that it received the people.');
            requests.push(body.requestId);
            progress.details = { upload_receipt: audiences.receipt(account, list, people.length, requests), next_step: 'Google needs at least 30 minutes. Then pass upload_receipt to google_audiences to see the result.' };
          }
          for (const warning of Array.isArray(body.fieldWarnings) ? body.fieldWarnings as Row[] : []) if (/^[A-Z][A-Z0-9_]{1,127}$/.test(String(warning.reason))) warnings.add(`Google noted: ${String(warning.reason).toLowerCase().replaceAll('_', ' ')}.`);
          progress.warnings = [...warnings];
          return sentAt;
        };
        // Everyone added before this moment goes at the end. It has to be Google's time, not the time of this computer.
        progress.kept = action === 'replace';
        const started = action === 'replace' ? await call('remove', { audienceMembers: [{ compositeData: { userData: NOBODY } }], encoding: 'HEX' }, true) : undefined;
        for (const batch of batches(people, BATCH)) {
          await call(action === 'remove' ? 'remove' : 'ingest', { ...members(batch), ...(action === 'remove' ? {} : {
            termsOfService: { customerMatchTermsOfServiceStatus: 'ACCEPTED' }, ...(google!.consent === 'granted' ? { consent: { adUserData: 'CONSENT_GRANTED', adPersonalization: 'CONSENT_GRANTED' } } : {}),
          }) });
          progress.sent += batch.length;
        }
        if (started) await call('removeAll', { removeAsOfTime: started.toISOString() });
      },
    };
  };
}
