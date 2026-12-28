import { describe, expect, it, vi } from 'vitest';
import { xTools } from '../../x/src/tools.js';
import { A, L, U, U2, association, mutations, promotedAccountFixture } from '../../x/test/promoted-account-fixture.js';
import { connectedCards, project } from './connected-cards.js';

// Real SDK + synthetic native responses and DOM host bridges, not actual hosts.
describe('X promoted-account widget', () => {
  it('pages profile references in place and separately reviews removal/reassociation, respecting read-only grants', async () => {
    const f = promotedAccountFixture({ associations: [association, { ...association, id: 'pa2', user_id: U2 }] });
    const { connectAs, call, callTool, mount } = await connectedCards({ provider: f.provider, tools: xTools(f.provider) }, { bridge: 'mcp', scope: { project_id: project, account_id: A } });
    const reader = await connectAs(['tools:read']);
    const approve = async (view: Element, before: number) => { expect(mutations(f)).toHaveLength(before);const button = view.querySelector('[data-approve]')!;button.dispatchEvent(new view.ownerDocument.defaultView!.MouseEvent('click', { bubbles: true }));expect(mutations(f)).toHaveLength(before);button.dispatchEvent(new view.ownerDocument.defaultView!.KeyboardEvent('keydown', { key: ' ', bubbles: true }));await vi.waitFor(() => expect(view.querySelector('.operation-status')?.textContent).toBe('Applied'), { timeout: 3000 });expect(mutations(f)).toHaveLength(before + 1); };
    expect((await reader.listTools()).tools.some(tool => ['x_create_promoted_account', 'x_delete_promoted_account'].includes(tool.name))).toBe(false);
    const readOnly = await reader.callTool({ name: 'x_promoted_accounts', arguments: { project_id: project, account_id: A, line_item_id: L } });expect(readOnly.isError).not.toBe(true);expect(mount(readOnly).querySelector('[data-creative-action]')).toBeNull();
    const gallery = mount(await call('x_promoted_accounts', { line_item_id: L, count: 1 })), grid = gallery.querySelector<HTMLElement>('[data-provider-gallery]')!, first = grid.querySelector('article')!;grid.scrollTop = 47;
    expect(gallery.textContent).toContain(U);expect(gallery.querySelector(`a[href="https://x.com/i/user/${U}"]`)).not.toBeNull();expect(gallery.querySelector('video')).toBeNull();
    gallery.querySelector<HTMLButtonElement>('[data-provider-more]')!.click();gallery.querySelector<HTMLButtonElement>('[data-provider-more]')!.click();await vi.waitFor(() => expect(grid.querySelectorAll('article')).toHaveLength(2));expect(grid.querySelector('article')).toBe(first);expect(grid.scrollTop).toBe(47);expect(callTool).toHaveBeenCalledTimes(1);
    gallery.querySelector<HTMLButtonElement>('[data-creative-action]')!.click();await vi.waitFor(() => expect(gallery.querySelector('[data-approve]')).not.toBeNull());expect(gallery.textContent).toContain('Profile retained');await approve(gallery, 0);expect(f.associations[0]).toMatchObject({ deleted: true, entity_status: 'ACTIVE' });expect(f.associations[1]!.deleted).toBe(false);
    const selection = { line_item_id: L, user_id: U }, context = await call('x_promoted_account_context', selection), review = mount(await call('x_create_promoted_account', { ...selection, expected_context_hash: (context.structuredContent as Record<string, unknown>).context_hash, acknowledge_active_association: true, acknowledge_live_profile: true }));
    expect(review.textContent).toContain('Live X profile');expect(review.textContent).toContain('ACTIVE');expect(review.textContent).toContain('PAUSED');await approve(review, 1);
    expect(mutations(f).map(call => ({ method: call.init.method, path: call.url.pathname }))).toEqual([{ method: 'DELETE', path: `/12/accounts/${A}/promoted_accounts/pa1` }, { method: 'POST', path: `/12/accounts/${A}/promoted_accounts` }]);
    expect(f.associations[2]).toMatchObject({ id: 'pa3', user_id: U, deleted: false, entity_status: 'ACTIVE' });
  }, 20_000);
});
