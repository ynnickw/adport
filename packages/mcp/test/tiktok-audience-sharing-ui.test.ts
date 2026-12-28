import { describe, expect, it, vi } from 'vitest';
import { additionalAccountIds, AdportError } from '@adport/core';
import { tiktokTools } from '../../tiktok/src/tools.js';
import { audienceSharingFixture, SHARING_RECIPIENT } from '../../tiktok/test/audience-sharing-fixture.js';
import { CUSTOM_ACCOUNT } from '../../tiktok/test/custom-audience-fixture.js';
import { connectedCards, project } from './connected-cards.js';

describe('TikTok audience sharing SDK/widgets', () => {
  it('reviews recipient access and revocation without exposing other recipients', async () => {
    const f = audienceSharingFixture();f.sharing.shares.push({ ...f.nativeShare('999'), shared_advertiser_name: 'PRIVATE unrelated account' });
    const { host, call, mount } = await connectedCards({ provider: f.provider, tools: tiktokTools(f.provider) }, { bridge: 'mcp', scope: { project_id: project }, authorizeToolCall(tool, input) { const allowed = new Set([CUSTOM_ACCOUNT, SHARING_RECIPIENT]);if (typeof input.account_id === 'string' && !allowed.has(input.account_id) || additionalAccountIds(tool, input).some(id => !allowed.has(id))) throw new AdportError('POLICY_VIOLATION', 'Account is outside this synthetic project'); } });
    const approve = async (view: Element, count: number) => { expect(f.writes()).toHaveLength(count);const button = view.querySelector('[data-approve]')!;expect(button).not.toBeNull();button.dispatchEvent(new view.ownerDocument.defaultView!.MouseEvent('click', { bubbles: true }));await vi.waitFor(() => expect(view.querySelector('.operation-status')?.textContent).toBe(count === 0 ? 'Applied with warnings' : 'Applied'), { timeout: 3000 });expect(f.writes()).toHaveLength(count + 1); };
    const before = f.calls.length, denied = await host.callTool({ name: 'tiktok_audience_sharing_context', arguments: { project_id: project, ...f.selection, shared_advertiser_ids: ['333'] } });expect(denied.isError).toBe(true);expect(f.calls).toHaveLength(before);
    const contextResult = await call('tiktok_audience_sharing_context', f.selection), context = mount(contextResult);expect(context.textContent).toContain('Synthetic <QA audience>');expect(context.textContent).not.toContain('PRIVATE');expect(context.querySelector('script')).toBeNull();
    const share = mount(await call('tiktok_share_custom_audiences', { ...f.selection, expected_context_hash: (contextResult.structuredContent as any).context_hash, acknowledge_recipient_access: true }));expect(share.textContent).toContain('Share custom audiences');expect(share.textContent).toContain('Recipient account');expect(share.textContent).toContain('Grant selected recipients access');expect(share.textContent).not.toContain('PRIVATE');await approve(share, 0);
    const read = mount(await call('tiktok_custom_audience_shares', f.readInput));expect(read.textContent).toContain('PROCESSING');expect(read.textContent).not.toContain('PRIVATE');expect(read.textContent).not.toContain('private hashed');
    const revokeContext = await call('tiktok_audience_sharing_context', { ...f.selection, action: 'UNSHARE' }), nativeInput = await f.unshareInput(), revoke = mount(await call('tiktok_unshare_custom_audience', { ...nativeInput, expected_context_hash: (revokeContext.structuredContent as any).context_hash }));expect(revoke.textContent).toContain('Revoke audience sharing');expect(revoke.textContent).toContain('Revoke selected recipient access');await approve(revoke, 1);
    expect(f.sharing.shares.map(row => row.shared_advertiser_id)).toEqual(['999']);expect(f.state.rows).toHaveLength(1);expect(f.writes().map(call => call.url.pathname)).toEqual(['/open_api/v1.3/dmp/custom_audience/share/', '/open_api/v1.3/dmp/custom_audience/share/cancel/']);
  }, 25_000);
});
