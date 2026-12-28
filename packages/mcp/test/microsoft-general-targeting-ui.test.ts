import { describe, expect, it, vi } from 'vitest';
import { microsoftTools } from '../../microsoft/src/tools.js';
import { generalFixture, GENERAL_ACCOUNT, groupSelection } from '../../microsoft/test/general-targeting-fixture.js';
import { connectedCards, project } from './connected-cards.js';

describe('Microsoft general targeting SDK/widgets', () => {
  it('pages stable inherited records and reviews effective geo changes', async () => {
    const f = generalFixture(), before = structuredClone(f.state);
    const { call, callTool, mount } = await connectedCards({ provider: f.provider, tools: microsoftTools(f.provider) }, { bridge: 'mcp', scope: { project_id: project, account_id: GENERAL_ACCOUNT } });
    const first = await call('microsoft_targeting_context', { target: groupSelection, page_size: 1 }), list = mount(first), rows = list.querySelector<HTMLElement>('[data-record-list]')!, firstRow = rows.firstElementChild;rows.scrollTop = 57;expect(list.textContent).toContain('Location 190');list.querySelector<HTMLButtonElement>('[data-record-more]')!.click();list.querySelector<HTMLButtonElement>('[data-record-more]')!.click();await vi.waitFor(() => expect(list.textContent).toContain('People In'));expect(rows.firstElementChild).toBe(firstRow);expect(rows.scrollTop).toBe(57);expect(callTool).toHaveBeenCalledTimes(1);
    const args = { target: groupSelection, expected_context_hash: (first.structuredContent as any).context_hash, acknowledge_delivery_effects: true, change: { action: 'add', targets: [{ type: 'Location', location_id: '999', exclude: true }] } }, pending = await call('microsoft_update_targeting', args), review = mount(pending);
    expect(review.textContent).toContain('<Native QA campaign>');expect(review.textContent).toContain('<Native QA group>');expect(review.querySelector('native')).toBeNull();expect(review.textContent).toContain('Geographic reach');expect(review.textContent).toContain('No positive location/radius restriction');expect(review.textContent).toContain('Schedule clock');expect(f.writes()).toEqual([]);
    const approve = review.querySelector<HTMLButtonElement>('[data-approve]')!;expect(approve).not.toBeNull();approve.dispatchEvent(new review.ownerDocument.defaultView!.MouseEvent('click', { bubbles: true }));await vi.waitFor(() => expect(review.querySelector('.operation-status')?.textContent).toBe('Applied'), { timeout: 3000 });expect(f.writes()).toHaveLength(1);expect(f.writes()[0]!.body.AdGroupCriterions[0].Type).toBe('NegativeAdGroupCriterion');expect(f.state.campaign).toEqual(before.campaign);expect(f.state.group).toEqual(before.group);expect(f.state.campaignCriteria).toEqual(before.campaignCriteria);
    const next = await call('microsoft_targeting_context', { target: groupSelection });expect((next.structuredContent as any).inheritance.Location.source).toBe('AdGroup');expect((next.structuredContent as any).records.find((row: any) => row.id === 'Campaign:101').effective).toBe(false);
  }, 25_000);
});
