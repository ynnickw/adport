import { AdportError, isRecord as object, type AdProvider, type Account, type AnalyticsGoal, type AcquisitionQuery, type AcquisitionReport,
  type NormalizedQuery, type Report, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import type { PostHogClient } from './client.js';
import { readAcquisition, type PostHogGoal, type PostHogProject, type RevenueEvent } from './acquisition.js';

/** Personal API key or OAuth scopes the adapter needs. All are read scopes. */
export const POSTHOG_READ_SCOPES = ['project:read', 'action:read', 'event_definition:read', 'query:read'] as const;

type Row = Record<string, unknown>;

const isEventName = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 400 && !/[\u0000-\u001f]/.test(value);

/** Stable goal IDs: `action:<id>` for Actions and `event:<name>` for custom events. */
export function posthogGoalId(value: string): PostHogGoal {
  const action = /^action:([1-9]\d{0,15})$/.exec(value);
  if (action) return { id: value, kind: 'action', actionId: Number(action[1]) };
  const event = value.startsWith('event:') ? value.slice('event:'.length) : undefined;
  if (isEventName(event)) return { id: value, kind: 'event', event };
  throw new AdportError('INVALID_INPUT', 'PostHog goal IDs look like action:<id> or event:<name>. Use analytics_goals.');
}

const COUNTING = 'per_event';
function currencyCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : undefined;
}

/** Revenue analytics events with an amount in the project base currency, or why revenue is unavailable. */
function revenueEvents(config: unknown, base: string | undefined): { events: RevenueEvent[]; limitation?: string } {
  const events = object(config) && Array.isArray(config.events) ? config.events.filter(object) : [];
  if (!base) return { events: [], limitation: 'PostHog has no revenue base currency for this project. Revenue is unavailable.' };
  if (!events.length) return { events: [], limitation: 'No revenue events are configured in PostHog revenue analytics. Revenue is unavailable.' };
  const result: RevenueEvent[] = [];
  for (const raw of events) {
    const currency = object(raw.revenueCurrencyProperty) ? raw.revenueCurrencyProperty : {};
    const fixed = currencyCode(currency.static), property = typeof currency.property === 'string' && currency.property ? currency.property : undefined;
    if (typeof raw.eventName !== 'string' || !raw.eventName || typeof raw.revenueProperty !== 'string' || !raw.revenueProperty || (!fixed && !property))
      return { events: [], limitation: 'A PostHog revenue event lacks an event, amount property or currency. Revenue is unavailable.' };
    if (fixed && fixed !== base) return { events: [], limitation: `A PostHog revenue event records ${fixed} while the base currency is ${base}. Revenue is unavailable because Adport does not convert currencies.` };
    const minor = raw.currencyAwareDecimal === true;
    const digits = minor ? new Intl.NumberFormat('en', { style: 'currency', currency: base }).resolvedOptions().maximumFractionDigits ?? 2 : 0;
    result.push({ event: raw.eventName, amountProperty: raw.revenueProperty, ...(property ? { currencyProperty: property } : {}), divisor: 10 ** digits });
  }
  return { events: result };
}

function project(raw: Row, id: string): PostHogProject {
  const revenueConfig = raw.revenue_analytics_config;
  const base = currencyCode(object(revenueConfig) ? revenueConfig.base_currency : undefined) ?? currencyCode(raw.base_currency);
  return { id, name: typeof raw.name === 'string' ? raw.name : id, timezone: typeof raw.timezone === 'string' ? raw.timezone : undefined,
    currency: base, revenue: revenueEvents(revenueConfig, base), ...savedConversionGoals(raw) };
}

/** Web and marketing analytics conversion goals saved on the project: a plain event or an Action without extra filters. */
function savedConversionGoals(raw: Row): Pick<PostHogProject, 'configuredGoals' | 'savedGoals'> {
  const config = object(raw.marketing_analytics_config) ? raw.marketing_analytics_config : {};
  const goals = Array.isArray(config.conversion_goals) ? config.conversion_goals.filter(object) : [];
  const result: Array<AnalyticsGoal & PostHogGoal> = [];
  for (const goal of goals) {
    if (Array.isArray(goal.properties) && goal.properties.length) continue;
    if (goal.math !== undefined && goal.math !== null && goal.math !== 'total') continue;
    const name = typeof goal.conversion_goal_name === 'string' && goal.conversion_goal_name ? goal.conversion_goal_name : undefined;
    if (goal.kind === 'ActionsNode' && /^[1-9]\d{0,15}$/.test(String(goal.id)))
      result.push({ ...posthogGoalId('action:' + goal.id), name: name ?? (typeof goal.name === 'string' ? goal.name : 'Action ' + goal.id), counting_method: COUNTING });
    else if (goal.kind === 'EventsNode' && isEventName(goal.event))
      result.push({ ...posthogGoalId('event:' + goal.event), name: name ?? goal.event, counting_method: COUNTING });
  }
  return { configuredGoals: result, savedGoals: goals.length };
}

/** The project was deleted, or the credentials no longer reach it. */
const isUnreadableProject = (error: unknown) => error instanceof AdportError && object(error.details) && ['not_found', 'access_denied'].includes(String(error.details.reason));

export class PostHogProvider implements AdProvider {
  readonly id = 'posthog';
  get acquisitionAnalytics() { return this; }
  constructor(private readonly client: PostHogClient) {}
  capabilities() { return { serverDryRun: false, reporting: false }; }
  async report(_query: NormalizedQuery): Promise<Report> { throw new AdportError('INVALID_INPUT', 'Use analytics_acquisition_report for this PostHog project.'); }
  async previewWrite(_op: WriteOperation): Promise<WritePreview> { throw new AdportError('POLICY_VIOLATION', 'Website analytics is read-only.'); }
  async applyWrite(_op: WriteOperation): Promise<WriteResult> { throw new AdportError('POLICY_VIOLATION', 'Website analytics is read-only.'); }

  async listAccounts(): Promise<Account[]> {
    const unreadable: unknown[] = [];
    const accounts = await Promise.all([...this.client.projectIds].map(async (id): Promise<Account> => {
      try {
        const { name, timezone, currency } = await this.project(id);
        return { provider: this.id, id, name, ...(currency ? { currency } : {}), ...(timezone ? { timezone } : {}) };
      } catch (error) {
        if (!isUnreadableProject(error)) throw error;
        unreadable.push(error);
        return { provider: this.id, id, name: '(details unavailable)', status: 'UNKNOWN' };
      }
    }));
    if (unreadable.length === accounts.length) throw unreadable[0];
    return accounts;
  }

  private async project(accountId: string): Promise<PostHogProject> {
    const id = this.client.project(accountId);
    return project(await this.client.projectSettings(id), id);
  }

  private async goals(site: PostHogProject): Promise<Array<AnalyticsGoal & PostHogGoal>> {
    const [actions, events] = await Promise.all([
      this.client.list(site.id, 'actions'),
      this.client.list(site.id, 'event_definitions', { event_type: 'event_custom', exclude_hidden: 'true', limit: '500' }),
    ]);
    const liveActions = new Set(actions.filter(action => action.deleted !== true).map(action => 'action:' + action.id));
    // Saved goals come first. A saved goal whose Action was deleted is dropped; matchesAction would reject it.
    const goals = new Map(site.configuredGoals.filter(goal => goal.kind === 'event' || liveActions.has(goal.id)).map(goal => [goal.id, goal]));
    for (const action of actions) {
      if (action.deleted === true) continue;
      if (!/^[1-9]\d{0,15}$/.test(String(action.id)) || (action.name != null && typeof action.name !== 'string'))
        throw new AdportError('PROVIDER_ERROR', 'PostHog returned an invalid Action for this project.');
      const goal = posthogGoalId('action:' + action.id);
      if (!goals.has(goal.id)) goals.set(goal.id, { ...goal, name: typeof action.name === 'string' && action.name ? action.name : 'Action ' + action.id, counting_method: COUNTING });
    }
    for (const definition of events) {
      if (typeof definition.name !== 'string') throw new AdportError('PROVIDER_ERROR', 'PostHog returned an invalid event definition.');
      // Built-in events start with $. Custom events are the ones a project designates as conversions.
      if (!isEventName(definition.name) || definition.name.startsWith('$')) continue;
      const goal = posthogGoalId('event:' + definition.name);
      if (!goals.has(goal.id)) goals.set(goal.id, { ...goal, name: definition.name, counting_method: COUNTING });
    }
    return [...goals.values()];
  }

  async listGoals(accountId: string): Promise<AnalyticsGoal[]> {
    return (await this.goals(await this.project(accountId))).map(({ id, name, counting_method }) => ({ id, name, counting_method }));
  }

  async acquisitionReport(query: AcquisitionQuery): Promise<AcquisitionReport> {
    const site = await this.project(query.account_id);
    const selected = query.goal_ids?.map(posthogGoalId);
    const goals = await this.goals(site), available = new Set(goals.map(goal => goal.id));
    if (selected?.some(goal => !available.has(goal.id))) throw new AdportError('INVALID_INPUT', 'A selected goal is missing from this PostHog project. Refresh analytics_goals.');
    // Without goal_ids, conversions use the project's saved conversion goals that still resolve.
    const saved = new Set(site.configuredGoals.map(goal => goal.id));
    return readAcquisition(this.client, site, query, selected ?? goals.filter(goal => saved.has(goal.id)), Boolean(selected));
  }
}
