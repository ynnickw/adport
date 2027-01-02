import { canonicalAccountId } from '../account-id.js';
import { monthProgress, type BriefFreeze } from '../brief.js';
import { isRecord } from '../json.js';
import { budgetKind, type WriteOperation, type WritePreview } from '../provider.js';
import type { ChangeReview, ChangeReviewer } from './engine.js';

/** Project records. They are not ad changes. */
const INTERNAL = new Set(['media', 'monitoring', 'brief']);
/** A pace older than this says too little about today's spend. */
const STALE_MS = 48 * 3_600_000;

export interface PlannedBudget {
  /** Names the plan in messages, e.g. "Google Ads, EUR". */
  label: string;
  provider: string | null;
  accountId: string | null;
  currency: string;
  amount: number;
  spent: number | null;
  projected: number | null;
  checkedAt: Date | null;
  /** This connection must not learn the amounts, only that the plan limits a change. */
  hidden?: boolean;
}
export interface ProjectRules {
  timeZone: string;
  blockedWords: readonly string[];
  campaignNamePattern: string | null;
  freezes: readonly BriefFreeze[];
  blockOverBudget: boolean;
  budgets: readonly PlannedBudget[];
  /** Currency of an account as the project knows it. */
  currencyOf(provider: string, accountId: string): string | null;
  /** Budget changes that went live lately. The projection follows the last seven days, so it only knows part of them. */
  recentChanges?: ReadonlyArray<{ provider: string; accountId: string; currency: string | null; daily: number; at: Date }>;
}

type BudgetDelta = WritePreview['budgetDeltas'][number];
/** The difference in currency units, or undefined when the platform did not report the previous amount. */
const growth = ({ fromMicros, toMicros, additional }: BudgetDelta) => additional ? toMicros / 1e6 : fromMicros === undefined ? undefined : (toMicros - fromMicros) / 1e6;
/** What a change adds to one day of spend, counting daily budgets whose previous amount is known. */
export const dailyBudgetChange = (deltas: readonly BudgetDelta[]): number =>
  deltas.reduce((sum, delta) => budgetKind(delta) === 'daily' ? sum + (growth(delta) ?? 0) : sum, 0);

/** Tools whose text fields describe lists, labels or tracking. Nobody sees them in an ad. Only Gravity keeps the brand name on the ad group. */
const NOT_AD_TEXT = /audience|keyword|label|experiment|conversion|targeting|remarketing|uet_tag|location_group|board|product_group|signals|lookalike|(?<!gravity_create_)ad_group$|adsquad/;
const TEXT_FIELD = /^(?:ad_?text|copy|commentary|message|body|bodies|captions?|(?:long_|short_)?headlines?|(?:link_)?descriptions?|description[12]|(?:sub_?)?titles?|texts?|callout_text|link_text|display_text|display_name|path[12]|header|values|tagline|cta|promo_?text|video_(?:title|description)|preview_headline|alt(?:ernative)?_text|brand_name|app_name|advertiser_name|product_(?:detail|highlight)|questions?|consents?|legal_?disclaimer)$/i;
const NOT_TEXT = /(?:^|_)(?:ids?|urls?|link|hash|sha256|path|uri)$|^(?:predefinedField|signals|targeting\w*|url_custom_parameters)$/i;

/** Every string of a change that people can read in the ad. */
export function adText(op: Pick<WriteOperation, 'tool' | 'kind' | 'payload'>): string[] {
  if (op.kind === 'remove' || NOT_AD_TEXT.test(op.tool)) return [];
  const found: string[] = [];
  const walk = (value: unknown, key: string, textual: boolean, story: boolean) => {
    if (NOT_TEXT.test(key)) return;
    // Meta calls the headline of a link ad "name".
    textual ||= TEXT_FIELD.test(key) || story && key === 'name';
    if (typeof value === 'string') { if (textual) found.push(value); }
    else if (Array.isArray(value)) for (const item of value) walk(item, key, textual, story);
    else if (isRecord(value)) for (const [name, item] of Object.entries(value)) walk(item, name, textual, story || key === 'object_story_spec');
  };
  for (const [key, value] of Object.entries(op.payload)) walk(value, key, false, false);
  return found;
}

const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim();
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole words, ignoring case. Scripts written without spaces match anywhere. */
export function containsWord(text: string, word: string): boolean {
  const term = normalize(word);
  if (!term) return false;
  const joined = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(term);
  const edge = (character: string, look: string) => !joined && /[\p{L}\p{N}]/u.test(character) ? `(?${look}[\\p{L}\\p{N}])` : '';
  return new RegExp(edge(term[0]!, '<!') + escape(term) + edge(term.at(-1)!, '!'), 'iu').test(normalize(text));
}

/** * stands for any text, including none. Everything else is literal and case-sensitive. */
export function matchesNamePattern(name: string, pattern: string): boolean {
  // Match piece by piece instead of building an expression that could backtrack.
  const pieces = pattern.split('*');
  if (pieces.length === 1) return name === pattern;
  const first = pieces[0]!, last = pieces.at(-1)!;
  if (name.length < first.length + last.length || !name.startsWith(first) || !name.endsWith(last)) return false;
  let position = first.length;
  const end = name.length - last.length;
  for (const piece of pieces.slice(1, -1)) {
    const found = name.indexOf(piece, position);
    if (found < 0 || found + piece.length > end) return false;
    position = found + piece.length;
  }
  return true;
}

const namesCampaign = (tool: string) => /^campaign_(?:duplicate|rename)$/.test(tool) || /(?:^|_)(?:create|update|duplicate|rename)_/.test(tool) && /_campaign(?:_draft)?$/.test(tool);
export function campaignName(op: Pick<WriteOperation, 'tool' | 'payload'>): string | undefined {
  if (!namesCampaign(op.tool)) return undefined;
  const name = op.payload.name ?? op.payload.campaign_name;
  return typeof name === 'string' ? name : undefined;
}

/** Turning on tracking, feeds or an extra link does not start an ad. */
const NOT_DELIVERY = /conversion|feed|asset_link/;
function newStatus(op: WriteOperation): 'paused' | 'active' | undefined {
  if (!/_(?:status|delivery)$/.test(op.tool)) return undefined;
  const value = op.payload.status ?? op.payload.configured_status ?? op.payload.operation_status ?? op.payload.delivery;
  if (typeof value !== 'string') return undefined;
  return /^(?:paused|disabled?|off|inactive|archived)$/i.test(value) ? 'paused' : /^(?:active|enabled?|on)$/i.test(value) ? 'active' : undefined;
}
/** The changes that can only lower spend, so a freeze never traps a runaway campaign. */
const onlyReduces = (op: WriteOperation, preview: WritePreview) => newStatus(op) === 'paused'
  || /budget$/.test(op.tool) && preview.budgetDeltas.length > 0 && preview.budgetDeltas.every(delta => (growth(delta) ?? 0) < 0);

const money = (value: number, currency: string) => {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).format(value); } catch { return `${value.toFixed(2)} ${currency}`; }
};
const day = (value: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));

export const activeFreeze = (freezes: readonly BriefFreeze[], today: string) => freezes.find(freeze => freeze.start <= today && today <= freeze.end);

/** Pure so the dashboard, the API and assistants get the same answer for the same change. */
export function reviewAgainstRules(changes: Parameters<ChangeReviewer>[0], rules: ProjectRules, now: Date, options?: { independent?: boolean }): ChangeReview {
  const review: ChangeReview = { violations: [], notices: [] };
  const progress = monthProgress(now, rules.timeZone), freeze = activeFreeze(rules.freezes, progress.today);
  const ads = changes.flatMap((change, index) => INTERNAL.has(change.op.provider) ? [] : [{ ...change, index }]);
  for (const { op, preview, index } of ads) {
    if (freeze && !onlyReduces(op, preview)) review.violations.push({ change: index,
      reason: `Changes are frozen until ${day(freeze.end)}: ${freeze.reason}. Pausing and lowering budgets stay possible.` });
    const text = rules.blockedWords.length ? adText(op) : [];
    const words = rules.blockedWords.filter(word => text.some(value => containsWord(value, word)));
    if (words.length) review.violations.push({ change: index, reason: `Ad text contains ${words.map(word => `"${word}"`).join(', ')}, which this project does not allow.` });
    const name = rules.campaignNamePattern === null ? undefined : campaignName(op);
    if (name !== undefined && !matchesNamePattern(name, rules.campaignNamePattern!)) review.violations.push({ change: index,
      reason: `The campaign name "${name}" does not match this project's pattern "${rules.campaignNamePattern}".` });
  }
  for (const budget of rules.budgets) {
    const inScope = ads.filter(({ op }) => covers(budget, op));
    // Keep the original deltas for freeze checks. A separately approved decrease can
    // fail, so it must not create room for another increase in the same selection.
    const exposure = options?.independent ? inScope.map(change => ({ ...change, preview: {
      ...change.preview, budgetDeltas: change.preview.budgetDeltas.filter(delta => (growth(delta) ?? 0) >= 0),
    } })) : inScope;
    reviewBudget(budget, exposure, rules, progress, now, review);
  }
  return review;
}

const covers = (budget: PlannedBudget, { provider, accountId }: { provider: string; accountId: string }) => (budget.provider === null || budget.provider === provider)
  && (budget.accountId === null || canonicalAccountId(provider, budget.accountId) === canonicalAccountId(provider, accountId));

type Scoped = { op: WriteOperation; preview: WritePreview; index: number };

function reviewBudget(budget: PlannedBudget, changes: Scoped[], rules: ProjectRules, progress: ReturnType<typeof monthProgress>, now: Date, review: ChangeReview): void {
  const block = (change: number, reason: string) => review.violations.push({ change, reason });
  const known = budget.spent !== null && budget.projected !== null && budget.checkedAt !== null
    && now.getTime() - budget.checkedAt.getTime() < STALE_MS && monthProgress(budget.checkedAt, rules.timeZone).month === progress.month;
  const plan = `The monthly budget for ${budget.label}`;
  // Several small increases must not slip through while the average still catches up.
  const recent = Math.max(0, (rules.recentChanges ?? []).reduce((sum, change) => {
    const age = (now.getTime() - change.at.getTime()) / (7 * 86_400_000);
    return age < 0 || age >= 1 || change.currency !== budget.currency || !covers(budget, change) ? sum : sum + change.daily * (1 - age);
  }, 0)) * progress.remainingDays;
  const projected = known ? budget.projected! + recent : 0;
  // A connection limited to some platforms learns that a plan is exceeded, not what the others spend.
  const standing = !known || budget.hidden ? '' : `: ${money(budget.spent!, budget.currency)} of ${money(budget.amount, budget.currency)} is spent and ${money(projected, budget.currency)} is projected${recent > 0.005 ? ' with the latest budget changes' : ''}`;
  let extra = 0, first: number | undefined, unclear: number | undefined, created: number | undefined, foreign: number | undefined;
  for (const { op, preview, index } of changes) {
    const currency = preview.budgetDeltas.find(delta => delta.currency)?.currency ?? rules.currencyOf(op.provider, op.accountId);
    if (currency && currency !== budget.currency) continue;
    for (const delta of preview.budgetDeltas) {
      const kind = budgetKind(delta), more = growth(delta);
      if (kind === 'bid' || more === 0) continue;
      const lower = more !== undefined && more < 0;
      // Only a daily amount in a known currency says how much a month can grow.
      if (!currency || kind !== 'daily' || more === undefined && op.kind !== 'create') {
        if (lower) continue;
        if (!currency && kind === 'daily' && op.kind !== 'create') foreign ??= index; else unclear ??= index;
        continue;
      }
      if (op.kind === 'create') { created ??= index; continue; }
      extra += more! * progress.remainingDays;
      if (!lower) first ??= index;
    }
    if (newStatus(op) !== 'active' || NOT_DELIVERY.test(op.tool)) continue;
    if (known && projected > budget.amount) {
      const reason = `${plan} is already over plan${standing}. Activating more can add to it.`;
      if (rules.blockOverBudget) block(index, reason); else review.notices.push({ change: index, text: reason });
    } else if (!known) review.notices.push({ change: index, text: `${plan} was not checked, because there is no recent spend data.` });
  }
  if (first !== undefined && extra > 0) {
    if (!known) {
      if (rules.blockOverBudget) block(first, `${plan} cannot be checked, because there is no recent spend data. This project blocks increases that may exceed it. Check the budget in the project brief first.`);
      else review.notices.push({ text: `${plan} was not checked, because there is no recent spend data.` });
    } else if (projected + extra > budget.amount) {
      const reason = `${plan} would be exceeded${standing}. This can add up to ${money(extra, budget.currency)} by the end of the month.`;
      if (rules.blockOverBudget) block(first, reason); else review.notices.push({ text: reason });
    }
  }
  if (foreign !== undefined) {
    if (rules.blockOverBudget) block(foreign, `${plan} cannot be checked, because the currency of this account is unknown. This project blocks increases that may exceed it.`);
    else unclear ??= foreign;
  }
  if (unclear !== undefined) {
    if (known && budget.spent! >= budget.amount && rules.blockOverBudget) block(unclear, `${plan} is used up${standing}.`);
    else review.notices.push({ change: unclear, text: `${plan} was not checked for this change, because its effect per day is unknown.` });
  }
  if (created !== undefined && known && projected > budget.amount) review.notices.push({ change: created, text: `${plan} is already over plan${standing}.` });
}

export function projectRuleReviewer(load: (startedBy?: string) => Promise<ProjectRules | null>, now: () => Date = () => new Date()): ChangeReviewer {
  return async (changes, startedBy) => {
    if (changes.every(change => INTERNAL.has(change.op.provider))) return { violations: [], notices: [] };
    const rules = await load(startedBy);
    return rules ? reviewAgainstRules(changes, rules, now()) : { violations: [], notices: [] };
  };
}
