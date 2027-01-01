import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { ADPORT_UI_HTML, structuredResult } from '../src/ui/index.js';
import { widget } from './widget-harness.js';

const visible = (html: string) => html.replace(/<details>[\s\S]*?<\/details>|<section id="operation-details"[^>]*>[\s\S]*?<\/section>/g, '');
const preview = (id = 'pending', extra: Record<string, unknown> = {}) => structuredResult('google_set_budget', 'operation', {
  status: 'pending_validation', applied: false, pending_operation_id: id, expires_at: '2026-11-04T00:15:00Z',
  preview: { summary: 'Change "Brand search" daily budget', changes: ['~ campaign demo DailyBudget 20 → 30'],
    budgetDeltas: [{ target: 'Daily budget', currency: 'USD', fromMicros: 20000000, toMicros: 30000000 }],
    serverValidated: true, ...extra },
}, { arguments: { account_id: '123', campaign_id: '456', daily_budget_micros: 30000000, project_id: 'project-1' } });
const send = (ui: ReturnType<typeof widget>, data: unknown) => ui.message({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: data } });
const calls = (ui: ReturnType<typeof widget>) => ui.sent.filter((value: any) => value.method === 'tools/call') as Array<{ id: number; params: { name: string; arguments: unknown } }>;
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

describe('minimal guarded operation review', () => {
  it('renders the approval ticket with validation, expiry and the hold button', () => {
    const ui = widget(); send(ui, preview());
    const html = visible(ui.app.innerHTML);
    expect(html).not.toContain('adport<span'); expect(html).toContain('Hold to apply');
    expect(html).toContain('$20.00'); expect(html).toContain('$30.00');
    expect(html).toContain('<article class="operation-ticket">');
    expect(html).toContain('Change preview');
    expect(html).toContain('Google Ads validated the request in dry run');
    expect(html).toContain('in 15 minutes');
    expect(html).not.toMatch(/<table|Before<|After<|Not provided|Nothing has been changed/);
    expect(html).toMatch(/class="operation-ticket-controls"><button[^>]*>Technical details.*?<\/button><div class="operation-action"><button[^>]*><span>Hold to apply/);
  });
  it('toggles full details beneath the row that contains the approval or result', () => {
    const dom = new JSDOM(ADPORT_UI_HTML, { runScripts: 'dangerously' });
    const { document } = dom.window;
    const sendToWidget = (data: unknown) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window.parent, data }));
    try {
      for (const applied of [false, true]) {
        const data = { ...preview('pending', applied ? { coercions: ['Campaign stays paused'] } : {}), expires_at: new Date(Date.now() + 60_000).toISOString(),
          ...(applied ? { status: 'applied', applied: true } : {}) };
        sendToWidget({
          jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: data },
        });
        const row = document.querySelector('.operation-ticket-controls')!;
        const toggle = row.querySelector<HTMLButtonElement>('.operation-details-toggle')!;
        const details = document.getElementById(toggle.getAttribute('aria-controls')!)!;
        expect(row.querySelector('.operation-action')?.textContent).toBe(applied ? 'Applied' : 'Hold to apply');
        expect(row.nextElementSibling).toBe(details);
        expect(details.hidden).toBe(true);
        toggle.click();
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(details.hidden).toBe(false);
        toggle.click();
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(details.hidden).toBe(true);
        toggle.click();
      }
      sendToWidget({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'de-DE' } });
      expect(document.getElementById('operation-details')?.hidden).toBe(false);
      expect(document.querySelector('.operation-details-toggle')?.getAttribute('aria-expanded')).toBe('true');
    } finally { dom.window.close(); }
  });
  it('renders a create as named proposed fields and keeps policy adjustments visible', () => {
    const ui = widget(); send(ui, preview('create', { coercions: ['status coerced to PAUSED by policy'], review: {
      provider: 'x', accountId: '123', kind: 'create', title: 'Create draft', subject: 'Announcement', notices: [],
      fields: [{ label: 'Text', format: 'text', after: 'Hello from Adport' }],
    } }));
    const html = visible(ui.app.innerHTML);
    expect(html).toContain('Hello from Adport'); expect(html).toContain('PAUSED by policy');
    expect(html).toContain('logo x');
  });
  it('links to the exact preview and hides the chat apply button when the project requires dashboard approval', () => {
    const ui = widget();
    send(ui, { ...preview(), dashboard_approval_url: 'https://app.adport.dev/approvals/pending?projectId=project-1' });
    const html = visible(ui.app.innerHTML);
    expect(html).toContain('Review &amp; approve');
    expect(html).toContain('href="https://app.adport.dev/approvals/pending?projectId=project-1"');
    expect(html).not.toContain('Hold to apply');
    expect(calls(ui)).toHaveLength(0);
    ui.elapse(16 * 60_000);
    expect(ui.app.innerHTML).not.toContain('data-dashboard-approval');
    expect(ui.app.innerHTML).toContain('Expired');
  });
  it.each(['mcp', 'chatgpt'] as const)('opens the approval on click through the %s link bridge without an apply call', bridge => {
    const openExternal = vi.fn(), postMessage = vi.fn(), callTool = vi.fn();
    const url = 'https://app.adport.dev/approvals/pending?projectId=project-1';
    const dom = new JSDOM(ADPORT_UI_HTML, { runScripts: 'dangerously', beforeParse(window) {
      window.postMessage = postMessage;
      if (bridge === 'chatgpt') Object.defineProperty(window, 'openai', { value: { openExternal, callTool } });
    } });
    const sendToWidget = (data: unknown) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window.parent, data }));
    try {
      if (bridge === 'mcp') sendToWidget({ jsonrpc: '2.0', id: 1, result: { hostCapabilities: { openLinks: {} }, hostContext: {} } });
      sendToWidget({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: {
        ...preview(), expires_at: new Date(Date.now() + 60_000).toISOString(), dashboard_approval_url: url,
      } } });
      dom.window.document.querySelector<HTMLAnchorElement>('[data-dashboard-approval]')!.click();
      if (bridge === 'chatgpt') expect(openExternal).toHaveBeenCalledExactlyOnceWith({ href: url, redirectUrl: false });
      else expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ method: 'ui/open-link', params: { url } }), '*');
      expect(callTool).not.toHaveBeenCalled();
      expect(postMessage.mock.calls.some(([request]) => request.method === 'tools/call')).toBe(false);
    } finally {
      dom.window.close();
    }
  });
  it('supports the local Cloud approval URL and rejects mismatched or insecure remote URLs', () => {
    const ui = widget();
    send(ui, { ...preview(), dashboard_approval_url: 'http://localhost:3000/approvals/pending?projectId=project-1' });
    expect(ui.app.innerHTML).toContain('data-dashboard-approval');
    for (const url of ['https://app.adport.dev/approvals/other', 'http://app.adport.dev/approvals/pending']) {
      send(ui, { ...preview(), dashboard_approval_url: url });
      expect(ui.app.innerHTML).not.toMatch(/data-dashboard-approval|data-approve=/);
    }
  });
  it('preserves money units and every micro without inventing a currency or previous value', () => {
    const ui = widget(); send(ui, preview('money', { changes: [], budgetDeltas: [
      { target: 'Micro change', currency: 'USD', fromMicros: 1000000, toMicros: 1000001 },
      { target: 'Unknown currency', fromMicros: 1000001, toMicros: 1000002 },
      { target: 'New budget', currency: 'EUR', toMicros: 27562500 },
      { target: 'Three decimals', currency: 'KWD', fromMicros: 1234000, toMicros: 1235000 },
    ] }));
    const html = visible(ui.app.innerHTML);
    for (const value of ['$1.00', '$1.000001', '1.000001', '1.000002', '€27.5625', '1.234', '1.235', 'account units']) expect(html).toContain(value);
  });
  it('renders set changes, nulls, booleans, timezones, and unknown fields without raw JSON', () => {
    const ui = widget(); send(ui, preview('fields', { review: { provider: 'meta', accountId: '123', kind: 'update', title: 'Update targeting', notices: [], fields: [
      { label: 'Countries', before: ['UK', 'FR'], after: ['UK', 'DE'] },
      { label: 'End date', after: '2026-12-07T23:59:00Z' },
      { label: 'New field', after: null }, { label: 'Enabled', after: false },
    ] } }));
    const html = visible(ui.app.innerHTML);
    for (const value of ['+ DE', '− FR', '2026-12-07T23:59:00Z', 'Not set', 'No']) expect(html).toContain(value);
    expect(html).not.toContain('+ UK'); expect(html).not.toContain('[object Object]');
  });
  it('bounds visible arrays but keeps every item and warning in the full review', () => {
    const ui = widget(); send(ui, preview('many', { changes: ['! Shared budget affects multiple campaigns'], review: {
      provider: 'google', accountId: '123', kind: 'create', title: 'Add keywords', notices: [],
      fields: [{ label: 'Keywords', after: Array.from({ length: 100 }, (_, i) => ({ text: 'keyword-'+i, match_type: 'EXACT' })) }],
    } }));
    const html = visible(ui.app.innerHTML);
    expect(html).toContain('97 more in Details'); expect(html).not.toContain('keyword-99');
    expect(ui.app.innerHTML).toContain('keyword-99'); expect(html).toContain('Shared budget affects multiple campaigns');
  });
  it('escapes every dynamic value and renders legacy JSON payloads as fields', () => {
    const ui = widget(); ui.render('operation', { preview: { changes: ['~ demo {"name":"<img src=x onerror=alert(1)>"}'] } });
    expect(visible(ui.app.innerHTML)).toContain('&lt;img'); expect(visible(ui.app.innerHTML)).not.toContain('<img');
    expect(visible(ui.app.innerHTML)).not.toContain('{&quot;name');
  });
  it('applies the exact approved payload once through the host bridge', async () => {
    const ui = widget(); send(ui, preview()); ui.approvals[0]!.click();
    expect(calls(ui)).toHaveLength(1);
    const call = calls(ui)[0]!;
    expect(call.params).toEqual({ name: 'google_set_budget', arguments: { account_id: '123', campaign_id: '456', daily_budget_micros: 30000000, project_id: 'project-1', pending_operation_id: 'pending' } });
    expect(ui.app.innerHTML).toContain('Applying…');
    ui.message({ jsonrpc: '2.0', id: call.id, result: { structuredContent: { status: 'applied', applied: true, preview: { summary: 'Done', changes: [] } } } });
    await settle(); expect(visible(ui.app.innerHTML)).toContain('Applied'); expect(visible(ui.app.innerHTML)).not.toContain('Hold to apply');
    send(ui, preview()); expect(visible(ui.app.innerHTML)).not.toContain('Hold to apply');
  });
  it('uses native text-only results without a second transport write', async () => {
    const native: unknown[] = [];
    const ui = widget({ callTool: async (...args: unknown[]) => { native.push(args); return { content: [{ type: 'text', text: JSON.stringify({ status: 'applied', applied: true }) }] }; } });
    send(ui, preview()); ui.approvals[0]!.click(); await settle();
    expect(native).toHaveLength(1); expect(calls(ui)).toHaveLength(0); expect(visible(ui.app.innerHTML)).toContain('Applied');
  });
  it('cancels short, interrupted, escaped, and stale holds; a completed keyboard hold applies once', () => {
    const ui = widget();
    for (const event of ['pointerup','pointerleave','pointercancel','blur','lostpointercapture']) {
      send(ui, preview(event)); const button = ui.approvals[0]!; button.fire('pointerdown', { button: 0 }); button.fire(event); ui.elapse(1000);
    }
    send(ui, preview('escape')); const escaped = ui.approvals[0]!; escaped.fire('keydown', { key: ' ' }); escaped.fire('keydown', { key: 'Escape' }); ui.elapse(1000);
    send(ui, preview('old')); ui.approvals[0]!.fire('pointerdown', { button: 0 }); send(ui, preview('new')); ui.elapse(1000);
    expect(calls(ui)).toHaveLength(0);
    const button = ui.approvals[0]!; button.fire('keydown', { key: ' ' }); button.fire('keydown', { key: ' ', repeat: true }); ui.elapse(900); button.fire('keyup', { key: ' ' }); button.click();
    expect(calls(ui)).toHaveLength(1);
  });
  it.each([
    { expires_at: '2026-11-03T00:00:00Z' }, { expires_at: 'invalid' }, { expires_at: undefined },
    { status: 'applied', applied: true }, { applied: true },
  ])('never offers approval for an expired, invalid, or completed result: %j', overrides => {
    const ui = widget(); send(ui, { ...preview(), ...overrides }); expect(visible(ui.app.innerHTML)).not.toContain('data-approve');
  });
  it('expires a still-open preview and prevents a hold crossing its deadline', () => {
    const ui = widget(); send(ui, { ...preview(), expires_at: '2026-11-04T00:00:00.500Z' });
    ui.approvals[0]!.fire('keydown', { key: ' ' }); ui.elapse(1000);
    expect(calls(ui)).toHaveLength(0); expect(visible(ui.app.innerHTML)).toContain('Expired');
  });
  it('blocks unbound and incomplete previews', () => {
    const ui = widget(); const data = preview(); delete (data._adport as Record<string, unknown>).approval; send(ui, data);
    expect(visible(ui.app.innerHTML)).not.toContain('data-approve');
    send(ui, preview('empty', { changes: [], budgetDeltas: [] })); expect(visible(ui.app.innerHTML)).not.toContain('data-approve');
  });
  it('keeps an uncertain outcome locked across duplicate results and unlocks a new preview', async () => {
    const ui = widget(); send(ui, preview('timeout')); ui.approvals[0]!.click(); ui.elapse(300_000); await settle();
    expect(visible(ui.app.innerHTML)).toContain('Unconfirmed'); expect(ui.app.innerHTML).toContain('may have succeeded');
    send(ui, preview('timeout')); expect(visible(ui.app.innerHTML)).not.toContain('data-approve');
    send(ui, preview('fresh')); expect(visible(ui.app.innerHTML)).toContain('Hold to apply');
  });
  it('waits for a change that the platform answers after more than 30 seconds', async () => {
    const ui = widget(); send(ui, preview()); ui.approvals[0]!.click(); ui.elapse(35_000); await settle();
    expect(ui.app.innerHTML).toContain('Applying…');
    ui.message({ jsonrpc: '2.0', id: calls(ui)[0]!.id, result: { structuredContent: { status: 'applied', applied: true } } }); await settle();
    expect(visible(ui.app.innerHTML)).toContain('Change applied'); expect(calls(ui)).toHaveLength(1);
  });
  it('shows explicit partial outcomes without another approval or a blanket success claim', () => {
    const ui = widget(); send(ui, { ...preview(), status: 'partially_applied', applied: false, result: { succeeded: ['a'], failed: ['b'] } });
    expect(visible(ui.app.innerHTML)).toContain('Partially applied'); expect(visible(ui.app.innerHTML)).not.toContain('data-approve');
    expect(ui.app.innerHTML).toContain('succeeded'); expect(ui.app.innerHTML).toContain('failed');
  });
  it('does not let a late response replace the next preview', async () => {
    const ui = widget(); send(ui, preview('first')); ui.approvals[0]!.click(); const call = calls(ui)[0]!;
    send(ui, preview('second'));
    ui.message({ jsonrpc: '2.0', id: call.id, result: { structuredContent: { status: 'applied', applied: true } } }); await settle();
    expect(visible(ui.app.innerHTML)).toContain('Hold to apply'); expect(visible(ui.app.innerHTML)).not.toContain('>Applied<');
  });
  describe('while the card stays on screen', () => {
    const connect = (hostCapabilities: Record<string, unknown> = { serverResources: {} }) => {
      const ui = widget(); ui.message({ jsonrpc: '2.0', id: 1, result: { hostCapabilities, hostContext: {} } }); return ui;
    };
    const reads = (ui: ReturnType<typeof widget>) => ui.sent.filter((value: any) => value.method === 'resources/read') as Array<{ id: number; params: { uri: string } }>;
    const answer = async (ui: ReturnType<typeof widget>, state: string, more: Record<string, unknown> = {}) => {
      ui.message({ jsonrpc: '2.0', id: reads(ui).at(-1)!.id, result: { contents: [{ text: JSON.stringify({ state, ...more }) }] } }); await settle();
    };

    it.each([
      ['applied', '<b>Approved</b>', 'Brand search'],
      ['replaced', '<b>Newer preview available</b>', 'This approval may still work until it expires.'],
      ['used', '<b>Approval used</b>', 'Check the result in chat'],
    ])('withdraws the button once the approval is %s', async (state, title, text) => {
      const ui = connect(); send(ui, preview());
      expect(reads(ui).map(read => read.params.uri)).toEqual(['ui://adport/approvals/pending']);
      await answer(ui, 'open'); expect(ui.app.innerHTML).toContain('Hold to apply');
      ui.elapse(3000); await settle(); expect(reads(ui)).toHaveLength(2);
      await answer(ui, state);
      expect(ui.app.innerHTML).toContain(title); expect(ui.app.innerHTML).toContain(text);
      expect(ui.app.innerHTML).not.toMatch(/data-approve|Hold to apply/);
      expect(ui.app.innerHTML).toContain('$30.00');
      send(ui, preview()); expect(ui.app.innerHTML).not.toContain('data-approve');
      expect(calls(ui)).toHaveLength(0);
    });
    it('follows a used approval until its result is recorded, then stops asking', async () => {
      const ui = connect(); send(ui, preview()); await answer(ui, 'used');
      await answer(ui, 'applied'); expect(ui.app.innerHTML).toContain('<b>Approved</b>');
      const asked = reads(ui).length; ui.elapse(60_000); await settle(); expect(reads(ui)).toHaveLength(asked);
    });
    it.each([
      [{ outcome: 'REFUSED', reason: 'End time cannot be modified' }, 'The platform refused this change: End time cannot be modified. Nothing was changed.'],
      [{ outcome: 'REFUSED' }, 'The platform refused this change. Nothing was changed.'],
      [{ outcome: 'NOT_STARTED' }, 'The change was not sent. Nothing was changed.'],
    ])('says why a change approved in chat was not applied: %j', async (details, text) => {
      const ui = connect(); send(ui, preview()); await answer(ui, 'used', details);
      expect(ui.app.innerHTML).toContain('<b>Not applied</b>'); expect(ui.app.innerHTML).toContain(text);
      expect(ui.app.innerHTML).not.toContain('data-approve');
      const asked = reads(ui).length; ui.elapse(60_000); await settle(); expect(reads(ui)).toHaveLength(asked);
    });
    describe('when the host hides why an apply failed', () => {
      // Claude Code turns every tool error into a failed request with a general message.
      const fail = async (ui: ReturnType<typeof widget>) => {
        ui.approvals[0]!.click();
        ui.message({ jsonrpc: '2.0', id: calls(ui)[0]!.id, error: { code: -32603, message: 'The MCP server request failed.' } }); await settle();
      };
      it('asks Adport and shows that the platform refused the change', async () => {
        const ui = connect(); send(ui, preview()); await fail(ui);
        await answer(ui, 'used', { outcome: 'REFUSED', reason: 'End time cannot be modified <b>' });
        const html = visible(ui.app.innerHTML);
        expect(html).toContain('Not applied'); expect(html).toContain('The platform refused this change: End time cannot be modified &lt;b&gt;. Nothing was changed. Ask for a new preview to try again.');
        expect(html).not.toMatch(/Unconfirmed|may have succeeded|data-approve/); expect(calls(ui)).toHaveLength(1);
      });
      it('shows a change that Adport recorded as applied', async () => {
        const ui = connect(); send(ui, preview()); await fail(ui); await answer(ui, 'applied');
        expect(visible(ui.app.innerHTML)).toContain('Adport recorded this change as applied.');
      });
      it.each([['Adport does not know the result', 'used'], ['the approval was not used', 'open']])('stays unconfirmed when %s', async (_name, state) => {
        const ui = connect(); send(ui, preview()); await fail(ui); await answer(ui, state);
        expect(visible(ui.app.innerHTML)).toContain('Unconfirmed'); expect(visible(ui.app.innerHTML)).toContain('may have succeeded');
      });
      it.each([
        ['applied', {}, 'Adport recorded this change as applied.', 'recorded'],
        ['used', { outcome: 'REFUSED' }, 'The platform refused this change. Nothing was changed.', 'not_applied'],
      ])('corrects the card and tells the assistant once a running change ends as %s %j', async (state, details, text, status) => {
        const ui = connect(); send(ui, preview()); await fail(ui); await answer(ui, 'used');
        const facts = () => (ui.sent.filter((value: any) => value.method === 'ui/update-model-context') as any[]).map(value => value.params.structuredContent.adport_operation.status);
        expect(visible(ui.app.innerHTML)).toContain('Unconfirmed'); expect(facts()).toEqual(['unconfirmed']);
        ui.elapse(3000); await settle(); await answer(ui, state, details);
        expect(visible(ui.app.innerHTML)).toContain(text); expect(visible(ui.app.innerHTML)).not.toContain('Unconfirmed');
        expect(facts()).toEqual(['unconfirmed', status]); expect(calls(ui)).toHaveLength(1);
        const asked = reads(ui).length; ui.elapse(60_000); await settle(); expect(reads(ui)).toHaveLength(asked);
      });
      it('stops asking once the change can no longer be running', async () => {
        const ui = connect(); send(ui, preview()); await fail(ui); await answer(ui, 'used');
        ui.elapse(300_000); await settle(); await answer(ui, 'used');
        const asked = reads(ui).length; ui.elapse(60_000); await settle(); expect(reads(ui)).toHaveLength(asked);
        expect(visible(ui.app.innerHTML)).toContain('Unconfirmed');
      });
      it('stays unconfirmed when the host cannot read either', async () => {
        const ui = connect(); send(ui, preview()); await fail(ui);
        ui.message({ jsonrpc: '2.0', id: reads(ui).at(-1)!.id, error: { code: -32603, message: 'The thread is not running.' } }); await settle();
        expect(visible(ui.app.innerHTML)).toContain('Unconfirmed');
      });
    });
    it('withdraws the dashboard link after someone approved it there', async () => {
      const ui = connect(); send(ui, { ...preview(), dashboard_approval_url: 'https://app.adport.dev/approvals/pending' });
      expect(ui.app.innerHTML).toContain('data-dashboard-approval'); await answer(ui, 'applied');
      expect(ui.app.innerHTML).not.toContain('data-dashboard-approval');
    });
    it('keeps the button while an idle host cannot answer, and catches up once it can', async () => {
      const ui = connect(); send(ui, preview());
      for (let i = 0; i < 6; i++) {
        ui.message({ jsonrpc: '2.0', id: reads(ui).at(-1)!.id, error: { code: -32603, message: 'The thread is not running.' } }); await settle();
        expect(ui.app.innerHTML).toContain('Hold to apply'); ui.elapse(30_000); await settle();
      }
      expect(reads(ui)).toHaveLength(7);
      await answer(ui, 'applied'); expect(ui.app.innerHTML).toContain('<b>Approved</b>');
    });
    it('never overwrites an apply that started from this card', async () => {
      const ui = connect(); send(ui, preview()); ui.approvals[0]!.click(); await answer(ui, 'used');
      expect(ui.app.innerHTML).toContain('Applying…');
    });
    it('does not ask hosts that cannot read resources', () => {
      const ui = connect({}); send(ui, preview()); expect(reads(ui)).toHaveLength(0); expect(ui.app.innerHTML).toContain('Hold to apply');
    });
  });
  it('honors an error inside a forwarded tool reply even when the payload claims success', async () => {
    const ui = widget(); send(ui, preview()); ui.approvals[0]!.click();
    const failure = { isError: true, structuredContent: { status: 'applied', applied: true, message: 'Provider could not confirm.' } };
    ui.message({ jsonrpc: '2.0', id: calls(ui)[0]!.id, result: { content: [{ type: 'text', text: JSON.stringify(failure) }] } });
    await settle();
    expect(visible(ui.app.innerHTML)).toContain('Unconfirmed');
    expect(visible(ui.app.innerHTML)).not.toContain('>Applied<');
    expect(calls(ui)).toHaveLength(1);
  });
  it.each([
    ['PENDING_EXPIRED', 'Expired', undefined],
    ['PENDING_NOT_FOUND', 'Approval unavailable', undefined],
    ['PENDING_NOT_FOUND', 'Approval used', { approval_consumed: true }],
    ['PENDING_NOT_FOUND', 'Already approved', { approval_consumed: true, apply_result_recorded: true }],
    ['PENDING_MISMATCH', 'Preview changed', undefined],
    ['POLICY_VIOLATION', 'Blocked', undefined],
    ['PROVIDER_ERROR', 'Unconfirmed', undefined],
    ['PROVIDER_ERROR', 'Unconfirmed', { apply_state: 'UNCONFIRMED' }],
    ['PROVIDER_ERROR', 'Not applied', { apply_state: 'REFUSED' }],
  ])('classifies %s as %s without inviting another write', async (error, phase, details) => {
    const ui = widget(); send(ui, preview(error)); ui.approvals[0]!.click();
    ui.message({ jsonrpc: '2.0', id: calls(ui)[0]!.id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ error, message: 'Provider detail', details }) }] } }); await settle();
    ui.elapse(16 * 60_000);
    expect(visible(ui.app.innerHTML)).toContain(phase); expect(visible(ui.app.innerHTML)).not.toContain('data-approve');
  });
  it('keeps nested recommendation approvals on their original tool and finding', () => {
    const ui = widget(); send(ui, structuredResult('recommendation_apply','operation',{ result: { ...preview(), _adport: undefined } },{ arguments: { finding_id: 'finding-1' } }));
    ui.approvals[0]!.click(); expect(calls(ui)[0]!.params).toEqual({ name: 'recommendation_apply', arguments: { finding_id: 'finding-1', pending_operation_id: 'pending' } });
  });
  it.each([[], [{ id: '1', name: 'Campaign', unknown: { enabled: false } }], { data: [] }, { arbitrary: null }, null])('renders arbitrary read response shapes without an approval control: %j', value => {
    const ui = widget(); ui.render('data', { value }, 'meta_api_read');
    expect(ui.app.innerHTML).toMatch(/Details|No results returned\./); expect(ui.app.innerHTML).not.toContain('data-approve');
  });
});
