import { describe, expect, it, vi } from 'vitest';
import { structuredResult } from '../src/ui/index.js';
import { openCard } from './widget-harness.js';

const project = 'b310e750-d001-4427-8184-09bd05920e01', account = 'a1';
const args = { account_id: account, project_id: project, count: 2, q: 'QA' };
const creative = (id = 'card-1', title = 'Original title') => ({ id, provider: 'x', account_id: account, name: 'QA '+id, type: 'VIDEO_WEBSITE', status: 'CARD', headlines: [title], descriptions: [], landing_urls: ['https://example.com/qa'], media: [{ type: 'video', url: 'https://video.twimg.com/'+id+'.mp4?token=first' }], actions: [{ label: 'Edit card copy', tool: 'x_update_card', arguments: { account_id: account, card_id: id, expected_configuration_hash: 'a'.repeat(64), acknowledge_shared_creative_effects: true }, fields: [{ key: 'title', label: 'Title', type: 'text', value: title, max_length: 100 }] }] });
function page(items = [creative()], next: string | undefined = 'next-page', request: Record<string, unknown> = args, canWrite = true) {
  return { structuredContent: structuredResult('x_cards', 'creatives', { creatives: items, truncated: !!next }, undefined, { project_id: String(request.project_id) }, { can_write: canWrite }, { arguments: request }, next ? { arguments: { ...request, cursor: next } } : undefined, { provider: 'x', accountId: String(request.account_id), pagination: { cursorInput: 'cursor' } }) };
}
function preview(request: Record<string, unknown>) {
  return { structuredContent: structuredResult('x_update_card', 'operation', { status: 'pending_validation', applied: false, pending_operation_id: 'pending-card-qa', expires_at: '2099-01-01T00:00:00Z', preview: { summary: 'Edit QA card', changes: ['~ title'], serverValidated: false, coercions: [], budgetDeltas: [], review: { provider: 'x', accountId: account, kind: 'update', title: 'Edit card copy', fields: [{ label: 'Title', before: 'Original title', after: request.title }], notices: ['Shared changes can affect posts and ads.'] } } }, { arguments: request }, { project_id: project }, { can_write: true }, undefined, undefined, { provider: 'x', accountId: account }) };
}
function fixture(initial = page()) {
  const card = openCard(initial), { document, dom } = card;
  return { ...card, more: () => document.querySelector<HTMLButtonElement>('[data-provider-more]')!, edit: () => document.querySelector<HTMLButtonElement>('[data-creative-action]')!, submit: () => document.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })) };
}

describe('scoped provider gallery controls', () => {
  it('keeps editing behind a three-dot menu and preserves video, scroll and focus while opening/canceling', () => {
    const f = fixture();
    const player = f.document.querySelector('video')!, grid = f.document.querySelector<HTMLElement>('[data-provider-gallery]')!;player.currentTime = 9;grid.scrollTop = 80;
    expect(f.document.querySelector('form')).toBeNull();expect(f.document.querySelector('summary')!.getAttribute('aria-label')).toBe('Actions for QA card-1');
    f.edit().click();expect(f.document.querySelector('form')!.getAttribute('aria-label')).toBe('Edit card copy');expect(f.document.querySelector('video')).toBe(player);expect(player.currentTime).toBe(9);expect(grid.scrollTop).toBe(80);
    f.document.querySelector<HTMLButtonElement>('[data-editor-cancel]')!.click();expect(f.document.querySelector('form')).toBeNull();expect(f.document.activeElement).toBe(f.document.querySelector('summary'));expect(f.callTool).not.toHaveBeenCalled();
    expect(f.document.querySelector('main')!.textContent).not.toMatch(/Organize|Distribute|Upload|Select files/);
  });
  it('sends one bound preview, ignores its host echo and returns without applying or replacing player nodes', async () => {
    const f = fixture();
    const player = f.document.querySelector('video')!, grid = f.document.querySelector<HTMLElement>('[data-provider-gallery]')!;player.currentTime = 9;grid.scrollTop = 80;
    f.edit().click();f.document.querySelector<HTMLInputElement>('[data-field="0"]')!.value = 'Changed copy';
    let resolve!: (value: unknown) => void;f.callTool.mockImplementationOnce(() => new Promise(done => { resolve = done; }));f.submit();f.submit();
    await vi.waitFor(() => expect(f.callTool).toHaveBeenCalledTimes(1));const [tool, request] = f.callTool.mock.calls[0]!;
    expect(tool).toBe('x_update_card');expect(request).toEqual({ account_id: account, project_id: project, card_id: 'card-1', expected_configuration_hash: 'a'.repeat(64), acknowledge_shared_creative_effects: true, title: 'Changed copy' });expect(request).not.toHaveProperty('pending_operation_id');
    f.notify(preview(request));expect(f.document.querySelector('video')).toBe(player);resolve(preview(request));
    await vi.waitFor(() => expect(f.document.querySelector('[data-approve]')).not.toBeNull());
    f.document.querySelector<HTMLButtonElement>('[aria-label="Back to creatives"]')!.click();
    expect(f.document.querySelector('video')).toBe(player);expect(f.document.querySelector('[data-provider-gallery]')).toBe(grid);expect(player.currentTime).toBe(9);expect(grid.scrollTop).toBe(80);expect(f.document.querySelector<HTMLInputElement>('[data-field="0"]')!.value).toBe('Changed copy');expect(f.callTool).toHaveBeenCalledTimes(1);
  });
  it('sends a cleared field but leaves out a field that was empty and stays empty', async () => {
    const item = creative(), field = (key: string, value: string) => ({ key, label: key, type: 'text', value });
    item.actions[0]!.fields = [field('title', 'Original title'), field('description', 'Original description'), field('alt_text', '')] as never;
    const f = fixture(page([item]));
    f.edit().click();
    f.document.querySelector<HTMLInputElement>('[data-field="1"]')!.value = '';
    f.submit();
    await vi.waitFor(() => expect(f.callTool).toHaveBeenCalledTimes(1));
    const request = f.callTool.mock.calls[0]![1];
    expect(request).toMatchObject({ title: 'Original title', description: '' });
    expect(request).not.toHaveProperty('alt_text');
  });
  it('applies only through the existing review, then refreshes the originating page once and retains its player', async () => {
    const f = fixture();
    const player = f.document.querySelector('video')!;player.currentTime = 9;
    f.callTool.mockImplementation(async (tool, request) => {
      if (tool === 'x_cards') return page([{ ...creative('card-1', 'Changed copy'), media: [{ type: 'video', url: 'https://video.twimg.com/card-1.mp4?token=renewed' }] }], undefined, request);
      if (!request.pending_operation_id) return preview(request);
      return { structuredContent: structuredResult('x_update_card', 'operation', { status: 'applied', applied: true, result: { resourceIds: ['card-1'] } }, undefined, { project_id: project }, { can_write: true }, undefined, undefined, { provider: 'x', accountId: account }) };
    });
    f.edit().click();f.document.querySelector<HTMLInputElement>('[data-field="0"]')!.value = 'Changed copy';f.submit();await vi.waitFor(() => expect(f.document.querySelector('[data-approve]')).not.toBeNull());
    f.document.querySelector<HTMLButtonElement>('[data-approve]')!.click();await vi.waitFor(() => expect(f.document.querySelector('.operation-status')?.textContent).toBe('Applied'));
    f.document.querySelector<HTMLButtonElement>('[aria-label="Back to creatives"]')!.click();await vi.waitFor(() => expect(f.document.querySelector('.creative-copy strong')?.textContent).toBe('Changed copy'));
    expect(f.document.querySelector('video')).toBe(player);expect(player.currentTime).toBe(9);expect(f.document.querySelector('form')).toBeNull();expect(f.callTool.mock.calls.map(call => call[0])).toEqual(['x_update_card', 'x_update_card', 'x_cards']);expect(f.callTool.mock.calls[1]![1].pending_operation_id).toBe('pending-card-qa');expect(f.callTool.mock.calls[2]![1]).toEqual(args);
  });
  it('appends native pages once, preserves filters, deduplicates overlap and retains loaded media and scroll', async () => {
    const f = fixture(page([creative('first'), creative('second')]));
    const grid = f.document.querySelector<HTMLElement>('[data-provider-gallery]')!, player = f.document.querySelector('video')!;grid.scrollTop = 60;player.currentTime = 7;f.more().focus();
    let resolve!: (value: unknown) => void;f.callTool.mockImplementationOnce(() => new Promise(done => { resolve = done; }));f.more().click();f.more().click();await vi.waitFor(() => expect(f.callTool).toHaveBeenCalledTimes(1));
    expect(f.callTool).toHaveBeenCalledWith('x_cards', { ...args, cursor: 'next-page' });const response = page([creative('second'), creative('third')], undefined, { ...args, cursor: 'next-page' });f.notify(response);expect(f.document.querySelectorAll('article')).toHaveLength(2);resolve(response);
    await vi.waitFor(() => expect(f.document.querySelectorAll('article')).toHaveLength(3));expect(f.document.querySelector('[data-provider-gallery]')).toBe(grid);expect(f.document.querySelector('video')).toBe(player);expect(player.currentTime).toBe(7);expect(grid.scrollTop).toBe(60);expect(f.document.activeElement).toBe(grid);expect(f.more()).toBeNull();
  });
  it.each(['offset', 'page_token'])('uses the advertised %s cursor without changing other arguments', async cursorInput => {
    const value = page(), meta = value.structuredContent._adport as any;meta.pagination.cursorInput = cursorInput;meta.next.arguments = { ...args, [cursorInput]: cursorInput === 'offset' ? 2 : 'next' };
    const f = fixture(value);
    const request = meta.next.arguments,response = page([creative('next')], undefined, request);(response.structuredContent._adport as any).pagination.cursorInput = cursorInput;f.callTool.mockResolvedValueOnce(response);f.more().click();await vi.waitFor(() => expect(f.document.querySelectorAll('article')).toHaveLength(2));expect(f.callTool).toHaveBeenCalledWith('x_cards', request);
  });
  it('rejects a foreign page, keeps loaded cards for an explicit read retry, and rejects a cursor cycle', async () => {
    const f = fixture();
    const player = f.document.querySelector('video')!;f.callTool.mockResolvedValueOnce(page([creative('foreign')], undefined, { ...args, project_id: 'foreign-project', cursor: 'next-page' }));f.more().click();await vi.waitFor(() => expect(f.document.querySelector('main')!.textContent).toContain('could not be confirmed'));expect(f.document.querySelector('video')).toBe(player);
    f.callTool.mockResolvedValueOnce(page([creative('second')], 'next-page', { ...args, cursor: 'next-page' }));f.more().click();await vi.waitFor(() => expect(f.document.querySelectorAll('article')).toHaveLength(2));expect(f.more()).toBeNull();expect(f.callTool).toHaveBeenCalledTimes(2);
  });
  it('ignores a late page after a project/filter change', async () => {
    const f = fixture();
    let resolve!: (value: unknown) => void;f.callTool.mockImplementationOnce(() => new Promise(done => { resolve = done; }));f.more().click();await vi.waitFor(() => expect(f.callTool).toHaveBeenCalledTimes(1));
    f.notify(page([{ ...creative('new-project'), account_id: 'a2' }], undefined, { ...args, account_id: 'a2', project_id: 'new-project' }));resolve(page([creative('stale')], undefined, { ...args, cursor: 'next-page' }));await new Promise(done => setTimeout(done, 0));expect(f.document.querySelectorAll('article')).toHaveLength(1);expect(f.document.querySelector('.creative-name')?.textContent).toBe('QA new-project');
  });
  it.each(['account', 'project', 'filter', 'pending'])('never follows a continuation that changes %s', mode => {
    const value = page(), next = (value.structuredContent._adport as any).next.arguments;Object.assign(next, mode === 'account' ? { account_id: 'foreign' } : mode === 'project' ? { project_id: 'foreign' } : mode === 'filter' ? { q: 'Changed' } : { pending_operation_id: 'not-a-read' });
    const f = fixture(value);
    expect(f.more()).toBeNull();expect(f.callTool).not.toHaveBeenCalled();
  });
  it('offers paging but no write controls under a read-only grant, and rejects unbound or routing-field actions', () => {
    const readonly = fixture(page([creative()], 'next-page', args, false));
    expect(readonly.more()).not.toBeNull();expect(readonly.document.querySelector('.creative-menu,form')).toBeNull();
    for (const mode of ['account', 'project', 'provider', 'routing-field'] as const) {
      const item = creative();if (mode === 'account') item.actions[0]!.arguments.account_id = 'foreign';if (mode === 'project') Object.assign(item.actions[0]!.arguments, { project_id: 'foreign' });if (mode === 'provider') item.actions[0]!.tool = 'meta_update_ad';if (mode === 'routing-field') item.actions[0]!.fields[0]!.key = 'project_id';
      const f = fixture(page([item], undefined));
      expect(f.document.querySelector('.creative-menu')).toBeNull();expect(f.callTool).not.toHaveBeenCalled();
    }
  });
  it('keeps an unconfirmed preview inline, preserves the form and never automatically applies or retries', async () => {
    const f = fixture();
    const player = f.document.querySelector('video')!;f.callTool.mockRejectedValueOnce(new Error('Interrupted'));f.edit().click();f.submit();await vi.waitFor(() => expect(f.document.querySelector('[data-editor-error]')?.textContent).toBe('Interrupted'));expect(f.document.querySelector('video')).toBe(player);expect(f.document.querySelector('[data-approve]')).toBeNull();expect(f.callTool).toHaveBeenCalledTimes(1);
  });
  it('removes editing controls when a fresh grant becomes read-only without replacing the player', () => {
    const f = fixture();
    const player=f.document.querySelector('video')!;f.edit().click();f.notify(page([creative()], 'next-page', args, false));expect(f.document.querySelector('.creative-menu,form')).toBeNull();expect(f.document.querySelector('video')).toBe(player);expect(f.more()).not.toBeNull();expect(f.callTool).not.toHaveBeenCalled();
  });
  it('previews a fieldless removal once and retains an unconfirmed target after an empty read', async () => {
    const item = { ...creative(), actions: [{ label: 'Remove card', tool: 'x_delete_card', arguments: { account_id: account, card_id: 'card-1', expected_configuration_hash: 'a'.repeat(64), acknowledge_shared_creative_effects: true }, fields: [] }] };
    const f = fixture(page([item], undefined));
    const player = f.document.querySelector('video')!;
    f.callTool.mockImplementation(async (tool, request) => {
      if (tool === 'x_cards') return page([], undefined, request);
      if (request.pending_operation_id) throw new Error('Interrupted after submission');
      const value = preview(request);Object.assign(value.structuredContent._adport!, { tool: 'x_delete_card' });Object.assign((value.structuredContent as any).preview.review, { kind: 'remove', fields: [{ label: 'Card', after: 'card-1' }] });return value;
    });
    f.edit().click();await vi.waitFor(() => expect(f.document.querySelector('[data-approve]')).not.toBeNull());expect(f.callTool).toHaveBeenCalledTimes(1);
    f.document.querySelector<HTMLButtonElement>('[data-approve]')!.dispatchEvent(new f.dom.window.MouseEvent('click', { bubbles: true }));
    await vi.waitFor(() => expect(f.document.querySelector('.operation-status')?.textContent).toBe('Unconfirmed'), { timeout: 2500 });
    f.document.querySelector<HTMLButtonElement>('[aria-label="Back to creatives"]')!.click();await vi.waitFor(() => expect(f.document.querySelector('main')!.textContent).toContain('outside this page'));
    expect(f.document.querySelector('video')).toBe(player);expect(f.document.querySelectorAll('article')).toHaveLength(1);expect(f.document.querySelector('.creative-menu')).toBeNull();expect(f.callTool).toHaveBeenCalledTimes(3);
  });
  describe('in a host that can read the approval', () => {
    /** The approval opens as `initial`. Applying from the card loses the reply but changes the approval to applied. */
    const review = async (initial: string, remove = false) => {
      const item = remove ? { ...creative(), actions: [{ ...creative().actions[0]!, fields: [] }] } : creative();
      const f = fixture(page([item], undefined)), send = (data: object) => f.dom.window.dispatchEvent(new f.dom.window.MessageEvent('message', { source: f.dom.window.parent, data: { jsonrpc: '2.0', ...data } }));
      let state = initial; Object.defineProperty(f.document, 'hidden', { value: false });
      vi.spyOn(f.dom.window.parent, 'postMessage').mockImplementation(({ id, method }) => { if (method === 'resources/read') send({ id, result: { contents: [{ text: JSON.stringify({ state }) }] } }); });
      send({ id: 1, result: { hostCapabilities: { serverResources: {} }, hostContext: {} } });
      f.callTool.mockImplementation(async (tool, request) => {
        if (tool === 'x_cards') return page(remove ? [] : [creative('card-1', 'Changed copy')], undefined, request);
        if (request.pending_operation_id) { state = 'applied'; throw new Error('The reply was lost'); }
        const value = preview(request); if (remove) Object.assign((value.structuredContent as any).preview.review, { kind: 'remove', fields: [{ label: 'Card', after: 'card-1' }] }); return value;
      });
      f.edit().click(); if (!remove) f.submit();
      return { ...f, back: () => f.document.querySelector<HTMLButtonElement>('[aria-label="Back to creatives"]')! };
    };
    it.each([false, true])('reads the page again after a change whose reply was lost (removal: %s)', async remove => {
      const f = await review('open', remove);
      await vi.waitFor(() => expect(f.document.querySelector('[data-approve]')).not.toBeNull()); f.document.querySelector<HTMLButtonElement>('[data-approve]')!.click();
      await vi.waitFor(() => expect(f.document.querySelector('.operation-status')?.textContent).toBe('Already approved')); f.back().click();
      await vi.waitFor(() => expect(f.document.querySelector('.creative-copy strong')?.textContent).toBe(remove ? undefined : 'Changed copy'));
      expect(f.document.querySelector('form')).toBeNull(); expect(f.document.querySelector('main')!.textContent).not.toContain('outside this page');
    });
    it.each([
      ['applied', 'Approved', 'Changed copy'],
      ['used', 'Approval used', 'Changed copy'],
      ['replaced', 'Replaced by a newer preview', 'Original title'],
    ])('leads back to the gallery once the approval is %s elsewhere', async (state, title, copy) => {
      const f = await review(state);
      await vi.waitFor(() => expect(f.document.querySelector('.line-text b')?.textContent).toBe(title)); f.back().click();
      await vi.waitFor(() => expect(f.document.querySelector('.creative-copy strong')?.textContent).toBe(copy));
      expect(f.document.querySelector('form') === null).toBe(copy === 'Changed copy');
    });
  });
  it('updates a renamed player label without restarting it for a renewed URL', () => {
    const original = creative(), f = fixture(page([original]));
    const player = f.document.querySelector('video')!;player.currentTime = 3;
    f.notify(page([{ ...original, name: 'Renamed card', media: [{ ...original.media[0]!, url: original.media[0]!.url.replace('first', 'renewed') }] }]));
    expect(f.document.querySelector('video')).toBe(player);expect(player.currentTime).toBe(3);expect(player.getAttribute('src')).toBe(original.media[0]!.url);expect(player.getAttribute('aria-label')).toBe('Renamed card');
  });
  it('links to each placement of an ad preview and renews expired links in place', () => {
    const link = (label: string, url: string) => ({ placement: label, label, url }), show = (token: string, tool = 'meta_preview_ad') => ({ structuredContent: structuredResult(tool, 'creatives', {
      creatives: [{ id: 'draft', provider: 'meta', account_id: account, name: 'New ad', status: 'Draft', headlines: ['Try it'], descriptions: ['Fresh coffee'], landing_urls: ['https://example.com/'], media: [], actions: [] }], truncated: false,
      previews: [link('Instagram story', `https://business.facebook.com/preview?t=${token}`), link('Bad <b>link</b>', 'javascript:alert(1)'), link('Facebook <feed>', 'https://business.facebook.com/feed')],
    }, undefined, { project_id: project }, { can_write: true }, { arguments: { account_id: account, project_id: project } }, undefined, { provider: 'meta', accountId: account }) });
    const f = fixture(show('1'));
    const links = () => [...f.document.querySelectorAll<HTMLAnchorElement>('.creative-previews a')];
    expect(links().map(node => [node.textContent, node.href, node.target, node.rel])).toEqual([['Instagram story', 'https://business.facebook.com/preview?t=1', '_blank', 'noopener noreferrer'], ['Facebook <feed>', 'https://business.facebook.com/feed', '_blank', 'noopener noreferrer']]);
    expect(f.document.querySelector('.creative-status')!.textContent).toBe('Draft');expect(f.document.querySelector('iframe')).toBeNull();
    f.notify(show('2'));expect(links()[0]!.href).toBe('https://business.facebook.com/preview?t=2');expect(links()).toHaveLength(2);
    const plain = fixture(page([creative()]));
    expect(plain.document.querySelector('.creative-previews')).toBeNull();
  });
});
