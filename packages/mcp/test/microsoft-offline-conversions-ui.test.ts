import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { offlineEvent, offlineFixture, OFFLINE_ACCOUNT, OFFLINE_NOW } from '../../microsoft/test/offline-conversion-fixture.js';
import { microsoftTools } from '../../microsoft/src/tools.js';
import { connectedCards, project } from './connected-cards.js';

describe('private Microsoft offline reviews and processing receipts', () => {
  it('keeps private arguments in the agent and renders pending processing', async () => {
    const time = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(OFFLINE_NOW));
    onTestFinished(() => time.mockRestore());
    const f = offlineFixture(call => call.path === 'OfflineConversions/Apply' ? { PartialErrors: [{ Index: 1, Code: 5010, Message: offlineEvent.microsoft_click_id, Details: 'private native response' }] } : undefined);
    const { host, call, callTool, mount } = await connectedCards({ provider: f.provider, tools: microsoftTools(f.provider) }, { scope: { project_id: project, account_id: OFFLINE_ACCOUNT } });
    const args = await f.args({ conversions: [offlineEvent, { hashed_email_address: 'a'.repeat(64), conversion_time: offlineEvent.conversion_time }] }), preview = await call('microsoft_upload_offline_conversions', args), view = mount(preview), content = preview.structuredContent as any;
    expect(content._adport.approval).toBeUndefined();expect(view.textContent).toContain('Import offline conversions');expect(view.textContent).toContain('<Owned offline goal>');expect(view.querySelector('owned')).toBeNull();expect(view.textContent).toContain('Explicit value ranges');expect(view.textContent).toContain('12.34');expect(view.textContent).not.toContain(offlineEvent.microsoft_click_id);expect(view.textContent).not.toContain('a'.repeat(64));expect(JSON.stringify(preview)).not.toContain(offlineEvent.microsoft_click_id);expect(JSON.stringify(preview)).not.toContain('a'.repeat(64));expect(view.querySelector('[data-approve]')).toBeNull();expect(f.writes()).toEqual([]);
    const applied = await call('microsoft_upload_offline_conversions', { ...args, pending_operation_id: content.pending_operation_id }), receipt = mount(applied), result = (applied.structuredContent as any).result;
    expect(receipt.textContent).toContain('Processing pending');expect(receipt.textContent).toContain('Processing is not confirmed');expect(receipt.textContent).toContain('1 of 2');expect(receipt.textContent).not.toContain('private native response');expect(result.details).toMatchObject({ processed: false, accepted_count: 1, failed_count: 1, rows: [{ index: 0, status: 'ACCEPTED' }, { index: 1, status: 'FAILED' }] });expect(f.writes()).toHaveLength(1);
    const replay = await host.callTool({ name: 'microsoft_upload_offline_conversions', arguments: { project_id: project, account_id: OFFLINE_ACCOUNT, ...args, pending_operation_id: content.pending_operation_id } });expect(replay.isError).toBe(true);expect(f.writes()).toHaveLength(1);
    const adjustmentArgs = { goal_id: args.goal_id, expected_goal_hash: args.expected_goal_hash, acknowledge_measurement_effects: true, adjustments: [{ microsoft_click_id: offlineEvent.microsoft_click_id, conversion_time: offlineEvent.conversion_time, adjustment_time: '2026-11-06T01:00:00Z', adjustment_type: 'Restate', adjustment_value: 0, adjustment_currency_code: 'USD' }] };
    const next = await call('microsoft_upload_offline_conversion_adjustments', adjustmentArgs), adjustment = mount(next);expect(adjustment.textContent).toContain('Adjust offline conversions');expect(adjustment.textContent).toContain('Restatements');expect(adjustment.querySelector('[data-approve]')).toBeNull();expect(JSON.stringify(next)).not.toContain(offlineEvent.microsoft_click_id);
    const accepted = await call('microsoft_upload_offline_conversion_adjustments', { ...adjustmentArgs, pending_operation_id: (next.structuredContent as any).pending_operation_id });expect(mount(accepted).textContent).toContain('Processing pending');expect(f.writes()).toHaveLength(2);expect(f.writes()[1]!.body.OfflineConversionAdjustments[0].ConversionTime).toBe(offlineEvent.conversion_time);expect(callTool).not.toHaveBeenCalled();
  }, 25_000);
});
