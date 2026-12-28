import { describe, expect, it } from 'vitest';
import { amountLabel, readableCoercions, readableReview } from '@/lib/dashboard/readable-review';
import { readableRecord, readableSummary, splitNotes } from '@/lib/dashboard/readable-summary';
import { providerLabel } from '@/lib/connections/providers';
import { shortRangeLabel } from '@/lib/dashboard/overview-range';

const rows = (review: Parameters<typeof readableReview>[0]) => Object.fromEntries(readableReview(review).rows.map(row => [row.label, row.before === undefined ? row.after : [row.before, row.after]]));

describe('the heading of an approval', () => {
  it.each([
    ['Create SEARCH campaign "New Campaign" (PAUSED), daily budget 5000000 micros', 'Create search campaign "New Campaign"'],
    ['Change "Winter gear" daily budget 40000000 → 55000000 micros', 'Change "Winter gear" daily budget'],
    ['Create TikTok ad "LAST_CHANCE sale (PAUSED)"', 'Create TikTok ad "LAST_CHANCE sale (PAUSED)"'],
    ['Create DISPLAY campaign "BLACK FRIDAY"', 'Create display campaign "BLACK FRIDAY"'],
    ['Import 1 rows into feed', 'Import 1 row into feed'],
    ['Create SEARCH campaign "SALES: Germany" (PAUSED), daily budget 5000000 micros', 'Create search campaign "SALES: Germany"'],
    ['Rename Meta campaign "SEARCH · BRAND" to "ACTIVE · BRAND"', 'Rename Meta campaign "SEARCH · BRAND" to "ACTIVE · BRAND"'],
    ['Set Meta campaign "RETARGETING: DE" status ACTIVE → PAUSED', 'Set Meta campaign "RETARGETING: DE" to paused'],
    ['Rename campaign: SALES GERMANY', 'Rename campaign: SALES GERMANY'],
  ])('%s', (summary, heading) => expect(readableSummary(summary)).toBe(heading));
});

it.each([
  ['- campaign 1885487871583281 "Winter (DE)" (DISABLE)', 'Permanently delete TikTok campaign "Winter (DE)"', 'The campaign is currently paused.'],
  ['- ad set 120210 "Women" (ACTIVE)', 'Permanently delete Meta ad set "Women"', 'The ad set is currently active.'],
  ['- campaign camp_9f2 "Launch" (active → archived)', 'Archive OpenAI campaign "Launch"', 'Campaign "Launch" (active → archived)'],
  ['- campaign 77 "Other" (ACTIVE)', 'Delete 2 campaigns', 'Campaign "Other" (active)'],
  ['+ ad set "Women 2027" from 100', 'Copy ad set "Women"', 'Ad set "Women 2027" from 100'],
  ['- keyword 5 "red "wool" shoes" (status unknown)', 'Delete keyword', 'Keyword "red "wool" shoes" (status unknown)'],
])('says about %s what the heading leaves out', (change, headline, statement) =>
  expect(readableReview({ fields: [], changes: [change], headline, kind: 'remove' }).statements).toEqual([statement]));

describe('an entry in the history', () => {
  it.each([
    ['Create SEARCH campaign "BLACK FRIDAY" (PAUSED), daily budget 40000000 micros', 'Create search campaign "BLACK FRIDAY" (paused), daily budget 40'],
    ['Change "Winter gear" daily budget 40000000 → 55500000 micros', 'Change "Winter gear" daily budget 40 → 55.5'],
    ['Change "Shoes" daily budget 10 → 11 EUR', 'Change "Shoes" daily budget 10 → 11 EUR'],
    ['Change "Shoes" daily budget 1000 → 1100 minor units', 'Change "Shoes" daily budget 1000 → 1100 (in the smallest currency unit)'],
    ['Change TikTok campaign "Sales" budget 40 → 60 (BUDGET_MODE_DAY)', 'Change TikTok campaign "Sales" budget 40 → 60 (daily)'],
    ['Change Microsoft campaign "Search" daily budget (unset) → 15', 'Change Microsoft campaign "Search" daily budget none → 15'],
    ['Set Microsoft campaign "Search" status Active → Paused', 'Set Microsoft campaign "Search" to paused'],
    ['Declined: Create SEARCH campaign "X" (PAUSED), daily budget 5000000 micros', 'Declined: Create search campaign "X" (paused), daily budget 5'],
    ['Not applied: Create SEARCH campaign "X" (PAUSED), daily budget 5000000 micros. Nothing was changed.', 'Not applied: Create search campaign "X" (paused), daily budget 5. Nothing was changed.'],
    ['Edit shared LinkedIn dark post urn:li:ugcPost:10', 'Edit shared LinkedIn dark post urn:li:ugcPost:10'],
    ['Create 1 Google Ads adGroups resource(s)', 'Create 1 Google Ads ad groups resource'],
  ])('%s', (summary, entry) => expect(readableRecord(summary)).toBe(entry));
});

describe('the values of an approval', () => {
  it('shows a request as words and keeps names, texts and links as they are', () => {
    const view = readableReview({ kind: 'create', fields: [{ label: 'Creatives', after: [{ ad_name: 'Winter_Gloves', ad_format: 'SINGLE_VIDEO', ad_text: 'NEW_IN: gloves', identity_type: 'TT_USER', identity_id: '7391027755103281169',
      call_to_action: 'SHOP_NOW', landing_page_url: 'https://example.com/?utm_source=TT_ADS', operation_status: 'DISABLE' }] }] });
    expect(view.rows).toEqual([
      { label: 'Ad name', after: 'Winter_Gloves' }, { label: 'Ad format', after: 'Single video' }, { label: 'Ad text', after: 'NEW_IN: gloves' }, { label: 'Identity type', after: 'TikTok account' },
      { label: 'Call to action', after: 'Shop now' }, { label: 'Landing page URL', after: 'https://example.com/?utm_source=TT_ADS' }, { label: 'Status', after: 'Paused' },
    ]);
    // IDs move out of the way without getting lost.
    expect(view.references).toEqual([{ label: 'Identity ID', after: '7391027755103281169' }]);
  });

  it('shows written text exactly as it is sent', () => {
    for (const text of ['true', 'null', '(none)', '2026-12-01', 'ALL', 'AUTH_CODE']) {
      expect(rows({ fields: [{ label: 'Headline', after: text }, { label: 'New name', before: 'Winter', after: text }] })).toEqual({ Headline: text, 'New name': ['Winter', text] });
      expect(rows({ fields: [{ label: 'Keywords', after: [text, 'red shoes'] }] })).toEqual({ Keywords: `${text}, red shoes` });
    }
    expect(rows({ fields: [{ label: 'Name', before: 'null', after: '"Winter"' }, { label: 'Final URL suffix', before: 'a=b', after: null }, { label: 'Country codes', after: ['DE'] }] }))
      .toEqual({ Name: ['None', 'Winter'], 'Final URL suffix': ['a=b', 'None'], 'Country codes': 'Germany' });
    expect(rows({ fields: [{ label: 'Default value', before: 'null', after: '5' }, { label: 'Always use default value', before: 'false', after: 'true' }] }))
      .toEqual({ 'Default value': ['None', '5'], 'Always use default value': ['No', 'Yes'] });
    expect(rows({ fields: [{ label: 'Automatic placement', after: 'true' }, { label: 'End', after: '2026-12-01' }, { label: 'Device', after: 'ALL' }] }))
      .toEqual({ 'Automatic placement': 'Yes', End: 'Dec 1, 2026', Device: 'All' });
  });

  it('compares the current item with only the values that change', () => {
    const view = readableReview({ fields: [{ label: 'sku-1 · UPDATE', before: { price: '1 EUR', title: 'Lamp', stock: 4 }, after: { attributes: { price: '2 EUR', color: 'Red' } } }] });
    expect(view.rows).toEqual([]);
    expect(view.groups).toEqual([{ title: 'sku-1 · update', references: [], rows: [{ label: 'Price', before: '1 EUR', after: '2 EUR' }, { label: 'Color', after: 'Red' }] }]);
  });

  it('reads settings that only the plan names, but not its amounts, IDs or repeats', () => {
    expect(rows({ kind: 'create', fields: [{ label: 'Bidding strategy', after: 'MAXIMIZE_CONVERSIONS' }],
      changes: ['+ channel=SEARCH; budget=5000000', '+ bidding strategy=MAXIMIZE_CONVERSIONS', '+ languages unrestricted', '+ status PAUSED'] }))
      .toEqual({ 'Bidding strategy': 'Maximize conversions', Channel: 'Search', Languages: 'All', Status: 'Paused' });
  });

  it.each([
    ['a cost goal', { label: 'Cost per result', after: 20_000_000, format: 'money' as const }, { 'Cost per result': '€20.00' }],
    ['a bid', { label: 'Bid', after: 20_000_000, format: 'money' as const }, { Bid: '€20.00' }],
    ['a target CPA from the request', { label: 'Bidding target CPA micros', after: 20_000_000 }, { 'Bidding target CPA': '€20.00' }],
    ['a unit cost from the request', { label: 'Unit cost micros', after: 20_000_000 }, { 'Unit cost': '€20.00' }],
    ['only what the large amount does not say', { label: 'Daily budget micros', after: 20_000_000 }, {}],
  ])('shows %s that is as high as the budget', (_name, field, expected) => {
    for (const label of ['new ad set "Bid war" daily budget', 'new campaign budget Low cost']) {
      expect(rows({ currency: 'EUR', kind: 'create', shown: { label, after: 20_000_000 }, fields: [{ label: 'Daily budget', after: 20_000_000, format: 'money' }, field] })).toEqual(expected);
    }
  });

  it('shows amounts in the account currency, countries and dates in words', () => {
    expect(rows({ currency: 'EUR', fields: [{ label: 'bid_micro', before: 1_000_000, after: 1_250_000 }, { label: 'Countries', after: ['DE', 'AT'] }, { label: 'Start time', after: '2026-12-01T00:00:00Z' }, { label: 'Status', before: 'ACTIVE', after: 'DISABLED' }] }))
      .toEqual({ Bid: ['€1.00', '€1.25'], Countries: 'Germany, Austria', 'Start time': 'Dec 1, 2026, 00:00 UTC', Status: ['Active', 'Paused'] });
  });

  it('never leaves an approval empty when the plan has no fields', () => {
    expect(readableReview({ fields: [], changes: ['~ pause ad set "Retargeting"', '~ PATCH /adsets/1 {"status":"PAUSED"}'] })).toMatchObject({ statements: ['Pause ad set "Retargeting"'] });
    expect(readableReview({ fields: [{ label: 'Audience ID', after: '123456789' }] }).rows).toEqual([{ label: 'Audience ID', after: '123456789' }]);
  });

  it.each([['campaign 9 dailyBudget', 'Daily budget'], ['campaign cmpn_1 lifetime_spend_limit_micros', 'Lifetime spend limit'], ['campaign "McDonald daily" daily budget', 'Daily budget'], ['ad_groups/group-1 bid_value', 'Bid']])(
    'names the amount of %s', (target, label) => expect(amountLabel(target)).toBe(label));
});

describe('the notes of an approval', () => {
  it('keeps what a reviewer decides by and moves the rest to the technical details', () => {
    expect(splitNotes(['Deletes the native audience for good. Reconcile the known ID after an uncertain result.', 'The preview is local.', 'Creating a goal does not attach it to any campaign; use google_set_campaign_conversion_goal.', 'Then read it with tiktok_catalog_product_log.']))
      .toEqual({
        notes: ['Deletes the audience for good.', 'Creating a goal does not attach it to any campaign; use google_set_campaign_conversion_goal.'],
        technical: ['Reconcile the known ID after an uncertain result.', 'The preview is local.', 'Then read it with tiktok_catalog_product_log.'],
      });
    expect(readableReview({ fields: [], notices: ['Creating a goal does not attach it to any campaign; use google_set_campaign_conversion_goal.'] }).notes).toEqual(['Creating a goal does not attach it to any campaign.']);
  });

  it('says once that a project rule starts new items paused', () => {
    expect(readableCoercions(['creative[0].operation_status coerced to DISABLE by policy (paused_creation)', 'creative[1].operation_status coerced to DISABLE by policy (paused_creation)']))
      .toEqual(['Starts paused, because this project starts new campaigns and ads paused.']);
  });

  it('marks a warning of the plan as a warning, not as a note', () => {
    expect(readableReview({ fields: [], changes: ['! TikTok applies this to every ad group in the campaign.'], notices: ['TikTok applies this to every ad group in the campaign.'] }))
      .toMatchObject({ warnings: ['TikTok applies this to every ad group in the campaign.'], notes: [] });
  });

  it('keeps a warning visible without the tool that the assistant uses next', () => {
    expect(readableReview({ fields: [], notices: [], changes: [
      '! TikTok no longer accepts a custom name (CUSTOMIZED_USER) for new ads. Choose a TikTok profile from tiktok_identities.',
      '! The TikTok profile "tiktok_x (a)" allows only ads from its existing posts (tiktok_item_id), so TikTok will probably refuse this ad.',
      '! Campaign "A" ends 2026-12-31, so this ad group stops then. Change it with apple_set_campaign_schedule.',
    ] })).toMatchObject({ technical: [], warnings: [
      'TikTok no longer accepts a custom name (customized user) for new ads. Choose a TikTok profile.',
      'The TikTok profile "tiktok_x (a)" allows only ads from its existing posts, so TikTok will probably refuse this ad.',
      'Campaign "A" ends 2026-12-31, so this ad group stops then. Ask your assistant to change it.',
    ] });
  });
});

it('names where a change happens, also when that is Adport itself or several platforms', () => {
  expect(['google', 'multiple', 'brief'].map(providerLabel)).toEqual(['Google Ads', 'Several platforms', 'Adport']);
});

it('writes a period on one short line', () => {
  // Intl puts thin spaces around the dash.
  const now = new Date('2026-12-24T12:00:00Z'), label = (start: string, end: string) => shortRangeLabel({ start, end }, now).replace(/\s/g, ' ');
  expect(label('2026-12-17', '2026-12-23')).toBe('Dec 17 – 23');
  expect(label('2026-11-28', '2026-12-04')).toBe('Nov 28 – Dec 4');
  expect(label('2025-12-28', '2026-01-03')).toBe('Dec 28, 2025 – Jan 3, 2026');
  expect(label('2026-12-24', '2026-12-24')).toBe('Dec 24');
});
