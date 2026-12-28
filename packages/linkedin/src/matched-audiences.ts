import { AdportError, defineTool, guardedWriteTool, invalid, type AnyToolDefinition, type WriteOperation, type WritePlan, type WriteResult } from '@adport/core';
import { z } from 'zod';
import type { LinkedInAdsClient, RestliValue } from './client.js';
import { permitted, requireScope, statusOf } from './permissions.js';
import type { LinkedInAdsProvider } from './provider.js';
import { accountUrn, linkedinId as id, sponsoredAccountUrn, type targetingSchema } from './schemas.js';

const nativeId = z.union([id, z.number().int().positive().safe()]).transform(String), size = z.number().int().nonnegative().safe();
/** The ID in a campaign's targeting. A list has another ID, under which people are added to it. */
const targetingUrn = (value: string) => `urn:li:adSegment:${value}`;

const adSegment = z.looseObject({ id: nativeId, name: z.string(), account: accountUrn.optional(), type: z.string(), status: z.string(), approximateMemberCount: size.optional() });
const dmpSegment = z.looseObject({
  id: nativeId, name: z.string(), account: accountUrn, type: z.string(), sourcePlatform: z.string().optional(),
  destinations: z.array(z.looseObject({ status: z.string().optional(), destinationSegmentId: z.string().optional(), audienceSize: size.optional() })).optional(),
});
type AdSegment = z.infer<typeof adSegment>;
type DmpSegment = z.infer<typeof dmpSegment>;
const page = <T extends z.ZodType>(element: T) => z.looseObject({ elements: z.array(element), paging: z.looseObject({ total: z.number().int().optional() }).optional() });

const LISTS = 'urn:li:adTargetingFacet:audienceMatchingSegments', VISITORS = 'urn:li:adTargetingFacet:dynamicSegments';
const TYPES: Record<string, string> = { BULK: 'List uploaded in Campaign Manager', MARKET_AUTOMATION: 'List sent by a connected tool', RETARGETING: 'Retargeting', BUSINESS_OBJECTIVE_BASED_AUDIENCE: 'Predictive audience' };
/** LinkedIn refuses the others in a campaign. */
const TARGETABLE = ['BUILDING', 'UPDATING', 'READY', 'ARCHIVED'];
const facetOf = (type: string) => type === 'RETARGETING' ? VISITORS : LISTS;
export const people = (count: number) => `${count.toLocaleString('en')} ${count === 1 ? 'person' : 'people'}`;
export const MINIMUM = 300;
const LIMIT = 5000;

const listed = z.object({
  name: z.string(), type: z.string(), status: z.string(), people: size.optional().describe('Approximate'),
  audience_id: z.string().optional().describe('For customer_list_upload and linkedin_delete_matched_audience. Only audiences made from a list have one'),
  targeting_facet: z.string(), targeting_urn: z.string().describe('For targeting_criteria of a campaign, under targeting_facet'),
});
const listOutput = z.object({ audiences: z.array(listed), notes: z.array(z.string()).optional() });
const removal = z.object({ audience_id: id.describe('audience_id from linkedin_matched_audiences') }).strict();

/** Ad segments and DMP segments of Marketing 202608, with their FAQ on statuses and limits, read on 2026-12-24. */
export class LinkedInMatchedAudienceService {
  constructor(private readonly client: LinkedInAdsClient, private readonly provider: LinkedInAdsProvider) {}

  private async all<T extends { id: string }>(path: string, element: z.ZodType<T>, finder: Record<string, RestliValue>): Promise<{ values: T[]; complete: boolean }> {
    const found = new Map<string, T>();
    // An account can have 1,000 lists and more retargeting audiences. The answer does not always say how many there are.
    for (let start = 0; start < LIMIT;) {
      const { elements, paging } = await this.client.get(path, page(element), { ...finder, start, count: 100 }), known = found.size;
      for (const value of elements) found.set(value.id, value);
      start += elements.length;
      if (found.size === known || paging?.total !== undefined && paging.total >= 0 && start >= paging.total) return { values: [...found.values()], complete: true };
    }
    return { values: [...found.values()], complete: false };
  }

  async list(account: string): Promise<z.infer<typeof listOutput>> {
    const [{ values: segments, complete }, lists] = await Promise.all([
      // LinkedIn's pages disagree on whether reading these needs only the ads permission.
      permitted(this.all('adSegments', adSegment, { q: 'accounts', accounts: [sponsoredAccountUrn(account)] }), 'rw_dmp_segments'),
      this.all('dmpSegments', dmpSegment, { q: 'account', account: sponsoredAccountUrn(account) }).catch((error: unknown) => { if (statusOf(error) === 403) return undefined; throw error; }),
    ]);
    if (segments.some(value => value.account !== undefined && value.account !== sponsoredAccountUrn(account))) throw new AdportError('PROVIDER_ERROR', 'LinkedIn answered with audiences of another ad account.');
    const ids = new Map((lists?.values ?? []).flatMap(value => (value.destinations ?? []).map(({ destinationSegmentId }) => [destinationSegmentId, value.id])));
    const notes = [
      ...(complete && lists?.complete !== false ? [] : [`Adport read only the first ${LIMIT.toLocaleString('en')} audiences or lists. An audience or audience_id that is missing here can still exist in LinkedIn.`]),
      ...(lists ? [] : ['This connection may not manage customer lists yet, so audience_id is missing. LinkedIn gives that permission (rw_dmp_segments) to an app after a review.']),
      ...(segments.some(value => value.status === 'EXPIRED') ? ['LinkedIn deletes the people in an audience that no campaign has used for 90 days, and shows it as Expired.'] : []),
    ];
    return {
      audiences: segments.map(value => {
        const urnOfAudience = targetingUrn(value.id), list = ids.get(urnOfAudience);
        return { name: value.name, type: TYPES[value.type] ?? value.type, status: value.status, ...(value.approximateMemberCount === undefined ? {} : { people: value.approximateMemberCount }), ...(list ? { audience_id: list } : {}), targeting_facet: facetOf(value.type), targeting_urn: urnOfAudience };
      }),
      ...(notes.length ? { notes } : {}),
    };
  }

  /** One audience that people are added to. */
  async segment(account: string, audienceId: string): Promise<DmpSegment> {
    const unknown = 'This ad account has no audience with this ID. Use audience_id from linkedin_matched_audiences.';
    if (!id.safeParse(audienceId).success) invalid(unknown);
    const value = await permitted(this.client.get(`dmpSegments/${audienceId}`, dmpSegment), 'rw_dmp_segments').catch((error: unknown) => { if (statusOf(error) === 404) invalid(unknown); throw error; });
    if (value.id !== audienceId || value.account !== sponsoredAccountUrn(account)) invalid(unknown);
    return value;
  }

  /** How many lists the account has. */
  async count(account: string): Promise<number | undefined> {
    return (await permitted(this.client.get('dmpSegments', page(dmpSegment), { q: 'account', account: sponsoredAccountUrn(account), start: 0, count: 1 }), 'rw_dmp_segments')).paging?.total;
  }

  /** Checks the audiences that targeting names, and describes them for the preview. */
  async describe(account: string, { include, exclude }: Partial<z.infer<typeof targetingSchema>>): Promise<{ notes: string[]; names: Record<string, string> }> {
    const used = [...(include?.and ?? []).map(({ or }) => ({ or, verb: 'Shows ads to' })), ...(exclude ? [{ or: exclude.or, verb: 'Leaves out' }] : [])]
      .flatMap(({ or, verb }) => [LISTS, VISITORS].flatMap(facet => (or[facet] ?? []).map(value => ({ facet, value, verb }))));
    const described = await Promise.all(used.map(async ({ facet, value, verb }) => {
      const unknown = `This ad account has no audience ${value}. Use targeting_urn from linkedin_matched_audiences.`, key = /^urn:li:adSegment:([1-9]\d*)$/.exec(value)?.[1] ?? invalid(unknown);
      const audience: AdSegment = await permitted(this.client.get(`adSegments/${key}`, adSegment), 'rw_dmp_segments').catch((error: unknown) => { if (statusOf(error) === 404) invalid(unknown); throw error; });
      if (audience.id !== key || audience.account !== sponsoredAccountUrn(account)) invalid(unknown);
      if (['BULK', 'RETARGETING'].includes(audience.type) && facetOf(audience.type) !== facet) invalid(`The audience "${audience.name}" belongs under ${facetOf(audience.type)}.`);
      if (!TARGETABLE.includes(audience.status)) invalid(audience.status === 'EXPIRED' ? `LinkedIn has deleted the people in the audience "${audience.name}", because no campaign used it for 90 days. Upload the list again first.` : `LinkedIn does not take the audience "${audience.name}" in a campaign. Its status is ${audience.status}.`);
      const count = audience.approximateMemberCount;
      return { name: [value, audience.name] as const, note: `${verb} audience "${audience.name}" (${audience.status === 'BUILDING' ? 'still being built' : audience.status.toLowerCase()}${count === undefined ? '' : `, about ${people(count)}`}).${verb === 'Shows ads to' && count !== undefined && count < MINIMUM ? ` LinkedIn needs at least ${MINIMUM} matched people to show ads.` : ''}` };
    }));
    return { notes: described.map(({ note }) => note), names: Object.fromEntries(described.map(({ name }) => name)) };
  }

  supports(tool: string): boolean { return tool === 'linkedin_delete_matched_audience'; }
  async plan(op: WriteOperation): Promise<WritePlan<WriteResult>> {
    const { audience_id: audienceId } = removal.parse(op.payload), [audience] = await Promise.all([this.segment(op.accountId, audienceId), requireScope(this.client, 'rw_dmp_segments')]), targets = (audience.destinations ?? []).flatMap(value => value.destinationSegmentId ?? []);
    const campaigns = (await this.provider.listCampaigns(op.accountId)).filter(value => !['REMOVED', 'PENDING_DELETION', 'CANCELED'].includes(value.status) && named(value.targetingCriteria, targets)), names = (values: typeof campaigns) => values.map(value => `"${value.name}"`).join(', ');
    const active = campaigns.filter(value => value.status === 'ACTIVE'), count = audience.destinations?.[0]?.audienceSize;
    if (active.length) invalid(`LinkedIn does not delete an audience that active campaigns use. Pause these first, or take the audience out of their targeting: ${names(active)}.`);
    return {
      summary: `Permanently delete LinkedIn audience "${audience.name}"`, changes: [`- Audience ${audienceId} and the people in it${campaigns.length ? `; used by ${campaigns.length} campaigns that are not active` : ''}`], coercions: [], budgetDeltas: [],
      review: { provider: 'linkedin', accountId: op.accountId, kind: 'remove', title: 'Delete audience', subject: audience.name, fields: [
        ...(count === undefined ? [] : [{ label: 'In the audience now', after: `About ${people(count)}` }]), ...(campaigns.length ? [{ label: 'Used by', after: names(campaigns) }] : []),
      ], notices: ['This cannot be undone. To use the audience again, upload the list to a new one.', ...(campaigns.length ? ['These campaigns are not active. Check their targeting before you start them again.'] : [])] },
      execute: async () => {
        await permitted(this.client.remove(`dmpSegments/${audienceId}`), 'rw_dmp_segments').catch((error: unknown) => {
          if (statusOf(error) === 400) throw new AdportError('PROVIDER_ERROR', 'LinkedIn refused to delete this audience. An active campaign uses it, or a predictive audience is built from it.', (error as AdportError).details);
          throw error;
        });
        return { applied: true, resourceIds: [audienceId], details: { deletion: 'DELETED' } };
      },
    };
  }
}
const named = (criteria: unknown, targets: string[]): boolean => { const text = JSON.stringify(criteria ?? null); return targets.some(target => text.includes(JSON.stringify(target))); };

export function linkedinMatchedAudienceTools(provider: LinkedInAdsProvider): AnyToolDefinition[] {
  const catalog = { category: 'audiences', exposure: 'standard' } as const;
  return [
    defineTool({ name: 'linkedin_matched_audiences', namespace: 'linkedin', catalog, annotations: { readOnly: true }, input: z.object({ account_id: id }), output: listOutput,
      description: 'List the audiences of a LinkedIn ad account that are made from customer lists, website visitors or other activity, with their size, status and the values for campaign targeting. To upload a customer list, use customer_list_upload. Saved targeting templates are in linkedin_saved_audiences.', handler: input => provider.matchedAudiences.list(input.account_id) }),
    guardedWriteTool({ name: 'linkedin_delete_matched_audience', namespace: 'linkedin', provider: 'linkedin', kind: 'remove', destructive: true, catalog, payload: removal,
      description: 'Permanently delete a LinkedIn audience made from a customer list, with the people in it. LinkedIn refuses this while an active campaign uses the audience.' }),
  ];
}
