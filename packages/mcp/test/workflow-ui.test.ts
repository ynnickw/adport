import { MockProvider } from '../../core/test/fixtures/mock-provider.js';
import { createContext, defineTool, type AdProvider, gscTools, withProjectRouting } from '@adport/core';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createMcpServer } from '../src/index.js';
import { ADPORT_UI_HTML, structuredResult, type AdportView } from '../src/ui/index.js';
import { connect } from './widget-harness.js';

const project = { project_id: 'project' };
const asset = { id: 'media-id', sha256: 'a'.repeat(64), name: 'App icon' };
const argumentsForUpload = { account_id: 'account', media_id: asset.id, expected_sha256: asset.sha256, name: asset.name };
const upload = { provider: 'google', account_id: 'account', account_name: 'Search', ready: true, available: true, stage: 'upload', tool: 'google_upload_image_asset', arguments: argumentsForUpload };

function setup(callTool = vi.fn()) {
  const dom = new JSDOM(ADPORT_UI_HTML, { runScripts: 'dangerously', beforeParse(window) {
    Object.defineProperty(window, 'openai', { value: { callTool } });
  } });
  const document = dom.window.document;
  const send = (data: unknown) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
    source: dom.window.parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: data } },
  }));
  const setLocale = (locale: string) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
    source: dom.window.parent, data: { jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale } },
  }));
  return { document, send, setLocale, callTool, close: () => dom.window.close() };
}

function mount(tool: string, data: object, provider?: string, view: AdportView = 'data') {
  const fixture = setup();
  fixture.send(structuredResult(tool, view, data, undefined, undefined, undefined, undefined, undefined, provider ? { provider } : undefined));
  return fixture;
}

describe('specialized read widgets', () => {
  it('puts capability matches and blockers on the card and uses the scoped settings link', () => {
    const fixture = mount('capabilities_list', {
      profile: 'full', platforms: [{ id: 'meta', selected: true, connected: false }], total_matches: 2, truncated: true,
      tools: [{ name: 'meta_list_ads', enabled: false, blockers: ['not_connected'], next_steps: ['Connect Meta.'], read_only: true }],
      manage_access_url: 'https://app.adport.dev/dashboard/agents?projectId=abc#connected-assistants',
    });
    try {
      const { document } = fixture;
      expect(document.querySelector('.workflow-item')?.textContent).toContain('meta_list_adsBlocked');
      expect(document.querySelector('.workflow-item')?.textContent).toContain('Connect Meta.');
      expect(document.querySelector('.context')?.textContent).toBe('1 of 2 matching tools');
      expect(document.querySelector('a')?.getAttribute('href')).toContain('/dashboard/agents?projectId=abc');
      expect(fixture.callTool).not.toHaveBeenCalled();
    } finally { fixture.close(); }
  });

  it('preserves absent Reddit event activity, and shows native Pinterest components', () => {
    const reddit = mount('reddit_pixel_last_fired', { pixel_id: 'p1', last_fired_at: { purchase: null, page_visit: '2026-11-02T12:00:00Z' } }, 'reddit');
    const pinterest = mount('pinterest_event_quality', { items: [{ overall_status: 'GOOD', lookback_period: '14d', source_platform: 'WEB',
      ingestion_source: 'CONVERSIONS_API', quality_components: { hashed_email: { checkout: { coverage: 0.9, overlap: 0, issues: [{ name: 'Example issue', reason: 'Missing value' }] } } } }] }, 'pinterest');
    try {
      expect(reddit.document.querySelector('.workflow-table')?.textContent).toContain('PurchaseUnavailable');
      expect(reddit.document.querySelector('.workflow-table')?.textContent).toContain('2026-11-02T12:00:00Z');
      expect(pinterest.document.querySelector('.workflow-item')?.textContent).toContain('14d');
      expect(pinterest.document.querySelector('.workflow-table')?.textContent).toContain('0.90Example issue · Missing value');
    } finally { reddit.close(); pinterest.close(); }
  });

  it('plots native Meta count buckets and retains exact integers and reported zero in its table', () => {
    const fixture = mount('meta_custom_conversion_stats', { conversion_id: 'c1', aggregation: 'count', stats: [
      { timestamp: '2026-11-01T00:00:00+0000', data: [{ value: '12345678901234567890', dimension: 'native' }] },
      { timestamp: '2026-11-02T00:00:00+0000', data: [{ value: '0', dimension: 'native' }] },
    ] }, 'meta');
    try {
      expect(fixture.document.querySelector('[data-native-line] svg')).not.toBeNull();
      expect(fixture.document.querySelector('.workflow-table')?.textContent).toContain('12345678901234567890');
      expect(fixture.document.querySelector('.workflow-table')?.textContent).toContain('Value 0');
    } finally { fixture.close(); }
  });

  it('distinguishes catalog batch completion from failed and missing items', () => {
    const fixture = mount('pinterest_catalog_item_batch_status', { batch_id: 'batch', status: 'COMPLETED', submitted_items: 3, terminal_items: 2,
      all_items_native_successful: false, records: [{ id: 'a', status: 'SUCCESS' }, { id: 'b', status: 'FAILURE' }, { id: 'c', status: 'MISSING' }],
    }, 'pinterest', 'records');
    try {
      expect(fixture.document.querySelector('.receipt-state')?.textContent).toBe('Completed');
      expect(fixture.document.querySelector('main')?.textContent).toContain('unsuccessful or unconfirmed');
      expect([...fixture.document.querySelectorAll('.workflow-item .pill')].map(node => node.textContent)).toEqual(['SUCCESS', 'FAILURE', 'MISSING']);
      expect(fixture.document.querySelector('progress,button')).toBeNull();
    } finally { fixture.close(); }
  });

  it('only exposes the verified report link before it expires', () => {
    const data = { report_available: true, download_url: 'https://report.example.test/archive', records: [{ name: 'Report' }] };
    const current = mount('reddit_catalog_import_report', { ...data, expires_at: '2099-01-01T00:00:00Z' }, 'reddit', 'records');
    const expired = mount('reddit_catalog_import_report', { ...data, expires_at: '2000-01-01T00:00:00Z' }, 'reddit', 'records');
    try {
      expect(current.document.querySelector('a')?.rel).toContain('noreferrer');
      expect(expired.document.querySelector('a')).toBeNull();
    } finally { current.close(); expired.close(); }
  });

  it('shows Apple change history in UTC order and retains reported ID and count fields', () => {
    const fixture = mount('apple_change_history', { result: [
      { transactionId: 'old', eventType: 'UPDATE', entityType: 'Campaign', eventTime: '2026-11-01T01:00:00.000Z', modifiedBy: 'user-1', userType: 'CUSTOMER', count: 2, metas: [] },
      { transactionId: 'new', eventType: 'CREATE', entityType: 'AdGroup', eventTime: '2026-11-02T01:00:00.000Z', count: 1, metas: [] },
    ] }, 'apple');
    try {
      const rows = fixture.document.querySelectorAll('.workflow-timeline li');
      expect(rows[0]?.textContent).toContain('Transactionnew');
      expect(rows[1]?.textContent).toContain('Actoruser-1');
      expect(rows[1]?.textContent).toContain('Changes2');
    } finally { fixture.close(); }
  });

  it('compares experiment configuration without metrics or a serving action', () => {
    const fixture = mount('google_experiment_context', {
      account: { currencyCode: 'EUR', timeZone: 'Europe/Berlin' },
      experiment: { name: 'Brand experiment', status: 'ENABLED', startDate: '2026-11-18' },
      arms: [{ name: 'Control A', control: true, trafficSplit: '60', campaigns: ['base'] }, { name: 'Trial B', control: false, trafficSplit: '40', inDesignCampaigns: ['trial'] }],
      campaigns: [
        { campaign: { resourceName: 'base', name: 'Base', status: 'ENABLED' }, budget: { period: 'DAILY' }, budget_micros: 25500000 },
        { campaign: { resourceName: 'trial', name: 'Trial', status: 'PAUSED' }, budget: { period: 'DAILY' }, budget_micros: 27000001 },
      ],
    }, 'google');
    try {
      expect(fixture.document.querySelector('.workflow-arms')?.textContent).toContain('60%');
      expect(fixture.document.querySelector('.workflow-arms')?.textContent).toContain('€27.000001');
      expect(fixture.document.querySelector('button')).toBeNull();
    } finally { fixture.close(); }
  });

  it('shows a localized bid range, retains raw micros in Details and leaves gaps in monthly history', () => {
    const fixture = mount('google_keyword_ideas', { currency: 'EUR', results: [{ text: 'app launch', keywordIdeaMetrics: {
      avgMonthlySearches: '9007199254740993', lowTopOfPageBidMicros: '1387085', highTopOfPageBidMicros: '5080555',
      monthlySearchVolumes: [{ year: '2026', month: 'JANUARY', monthlySearches: '5' }, { year: '2026', month: 'MARCH', monthlySearches: '9' }],
    } }] }, 'google');
    try {
      const numbers = () => [...fixture.document.querySelectorAll('.planning-number')].map(cell => cell.textContent);
      expect(numbers()).toEqual(['9,007,199,254,740,993', '€1.39–€5.08']);
      fixture.setLocale('de-DE');
      expect(numbers()).toEqual(['9.007.199.254.740.993', '1,39\u00a0€–5,08\u00a0€']);
      expect(fixture.document.querySelector('details pre')?.textContent).toContain('"lowTopOfPageBidMicros": "1387085"');
      expect(fixture.document.querySelector('.notice')?.textContent).not.toContain('unavailable');
      expect(fixture.document.querySelector('.planning-table path')?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
    } finally { fixture.close(); }
  });

  it.each([
    ['JPY', '¥1–¥5', 'High ¥0', 'Low <¥1'],
    ['KWD', 'KWD\u00a01.387–KWD\u00a05.081', 'High KWD\u00a00.000', 'Low <KWD\u00a00.001'],
    [undefined, '1.39–5.08', 'High 0.00', 'Low <0.01'],
  ])('uses the minor units of %s and distinguishes missing, zero and subunit historical bids', (currency, range, high, low) => {
    const fixture = mount('google_keyword_historical_metrics', { currency, results: [
      { keywordMetrics: { lowTopOfPageBidMicros: '1387085', highTopOfPageBidMicros: '5080555' } },
      { keywordMetrics: { highTopOfPageBidMicros: '0' } }, { keywordMetrics: { lowTopOfPageBidMicros: '1' } }, {},
    ] }, 'google');
    try {
      const bids = [...fixture.document.querySelectorAll('.planning-table tbody tr')].map(row => row.querySelectorAll('td')[2]?.textContent);
      expect(bids).toEqual([range, high, low, 'N/A']);
      const warnings = [...fixture.document.querySelectorAll('.notice')].filter(note => note.textContent?.includes('Account currency unavailable'));
      expect(warnings).toHaveLength(currency ? 0 : 1);
      expect(fixture.document.querySelector('.planning-table')?.textContent).not.toContain('account units');
    } finally { fixture.close(); }
  });

  it('formats Microsoft keyword estimates in major currency units', () => {
    const fixture = mount('microsoft_keyword_ideas', { currency: 'USD', rows: [{ Keyword: 'app', SuggestedBid: '2.301851' }] }, 'microsoft');
    try {
      expect(fixture.document.querySelector('.planning-number')?.textContent).toBe('$2.30');
    } finally { fixture.close(); }
  });

  it.each([
    ['meta', { daily_budget: '2501' }, 'EUR', '25.01 EUR'],
    ['meta', { daily_budget: '5000' }, 'JPY', '5000 JPY'],
    ['meta', { daily_budget: '5000' }, 'HUF', '5000 HUF'],
    ['meta', { daily_budget: '5000' }, undefined, '5000 minor currency units'],
    ['meta', { daily_budget: '0', lifetime_budget: '50000' }, 'EUR', '500 EUR'],
    ['meta', { daily_budget: '0', lifetime_budget: '0', bid_amount: 150 }, 'EUR', '1.5 EUR'],
    ['meta', { daily_budget: '0', lifetime_budget: '0' }, 'EUR', 'N/A'],
    ['linkedin', { dailyBudget: { amount: '50', currencyCode: 'EUR' } }, undefined, '50 EUR'],
    ['linkedin', { dailyBudget: { amount: '50' } }, undefined, '50 account units'],
  ])('shows the budget that %s returns as %j in %s', (provider, budget, currency, expected) => {
    const fixture = mount(`${provider}_list_campaigns`, { campaigns: [{ id: '1', name: 'Brand', ...budget, currency }] }, provider);
    try {
      expect(fixture.document.querySelector('.workflow-table tbody tr')!.lastElementChild!.textContent).toBe(expected);
    } finally { fixture.close(); }
  });

  it('lists the Spotify audience forecast per period and converts its micro amounts', () => {
    // Fields from the public Ads API v3.0 estimateAudience reference.
    const estimate = { audience_forecast: [
      { forecast_type: 'DAILY', estimated_reach_min: 10000, estimated_reach_max: 21000, estimated_impressions_min: 10000, estimated_impressions_max: 22000,
        estimated_frequency_min: 1, estimated_frequency_max: 2.1, estimated_cpm_min: 14000000, estimated_cpm_max: 21000000 },
      { forecast_type: 'WEEKLY', estimated_reach_min: 50000, estimated_reach_max: 50000 },
    ], bid_suggestion: { bid_estimate_min: 1387085, bid_estimate_max: 5080555, cost_model: 'CPM', currency: 'USD' }, likely_to_deliver_budget: false };
    const fixture = mount('spotify_audience_estimate', estimate, 'spotify');
    try {
      expect([...fixture.document.querySelectorAll('.planning-table tbody tr')].map(row => [...row.children].map(cell => cell.textContent))).toEqual([
        ['Daily', '10,000–21,000', '10,000–22,000', '1–2.1', '$14.00–$21.00'],
        ['Weekly', '50,000', 'N/A', 'N/A', 'N/A'],
      ]);
      const notes = [...fixture.document.querySelectorAll('.notice')].map(note => note.textContent);
      expect(notes).toEqual(expect.arrayContaining(['Suggested bid: $1.39–$5.08 CPM.', 'Spotify expects to spend only part of this budget.']));
    } finally { fixture.close(); }
  });

  it.each([true, false])('says whether a Meta delivery estimate is ready: %s', ready => {
    const fixture = mount('meta_delivery_estimate', { estimates: [{ estimate_dau: 100, estimate_ready: ready }] }, 'meta');
    try {
      expect(fixture.document.querySelector('.planning-table')?.textContent).toContain('Estimate ready' + (ready ? 'Yes' : 'No'));
      expect(fixture.document.querySelector('main')?.textContent?.includes('not ready')).toBe(!ready);
    } finally { fixture.close(); }
  });

  it('shows Apple native recommendations with exact before and suggested values', () => {
    const fixture = mount('apple_recommendations', { result: [
      { campaignName: 'Brand', dailyBudget: { amount: '25.00', currency: 'EUR' }, suggestedDailyBudgetAmount: { amount: '30.000001', currency: 'EUR' } },
      { campaignName: 'Search', recommendedTargetCPA: { amount: '4.50', currency: 'EUR' } },
    ] }, 'apple');
    try {
      const items = fixture.document.querySelectorAll('.insight');
      expect(items[0]?.textContent).toContain('Current 25.00 EUR');
      expect(items[0]?.textContent).toContain('Suggested30.000001 EUR');
      expect(items[1]?.textContent).toContain('Target CPA');
      expect(fixture.document.querySelector('button')).toBeNull();
    } finally { fixture.close(); }
  });

  it('shows exact returned rows and completeness with normalized performance', () => {
    const fixture = mount('report', { summary: { complete: false }, rows: [
      { provider: 'google', currency: 'USD', entity: { name: 'Brand' }, metrics: { spend: 5, clicks: 1, conversions: 0 } },
    ] }, undefined, 'report');
    try {
      expect(fixture.document.querySelector('.notice')?.textContent).toContain('only the returned rows');
      expect(fixture.document.querySelector('.workflow-table tbody tr')?.textContent).toContain('BrandGoogle AdsN/A$5.0010N/A');
    } finally { fixture.close(); }
  });
});

describe('media distribution handoff', () => {
  it('requests one bound preview and then uses the existing Hold to apply control', async () => {
    const callTool = vi.fn(async () => ({ structuredContent: structuredResult(upload.tool, 'operation', {
      status: 'pending_validation', applied: false, pending_operation_id: 'new-token', expires_at: '2099-01-01T00:00:00Z',
      preview: { summary: 'Upload file', review: { title: 'Upload file', fields: [{ label: 'Asset', after: asset.name }] } },
    }, { arguments: { ...argumentsForUpload, ...project } }, project, { can_write: true }, undefined, undefined, { provider: 'google', accountId: 'account' }) }));
    const fixture = setup(callTool);
    try {
      fixture.send(structuredResult('media_distribution_plan', 'data', { asset, destinations: [upload, { ...upload, ready: false, problems: [{ field: 'board_id', message: 'Choose a board.' }] }] }, undefined, project, { can_write: true }));
      const button = fixture.document.querySelector<HTMLButtonElement>('[data-distribution-review]')!;
      expect(fixture.document.querySelectorAll('button')).toHaveLength(1);
      expect(fixture.document.querySelector('main')?.textContent).toContain('Choose a board.');
      button.click(); button.click();
      await vi.waitFor(() => expect(fixture.document.querySelector('[data-approve]')).not.toBeNull());
      expect(callTool).toHaveBeenCalledExactlyOnceWith(upload.tool, { ...argumentsForUpload, ...project });
    } finally { fixture.close(); }
  });

  it('hides invalid or read-only targets and preserves accepted versus ready status', () => {
    const fixture = setup();
    try {
      const data = { asset, destinations: [
        { ...upload, arguments: { ...argumentsForUpload, expected_sha256: 'wrong' } },
        { ...upload, arguments: { ...argumentsForUpload, pending_operation_id: 'attacker' } },
        { ...upload, arguments: { ...argumentsForUpload, project_id: 'other' } },
        { ...upload, tool: 'google_create_campaign' },
      ] };
      fixture.send(structuredResult('media_distribution_plan', 'data', data, undefined, project, { can_write: true }));
      expect(fixture.document.querySelector('button')).toBeNull();
      fixture.send(structuredResult('media_distribution_plan', 'data', { asset, destinations: [upload] }, undefined, project, { can_write: false }));
      expect(fixture.document.querySelector('button')).toBeNull();
      fixture.send(structuredResult('media_distributions', 'data', {
        distributions: [{ provider: 'google', account_id: 'account', status: 'ACCEPTED', resource_ids: ['returned-id'] }],
      }));
      expect(fixture.document.querySelector('.workflow-item')?.textContent).toContain('Upload accepted');
      expect(fixture.document.querySelector('.workflow-item')?.textContent).toContain('Processing readiness is unconfirmed.');
      expect(fixture.document.querySelector('button')).toBeNull();
    } finally { fixture.close(); }
  });
});

describe('hosted read paging from tool response to widget', () => {
  it('uses declared cursors for generic records and GA4 and Search Console reports', async () => {
    const projectId = 'b310e750-d001-4427-8184-09bd05920e01', range = { start_date: '2026-11-01', end_date: '2026-11-07' };
    const provider = Object.assign(new MockProvider() as AdProvider, { id: 'ga4', acquisitionAnalytics: {
      listGoals: async () => [],
      acquisitionReport: async (input: { cursor?: string }) => ({
        rows: [{ dimensions: { source: input.cursor ? 'second source' : 'first source', medium: 'cpc', campaign: 'trial' },
          metrics: { sessions: 4, conversions: 1, revenue: 10 } }],
        date_range: { start: range.start_date, end: range.end_date, timezone: 'UTC' }, currency: 'EUR', attribution: 'Session', revenue_basis: 'Purchases',
        notes: [], ...(!input.cursor ? { next_cursor: '1' } : {}),
      }),
    } });
    const runtime = await createContext({ providerModules: [{ provider, tools: [] }] });
    runtime.registry.register(gscTools({
      site: async () => null, inspectUrl: async () => null, sitemaps: async () => null,
      searchAnalytics: async input => ({
        rows: [{ dimensions: { query: input.start_row ? 'second' : 'first' }, metrics: { clicks: 1 } }],
        ...(!input.start_row ? { next_start_row: 1 } : {}),
      }),
    }));
    runtime.registry.register(defineTool({
      name: 'meta_list_campaigns', namespace: 'meta', description: 'Synthetic campaigns with a continuation',
      input: z.object({ account_id: z.string(), cursor: z.string().optional() }), annotations: { readOnly: true },
      pagination: { cursorInput: 'cursor' },
      async handler(input) {
        return {
          campaigns: [{ id: input.cursor ? 'c2' : 'c1', name: input.cursor ? 'Second campaign' : 'First campaign', daily_budget: '2501', status: 'PAUSED', currency: 'EUR' }],
          truncated: !input.cursor, ...(!input.cursor ? { next_cursor: 'next' } : {}),
        };
      },
    }));
    const resolve = vi.fn(async () => runtime);
    const server = createMcpServer({
      runtime: withProjectRouting(runtime, { list: async () => [], resolve }), productionOnly: true, scopes: ['tools:read'],
    });
    const client = await connect(server);
    const examples = [
      { tool: 'analytics_acquisition_report', args: { provider: 'ga4', account_id: '123', ...range }, selector: '[data-report-next]', rows: '.workflow-table', expected: 'second source', cursor: { cursor: '1' } },
      { tool: 'gsc_search_analytics', args: { account_id: 'sc-domain:example.org', dimensions: ['query'], ...range }, selector: '[data-report-next]', rows: '.report-data', expected: 'second', cursor: { start_row: 1 } },
      { tool: 'meta_list_campaigns', args: { account_id: 'act_1' }, selector: '[data-record-more]', rows: '.workflow-table', expected: 'Second campaign', cursor: { cursor: 'next' } },
    ];
    for (const example of examples) {
      const args = { ...example.args, project_id: projectId };
      const fixture = setup(vi.fn((name: string, input: Record<string, unknown>) => client.callTool({ name, arguments: input })));
      try {
        const initial = await client.callTool({ name: example.tool, arguments: args });
        expect(initial.isError).not.toBe(true);
        expect(initial.structuredContent).toMatchObject({ _adport: { context: { project_id: projectId }, next: { arguments: { ...args, ...example.cursor } } } });
        fixture.send(initial.structuredContent);
        const button = fixture.document.querySelector<HTMLButtonElement>(example.selector)!;
        expect(button).not.toBeNull();
        button.click(); button.click();
        await vi.waitFor(() => expect(fixture.document.querySelector(example.rows)?.textContent).toContain(example.expected));
        expect(fixture.callTool).toHaveBeenCalledOnce();
        expect(fixture.document.querySelector(example.selector)).toBeNull();
        if (example.tool === 'meta_list_campaigns') {
          expect(fixture.document.querySelectorAll('.workflow-table tbody tr')).toHaveLength(2);
          expect(fixture.document.querySelector('.workflow-table')?.textContent).toContain('25.01 EUR');
        }
      } finally { fixture.close(); }
    }
    expect(resolve.mock.calls).toHaveLength(6);
    expect(resolve.mock.calls.every(call => (call as unknown[])[0] === projectId)).toBe(true);
  });
});
