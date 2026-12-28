import { expect, it, vi } from 'vitest';
import { createContext } from '@adport/core';
import { MatomoClient, MatomoProvider } from '../src/index.js';

const query = { provider: 'matomo', account_id: '1', start_date: '2026-11-01', end_date: '2026-11-03' };
const tagged = { nb_visits: 8, nb_conversions: 3, goals: { 'idgoal=4': { nb_conversions: 2, revenue: 10 }, 'idgoal=ecommerceOrder': { nb_conversions: 1, revenue: 75 } }, revenue: 85 };
const defaults: Record<string, unknown> = {
  'SitesManager.getSiteFromId': { idsite: 1, timezone: 'UTC', currency: 'EUR', ecommerce: 1 },
  'Goals.getGoals': [{ idsite: 1, idgoal: 4, name: 'Signup', allow_multiple: 0 }],
  'API.getReportMetadata': [{ module: 'MarketingCampaignsReporting', action: 'getSourceMedium' }],
  'MarketingCampaignsReporting.getSourceMedium': [{ label: 'search - cpc', ...tagged, subtable: [{ label: 'winter', ...tagged }] }],
  'MarketingCampaignsReporting.getSource': [{ label: 'search' }], 'MarketingCampaignsReporting.getMedium': [{ label: 'cpc' }],
  'MarketingCampaignsReporting.getName': [{ label: 'winter', ...tagged }, { label: 'untagged-name', nb_visits: 2 }],
  'Referrers.getReferrerType': [{ label: 'Campaigns', ...tagged, nb_visits: 10 }, { label: 'Direct Entry', nb_visits: 3 }],
};
async function fixture(extra: Record<string, unknown> = {}) {
  const values = { ...defaults, ...extra };
  const send = vi.fn(async (_url: string, init: { body: URLSearchParams }) => {
    const name = init.body.get('method')!;
    if (!Object.hasOwn(values, name)) throw new Error('Unrecognised API method');
    const value = values[name];
    return Response.json(typeof value === 'function' ? value(init.body) : value);
  });
  const provider = new MatomoProvider(new MatomoClient({ url: 'https://analytics.example.test', tokenAuth: 'test' }, send));
  const rt = await createContext({ providerModules: [{ provider, tools: [] }] });
  return { send, call: (name: string, args: object) => rt.registry.call(name, args, rt.ctx) };
}
it('uses joint archive children, preserves untagged sessions and counts only the selected goals', async () => {
  const { call, send } = await fixture();
  expect(await call('analytics_goals', { provider: 'matomo', account_id: '1' })).toMatchObject({ goals: [
    { id: '4', name: 'Signup' }, { id: 'ecommerceOrder', name: 'Ecommerce orders' }] });
  expect(await call('analytics_acquisition_report', { ...query, goal_ids: ['4'], limit: 1 })).toMatchObject({ next_cursor: '0.1',
    rows: [{ dimensions: { source: 'search', medium: 'cpc', campaign: 'winter' }, metrics: { sessions: 8, conversions: 2, revenue: 75 }, goal_counts: { '4': 2 } }] });
  expect(send.mock.calls.find(([, i]) => i.body.get('method')?.endsWith('getSourceMedium'))?.[1].body.get('expanded')).toBe('1');
  expect(await call('analytics_acquisition_report', { ...query, cursor: '0.1' })).toMatchObject({
    rows: [{ dimensions: { source: null, campaign: 'untagged-name' }, metrics: { sessions: 2 } }, { dimensions: { campaign: null }, metrics: { sessions: 3 } }] });
});
it('recovers truncated range labels from complete daily archives and keeps the range metrics', async () => {
  const newsletter = { label: 'newsletter', nb_visits: 2 };
  const dailySources = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`2026-11-${String(i + 1).padStart(2, '0')}`, i === 0
    ? [{ label: 'search', nb_visits: 8 }, newsletter] : []]));
  const range = { ...query, end_date: '2026-11-30' };
  const { call, send } = await fixture({
    'MarketingCampaignsReporting.getSource': (params: URLSearchParams) => params.get('period') === 'day'
      ? dailySources : [{ label: 'search', nb_visits: 8 }, { label: 'Others', nb_visits: 2 }],
    'MarketingCampaignsReporting.getMedium': [{ label: 'cpc' }, { label: 'email' }],
    'MarketingCampaignsReporting.getSourceMedium': [
      { label: 'search - cpc', ...tagged, subtable: [{ label: 'winter', ...tagged }] },
      { label: 'newsletter - email', nb_visits: 2, subtable: [{ label: 'launch', nb_visits: 2 }] },
    ],
    'MarketingCampaignsReporting.getName': [{ label: 'winter', ...tagged }, { label: 'launch', nb_visits: 2 }],
  });
  expect(await call('analytics_acquisition_report', { ...range, goal_ids: ['4'] })).toMatchObject({ rows: [
    { dimensions: { source: 'newsletter', medium: 'email', campaign: 'launch' }, metrics: { sessions: 2, conversions: 0, revenue: 0 } },
    { dimensions: { source: 'search', medium: 'cpc', campaign: 'winter' }, metrics: { sessions: 8, conversions: 2, revenue: 75 } },
    { dimensions: { source: null, medium: null, campaign: null }, metrics: { sessions: 3, conversions: 0, revenue: 0 } },
  ] });
  const dailyReads = send.mock.calls.filter(([, init]) => init.body.get('period') === 'day');
  expect(dailyReads.map(([, init]) => [init.body.get('method'), init.body.get('date')])).toEqual([
    ['MarketingCampaignsReporting.getSource', '2026-11-01,2026-11-30'],
  ]);
});
it.each([
  { reason: 'an Others row', rows: [{ label: 'search', nb_visits: 8 }, { label: 'Others', nb_visits: 2 }] },
  { reason: 'a retained label with a changed count', rows: [{ label: 'search', nb_visits: 8 }, { label: 'newsletter', nb_visits: 2 }] },
  { reason: 'a literal separator in a tag', rows: [{ label: 'search', nb_visits: 7 }, { label: 'newsletter', nb_visits: 2 }, { label: 'search - cpc', nb_visits: 1 }] },
])('retains verified tags when the daily archive contains $reason', async ({ rows }) => {
  const { call } = await fixture({
    'MarketingCampaignsReporting.getSource': (params: URLSearchParams) => params.get('period') === 'day'
      ? { '2026-11-01': rows, '2026-11-02': [], '2026-11-03': [] }
      : [{ label: 'search', nb_visits: 7 }, { label: 'newsletter', nb_visits: 2 }, { label: 'Others', nb_visits: 1 }],
    'MarketingCampaignsReporting.getSourceMedium': [
      { label: 'search - cpc', ...tagged, subtable: [{ label: 'winter', ...tagged }] },
      { label: 'newsletter', nb_visits: 2, subtable: [{ label: 'launch', nb_visits: 2 }] },
    ],
    'MarketingCampaignsReporting.getName': [{ label: 'winter', ...tagged }, { label: 'launch', nb_visits: 2 }],
  });
  expect(await call('analytics_acquisition_report', query)).toMatchObject({
    notes: [expect.stringMatching(/source and medium labels remain unresolved/)],
    rows: [
      { dimensions: { source: 'newsletter', medium: null, campaign: 'launch' }, metrics: { sessions: 2 } },
      { dimensions: { source: null, medium: null, campaign: 'winter' }, metrics: { sessions: 8 } },
      { dimensions: { source: null, medium: null, campaign: null }, metrics: { sessions: 3 } },
    ],
  });
});
it('counts campaigns that Matomo folded into Others once, in the rows without source and medium', async () => {
  // Matomo keeps 50 campaigns for each source and medium, and sums the rest as Others.
  const goals = (conversions: number) => ({ nb_conversions: conversions, goals: { 'idgoal=4': { nb_conversions: conversions, revenue: 0 } } });
  const { call } = await fixture({
    'MarketingCampaignsReporting.getSourceMedium': [{ label: 'search - cpc', nb_visits: 100, ...goals(12), subtable: [
      { label: 'winter', nb_visits: 70, ...goals(8) }, { label: 'Others', nb_visits: 25, ...goals(4) }] }],
    'MarketingCampaignsReporting.getName': [{ label: 'winter', nb_visits: 70, ...goals(8) }, { label: 'small-1', nb_visits: 15, ...goals(4) }, { label: 'small-2', nb_visits: 10 }],
    'Referrers.getReferrerType': [{ label: 'Campaigns', nb_visits: 100, ...goals(12) }, { label: 'Direct Entry', nb_visits: 40 }],
  });
  const report = await call('analytics_acquisition_report', { ...query, goal_ids: ['4'] }) as { rows: Array<{ dimensions: Record<string, unknown>; metrics: Record<string, unknown> }>; notes: string[] };
  expect(report.rows.map(r => [r.dimensions.source, r.dimensions.medium, r.dimensions.campaign, r.metrics.sessions, r.metrics.conversions])).toEqual([
    ['search', 'cpc', 'winter', 70, 8], ['search', 'cpc', null, 5, 0],
    [null, null, 'small-1', 15, 4], [null, null, 'small-2', 10, 0], [null, null, null, 40, 0],
  ]);
  expect(report.notes).toEqual([expect.stringMatching(/smaller campaigns .* as Others/)]);
});
it('refuses unknown goals and reports missing campaign dimensions explicitly on core-only sites', async () => {
  const { call } = await fixture({ 'API.getReportMetadata': [], 'Referrers.getCampaigns': [{ label: 'winter', ...tagged }] });
  await expect(call('analytics_acquisition_report', { ...query, goal_ids: ['999'] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(await call('analytics_acquisition_report', query)).toMatchObject({
    notes: [expect.stringContaining('source and medium are unavailable')], rows: expect.arrayContaining([expect.objectContaining({ dimensions: { source: null, medium: null, campaign: 'winter' } })]) });
});
it('groups entry URL variants together, strips query strings, and rejects incomplete segmented archives', async () => {
  const entries = [{ url: 'https://site.test/offer?a=1', entry_nb_visits: 7 }, { url: 'https://site.test/offer?a=2', entry_nb_visits: 6 },
    { url: 'https://site.test/other', entry_nb_visits: 1 }];
  const { call, send } = await fixture({ 'Actions.getEntryPageUrls': entries });
  expect(await call('analytics_acquisition_report', { ...query, landing_page: true })).toMatchObject({ next_cursor: '1.0',
    rows: expect.arrayContaining([expect.objectContaining({ dimensions: { source: 'search', medium: 'cpc', campaign: 'winter', landing_page: 'https://site.test/offer' } })]) });
  const segmented = send.mock.calls.filter(([, i]) => i.body.has('segment'));
  expect(segmented).toHaveLength(5);
  expect(segmented[0]![1].body.get('segment')).toBe('entryPageUrl==https%3A%2F%2Fsite.test%2Foffer%3Fa%3D1,entryPageUrl==https%3A%2F%2Fsite.test%2Foffer%3Fa%3D2');
  await expect(call('analytics_acquisition_report', { ...query, landing_page: true, cursor: '1.0' })).rejects.toThrow(/segmented archive/);
});
it.each(['https://exa mple.com/', 'app://home', 'https://user:secret@site.test/a'])('leaves out the entry address %s with a note', async url => {
  const { call } = await fixture({ 'Actions.getEntryPageUrls': [{ url, entry_nb_visits: 50 }, { url: 'https://site.test/offer', entry_nb_visits: 13 }] });
  const report = await call('analytics_acquisition_report', { ...query, landing_page: true }) as { rows: Array<{ dimensions: Record<string, unknown> }>; notes: string[] };
  expect(new Set(report.rows.map(r => r.dimensions.landing_page))).toEqual(new Set(['https://site.test/offer']));
  expect(report.notes).toEqual([expect.stringMatching(/not a plain web address/)]);
  expect(JSON.stringify(report)).not.toContain('secret');
});
it('skips a page whose address variants exceed the segment length that Matomo reads, and continues with the next page', async () => {
  const variants = Array.from({ length: 150 }, (_, i) => ({ url: `https://site.test/offer?click=${String(i).padStart(50, '0')}`, entry_nb_visits: 1 }));
  const { call, send } = await fixture({ 'Actions.getEntryPageUrls': [...variants, { url: 'https://site.test/other', entry_nb_visits: 13 }] });
  expect(await call('analytics_acquisition_report', { ...query, landing_page: true })).toMatchObject({ rows: [], next_cursor: '1.0',
    notes: [expect.stringMatching(/^https:\/\/site\.test\/offer was left out .* shorter date range/)] });
  expect(send.mock.calls.some(([, i]) => i.body.has('segment'))).toBe(false);
  expect(await call('analytics_acquisition_report', { ...query, landing_page: true, cursor: '1.0' })).toMatchObject({
    rows: expect.arrayContaining([expect.objectContaining({ dimensions: expect.objectContaining({ landing_page: 'https://site.test/other' }) })]) });
});
