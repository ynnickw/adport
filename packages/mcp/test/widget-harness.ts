import { runInNewContext } from 'node:vm';
import { InMemoryTransport, type Client } from '@modelcontextprotocol/client';
import { JSDOM } from 'jsdom';
import { onTestFinished, vi, type Mock } from 'vitest';
import type { createMcpServer } from '../src/index.js';
import { ADPORT_UI_HTML, structuredResult, type AdportView } from '../src/ui/index.js';
import { testClient } from './test-client.js';

/** An SDK client connected to the server in memory. Both close when the test ends. */
export async function connect(server: ReturnType<typeof createMcpServer>, client: Client = testClient('test-client')) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  onTestFinished(async () => { await client.close(); await server.close(); });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

/** The widget's inline script, from its first `<script>` to its last `</script>`
 * tag; the HTML is our own generated output, not untrusted markup. */
export function inlineScript(html: string): string | undefined {
  const open = '<script>', start = html.indexOf(open), end = html.lastIndexOf('</script>');
  return start >= 0 && end > start + open.length ? html.slice(start + open.length, end) : undefined;
}

// Execute the shipped iframe script, not a second implementation of its math.
export function widget(initialGlobals?: Record<string, unknown>) {
  const listeners = new Map<string, (event: unknown) => void>();
  let now = Date.parse('2026-11-04T00:00:00Z');
  const timers = new Map<number, { fn: () => void; due: number }>();
  let timerId = 0;
  const buttons: Array<{ dataset: { group: string }; click: () => void }> = [];
  const approvals: Array<{ click: () => void; fire: (name: string, event?: Record<string, unknown>) => void }> = [];
  const metrics: Array<{ dataset: { metric: string }; click: () => void }> = [];
  const planningButtons: Array<{ dataset: { planningPage: string }; disabled: boolean; click: () => void }> = [];
  let html = '';
  let renders = 0;
  const details = { open: false };
  const app = {
    get innerHTML() { return html; },
    set innerHTML(value: string) { html = value; renders++; details.open = false; },
    querySelector: (selector: string) => selector === 'details' && html.includes('<details') ? details : null,
    querySelectorAll: (selector: string) => {
      if (selector === '[data-planning-page]') {
        planningButtons.length = 0;
        return [...app.innerHTML.matchAll(/<button[^>]*data-planning-page="(previous|next)"([^>]*)>/g)].map((match) => {
          const button = { dataset: { planningPage: match[1]! }, disabled: match[2]!.includes('disabled'), click: () => {}, addEventListener: (_: string, fn: () => void) => { button.click = fn; } };
          planningButtons.push(button);
          return button;
        });
      }
      if (selector === '[data-metric]') {
        metrics.length = 0;
        return [...app.innerHTML.matchAll(/data-metric="([a-z]+)"/g)].map((match) => {
          const button = { dataset: { metric: match[1]! }, click: () => {}, addEventListener: (_: string, fn: () => void) => { button.click = fn; } };
          metrics.push(button);
          return button;
        });
      }
      if (selector === '[data-approve]') {
        approvals.length = 0;
        if (!app.innerHTML.includes('data-approve="true"')) return [];
        const events = new Map<string, (event: unknown) => void>();
        const button = {
          disabled: app.innerHTML.includes('disabled'), classList: { add: () => {}, remove: () => {} },
          click: () => events.get('click')?.({ detail: 0 }),
          fire: (name: string, event: Record<string, unknown> = {}) => events.get(name)?.({ type: name, preventDefault: () => {}, ...event }),
          addEventListener: (name: string, fn: (event: unknown) => void) => { events.set(name, fn); },
        };
        approvals.push(button);
        return [button];
      }
      buttons.length = 0;
      return [...app.innerHTML.matchAll(/data-group="(\d+)"/g)].map((match) => {
        const button = { dataset: { group: match[1]! }, click: () => {}, addEventListener: (_: string, fn: () => void) => { button.click = fn; } };
        buttons.push(button);
        return button;
      });
    },
  };
  const root = { dataset: {} as Record<string, string> };
  const sent: unknown[] = [];
  const parent = { postMessage: (message: unknown) => sent.push(message) };
  const window = { parent, openai: initialGlobals, addEventListener: (name: string, fn: (event: unknown) => void) => { listeners.set(name, fn); } };
  runInNewContext(inlineScript(ADPORT_UI_HTML)!, {
    window, document: { getElementById: () => app, documentElement: root }, Intl, URL,
    Date: class extends Date { static now() { return now; } },
    setTimeout: (fn: () => void, delay = 0) => { const id = ++timerId; timers.set(id, { fn, due: now + delay }); return id; },
    clearTimeout: (id: number) => timers.delete(id),
  });
  const message = (data: unknown, source: unknown = parent) => listeners.get('message')?.({ data, source });
  return {
    app, buttons, metrics, planningButtons, approvals, root, sent, message, details,
    globals: (globals: Record<string, unknown>) => listeners.get('openai:set_globals')?.({ detail: { globals } }),
    elapse: (ms = 30000) => { now += ms; for (const [id, timer] of [...timers]) { if (timer.due <= now && timers.delete(id)) timer.fn(); } },
    renderCount: () => renders,
    render: (view: AdportView, data: unknown, tool: string = view) => message({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: structuredResult(tool, view, data) } }),
  };
}

/** Opens the shipped card in a simulated ChatGPT or MCP host and closes it when the test ends.
 * `notifications` collects the operation outcomes the card reports to the model. */
export function openCard(result?: unknown, callTool: Mock<(...args: any[]) => any> = vi.fn(), bridge: 'openai' | 'mcp' = 'openai', notifications: Record<string, any>[] = []) {
  const dom = new JSDOM(ADPORT_UI_HTML, {
    runScripts: 'dangerously',
    url: 'https://widget.example',
    beforeParse(window) {
      if (bridge !== 'openai') return;
      const setWidgetState = (state: any) => { notifications.push(state.lastOperation); };
      Object.defineProperty(window, 'openai', { value: { callTool, setWidgetState } });
    },
  });
  onTestFinished(() => dom.window.close());
  const send = (data: Record<string, unknown>) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window.parent, data: { jsonrpc: '2.0', ...data } }));
  if (bridge === 'mcp') {
    vi.spyOn(dom.window.parent, 'postMessage').mockImplementation(({ id, method, params }) => {
      if (method === 'tools/call') void callTool(params.name, params.arguments).then((value: unknown) => send({ id, result: value }));
      const operation = method === 'ui/update-model-context' && params.structuredContent?.adport_operation;
      if (operation) notifications.push(operation);
    });
  }
  const notify = (params: unknown) => send({ method: 'ui/notifications/tool-result', params });
  if (result) notify(result);
  return { dom, document: dom.window.document, callTool, notify };
}
