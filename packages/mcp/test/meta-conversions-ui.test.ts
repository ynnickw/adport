import { describe, expect, it, vi } from 'vitest';
import { MetaAdsProvider, MetaGraphClient, metaTools } from '@adport/provider-meta';
import { connectedCards, project } from './connected-cards.js';

describe('Meta custom-conversion SDK/widget contracts', () => {
  it('preserves record nodes/scroll and renders guarded review/receipt', async () => {
    const account = '1234', conversionId = '701';
    const conversion = { id: conversionId, account_id: account, name: 'Registration <script>globalThis.executed=true</script>', description: 'Original', rule: '{"url":{"i_contains":"/thanks"}}', custom_event_type: 'COMPLETE_REGISTRATION', default_conversion_value: 100, pixel: { id: '901', name: 'Pixel' }, action_source_type: 'website', event_source_type: 'PIXEL', is_archived: false, is_unavailable: false };
    let writes = 0;
    const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'inert' }, 'v25.0', async (raw, init = {}) => {
      const url = new URL(String(raw));
      if (url.pathname.endsWith('/customconversions')) return Response.json(url.searchParams.has('after') ? { data: [{ ...conversion, id: '702', name: 'Second conversion' }] } : { data: [conversion], paging: { next: `https://graph.facebook.com/v25.0/act_${account}/customconversions?after=next-one&access_token=NEVER-REPLAY` } });
      if (url.pathname === `/v25.0/${conversionId}`) {
        if (init.method === 'POST') { writes++;conversion.description = new URLSearchParams(String(init.body)).get('description')!;return Response.json({ success: true }); }
        return Response.json(conversion);
      }
      throw new Error('Unexpected fixture endpoint');
    }));
    const { host, callTool, mount } = await connectedCards({ provider, tools: metaTools(provider) }, { bridge: 'mcp' });
    const args = { project_id: project, account_id: account };
    const first = await host.callTool({ name: 'meta_list_custom_conversions', arguments: { ...args, limit: 1 } });expect(first.isError).not.toBe(true);
    const main = mount(first), list = main.querySelector<HTMLElement>('[data-record-list]')!, node = list.querySelector('article')!;list.scrollTop = 20;
    expect(main.textContent).toContain('Registration <script>');
    main.querySelector<HTMLButtonElement>('[data-record-more]')!.click();await vi.waitFor(() => expect(main.textContent).toContain('Second conversion'));
    expect(list.querySelector('article')).toBe(node);expect(list.scrollTop).toBe(20);
    expect(callTool).toHaveBeenCalledWith('meta_list_custom_conversions', { ...args, limit: 1, cursor: 'next-one' });
    const current = await host.callTool({ name: 'meta_get_custom_conversion', arguments: { ...args, conversion_id: conversionId } });expect(current.isError).not.toBe(true);
    const input = { ...args, conversion_id: conversionId, expected_snapshot_hash: (current.structuredContent as any).snapshot_hash, acknowledge_shared_effects: true, description: 'Edited by agent' };
    const preview = await host.callTool({ name: 'meta_update_custom_conversion', arguments: input });expect(preview.isError).not.toBe(true);
    const review = mount(preview);expect(review.textContent).toContain('Edit custom conversion');expect(review.textContent).toContain('Original');expect(review.textContent).toContain('Edited by agent');expect(review.textContent).toContain('other accounts');expect(review.querySelector('[data-approve]')).not.toBeNull();expect(writes).toBe(0);
    const pending = (preview.structuredContent as any).pending_operation_id;
    const applied = await host.callTool({ name: 'meta_update_custom_conversion', arguments: { ...input, pending_operation_id: pending } });expect(applied.isError).not.toBe(true);expect(writes).toBe(1);
    const receipt = mount(applied);expect(receipt.textContent).toContain('Applied');expect(receipt.textContent).toContain('Edited by agent');
    expect(JSON.stringify({ first, preview, applied })).not.toContain('NEVER-REPLAY');
  });
});
