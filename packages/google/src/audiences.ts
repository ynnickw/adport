import { AdportError, defineTool, guardedWriteTool, type AnyToolDefinition, type ReviewField, type WriteOperation, type WritePreview } from '@adport/core';
import { z } from 'zod';
import { normalizeCustomerId, type GoogleAdsRestClient } from './client.js';
import type { GoogleAdsProvider } from './provider.js';

type Row = Record<string, unknown>;
interface Plan extends Omit<WritePreview, 'serverValidated'> { execute(validateOnly: boolean): Promise<string[]>; resultDetails(): unknown }
const object = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const whole = (value: unknown): number | undefined => { const read = Number(text(value) || NaN); return Number.isSafeInteger(read) && read >= 0 ? read : undefined; };
const plain = (value: unknown): string => text(value).toLowerCase().replaceAll('_', ' ');
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };

const KINDS: Record<string, string> = { CRM_BASED: 'customer list', REMARKETING: 'website visitors', RULE_BASED: 'website or app visitors', LOGICAL: 'combined list', EXTERNAL_REMARKETING: 'partner list', LOOKALIKE: 'lookalike', SIMILAR: 'similar people' };
const USES = { observe: 'Observe', target: 'Target', exclude: 'Exclude', none: 'Not used' } as const;
type Use = keyof typeof USES;
/** Types that share one targeting setting in Google Ads. */
const AUDIENCE_TYPES = "'USER_LIST', 'USER_INTEREST', 'CUSTOM_AUDIENCE', 'CUSTOM_AFFINITY', 'COMBINED_AUDIENCE', 'LIFE_EVENT', 'AUDIENCE'";
const FIELDS = ['id', 'name', 'type', 'read_only', 'membership_status', 'membership_life_span', 'size_for_search', 'size_for_display', 'match_rate_percentage', 'account_user_list_status', 'crm_based_user_list.upload_key_type'].map(field => `user_list.${field}`).join(', ');
/** Matched members Google needs before it shows ads to a list. */
const MINIMUM = 100, KEPT_SECONDS = 7 * 86_400, MAX_USES = 50;
const SETTING: Record<'campaign' | 'ad_group', { one: string; operation: string; criterion: string; path: string }> = {
  campaign: { one: 'campaign', operation: 'campaignOperation', criterion: 'campaignCriterionOperation', path: 'campaigns' },
  ad_group: { one: 'ad group', operation: 'adGroupOperation', criterion: 'adGroupCriterionOperation', path: 'adGroups' },
};
type Level = keyof typeof SETTING;

const id = z.string().regex(/^[1-9]\d{0,19}$/);
const query = z.object({
  account_id: z.string(), audience_id: id.optional().describe('This audience only, with the campaigns and ad groups that use it'),
  search: z.string().trim().min(1).max(100).optional().describe('Part of the name'), customer_lists_only: z.boolean().default(false),
  upload_receipt: z.string().min(1).max(4096).optional().describe('From customer_list_upload. Shows what Google did with the upload'),
  limit: z.number().int().min(1).max(200).default(50), cursor: id.optional(),
}).refine(value => !value.upload_receipt || !value.audience_id && !value.search && !value.cursor, 'Pass upload_receipt alone')
  .refine(value => !value.audience_id || !value.search && !value.cursor, 'Pass audience_id alone');
const usage = z.object({ level: z.enum(['campaign', 'ad group']), id: z.string(), name: z.string(), campaign: z.string().optional(), use: z.enum(['observe', 'target', 'exclude']), status: z.string() });
const audience = z.object({
  id: z.string(), name: z.string(), kind: z.string(), can_add_people: z.boolean(), can_delete: z.boolean(), open: z.boolean(),
  people_on_search: z.number().optional(), people_on_display: z.number().optional(), match_rate: z.string().optional(), days_kept: z.number().optional(), used_in: z.array(usage).optional(),
});
type Audience = z.infer<typeof audience>;
const upload = z.object({ audience_id: z.string(), status: z.enum(['processing', 'done', 'partly failed', 'failed']), people_sent: z.number(), people_read: z.number().optional(), match_rate: z.string().optional(), problems: z.array(z.object({ people: z.number(), reason: z.string() })).optional(), note: z.string().optional() });
const output = z.object({ audiences: z.array(audience), truncated: z.boolean(), next_cursor: z.string().optional(), upload: upload.optional() });
const receipt = z.strictObject({ kind: z.literal('google_customer_list_v1'), account_id: z.string(), audience_id: id, people: z.number().int().positive(), requests: z.array(z.string().min(1).max(512)).min(1).max(20), expires_at: z.number().int() });

const setPayload = z.object({
  audience_id: id, campaign_id: id.optional(), ad_group_id: id.optional(),
  use: z.enum(['observe', 'target', 'exclude', 'none']).describe('observe: show ads to everyone and report on these people. target: show ads only to these people. exclude: never show ads to them. none: take the audience out'),
}).refine(value => Boolean(value.campaign_id) !== Boolean(value.ad_group_id), 'Pass either campaign_id or ad_group_id');
const deletePayload = z.object({ audience_id: id });
export const GOOGLE_AUDIENCE_WRITES = new Set(['google_set_audience', 'google_delete_audience']);

const PROBLEMS: Record<string, string> = {
  NO_CONSENT: 'no consent was sent for people in the EEA, the UK or Switzerland', DENIED_CONSENT: 'consent was denied', UNKNOWN_CONSENT: 'consent was missing or not readable',
  INVALID_FORMAT: 'the data has a form Google does not read', INTERNAL_ERROR: 'an error at Google',
};
const problem = (reason: unknown): string => { const short = text(reason).replace(/^PROCESSING_(?:ERROR|WARNING)_REASON_/, ''); return PROBLEMS[short] ?? (/^[A-Z0-9_]{1,100}$/.test(short) ? plain(short) : 'unknown'); };
/** MATCH_RATE_RANGE_51_TO_60 becomes "51 to 60%". */
const matchRange = (value: unknown): string | undefined => { const range = /^MATCH_RATE_RANGE_((?:LESS_THAN_)?\d+(?:_TO_\d+)?)$/.exec(text(value))?.[1]; return range && `${plain(range)}%`; };
const quoted = (value: string) => `'${value.replace(/[\\']/g, '\\$&')}'`;
const likeText = (value: string) => value.replace(/[[\]%_]/g, '[$&]');

/** user_list, targeting settings and Data Manager request status. References read and queries checked on 2026-12-23. */
export class GoogleAudiences {
  constructor(private readonly client: GoogleAdsRestClient) {}

  async list(input: z.infer<typeof query>): Promise<z.infer<typeof output>> {
    const account = normalizeCustomerId(input.account_id);
    if (input.upload_receipt) {
      const result = await this.uploaded(account, input.upload_receipt), [current] = await this.search(account, [`user_list.id = ${result.audience_id}`], 1);
      return { audiences: current ? [current] : [], truncated: false, upload: result };
    }
    if (input.audience_id) return { audiences: [{ ...await this.read(account, input.audience_id), used_in: (await this.uses(account, input.audience_id)).slice(0, MAX_USES) }], truncated: false };
    const found = await this.search(account, [
      ...(input.customer_lists_only ? ["user_list.type = 'CRM_BASED'"] : []), ...(input.search ? [`user_list.name LIKE ${quoted(`%${likeText(input.search)}%`)}`] : []), ...(input.cursor ? [`user_list.id < ${input.cursor}`] : []),
    ], input.limit + 1), more = found.length > input.limit, audiences = found.slice(0, input.limit);
    return { audiences, truncated: more, ...(more ? { next_cursor: audiences.at(-1)!.id } : {}) };
  }

  async read(account: string, audienceId: string): Promise<Audience> {
    if (!id.safeParse(audienceId).success) invalid('The ID of a Google audience has digits only. Use google_audiences to find it.');
    const [found] = await this.search(account, [`user_list.id = ${audienceId}`], 1);
    return found ?? invalid(`Google has no audience ${audienceId} in this account. Use google_audiences to find it.`);
  }

  private async search(account: string, conditions: string[], limit: number): Promise<Audience[]> {
    const rows = await this.client.search(account, `SELECT ${FIELDS} FROM user_list${conditions.length ? ` WHERE ${conditions.join(' AND ')}` : ''} ORDER BY user_list.id DESC LIMIT ${limit}`, { maxRows: limit });
    return rows.map(row => {
      const list = object(row.userList), type = text(list.type), open = list.membershipStatus !== 'CLOSED' && list.accountUserListStatus !== 'DISABLED', rate = whole(list.matchRatePercentage), own = list.readOnly !== true;
      const search = whole(list.sizeForSearch), display = whole(list.sizeForDisplay), days = whole(list.membershipLifeSpan);
      return {
        id: text(list.id), name: text(list.name), kind: KINDS[type] ?? (plain(type) || 'unknown'), open, can_delete: own,
        can_add_people: type === 'CRM_BASED' && own && open && object(list.crmBasedUserList).uploadKeyType === 'CONTACT_INFO',
        ...(search === undefined ? {} : { people_on_search: search }), ...(display === undefined ? {} : { people_on_display: display }), ...(rate ? { match_rate: `${rate}%` } : {}), ...(days ? { days_kept: days } : {}),
      };
    });
  }

  private async uses(account: string, audienceId: string): Promise<Array<z.infer<typeof usage>>> {
    const list = quoted(`customers/${account}/userLists/${audienceId}`), limit = MAX_USES + 1;
    const [campaigns, groups] = await Promise.all([
      this.client.search(account, `SELECT campaign.id, campaign.name, campaign.status, campaign.targeting_setting.target_restrictions, campaign_criterion.negative FROM campaign_criterion WHERE campaign_criterion.type = 'USER_LIST' AND campaign_criterion.user_list.user_list = ${list} AND campaign_criterion.status != 'REMOVED' AND campaign.status != 'REMOVED' LIMIT ${limit}`, { maxRows: limit }),
      this.client.search(account, `SELECT campaign.name, campaign.targeting_setting.target_restrictions, ad_group.id, ad_group.name, ad_group.status, ad_group.targeting_setting.target_restrictions, ad_group_criterion.negative FROM ad_group_criterion WHERE ad_group_criterion.type = 'USER_LIST' AND ad_group_criterion.user_list.user_list = ${list} AND ad_group_criterion.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED' LIMIT ${limit}`, { maxRows: limit }),
    ]);
    return [
      ...campaigns.map(row => { const campaign = object(row.campaign); return { level: 'campaign' as const, id: text(campaign.id), name: text(campaign.name), use: object(row.campaignCriterion).negative === true ? 'exclude' as const : setting(campaign) ?? 'target', status: plain(campaign.status) }; }),
      ...groups.map(row => { const group = object(row.adGroup), campaign = object(row.campaign); return { level: 'ad group' as const, id: text(group.id), name: text(group.name), campaign: text(campaign.name), use: object(row.adGroupCriterion).negative === true ? 'exclude' as const : setting(group) ?? setting(campaign) ?? 'target', status: plain(group.status) }; }),
    ];
  }

  /** Google answers requests about an upload to anybody who may use Data Manager, so only a signed receipt opens them. */
  receipt(account: string, audienceId: string, people: number, requests: readonly string[]): string {
    return this.client.dataManagerReceipt({ kind: 'google_customer_list_v1', account_id: account, audience_id: audienceId, people, requests, expires_at: Math.floor(Date.now() / 1000) + KEPT_SECONDS });
  }

  private async uploaded(account: string, signed: string): Promise<z.infer<typeof upload>> {
    const read = receipt.safeParse(this.client.verifyDataManagerReceipt(signed));
    if (!read.success || read.data.account_id !== account) invalid('This receipt belongs to another account or another tool.');
    const { audience_id, people, requests, expires_at } = read.data;
    if (expires_at * 1000 <= Date.now()) invalid('Google keeps the result of an upload for 7 days. This one is older.');
    const rows = await Promise.all(requests.map(async requestId => {
      const found = (await this.client.dataManagerRequest('status', { requestId })).requestStatusPerDestination;
      return object(Array.isArray(found) ? found[0] : undefined);
    }));
    const states = rows.map(row => text(row.requestStatus)), problems = new Map<string, number>(), rates = new Set<string>();
    let readPeople = 0, counted = false;
    for (const row of rows) {
      const added = object(row.audienceMembersIngestionStatus), removed = object(row.audienceMembersRemovalStatus);
      const part = object(added.compositeDataIngestionStatus ?? added.userDataIngestionStatus ?? removed.compositeDataRemovalStatus ?? removed.userDataRemovalStatus), records = whole(part.recordCount), rate = matchRange(part.uploadMatchRateRange);
      if (records !== undefined) { readPeople += records; counted = true; }
      if (rate) rates.add(rate);
      const errors = object(row.errorInfo).errorCounts;
      for (const error of Array.isArray(errors) ? errors.map(object) : []) problems.set(problem(error.reason), (problems.get(problem(error.reason)) ?? 0) + (whole(error.recordCount) ?? 0));
    }
    const done = states.every(state => ['SUCCESS', 'PARTIAL_SUCCESS', 'FAILED'].includes(state)), failed = states.filter(state => state === 'FAILED').length;
    const status = !done ? 'processing' : failed === states.length ? 'failed' : states.every(state => state === 'SUCCESS') ? 'done' : 'partly failed';
    return {
      audience_id, status, people_sent: people, ...(counted ? { people_read: readPeople } : {}), ...(rates.size ? { match_rate: [...rates].join(', ') } : {}),
      ...(problems.size ? { problems: [...problems].map(([reason, count]) => ({ people: count, reason })) } : {}), ...(status === 'processing' ? { note: 'Google needs at least 30 minutes, sometimes 24 hours. Do not send the list again.' } : {}),
    };
  }

  async plan(op: WriteOperation): Promise<Plan> {
    return op.tool === 'google_delete_audience' ? this.planDelete(op) : this.planUse(op);
  }

  private async planUse(op: WriteOperation): Promise<Plan> {
    const account = normalizeCustomerId(op.accountId), input = setPayload.parse(op.payload), { use } = input, level: Level = input.campaign_id ? 'campaign' : 'ad_group', target = (input.campaign_id ?? input.ad_group_id)!, { one, operation, criterion, path } = SETTING[level];
    const list = `customers/${account}/userLists/${input.audience_id}`, resource = `customers/${account}/${path}/${target}`;
    const [current, places, members] = await Promise.all([
      this.read(account, input.audience_id),
      this.client.search(account, `SELECT campaign.id, campaign.name, campaign.status, campaign.targeting_setting.target_restrictions${level === 'ad_group' ? ', ad_group.id, ad_group.name, ad_group.status, ad_group.targeting_setting.target_restrictions' : ''} FROM ${level} WHERE ${level}.id = ${target}`, { maxRows: 1 }),
      this.client.search(account, `SELECT ${level}_criterion.resource_name, ${level}_criterion.negative, ${level}_criterion.type, ${level}_criterion.user_list.user_list FROM ${level}_criterion WHERE ${level}.id = ${target} AND ${level}_criterion.type IN (${AUDIENCE_TYPES}) AND ${level}_criterion.status != 'REMOVED'`, { maxRows: 1000 }),
    ]);
    const campaign = object(places[0]?.campaign), place = level === 'campaign' ? campaign : object(places[0]?.adGroup);
    if (!place.id || place.status === 'REMOVED' || campaign.status === 'REMOVED') invalid(`Google has no ${one} ${target} in this account, or it was removed.`);
    if (use !== 'none' && !current.open) invalid('This audience is closed. Open it in Google Ads first.');
    const criteria = members.map(row => object(row[level === 'campaign' ? 'campaignCriterion' : 'adGroupCriterion'])), mine = criteria.filter(item => object(item.userList).userList === list);
    const others = criteria.filter(item => item.negative !== true && !mine.includes(item)).length, own = setting(place), above = level === 'ad_group' ? setting(campaign) : undefined, mode = own ?? above ?? 'target';
    const excluded = mine.some(item => item.negative === true), included = mine.some(item => item.negative !== true), before: Use = included ? mode : excluded ? 'exclude' : 'none';
    if (before === use) invalid(use === 'none' ? `"${current.name}" is not used in this ${one}.` : `"${current.name}" already has this use in this ${one}.`);
    const positive = use === 'observe' || use === 'target';
    // Google allows this setting on the campaign or on its ad groups, not on both.
    if (positive && above && !own && above !== use) invalid(`The campaign "${text(campaign.name)}" sets "${USES[above]}" for the audiences of all its ad groups. Use the audience on the campaign instead, or change the campaign first.`);
    const change = positive && own !== use && !above;
    const operations: Row[] = [
      ...mine.filter(item => use === 'none' || (item.negative === true) !== (use === 'exclude')).map(item => ({ [criterion]: { remove: item.resourceName } })),
      ...(change ? [{ [operation]: { update: { resourceName: resource, targetingSetting: { targetRestrictions: [...restrictions(place).filter(item => item.targetingDimension !== 'AUDIENCE'), { targetingDimension: 'AUDIENCE', bidOnly: use === 'observe' }] } }, updateMask: 'targeting_setting.target_restrictions' } }] : []),
      ...(use !== 'none' && !(use === 'exclude' ? excluded : included) ? [{ [criterion]: { create: { [level === 'campaign' ? 'campaign' : 'adGroup']: resource, ...(use === 'exclude' ? { negative: true } : {}), userList: { userList: list } } } }] : []),
    ];
    const name = text(place.name), soon = campaign.status === 'ENABLED' && place.status === 'ENABLED' ? ' The campaign is running, so this starts right away.' : '', people = Math.max(current.people_on_search ?? 0, current.people_on_display ?? 0), turned = change && others > 0 && mode !== use;
    const fields: ReviewField[] = [
      { label: 'Audience', after: `${current.name}, ${current.kind}` }, { label: level === 'campaign' ? 'Campaign' : 'Ad group', after: level === 'campaign' ? name : `${name} in ${text(campaign.name)}` },
      { label: 'Use', before: USES[before], after: USES[use] }, ...(turned ? [{ label: 'Other audiences here', before: `${others}, ${USES[mode].toLowerCase()}`, after: `${others}, ${USES[use].toLowerCase()}` }] : []),
    ];
    let done: string[] = [];
    return {
      summary: use === 'none' ? `Take audience "${current.name}" out of ${one} "${name}"` : `${USES[use]} audience "${current.name}" in ${one} "${name}"`,
      changes: [`~ audience ${input.audience_id} in ${one} ${target}: ${before} -> ${use}`, ...(change ? [`~ audience setting of ${one} ${target}: ${own ?? 'not set'} -> ${use}; ${others} other audiences`] : [])],
      notes: [], coercions: [], budgetDeltas: [],
      review: {
        provider: op.provider, accountId: op.accountId, kind: use === 'none' ? 'remove' : 'update', title: { observe: 'Observe audience', target: 'Target audience', exclude: 'Exclude audience', none: 'Take out audience' }[use], subject: name, fields,
        notices: [
          ...(use === 'target' && before !== 'target' ? [`Only people in ${others ? `the audiences of this ${one}` : 'this audience'} will see these ads.${soon}`] : []),
          ...(before === 'target' && use !== 'target' && !others ? [`This was the only audience here. The ads are no longer limited to it.${soon}`] : []),
          ...(turned ? [`Google has one setting for all audiences of ${level === 'campaign' ? 'a campaign' : 'an ad group'}. The ${others === 1 ? 'other one changes' : `${others} others change`} too.`] : []),
          ...(use === 'target' && people < MINIMUM ? [`Google shows ads to a list from ${MINIMUM} matched people on. This one has ${people ? `about ${people}` : 'none yet'}.`] : []),
        ],
      },
      execute: async validateOnly => {
        const response = await this.client.googleAdsMutate(account, operations, { validateOnly });
        done = (response.mutateOperationResponses ?? []).flatMap(item => Object.values(item).flatMap(result => result?.resourceName ?? []));
        if (!validateOnly && done.length !== operations.length) throw new AdportError('PROVIDER_ERROR', 'Google did not confirm every step. Check the audience with google_audiences before you try again.', { resourceIds: done });
        return validateOnly ? [] : [resource];
      },
      resultDetails: () => ({ audience_id: input.audience_id, [`${level}_id`]: target, use }),
    };
  }

  private async planDelete(op: WriteOperation): Promise<Plan> {
    const account = normalizeCustomerId(op.accountId), { audience_id: audienceId } = deletePayload.parse(op.payload), [current, uses] = await Promise.all([this.read(account, audienceId), this.uses(account, audienceId)]);
    if (!current.can_delete) invalid('Google manages this audience, or another account shares it. It cannot be deleted here.');
    const size = Math.max(current.people_on_search ?? 0, current.people_on_display ?? 0), shown = uses.slice(0, 5).map(item => item.name).join(', ');
    return {
      summary: `Delete audience "${current.name}"`, changes: [`- audience ${audienceId} "${current.name}"; used in ${uses.length} places`], notes: [], coercions: [], budgetDeltas: [],
      review: {
        provider: op.provider, accountId: op.accountId, kind: 'remove', title: 'Delete audience', subject: current.name,
        fields: [{ label: 'Kind', after: current.kind }, ...(size ? [{ label: 'People', after: `About ${size.toLocaleString('en')}` }] : []), { label: 'Used in', after: uses.length ? `${shown}${uses.length > 5 ? ` and ${uses.length > MAX_USES ? 'many' : uses.length - 5} more` : ''}` : 'No campaign' }],
        notices: ['This cannot be undone.', ...(uses.some(item => item.use === 'exclude') ? ['Campaigns that exclude these people will reach them again.'] : [])],
      },
      execute: async validateOnly => {
        const removed = (await this.client.mutate(account, 'userLists', [{ remove: `customers/${account}/userLists/${audienceId}` }], { validateOnly })).results ?? [];
        if (!validateOnly && removed.length !== 1) throw new AdportError('PROVIDER_ERROR', 'Google did not confirm the deletion. Check the audience with google_audiences.');
        return validateOnly ? [] : [audienceId];
      },
      resultDetails: () => ({ audience_id: audienceId, deleted: true }),
    };
  }
}

const restrictions = (place: Row): Row[] => { const list = object(place.targetingSetting).targetRestrictions; return Array.isArray(list) ? list.map(object) : []; };
/** Undefined when nothing is set. Google then limits the ads to the audience. */
function setting(place: Row): 'observe' | 'target' | undefined {
  const found = restrictions(place).find(item => item.targetingDimension === 'AUDIENCE');
  return found && (found.bidOnly === true ? 'observe' : 'target');
}

export function googleAudienceTools(provider: GoogleAdsProvider): AnyToolDefinition[] {
  return [
    defineTool({ name: 'google_audiences', namespace: 'google', catalog: { category: 'audiences', exposure: 'standard' }, annotations: { readOnly: true }, input: query, output,
      description: 'List the audiences of a Google Ads account with their size and match rate: customer lists, website visitors and others. Use audience_id to see where one is used, and upload_receipt to see what became of an uploaded customer list.',
      handler: input => provider.audiences.list(input) }),
    guardedWriteTool({ name: 'google_set_audience', namespace: 'google', catalog: { category: 'audiences', exposure: 'standard' }, provider: 'google', kind: 'update', payload: setPayload,
      description: 'Observe, target or exclude an audience in a Google campaign or ad group, or take it out.' }),
    guardedWriteTool({ name: 'google_delete_audience', namespace: 'google', provider: 'google', kind: 'remove', destructive: true, payload: deletePayload, description: 'Delete a Google audience of this account.' }),
  ];
}
