import { describe, expect, it } from 'vitest';
import { dailyBudgetChange, monthProgress, projectRuleReviewer, reviewAgainstRules, type PlannedBudget, type ProjectRules, type WriteOperation, type WritePreview } from '../src/index.js';
import { adText, containsWord, matchesNamePattern } from '../src/policy/brief-rules.js';
import { CAMPAIGN_PROVIDERS, campaignMapping } from '../src/tools/campaign-mappings.js';

const now = new Date('2026-12-21T12:00:00Z');
const rules = (value: Partial<ProjectRules> = {}): ProjectRules => ({ timeZone: 'UTC', blockedWords: [], campaignNamePattern: null, freezes: [], blockOverBudget: false, budgets: [], currencyOf: () => 'EUR', ...value });
const plan = (value: Partial<PlannedBudget> = {}): PlannedBudget => ({ label: 'Google Ads, EUR', provider: 'google', accountId: null, currency: 'EUR', amount: 1000, spent: 600, projected: 950, checkedAt: now, ...value });
const op = (tool: string, payload: Record<string, unknown>, value: Partial<WriteOperation> = {}): WriteOperation => ({ provider: 'google', accountId: '1', tool, kind: 'update', payload, ...value });
const preview = (value: Partial<WritePreview> = {}): WritePreview => ({ summary: '', changes: [], coercions: [], budgetDeltas: [], serverValidated: true, ...value });
const budget = (from: number | undefined, to: number, target = 'campaign "Brand" daily budget') => preview({ budgetDeltas: [{ target, ...(from === undefined ? {} : { fromMicros: from * 1e6 }), toMicros: to * 1e6 }] });
const run = (changes: Array<[WriteOperation, WritePreview?]>, value: Partial<ProjectRules>) => reviewAgainstRules(changes.map(([item, shown]) => ({ op: item, preview: shown ?? preview() })), rules(value), now);
const reasons = (review: ReturnType<typeof run>) => review.violations.map(item => item.reason);
const setBudget = op('google_set_budget', { campaign_id: '1', daily_budget_micros: 1 });

describe('month progress', () => {
  it('uses the project time zone and counts the unfinished part of today', () => {
    expect(monthProgress(new Date('2026-12-31T23:30:00Z'), 'Europe/Berlin')).toEqual({ month: '2027-01', start: '2027-01-01', today: '2027-01-01', day: 1, days: 31, elapsed: 0.5 / 24 / 31, remainingDays: 31 - 0.5 / 24 });
    expect(monthProgress(new Date('2028-02-15T12:00:00Z'), 'UTC')).toMatchObject({ days: 29, elapsed: 14.5 / 29, remainingDays: 14.5 });
  });
});

describe('blocked words', () => {
  it('matches whole words and phrases without regard to case, spacing or width', () => {
    expect(containsWord('100% Guaranteed results', 'guaranteed')).toBe(true);
    expect(containsWord('The cheapest shoes', 'cheap')).toBe(false);
    expect(containsWord('Risk\n free trial', 'risk free')).toBe(true);
    expect(containsWord('Wir sind Nr. 1!', 'nr. 1')).toBe(true);
    expect(containsWord('Größte Auswahl', 'GRÖSSTE')).toBe(false);
    expect(containsWord('GRÖẞTE Auswahl', 'größte')).toBe(true);
    expect(containsWord('Win $$$ now', '$$$')).toBe(true);
    expect(containsWord('世界最安値の靴', '最安値')).toBe(true);
    expect(containsWord('ＦＲＥＥ gift', 'free')).toBe(true);
  });

  it('reads the text people see, including nested native creatives, and nothing else', () => {
    expect(adText(op('meta_create_creative', { name: 'internal', object_story_spec: { page_id: '1', link_data: { link: 'https://free.example', message: 'Body', name: 'Headline', child_attachments: [{ name: 'Card' }], call_to_action: { type: 'SHOP_NOW' } } } }))).toEqual(['Body', 'Headline', 'Card']);
    expect(adText(op('google_create_performance_max_campaign', { name: 'internal', asset_group: { assets: [{ type: 'HEADLINE', text: 'Shown' }], signals: [{ text: 'search theme' }] } }, { kind: 'create' }))).toEqual(['Shown']);
    expect(adText(op('google_add_campaign_negative_keywords', { keywords: [{ text: 'free' }] }))).toEqual([]);
    expect(adText(op('meta_create_custom_audience', { description: 'free users' }))).toEqual([]);
  });

  it('blocks the change and names every word', () => {
    expect(reasons(run([[op('google_create_responsive_search_ad', { headlines: ['Best price', 'Free shoes'], descriptions: ['Guaranteed'] }, { kind: 'create' })]], { blockedWords: ['free', 'guaranteed', 'miracle'] })))
      .toEqual(['Ad text contains "free", "guaranteed", which this project does not allow.']);
  });
});

describe('campaign names', () => {
  it('treats * as any text and everything else literally', () => {
    for (const [name, pattern, expected] of [
      ['DE_Brand_Search', 'DE_*_Search', true], ['DE__Search', 'DE_*_Search', true], ['DE_Search', 'DE_*_Search', false], ['de_Brand_Search', 'DE_*_Search', false],
      ['A.B', 'A?B', false], ['anything', '*', true], ['a-b-c-d', 'a*b*d', true], ['a-d-b', 'a*b*d', false], ['ab', 'ab', true], ['abc', 'ab', false], ['aba', 'ab*ba', false],
    ] as const) expect(matchesNamePattern(name, pattern), `${name} ${pattern}`).toBe(expected);
  });

  it('answers long adversarial names quickly', () => {
    const started = Date.now();
    expect(matchesNamePattern('a'.repeat(20_000), `${'*a'.repeat(50)}*b`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('checks new and renamed campaigns only', () => {
    const value = { campaignNamePattern: 'DE_*' };
    expect(reasons(run([[op('google_create_campaign', { name: 'UK_Brand' }, { kind: 'create' })]], value))).toEqual([`The campaign name "UK_Brand" does not match this project's pattern "DE_*".`]);
    expect(reasons(run([[op('tiktok_create_campaign', { campaign_name: 'x' }, { kind: 'create' })], [op('linkedin_update_campaign', { name: 'x' })], [op('linkedin_create_campaign_group', { name: 'x' })], [op('google_create_ad_group', { name: 'x' })], [op('google_create_campaign', { name: 'DE_Brand' })]], value))).toHaveLength(2);
  });

  it.each(['campaign_rename', ...CAMPAIGN_PROVIDERS.map(provider => campaignMapping(provider).rename.tool)])('checks the new name in %s', tool => {
    const value = { campaignNamePattern: 'DE_*' };
    expect(reasons(run([[op(tool, { campaign_id: '1', name: 'UK_x' })]], value))).toEqual([`The campaign name "UK_x" does not match this project's pattern "DE_*".`]);
    expect(reasons(run([[op(tool, { campaign_id: '1', name: 'DE_x' })]], value))).toEqual([]);
  });
});

describe('change freezes', () => {
  const freezes = [{ start: '2026-12-20', end: '2027-01-02', reason: 'Christmas sale' }];
  it('blocks changes on the first and last day but always allows spending less', () => {
    expect(reasons(run([[op('google_add_keywords', {})]], { freezes }))).toEqual(['Changes are frozen until 2 Jan 2027: Christmas sale. Pausing and lowering budgets stay possible.']);
    expect(run([[op('google_set_campaign_status', { campaign_id: '1', status: 'PAUSED' })], [op('tiktok_set_ad_status', { operation_status: 'DISABLE' })], [setBudget, budget(50, 40)]], { freezes }).violations).toEqual([]);
    expect(run([[op('google_set_campaign_status', { campaign_id: '1', status: 'ENABLED' })], [setBudget, budget(40, 50)], [setBudget, budget(undefined, 5)]], { freezes }).violations).toHaveLength(3);
  });
  it('follows the calendar of the project and leaves project records alone', () => {
    const at = (value: string, timeZone: string) => reviewAgainstRules([{ op: op('google_add_keywords', {}), preview: preview() }], rules({ freezes, timeZone }), new Date(value)).violations.length;
    expect(at('2026-12-19T23:30:00Z', 'UTC')).toBe(0);
    expect(at('2026-12-19T23:30:00Z', 'Europe/Berlin')).toBe(1);
    expect(at('2027-01-03T00:30:00Z', 'UTC')).toBe(0);
    expect(run([[op('brief_note_add', {}, { provider: 'brief' })], [op('alert_save', {}, { provider: 'monitoring' })]], { freezes }).violations).toEqual([]);
  });
});

describe('monthly budgets', () => {
  // Noon on 21 December leaves 10.5 days.
  it('warns when an increase would exceed the plan and blocks it when the project asks for that', () => {
    expect(run([[setBudget, budget(50, 54)]], { budgets: [plan()] })).toEqual({ violations: [], notices: [] });
    const text = 'The monthly budget for Google Ads, EUR would be exceeded: €600.00 of €1,000.00 is spent and €950.00 is projected. This can add up to €105.00 by the end of the month.';
    expect(run([[setBudget, budget(50, 60)]], { budgets: [plan()] })).toEqual({ violations: [], notices: [{ text }] });
    expect(run([[setBudget, budget(50, 60)]], { budgets: [plan()], blockOverBudget: true })).toEqual({ violations: [{ change: 0, reason: text }], notices: [] });
  });

  it('counts the budget of a campaign with any name or ID, and never the amounts that a platform calls bids', () => {
    const value = { budgets: [plan()] }, notices = (delta: Partial<WritePreview['budgetDeltas'][number]>) => run([[setBudget, preview({ budgetDeltas: [{ target: '', currency: 'EUR', fromMicros: 50_000_000, toMicros: 60_000_000, ...delta }] })]], value).notices.length;
    for (const target of ['campaign "Bid lovers" daily budget', 'line item 7bid8 daily_budget_amount_local_micro']) expect(notices({ target })).toBe(1);
    expect(notices({ target: 'ad group "Shoes" target CPA', kind: 'bid' })).toBe(0);
  });

  it('judges a set by its net effect', () => {
    const value = { budgets: [plan()], blockOverBudget: true };
    expect(run([[setBudget, budget(50, 60)], [setBudget, budget(30, 20)]], value).violations).toEqual([]);
    expect(run([[setBudget, budget(30, 29)], [setBudget, budget(50, 53)], [setBudget, budget(50, 54)]], value).violations).toEqual([{ change: 1, reason: expect.stringContaining('add up to €63.00') }]);
  });

  it('never blocks spending less, even over plan', () => {
    const over = { budgets: [plan({ spent: 1200, projected: 1700 })], blockOverBudget: true };
    expect(run([[setBudget, budget(50, 40)], [op('google_set_campaign_status', { status: 'PAUSED' })], [setBudget, budget(500, 400, 'campaign lifetime budget')]], over)).toEqual({ violations: [], notices: [] });
    expect(reasons(run([[op('google_set_campaign_status', { status: 'ENABLED' })]], over))).toEqual([expect.stringContaining('already over plan')]);
  });

  it('only counts accounts, platforms and currencies in the plan', () => {
    const increase = budget(50, 100), value = { blockOverBudget: true };
    expect(run([[setBudget, increase]], { ...value, budgets: [plan({ provider: 'meta' })] }).violations).toEqual([]);
    expect(run([[setBudget, increase]], { ...value, budgets: [plan({ accountId: '2' })] }).violations).toEqual([]);
    expect(run([[setBudget, increase]], { ...value, budgets: [plan({ accountId: '1', provider: null }), plan({ provider: null })] }).violations).toHaveLength(2);
    expect(run([[setBudget, increase]], { ...value, budgets: [plan()], currencyOf: () => 'USD' }).violations).toEqual([]);
  });

  it('counts increases that the seven-day average does not show yet', () => {
    const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000), value = { budgets: [plan()], blockOverBudget: true };
    const change = (daily: number, days: number, currency = 'EUR') => ({ provider: 'google', accountId: '1', currency, daily, at: daysAgo(days) });
    const four = budget(50, 54); // Fits alone: 950 + 42.
    expect(run([[setBudget, four]], value).violations).toEqual([]);
    expect(reasons(run([[setBudget, four]], { ...value, recentChanges: [change(4, 0)] }))).toEqual([expect.stringContaining('€992.00 is projected with the latest budget changes')]);
    expect(run([[setBudget, four]], { ...value, recentChanges: [change(4, 7)] }).violations).toEqual([]);
    expect(run([[setBudget, four]], { ...value, recentChanges: [change(4, 1), change(-4, 1)] }).violations).toEqual([]);
    expect(run([[setBudget, four]], { ...value, recentChanges: [change(4, 0, 'USD')] }).violations).toEqual([]);
    // A decrease may never have been spent, so it does not make room.
    expect(run([[setBudget, budget(50, 60)]], { ...value, recentChanges: [change(-100, 0)] }).violations).toHaveLength(1);
  });

  it('is not confused by campaign names', () => {
    expect(run([[setBudget, budget(50, 60, 'campaign "Bidding war" daily budget')]], { budgets: [plan()] }).notices[0]?.text).toContain('would be exceeded');
    expect(run([[setBudget, budget(50, 60, 'campaign "Daily "deals"" lifetime budget')]], { budgets: [plan()] }).notices[0]?.text).toContain('effect per day is unknown');
    expect(dailyBudgetChange([{ target: 'campaign "Daily" lifetime budget', fromMicros: 0, toMicros: 5e6 }, { target: '"A bid" daily budget', fromMicros: 1e6, toMicros: 3e6 }, { target: 'new campaign daily budget', toMicros: 9e6 }])).toBe(2);
  });

  it('says when it cannot judge, and does not wave an increase through a hard limit', () => {
    for (const unknown of [plan({ projected: null }), plan({ checkedAt: new Date(now.getTime() - 49 * 3_600_000) }), plan({ checkedAt: null })]) {
      expect(run([[setBudget, budget(50, 51)]], { budgets: [unknown] }).notices).toEqual([{ text: expect.stringContaining('was not checked') }]);
      expect(reasons(run([[setBudget, budget(50, 51)]], { budgets: [unknown], blockOverBudget: true }))).toEqual([expect.stringContaining('cannot be checked')]);
    }
    // A pace from last month says nothing about this one.
    const january = new Date('2027-01-01T06:00:00Z');
    expect(reviewAgainstRules([{ op: setBudget, preview: budget(50, 51) }], rules({ budgets: [plan({ checkedAt: new Date('2026-12-31T20:00:00Z') })] }), january).notices).toHaveLength(1);
    expect(run([[setBudget, budget(500, 600, 'campaign lifetime budget')]], { budgets: [plan()], blockOverBudget: true })).toEqual({ violations: [], notices: [{ change: 0, text: expect.stringContaining('effect per day is unknown') }] });
    expect(run([[setBudget, budget(50, 51)]], { budgets: [plan()], currencyOf: () => null }).notices).toHaveLength(1);
    expect(run([[setBudget, budget(5, 6, 'ad group "x" bid')]], { budgets: [plan()] })).toEqual({ violations: [], notices: [] });
  });

  it('does not wave an increase through a hard limit when the currency is unknown', () => {
    const value = { budgets: [plan()], blockOverBudget: true, currencyOf: () => null };
    expect(reasons(run([[setBudget, budget(50, 51)]], value))).toEqual([expect.stringContaining('the currency of this account is unknown')]);
    expect(run([[setBudget, budget(50, 40)]], value)).toEqual({ violations: [], notices: [] });
    expect(run([[op('x_create_campaign', {}, { kind: 'create' }), budget(undefined, 40, 'new campaign daily budget')]], value).violations).toEqual([]);
  });

  it('counts the whole amount when a campaign leaves a shared budget that keeps its size', () => {
    const detach = preview({ budgetDeltas: [{ target: 'campaign 1 effective daily budget', fromMicros: 50e6, toMicros: 40e6, additional: true }] });
    expect(reasons(run([[op('microsoft_unassign_shared_budget', {}), detach]], { budgets: [plan()], blockOverBudget: true }))).toEqual([expect.stringContaining('can add up to €420.00')]);
    expect(dailyBudgetChange(detach.budgetDeltas)).toBe(40);
  });

  it('tells a connection limited to some platforms that a plan is exceeded, but not what is spent', () => {
    for (const blockOverBudget of [true, false]) {
      const review = run([[setBudget, budget(50, 60)], [op('google_set_campaign_status', { status: 'ENABLED' })]], { budgets: [plan({ provider: null, label: 'All platforms (EUR)', spent: 1111, projected: 2222, amount: 1333, hidden: true })], blockOverBudget });
      expect(review.violations.length + review.notices.length).toBe(2);
      expect(JSON.stringify(review)).toContain('The monthly budget for All platforms (EUR) would be exceeded. This can add up to €105.00');
      expect(JSON.stringify(review)).not.toMatch(/1,111|2,222|1,333/);
    }
  });

  it('treats a delivery switch like a status, but not one for tracking', () => {
    const over = { budgets: [plan({ provider: null, spent: 1200, projected: 1700 })], blockOverBudget: true, freezes: [{ start: '2026-12-20', end: '2026-12-22', reason: 'Sale' }] };
    expect(run([[op('spotify_set_ad_set_delivery', { delivery: 'OFF' })]], over)).toEqual({ violations: [], notices: [] });
    expect(reasons(run([[op('spotify_set_ad_set_delivery', { delivery: 'ON' })]], over))).toEqual([expect.stringContaining('frozen'), expect.stringContaining('already over plan')]);
    expect(reasons(run([[op('google_set_conversion_action_status', { status: 'ENABLED' })]], over))).toEqual([expect.stringContaining('frozen')]);
  });
});

it('does not load the rules for project records', async () => {
  let loads = 0;
  const review = projectRuleReviewer(async () => { loads++; return null; });
  expect(await review([{ op: op('media_upload', {}, { provider: 'media' }), preview: preview() }])).toEqual({ violations: [], notices: [] });
  expect(loads).toBe(0);
  expect(await review([{ op: setBudget, preview: preview() }])).toEqual({ violations: [], notices: [] });
  expect(loads).toBe(1);
});
