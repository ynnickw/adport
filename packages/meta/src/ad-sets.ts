import { AdportError, type ReviewField, type WriteGuard, type WritePreview } from '@adport/core';
import { z } from 'zod';
import { adSetPromotedObject, type AdSetPromotedObject } from './app-schemas.js';
import { audienceNames, describeAudience, readable, unavailableNotice } from './audience-review.js';
import { MetaGraphClient } from './client.js';
import type { MetaConversionService } from './conversions.js';
import type { campaignOutput } from './outputs.js';
import { CENTS_TO_MICROS, PAUSED_BY_POLICY, type WritePlan } from './plan.js';
import { accountTimeZone, checkSchedule, scheduleFields, time } from './schedule.js';

type Row = Record<string, unknown>;
const object = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const cents = z.number().int().positive();

export const createAdSetInput = z.object({
  campaign_id: z.string(),
  name: z.string().min(1),
  countries: z.array(z.string().length(2)).min(1).optional().describe('ISO country codes. Use targeting instead for regions, cities or a narrower audience'),
  targeting: z.record(z.string(), z.unknown()).optional().describe('Complete Meta targeting object: geo_locations (countries, regions, cities), age_min, age_max, genders (1 men, 2 women), locales, '
    + 'flexible_spec with interests, behaviors and demographics from meta_search_targeting, custom_audiences, excluded_custom_audiences, publisher_platforms, positions'),
  advantage_audience: z.boolean().optional().describe('true lets Meta deliver beyond ages, genders, interests and audiences in targeting. Defaults to false when targeting contains any of them'),
  promoted_object: adSetPromotedObject.optional().describe('What to optimize for. Sales and leads need a pixel event or custom conversion; app promotion needs the app of its campaign'),
  user_os: z.array(z.string().trim().min(1).max(100)).min(1).max(10).optional().describe('Meta targeting OS strings, for example iOS_ver_14.0_and_above; compatibility is validated by Meta'),
  daily_budget_cents: cents.optional().describe('Minor currency units'),
  lifetime_budget_cents: cents.optional().describe('Minor currency units for the whole run; needs end_time'),
  start_time: time.optional().describe('ISO 8601 with offset; starts right away when omitted'),
  end_time: time.optional().describe('ISO 8601 with offset; at least 24 hours after the start'),
  optimization_goal: z.string().optional(),
  billing_event: z.string().optional(),
  destination_type: z.string().regex(/^[A-Z][A-Z_]+$/).optional().describe('Where people go, such as WEBSITE, MESSENGER, WHATSAPP or ON_AD for instant forms'),
  attribution_spec: z.array(z.object({ event_type: z.enum(['CLICK_THROUGH', 'VIEW_THROUGH', 'ENGAGED_VIDEO_VIEW']), window_days: z.number().int().positive() })).min(1).max(3).optional()
    .describe('Attribution windows, for example 7 days CLICK_THROUGH and 1 day VIEW_THROUGH'),
  bid_strategy: z.enum(['LOWEST_COST_WITHOUT_CAP', 'LOWEST_COST_WITH_BID_CAP', 'COST_CAP', 'LOWEST_COST_WITH_MIN_ROAS']).optional(),
  bid_amount: cents.optional().describe('Bid or cost cap in account minor currency units, not whole currency units'),
  bid_constraints: z.object({ roas_average_floor: z.number().int().positive().describe('Meta API ROAS floor, scaled by 10000: 15000 means 1.5x') }).optional(),
  dsa_beneficiary: z.string().trim().min(1).optional().describe('Actual person or organization benefiting from the ads; required by Meta for EU targeting'),
  dsa_payor: z.string().trim().min(1).optional().describe('Actual person or organization paying for the ads; may be the same as the beneficiary'),
  status: z.enum(['ACTIVE', 'PAUSED']).optional(),
}).superRefine((value, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  const located = value.targeting?.geo_locations !== undefined;
  if (Boolean(value.countries) === located) issue('countries', 'Pass either countries or targeting.geo_locations');
  if (value.user_os && value.targeting?.user_os !== undefined) issue('user_os', 'Pass user_os once');
  if (value.daily_budget_cents && value.lifetime_budget_cents) issue('lifetime_budget_cents', 'Choose a daily or a lifetime budget');
  if (value.lifetime_budget_cents && !value.end_time) issue('end_time', 'A lifetime budget needs an end_time');
});
type CreateAdSet = z.infer<typeof createAdSetInput>;

/** Meta may only treat these as suggestions when Advantage+ audience is on. Location, language and exclusions always hold. */
const AUDIENCE = ['age_min', 'age_max', 'age_range', 'genders', 'flexible_spec', 'custom_audiences', 'interests', 'behaviors', 'life_events', 'industries', 'income',
  'family_statuses', 'relationship_statuses', 'education_statuses', 'education_schools', 'education_majors', 'college_years', 'work_employers', 'work_positions'];

function buildTargeting(payload: CreateAdSet): { targeting: Row; note?: string } {
  const targeting: Row = { ...payload.targeting, ...(payload.countries ? { geo_locations: { countries: payload.countries } } : {}), ...(payload.user_os ? { user_os: payload.user_os } : {}) };
  const automation = object(targeting.targeting_automation), given = automation.advantage_audience;
  if (payload.advantage_audience !== undefined && given !== undefined && Boolean(Number(given)) !== payload.advantage_audience) invalid('advantage_audience and targeting.targeting_automation differ. Pass one of them.');
  const limited = AUDIENCE.some(key => targeting[key] !== undefined);
  // Without this flag Meta refuses some audiences and silently widens others.
  const wide = payload.advantage_audience ?? (given === undefined ? limited ? false : undefined : Boolean(Number(given)));
  if (wide === undefined) return { targeting };
  return { targeting: { ...targeting, targeting_automation: { ...automation, advantage_audience: wide ? 1 : 0 } },
    ...(limited && wide ? { note: 'Advantage+ audience is on: Meta may deliver beyond the ages, genders, interests and audiences you chose.' } : {}) };
}

const CONVERSION_GOALS = new Set(['OFFSITE_CONVERSIONS', 'VALUE', 'APP_INSTALLS_AND_OFFSITE_CONVERSIONS']);

export class MetaAdSetService {
  constructor(private readonly client: MetaGraphClient, private readonly access: {
    campaign: (account: string, id: string) => Promise<z.infer<typeof campaignOutput>>;
    application: (account: string, id: string) => Promise<void>;
    page: (pageId: string) => Promise<void>;
    conversions: MetaConversionService;
  }) {}

  async planCreate(act: string, payload: CreateAdSet, guard: WriteGuard): Promise<WritePlan> {
    const coercions: string[] = [], notes: string[] = [];
    let status = payload.status ?? 'ACTIVE';
    if (guard.forcePausedCreation && status === 'ACTIVE') {
      status = 'PAUSED';
      coercions.push(PAUSED_BY_POLICY);
    }
    const promoted = payload.promoted_object;
    const goal = payload.optimization_goal ?? (promoted?.custom_event_type || promoted?.custom_conversion_id ? 'OFFSITE_CONVERSIONS'
      : promoted?.application_id ? 'APP_INSTALLS' : promoted?.page_id && payload.destination_type === 'ON_AD' ? 'LEAD_GENERATION' : 'LINK_CLICKS');
    const { targeting, note } = buildTargeting(payload);
    if (note) notes.push(note);
    checkSchedule(payload, payload.lifetime_budget_cents !== undefined);
    const fields: Row = {
      name: payload.name,
      campaign_id: payload.campaign_id,
      optimization_goal: goal,
      billing_event: payload.billing_event ?? 'IMPRESSIONS',
      targeting,
      status,
    };
    const bidStrategy = bidding(payload, goal);
    const campaign = await this.access.campaign(act, payload.campaign_id);
    if (promoted) fields.promoted_object = promoted;
    const [aim, names, zone] = await Promise.all([this.checkGoal(act, campaign, promoted, goal, payload), audienceNames(this.client, act, [targeting]),
      payload.start_time || payload.end_time ? accountTimeZone(this.client, act) : '']);
    notes.push(...aim.notes, ...unavailableNotice(names));
    if (bidStrategy !== undefined) fields.bid_strategy = bidStrategy;
    for (const key of ['bid_amount', 'bid_constraints', 'dsa_beneficiary', 'dsa_payor', 'destination_type', 'attribution_spec', 'start_time', 'end_time'] as const) {
      if (payload[key] !== undefined) fields[key] = payload[key];
    }
    const budgetDeltas: WritePreview['budgetDeltas'] = [];
    if (payload.daily_budget_cents) {
      fields.daily_budget = payload.daily_budget_cents;
      budgetDeltas.push({ target: `new ad set "${payload.name}" daily budget`, toMicros: payload.daily_budget_cents * CENTS_TO_MICROS });
    }
    if (payload.lifetime_budget_cents) {
      fields.lifetime_budget = payload.lifetime_budget_cents;
      budgetDeltas.push({ target: `new ad set "${payload.name}" lifetime budget`, toMicros: payload.lifetime_budget_cents * CENTS_TO_MICROS });
    }
    const audience = payload.countries ? `countries=[${payload.countries.join(', ')}]` : JSON.stringify(targeting);
    return {
      summary: `Create ad set "${payload.name}" in campaign ${payload.campaign_id} (${status})`,
      changes: [
        `+ ad_set "${payload.name}" targeting ${audience} goal=${goal} billing=${fields.billing_event} status=${status}`
          + (payload.daily_budget_cents ? ` daily_budget=${payload.daily_budget_cents}` : payload.lifetime_budget_cents ? ` lifetime_budget=${payload.lifetime_budget_cents}` : ' (budget on campaign/CBO)'),
        `+ bidding strategy=${bidStrategy ?? 'inherited from campaign'}`
          + (payload.bid_amount !== undefined ? ` bid_amount=${payload.bid_amount} minor units` : '')
          + (payload.bid_constraints !== undefined ? ` bid_constraints=${JSON.stringify(payload.bid_constraints)}` : ''),
        ...(payload.dsa_beneficiary !== undefined ? [`+ advertiser (DSA beneficiary)=${payload.dsa_beneficiary}`] : []),
        ...(payload.dsa_payor !== undefined ? [`+ payer (DSA)=${payload.dsa_payor}`] : []),
        ...(promoted?.application_id ? [`+ application ${promoted.application_id} store=${promoted.object_store_url}`] : []),
        ...(promoted && !promoted.application_id ? [`+ promoted object ${JSON.stringify(promoted)}`] : []),
        ...(payload.user_os ? [`+ operating systems=[${payload.user_os.join(', ')}]`] : []),
        ...(payload.start_time || payload.end_time ? [`+ schedule start=${payload.start_time ?? 'now'} end=${payload.end_time ?? 'none'}`] : []),
        ...(payload.destination_type ? [`+ destination ${payload.destination_type}`] : []),
        ...(payload.attribution_spec ? [`+ attribution ${payload.attribution_spec.map(item => `${item.window_days}d ${item.event_type}`).join(', ')}`] : []),
      ],
      coercions, budgetDeltas,
      ...(notes.length ? { notes } : {}),
      review: { provider: 'meta', accountId: act, kind: 'create', title: 'Create ad set', subject: payload.name, notices: notes, fields: [
        { label: 'Campaign', after: campaign.name ?? payload.campaign_id },
        ...budgetDeltas.map((delta): ReviewField => ({ label: payload.daily_budget_cents ? 'Daily budget' : 'Lifetime budget', after: delta.toMicros, format: 'money' })),
        ...(zone ? scheduleFields(payload, zone) : []),
        ...aim.fields,
        ...describeAudience(targeting, names),
        ...bidFields(payload, bidStrategy),
        ...(payload.billing_event && payload.billing_event !== 'IMPRESSIONS' ? [{ label: 'Billed for', after: readable(payload.billing_event) }] : []),
        ...(payload.destination_type ? [{ label: 'Destination', after: readable(payload.destination_type) }] : []),
        ...(payload.attribution_spec ? [{ label: 'Attribution', after: payload.attribution_spec.map(item => `${item.window_days} ${item.window_days === 1 ? 'day' : 'days'} after ${ATTRIBUTION[item.event_type]}`).join(', ') }] : []),
        ...(payload.dsa_beneficiary ? [{ label: 'Advertiser', after: payload.dsa_beneficiary }] : []), ...(payload.dsa_payor ? [{ label: 'Payer', after: payload.dsa_payor }] : []),
        { label: 'Status', after: readable(status) },
      ] },
      execute: async validateOnly => {
        const result = await this.client.post<{ id?: string }>(`act_${act}/adsets`, { ...fields, ...(validateOnly ? { execution_options: ['validate_only'] } : {}) });
        return result.id ? [result.id] : [];
      },
    };
  }

  /** Meta's dry run accepts goals that a campaign objective does not support, so the documented pairs are checked here. */
  private async checkGoal(act: string, campaign: z.infer<typeof campaignOutput>, promoted: AdSetPromotedObject | undefined, goal: string, payload: CreateAdSet): Promise<{ fields: ReviewField[]; notes: string[] }> {
    const objective = campaign.objective ?? '';
    if (objective === 'OUTCOME_APP_PROMOTION' && !promoted?.application_id) invalid('App-promotion ad sets require promoted_object.application_id and object_store_url.');
    if (campaign.is_skadnetwork_attribution && !campaign.promoted_object?.application_id) {
      invalid('The SKAdNetwork campaign has no application binding. Meta requires this binding at campaign creation; create a new paused campaign with promoted_object.');
    }
    if (promoted?.application_id) {
      if (objective !== 'OUTCOME_APP_PROMOTION') invalid('The application binding requires an OUTCOME_APP_PROMOTION parent campaign.');
      if (campaign.promoted_object?.application_id && campaign.promoted_object.application_id !== promoted.application_id) invalid('The ad set application must match the campaign application binding.');
      if (campaign.promoted_object?.object_store_url && campaign.promoted_object.object_store_url !== promoted.object_store_url) invalid('The ad set store URL must match the campaign application binding.');
      await this.access.application(act, promoted.application_id);
    }
    const event = promoted?.pixel_id ?? promoted?.custom_conversion_id;
    if (CONVERSION_GOALS.has(goal)) {
      if (goal === 'OFFSITE_CONVERSIONS' && !event && !promoted?.custom_event_type) invalid('OFFSITE_CONVERSIONS needs a promoted_object, for example pixel_id from meta_list_pixels with custom_event_type PURCHASE or LEAD.');
      if (event && ['OUTCOME_TRAFFIC', 'OUTCOME_AWARENESS'].includes(objective)) {
        invalid(`Meta cannot optimize for ${goal} in a campaign with the objective ${objective}. Create a campaign with OUTCOME_SALES or OUTCOME_LEADS, or choose another optimization_goal.`);
      }
    }
    if (promoted?.page_id) await this.access.page(promoted.page_id);
    const optimizes = (after: string, notes: string[] = []) => ({ fields: [{ label: 'Optimizes for', after }], notes });
    if (promoted?.pixel_id) return this.describePixel(act, promoted.pixel_id, promoted.custom_event_str ?? readable(promoted.custom_event_type!), goal);
    if (promoted?.custom_conversion_id) {
      const { conversion } = await this.access.conversions.get(act, promoted.custom_conversion_id);
      if (conversion.is_archived === true || conversion.is_unavailable === true) invalid('This custom conversion is archived or unavailable. Choose another one.');
      const name = `Custom conversion "${conversion.name ?? promoted.custom_conversion_id}"`;
      return CONVERSION_GOALS.has(goal) ? optimizes(name) : { fields: [{ label: 'Optimizes for', after: readable(goal) }, { label: 'Measures', after: name }], notes: [] };
    }
    // Easy to miss, and it cannot be changed later.
    if (goal === 'LINK_CLICKS' && ['OUTCOME_SALES', 'OUTCOME_LEADS'].includes(objective) && !payload.optimization_goal) {
      return optimizes(readable(goal), [`Optimizes for link clicks, not for ${objective === 'OUTCOME_SALES' ? 'purchases' : 'leads'}. For those, pass promoted_object with a pixel event.`]);
    }
    if (promoted?.application_id) return { fields: [{ label: 'Optimizes for', after: promoted.custom_event_type && CONVERSION_GOALS.has(goal) ? `${promoted.custom_event_str ?? readable(promoted.custom_event_type)} in the app` : readable(goal) },
      { label: 'App', after: promoted.object_store_url! }], notes: [] };
    return optimizes(readable(goal));
  }

  private async describePixel(act: string, pixelId: string, event: string, goal: string): Promise<{ fields: ReviewField[]; notes: string[] }> {
    const pixels = await this.client.getPaged<{ id?: string; name?: string; last_fired_time?: string }>(`act_${act}/adspixels`, { fields: 'id,name,last_fired_time', limit: '100' }, 500);
    const pixel = pixels.find(row => row.id === pixelId);
    if (!pixel) return invalid(`Pixel ${pixelId} is not available to this ad account.${pixels.length ? ` Available: ${pixels.slice(0, 5).map(row => `${row.name ?? 'Pixel'} (${row.id})`).join(', ')}.` : ' It has no pixels.'}`);
    const name = pixel.name ?? pixelId, source = `${event}, pixel "${name}"`, last = pixel.last_fired_time ? new Date(pixel.last_fired_time) : undefined;
    const received = last && !Number.isNaN(last.getTime()) ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(last) : undefined;
    return {
      fields: [...(CONVERSION_GOALS.has(goal) ? [{ label: 'Optimizes for', after: source }] : [{ label: 'Optimizes for', after: readable(goal) }, { label: 'Measures', after: source }]), { label: 'Last pixel data', after: received ?? 'None yet' }],
      notes: received ? [] : [`The pixel "${name}" has not received any data yet. Check it on your website first.`],
    };
  }
}

const ATTRIBUTION = { CLICK_THROUGH: 'a click', VIEW_THROUGH: 'a view', ENGAGED_VIDEO_VIEW: 'an engaged view' };
const BIDDING = { LOWEST_COST_WITHOUT_CAP: 'Highest volume, no cap', LOWEST_COST_WITH_BID_CAP: 'Bid cap', COST_CAP: 'Cost per result goal', LOWEST_COST_WITH_MIN_ROAS: 'Minimum ROAS' };

function bidFields(payload: Pick<CreateAdSet, 'bid_amount' | 'bid_constraints'>, strategy: CreateAdSet['bid_strategy']): ReviewField[] {
  return [{ label: 'Bidding', after: strategy ? BIDDING[strategy] : 'Set by the campaign' }, ...(payload.bid_amount ? [{ label: strategy === 'COST_CAP' ? 'Cost per result' : 'Bid', after: payload.bid_amount * CENTS_TO_MICROS, format: 'money' as const }] : []),
    ...(payload.bid_constraints ? [{ label: 'ROAS floor', after: `${payload.bid_constraints.roas_average_floor / 10_000}x` }] : [])];
}

/** The new bidding of an ad set beside its current one, with caps as money instead of cents. */
export function compareBidding(current: Record<string, unknown>, next: Pick<CreateAdSet, 'bid_strategy' | 'bid_amount' | 'bid_constraints'>): ReviewField[] {
  const now = current as Pick<CreateAdSet, 'bid_strategy' | 'bid_amount' | 'bid_constraints'>;
  const before = new Map(bidFields(now, now.bid_strategy && now.bid_strategy in BIDDING ? now.bid_strategy : undefined).map(field => [field.label, field.after]));
  return bidFields(next, next.bid_strategy).map(field => before.has(field.label) && before.get(field.label) !== field.after ? { ...field, before: before.get(field.label) } : field);
}

/** Never override campaign bidding for CBO, or infer a strategy when a caller supplied a cap or ROAS floor for an inherited one. */
function bidding(payload: CreateAdSet, goal: string): CreateAdSet['bid_strategy'] {
  const limits = payload.bid_amount !== undefined || payload.bid_constraints !== undefined;
  const strategy = payload.bid_strategy ?? ((payload.daily_budget_cents !== undefined || payload.lifetime_budget_cents !== undefined) && !limits ? 'LOWEST_COST_WITHOUT_CAP' : undefined);
  if (strategy === 'LOWEST_COST_WITHOUT_CAP' && limits) invalid('LOWEST_COST_WITHOUT_CAP cannot include bid_amount or bid_constraints.');
  if ((strategy === 'LOWEST_COST_WITH_BID_CAP' || strategy === 'COST_CAP') && payload.bid_amount === undefined) invalid(`${strategy} requires bid_amount in minor currency units.`);
  if (strategy === 'LOWEST_COST_WITH_MIN_ROAS' && (payload.bid_constraints === undefined || !['VALUE', 'ADVERTISER_SILOED_VALUE'].includes(goal))) {
    invalid('LOWEST_COST_WITH_MIN_ROAS requires bid_constraints.roas_average_floor and VALUE or ADVERTISER_SILOED_VALUE optimization.');
  }
  return strategy;
}
