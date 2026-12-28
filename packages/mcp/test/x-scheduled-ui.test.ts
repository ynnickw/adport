import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { AuditLog, createContext, DEFAULT_POLICY, PendingStore, PolicyEngine, withProjectRouting } from '@adport/core';
import { XAdsClient, XAdsProvider, xTools } from '@adport/provider-x';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { createMcpServer } from '../src/index.js';
import { ADPORT_UI_HTML } from '../src/ui/index.js';
import { expectChangeCard } from './widget-harness.js';
import { testClient } from './test-client.js';

// Real SDK/shared registry, simulated bridges. This does not certify either web host.
describe('X scheduled posts and associations through SDK/widgets', () => {
  it.each(['openai', 'mcp'] as const)('preserves pagination and gates each distinct operation through %s', async bridge => {
    const dir = await mkdtemp(join(tmpdir(), 'adport-x-scheduled-ui-')), project = 'b310e750-d001-4427-8184-09bd05920e01', account = 'a1', user = '756201191646691328', id = '917438609065623552', second = '917438609065623554', created = '917438609065623553';
    const at = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 16) + ':00Z', initial = { id, user_id: user, name: 'First scheduled post', text: '<Scheduled copy>', scheduled_status: 'SCHEDULED', nullcast: true, scheduled_at: at, card_uri: null, media_keys: [], tweet_id: null, completed_at: null };
    const posts = [initial, { ...initial, id: second, name: 'Second scheduled post' }], associations: Array<{ id: string; line_item_id: string; scheduled_tweet_id: string; tweet_id: null; deleted: boolean }> = [], mutations: string[] = [];
    const provider = new XAdsProvider(new XAdsClient({ consumerKey: 'inert', consumerSecret: 'inert', accessToken: 'inert', accessTokenSecret: 'inert' }, async (raw, init = {}) => {
      const url = new URL(String(raw)), path = url.pathname.replace('/12/accounts/a1', ''), q = url.searchParams, ok = (data: unknown) => Response.json({ data });
      if (init.method === 'GET') {
        if (!path) return ok({ id: account, name: 'QA', timezone: 'UTC', approval_status: 'ACCEPTED', deleted: false });
        if (path === '/promotable_users') return Response.json({ data: [{ id: 'u1', user_id: user, promotable_user_type: 'FULL', deleted: false }], next_cursor: null });
        if (path === '/authenticated_user_access') return ok({ user_id: user, permissions: [] });
        if (path === '/line_items/l1') return ok({ id: 'l1', name: 'QA ad group', campaign_id: 'c1', currency: 'USD', entity_status: 'PAUSED', deleted: false, placements: ['ALL_ON_TWITTER'], product_type: 'PROMOTED_TWEETS', objective: 'ENGAGEMENTS' });
        if (path === '/campaigns/c1') return ok({ id: 'c1', name: 'QA campaign', currency: 'USD', funding_instrument_id: 'f1', entity_status: 'PAUSED', deleted: false, budget_optimization: 'LINE_ITEM', daily_budget_amount_local_micro: 10_000_000, total_budget_amount_local_micro: null });
        if (path === '/scheduled_tweets') { const offset = q.has('cursor') ? 1 : 0, count = Number(q.get('count') ?? 20);return Response.json({ data: posts.slice(offset, offset + count), next_cursor: offset + count < posts.length ? 'page-two' : null }); }
        if (path.startsWith('/scheduled_tweets/')) { const value = posts.find(row => row.id === path.split('/').at(-1));return value ? ok(value) : new Response('', { status: 404 }); }
        if (path === '/scheduled_promoted_tweets') return Response.json({ data: associations.filter(row => q.get('with_deleted') === 'true' || !row.deleted), next_cursor: null });
        if (path === '/scheduled_promoted_tweets/sp1') return ok(associations[0]);
      }
      mutations.push(`${init.method} ${path}`);
      if (path === '/scheduled_tweets' && init.method === 'POST') { const row = { ...initial, id: created, text: q.get('text')!, name: q.get('name')! };posts.push(row);return ok(row); }
      if (path === '/scheduled_tweets/' + created && init.method === 'PUT') { const row = posts.find(row => row.id === created)!;row.text = q.get('text')!;return ok(row); }
      if (path === '/scheduled_tweets/' + created && init.method === 'DELETE') { const [row] = posts.splice(posts.findIndex(row => row.id === created), 1);return ok({ ...row, scheduled_status: 'DELETED' }); }
      if (path === '/scheduled_promoted_tweets' && init.method === 'POST') { expect(Object.fromEntries(q)).toEqual({ line_item_id: 'l1', scheduled_tweet_id: created });associations.push({ id: 'sp1', line_item_id: 'l1', scheduled_tweet_id: created, tweet_id: null, deleted: false });return ok(associations[0]); }
      if (path === '/scheduled_promoted_tweets/sp1' && init.method === 'DELETE') { associations[0]!.deleted = true;return ok(associations[0]); }
      throw new Error(`Unexpected ${init.method} ${path}`);
    }));
    const base = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), providerModules: [{ provider, tools: xTools(provider) }] }), runtime = withProjectRouting(base, { list: async () => [{ id: project, name: 'Adport', organization_name: 'QA', role: 'owner', providers: ['x'] }], resolve: async value => { expect(value).toBe(project);return base; } });
    const server = createMcpServer({ runtime, catalog: { profile: 'full', providers: null }, scopes: ['tools:read', 'tools:write'] }), host = testClient('x-scheduled-ui-test'), [ct, st] = InMemoryTransport.createLinkedPair();await server.connect(st);await host.connect(ct);const doms: JSDOM[] = [];
    try {
      const call = async (name: string, args: Record<string, unknown>) => { const result = await host.callTool({ name, arguments: { project_id: project, account_id: account, ...args } });expect(result.isError, JSON.stringify(result)).not.toBe(true);return result; }, callTool = vi.fn((name: string, args: Record<string, unknown>) => call(name, args));
      const mount = (result: unknown) => { const dom = new JSDOM(ADPORT_UI_HTML, { runScripts: 'dangerously', url: 'https://widget.example.test', beforeParse(window) { if (bridge === 'openai') Object.defineProperty(window, 'openai', { value: { callTool, notifyIntrinsicHeight() {} } }); } });doms.push(dom);if (bridge === 'mcp') vi.spyOn(dom.window.parent, 'postMessage').mockImplementation(message => { if (message.method === 'tools/call') void callTool(message.params.name, message.params.arguments).then(result => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window.parent, data: { jsonrpc: '2.0', id: message.id, result } }))); });dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window.parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result } }));return dom.window.document.querySelector('main')!; };
      const approve = async (view: Element, before: number) => { expect(mutations).toHaveLength(before);const button = view.querySelector('[data-approve]')!;expect(button).not.toBeNull();button.dispatchEvent(new view.ownerDocument.defaultView!.KeyboardEvent('keydown', { key: ' ', bubbles: true }));await vi.waitFor(() => expect(view.querySelector('.operation-status')?.textContent).toBe('Applied'), { timeout: 3000 });expect(mutations).toHaveLength(before + 1); };
      const descriptors = (await host.listTools()).tools;for (const name of ['x_scheduled_posts', 'x_create_scheduled_post', 'x_update_scheduled_post', 'x_delete_scheduled_post', 'x_scheduled_promoted_posts', 'x_create_scheduled_promoted_post', 'x_delete_scheduled_promoted_post']) expectChangeCard(descriptors.find(tool => tool.name === name));
      const gallery = mount(await call('x_scheduled_posts', { user_id: user, count: 1, include_media: false })), grid = gallery.querySelector<HTMLElement>('[data-provider-gallery]')!, article = gallery.querySelector('article');grid.scrollTop = 53;expect(gallery.textContent).toContain(initial.text);expect(gallery.querySelector('script')).toBeNull();gallery.querySelector<HTMLButtonElement>('[data-provider-more]')!.click();gallery.querySelector<HTMLButtonElement>('[data-provider-more]')!.click();await vi.waitFor(() => expect(gallery.querySelectorAll('article')).toHaveLength(2));expect(gallery.querySelector('article')).toBe(article);expect(grid.scrollTop).toBe(53);expect(callTool).toHaveBeenCalledTimes(1);
      const fields = { as_user_id: user, scheduled_at: at, text: 'Scheduled by agent', name: 'Agent schedule' }, context = await call('x_scheduled_post_context', fields), create = mount(await call('x_create_scheduled_post', { ...fields, expected_context_hash: (context.structuredContent as any).context_hash, acknowledge_automatic_publication: true }));expect(create.textContent).toContain('SCHEDULED · promoted-only · no ad association');await approve(create, 0);expect(associations).toEqual([]);
      const current = await call('x_get_scheduled_post', { user_id: user, scheduled_tweet_id: created }), edit = mount(await call('x_update_scheduled_post', { user_id: user, scheduled_tweet_id: created, expected_snapshot_hash: (current.structuredContent as any).snapshot_hash, text: 'Edited by agent', acknowledge_automatic_publication: true }));expect(edit.textContent).toContain('Edit scheduled post');await approve(edit, 1);
      const selection = { user_id: user, scheduled_tweet_id: created, line_item_id: 'l1' }, parent = await call('x_scheduled_promotion_context', selection), associate = mount(await call('x_create_scheduled_promoted_post', { ...selection, expected_context_hash: (parent.structuredContent as any).context_hash, acknowledge_automatic_promotion: true }));expect(associate.textContent).toContain('PAUSED');expect(associate.textContent).toContain('Automatic after publication');await approve(associate, 2);
      const item = await call('x_get_scheduled_promoted_post', { scheduled_promoted_tweet_id: 'sp1' }), remove = mount(await call('x_delete_scheduled_promoted_post', { scheduled_promoted_tweet_id: 'sp1', expected_context_hash: (item.structuredContent as any).context_hash }));expect(remove.textContent).toContain('still publishes automatically');await approve(remove, 3);expect(posts.some(row => row.id === created)).toBe(true);
      const beforeDelete = await call('x_get_scheduled_post', { user_id: user, scheduled_tweet_id: created }), cancel = mount(await call('x_delete_scheduled_post', { user_id: user, scheduled_tweet_id: created, expected_snapshot_hash: (beforeDelete.structuredContent as any).snapshot_hash, acknowledge_permanent_deletion: true }));expect(cancel.textContent).toContain('Permanently delete scheduled post');await approve(cancel, 4);expect(posts.some(row => row.id === created)).toBe(false);expect(posts[0]).toEqual(initial);expect(associations[0]!.deleted).toBe(true);
      expect(mutations).toEqual(['POST /scheduled_tweets', `PUT /scheduled_tweets/${created}`, 'POST /scheduled_promoted_tweets', 'DELETE /scheduled_promoted_tweets/sp1', `DELETE /scheduled_tweets/${created}`]);
    } finally { doms.forEach(dom => dom.window.close());await host.close();await server.close();await rm(dir, { recursive: true, force: true }); }
  }, 25_000);
});
