import { describe, expect, it } from 'vitest';
import { structuredResult } from '../src/ui/index.js';
import { widget } from './widget-harness.js';

const review = (extra: Record<string, unknown> = {}) => ({
  summary: 'Change "Brand Search" daily budget', changes: ['~ campaign 1 DailyBudget 120 → 132'], coercions: [], budgetDeltas: [], serverValidated: true,
  review: { provider: 'google', accountId: '555', kind: 'update', title: 'Change daily budget', subject: 'Brand Search', notices: [],
    fields: [{ label: 'Daily budget', format: 'money', currency: 'EUR', before: 120_000_000, after: 132_000_000 }] },
  ...extra,
});
const applied = (extra: Record<string, unknown> = {}, preview = review()) => ({ status: 'applied', applied: true, preview, result: { applied: true, resourceIds: ['budget-1'] }, ...extra });
const isLine = (html: string) => /class="line[ "]/.test(html);

describe('compact results', () => {
  it('condenses a change applied from chat and keeps its receipt one click away', () => {
    const ui = widget(); ui.render('operation', applied(), 'google_set_budget');
    const html = ui.app.innerHTML;
    expect(isLine(html)).toBe(true);
    expect(html).toContain('<b>Applied</b>Change daily budget · Brand Search · Daily budget €120.00 → €132.00');
    expect(html).toMatch(/line-details.*Account 555.*budget-1/s);
  });

  it.each([
    ['a policy adjustment', applied({}, review({ coercions: ['Campaign stays paused'] })), 'Campaign stays paused'],
    ['a warning', applied({ result: { warnings: ['Tracking template ignored'] } }), 'Tracking template ignored'],
    ['pending processing', applied({ result: { details: { status: 'ACCEPTED_FOR_PROCESSING', processed: false } } }), 'Processing is not confirmed'],
    ['individual outcomes', applied({ result: { details: { failed_count: 2, succeeded_count: 3 } } }), 'Failed'],
    ['a partial result', { ...applied(), status: 'partially_applied', applied: false }, 'Partially applied'],
  ])('keeps the full card for %s', (_, data, text) => {
    const ui = widget(); ui.render('operation', data, 'google_set_budget');
    expect(isLine(ui.app.innerHTML)).toBe(false);
    expect(ui.app.innerHTML).toContain('operation-ticket');
    expect(ui.app.innerHTML).toContain(text);
  });

  it('leaves the reviewed card in place when the change is applied from it', async () => {
    const ui = widget();
    ui.message({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: structuredResult('google_set_budget', 'operation', {
      status: 'pending_validation', applied: false, pending_operation_id: 'p', expires_at: '2099-01-01T00:00:00Z', preview: review(),
    }, { arguments: { account_id: '555' } }) } });
    ui.approvals[0]!.click();
    const call = ui.sent.find(value => (value as { method?: string }).method === 'tools/call') as { id: number };
    ui.message({ jsonrpc: '2.0', id: call.id, result: { structuredContent: applied() } });
    await new Promise(resolve => setTimeout(resolve));
    expect(ui.app.innerHTML).toContain('Change applied');
    expect(isLine(ui.app.innerHTML)).toBe(false);
  });

  it('never shrinks a write whose outcome is unknown', () => {
    const ui = widget(); ui.render('operation', { error: 'PROVIDER_ERROR', message: 'Timed out.' });
    expect(isLine(ui.app.innerHTML)).toBe(false);
    expect(ui.app.innerHTML).toContain('Outcome unconfirmed');
    expect(ui.app.innerHTML).toContain('Check the current state before retrying.');
  });

  it.each([
    ['data', 'INVALID_INPUT', 'Invalid request'], ['data', 'NOT_CONNECTED', 'Not connected'], ['data', 'POLICY_VIOLATION', 'Not allowed'],
    ['report', 'POLICY_VIOLATION', 'Report unavailable'], ['data', 'PROVIDER_ERROR', 'Request failed'], ['operation', 'POLICY_VIOLATION', 'Action blocked'],
  ] as const)('names a %s %s error plainly', (view, error, title) => {
    const ui = widget(); ui.render(view, { error, message: 'Native <detail>' });
    expect(isLine(ui.app.innerHTML)).toBe(true);
    expect(ui.app.innerHTML).toContain('role="alert"><b>' + title + '</b>Native &lt;detail&gt;');
  });

  it.each([
    ['report', { rows: [], date_range: 'last_7_days' }, 'No rows returned for last 7 days.'],
    ['insights', { recommendations: [], evaluatedAccounts: 3 }, 'No recommendations were returned. 3 evaluated accounts'],
    ['creatives', { creatives: [] }, 'No creatives to preview.'],
    ['planning', { planning: { columns: [], rows: [] } }, 'No planning values were returned'],
    ['records', { records: [] }, 'No results returned.'],
  ] as const)('condenses an empty %s unless it carries a warning', (view, data, text) => {
    const ui = widget(); ui.render(view, data);
    expect(isLine(ui.app.innerHTML)).toBe(true);
    expect(ui.app.innerHTML).toContain(text);
    if (view === 'creatives') return; // Its notes are filled through the DOM; see creatives-ui.test.ts.
    ui.render(view, { ...data, warnings: ['Two accounts were skipped'] });
    expect(isLine(ui.app.innerHTML)).toBe(false);
    expect(ui.app.innerHTML).toContain('Two accounts were skipped');
  });
});
