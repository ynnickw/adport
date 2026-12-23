import { AdportError, NOT_A_CUSTOMER_LIST, batches, type CustomerListTarget } from '@adport/core';
import { microsoftAudienceType } from './audiences.js';
import { MicrosoftNativeService, microsoftNativeId as nativeId, microsoftRow as row, microsoftRows as rows, type MicrosoftRow as Row } from './native.js';

const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
/** Microsoft takes this many people in one request. */
const BATCH = 1000;
const TERMS = 'https://go.microsoft.com/fwlink/?linkid=2106709';
const UNKNOWN = 'This ad account has no audience with this ID.';
/** Lists that people make themselves. Names have to differ between them. */
const OWN_TYPES = ['CustomerList', 'RemarketingList', 'CombinedList'];

async function asked<T>(request: Promise<T>): Promise<T> {
  try { return await request; } catch (error) {
    if (!(error instanceof AdportError)) throw error;
    if (error.message.includes('CustomerListTermsAndConditionsNotAccepted')) throw new AdportError(error.code, `Microsoft wants its Customer Match terms accepted for every change of a customer list. Ask the user whether they accept them for this ad account (${TERMS}), then pass microsoft: {"customer_match_terms": "accepted"}.`);
    if (error.message.includes('InvalidAudienceId')) throw new AdportError('INVALID_INPUT', UNKNOWN);
    if (error.message.includes('DuplicateAudienceName')) throw new AdportError(error.code, 'This ad account already has an audience with this name. Choose another name.');
    throw error;
  }
}

/** Microsoft takes the rest of a request when it cannot read some of the entries. */
async function unreadable(request: Promise<unknown>): Promise<number> {
  try { await request; return 0; } catch (error) {
    const { errors, nativeErrorCount } = (error instanceof AdportError ? error.details ?? {} : {}) as { errors?: Row[]; nativeErrorCount?: number };
    if (nativeErrorCount && errors?.every(value => value.ErrorCode === 'InvalidValue')) return nativeErrorCount;
    throw error;
  }
}

/**
 * CustomerListUserData/Apply of Campaign Management v13, read on 2026-12-23. The earlier CustomerListItems/Apply is
 * deprecated. A live test account confirmed the same day how lists are created, filled with made-up people, replaced and
 * deleted, and how Microsoft refuses entries and missing terms.
 */
export class MicrosoftCustomerListService extends MicrosoftNativeService {
  private async audiences(account: string, types: readonly string[], ids: string[] | null): Promise<Row[]> {
    const result = await this.request(account, 'Audiences/QueryByIds', { AudienceIds: ids, Type: types.join(', '), ReturnAdditionalFields: null });
    if (!Array.isArray(result.Audiences)) throw new AdportError('PROVIDER_ERROR', 'Microsoft did not return the audiences of this account.');
    return rows(result.Audiences.filter(value => value !== null));
  }

  readonly target = (account: string): CustomerListTarget => ({
    platform: 'Microsoft', keys: ['email'], actions: ['add', 'remove', 'replace'], minimum: 300, processing: 'up to 48 hours',
    check: async ({ action, new_audience: created, microsoft }) => {
      if (action !== 'remove' && !microsoft) invalid(`Microsoft takes customer data only if its Customer Match terms are accepted. Ask the user whether they accept them for this ad account (${TERMS}), then pass microsoft: {"customer_match_terms": "accepted"}.`);
      await this.accountScope(account, true);
      if (created) {
        const same = (await this.audiences(account, OWN_TYPES, null)).find(value => String(value.Name).toLowerCase() === created.name.toLowerCase());
        if (same) invalid(`This ad account already has an audience with this name. Choose another name${same.Type === 'CustomerList' ? `, or add the people to it with audience_id ${nativeId(same.Id)}` : ''}.`);
      }
      return { fields: [
        ...(created ? [{ label: 'People stay in the audience', after: 'Until you remove them' }] : []),
        ...(microsoft ? [{ label: 'Customer Match terms of Microsoft', after: 'You accept them for this account' }] : []),
      ] };
    },
    audience: async (id, action) => {
      const audience = (await asked(this.audiences(account, microsoftAudienceType.options.filter(type => type !== 'CustomSegment'), [id]))).find(value => nativeId(value.Id) === id);
      if (!audience) invalid(UNKNOWN);
      if (audience.Type !== 'CustomerList') invalid(NOT_A_CUSTOMER_LIST);
      const shared = audience.CustomerShare ? rows(row(audience.CustomerShare).CustomerAccountShares).length > 0 : false;
      if (audience.Scope !== 'Account' || nativeId(audience.ParentId) !== account || shared) invalid('Other ad accounts use this customer list too, so it cannot be changed here. Change it in Microsoft Advertising, or create a new audience.');
      const days = Number(audience.MembershipDuration), size = Number(audience.SearchSize);
      return {
        name: String(audience.Name), ...(size > 0 ? { size: `About ${size.toLocaleString('en')} on Microsoft Search` } : {}),
        ...(action !== 'remove' && days > 0 ? { notices: [`This audience is set to keep people for ${days} ${days === 1 ? 'day' : 'days'}. Upload them again before that if they should stay.`] } : {}),
      };
    },
    send: async ({ action, newAudience, people, microsoft, progress }) => {
      if (newAudience) {
        // Without a duration, Microsoft forgets everyone after 30 days.
        const created = await asked(this.request(account, 'Audiences', { Audiences: [{ Type: 'CustomerList', Scope: 'Account', ParentId: account, Name: newAudience.name, MembershipDuration: -1 }] }));
        if (!Array.isArray(created.AudienceIds) || created.AudienceIds.length !== 1) throw new AdportError('PROVIDER_ERROR', 'Microsoft did not return the ID of the new audience.');
        progress.audienceId = nativeId(created.AudienceIds[0]);
      }
      for (const batch of batches(people, BATCH)) {
        // Only the first request replaces. The others would remove the people from the one before.
        progress.unusable = (progress.unusable ?? 0) + await unreadable(asked(this.request(account, 'CustomerListUserData/Apply', { CustomerListUserData: {
          AudienceId: progress.audienceId, ActionType: action === 'remove' ? 'Remove' : action === 'replace' && !progress.sent ? 'Replace' : 'Add',
          CustomerListItemSubType: 'Email', CustomerListItems: batch.map(person => person.email), ...(microsoft ? { AcceptCustomerMatchTerm: true } : {}),
        } })));
        progress.sent += batch.length;
      }
    },
  });
}
