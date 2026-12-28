import { rm } from 'node:fs/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { redditTools } from '../../reddit/src/tools.js';
import { productFixture, newProduct, productScope } from '../../reddit/test/catalog-products-fixture.js';
import { connectedCards, project } from './connected-cards.js';

// Real MCP SDK, project routing and pending gate; synthetic OpenAI/MCP host bridges.
// These checks do not establish actual Claude or ChatGPT execution.
describe('Reddit manual product SDK/widgets', () => {
  it('reviews and applies scoped product creation/edit/deletion', async () => {
    const f = await productFixture(), scope = { project_id: project, ...productScope };
    onTestFinished(() => rm(f.dir, { recursive: true, force: true }));
    const { call, callTool, mount } = await connectedCards({ provider: f.provider, tools: redditTools(f.provider) }, { bridge: 'mcp' });
    const product = { ...newProduct(), title: 'QA <script>globalThis.executed=true</script>', brand: 'Preserved brand' }, context = async () => { const result = await call('reddit_catalog_product_context', { ...scope, product_ids: [product.id] });return result.structuredContent as { selection_hash: string }; };
    const reviewApply = async (tool: string, payload: Record<string, unknown>, text: string[]) => {
      const args = { ...scope, expected_selection_hash: (await context()).selection_hash, acknowledge_shared_effects: true, ...payload }, before = f.writes().length, result = await call(tool, args);expect(f.writes()).toHaveLength(before);const view = mount(result);
      for (const value of text) expect(view.textContent).toContain(value);expect(Reflect.get(view.ownerDocument.defaultView!, 'executed')).toBeUndefined();
      view.querySelector<HTMLButtonElement>('[data-approve]')!.dispatchEvent(new view.ownerDocument.defaultView!.MouseEvent('click', { bubbles: true }));await vi.waitFor(() => expect(view.querySelector('.operation-status')?.textContent).toBe('Applied with warnings'), { timeout: 3000 });expect(callTool).toHaveBeenLastCalledWith(tool, expect.objectContaining({ ...args, pending_operation_id: expect.any(String) }));expect(f.writes()).toHaveLength(before + 1);
    };
    const before = mount(await call('reddit_catalog_product_context', { ...scope, product_ids: [product.id] }));expect(before.textContent).toContain('Absent');
    await reviewApply('reddit_create_catalog_products', { products: [product] }, ['Create catalog products', '19.99 EUR', 'QA <script>globalThis.executed=true</script>']);
    await reviewApply('reddit_update_catalog_products', { products: [{ id: product.id, title: 'Edited product', custom_label_0: 'Meta Ads' }] }, ['Update catalog products', 'Edited product', 'Preserved brand']);
    expect(f.state.products.find(row => row.id === product.id)).toMatchObject({ title: 'Edited product', brand: 'Preserved brand', custom_label_0: 'Meta Ads' });
    await reviewApply('reddit_delete_catalog_products', { product_ids: [product.id], acknowledge_permanent_deletion: true }, ['Delete catalog products permanently', 'Permanently deleted', 'feed']);expect(f.state.products.some(row => row.id === product.id)).toBe(false);expect(f.writes()).toHaveLength(3);
  }, 20_000);
});
