import { MicrosoftAdsProvider } from '../src/provider.js';
import { fakeMicrosoft, type Call } from './fake-microsoft.js';

export type OfflineRow = Record<string, any>;
export const OFFLINE_ACCOUNT = '777', OFFLINE_NOW = '2026-11-06T12:00:00Z';
export const offlineEvent = { microsoft_click_id: 'private-click-identity-1', conversion_time: '2026-11-05T10:00:00.1234567Z', conversion_value: 12.34, conversion_currency_code: 'EUR' };
export function offlineFixture(override?: (call: Call<OfflineRow>) => unknown) {
  const state: OfflineRow = { auto: true, parent: '9001', available: true, goal: { Id: '100', Type: 'OfflineConversion', Name: '<Owned offline goal>', Scope: 'Account', Status: 'Active', IsExternallyAttributed: false, IsEnhancedConversionsEnabled: true, ExcludeFromBidding: false, CountType: 'All', ConversionWindowInMinutes: 43200, Revenue: { Type: 'VariableValue', Value: 3.5, CurrencyCode: 'EUR' }, TrackingStatus: 'RecordingConversions' } };
  const { client, calls } = fakeMicrosoft<OfflineRow>({ accounts: () => state.available ? [{ Id: OFFLINE_ACCOUNT, ParentCustomerId: state.parent }] : [], override }, call => {
    if (call.path === 'AccountProperties/Query') return Response.json({ AccountProperties: [{ Name: 'MSCLKIDAutoTaggingEnabled', Value: String(state.auto) }] });
    if (call.path === 'ConversionGoals/QueryByIds') return Response.json({ ConversionGoals: [state.goal] });
    if (['OfflineConversions/Apply', 'OfflineConversionAdjustments/Apply'].includes(call.path)) return Response.json({ PartialErrors: [] });
    throw new Error(`Unexpected offline test endpoint ${call.path}`);
  });
  const provider = new MicrosoftAdsProvider(client);
  return { client, provider, state, calls, writes: () => calls.filter(call => call.path.endsWith('/Apply')), async args(extra: OfflineRow = {}): Promise<OfflineRow> { return { goal_id: '100', expected_goal_hash: (await provider.conversions.get(OFFLINE_ACCOUNT, '100', 'OfflineConversion')).snapshot_hash, acknowledge_measurement_effects: true, conversions: [offlineEvent], ...extra }; } };
}
