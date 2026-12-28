import { createContext, type WriteOperation } from '@adport/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MicrosoftAdsClient, formatPartialErrors } from '../src/client.js';
import { MicrosoftAdsProvider } from '../src/provider.js';
import { microsoftTools } from '../src/tools.js';

// Verified against pinned MicrosoftDocs/Advertising REST v13 JSON definitions:
// AdGroups/Ads/Keywords query paths, PUT updates, TextAsset and AssetLink.
const parent = { account_id: '777', campaign_id: '10', ad_group_id: '20' }, guard = { forcePausedCreation: true };
function setup(override?: (path: string, body: Record<string, unknown>, method: string) => unknown) {
  const calls: Array<{ path: string; body: Record<string, unknown>; init: RequestInit }> = [];
  const fetcher = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'login.microsoftonline.com') return Response.json({ access_token: 'test-token', expires_in: 3600 });
    const path = url.pathname.replace(/^.*\/v13\//, ''), body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
    calls.push({ path, body, init });
    const defaults: Record<string, unknown> = {
      'User/Query': { User: { Id: '1' } }, 'Accounts/Search': { Accounts: [{ Id: '777', Name: 'Account', ParentCustomerId: '9001' }] },
      'Campaigns/QueryByAccountId': { Campaigns: [{ Id: '10', Name: 'Parent', Status: 'Paused' }] },
      'AdGroups/QueryByIds': { AdGroups: [{ Id: '20', Name: 'Group', AdGroupType: 'SearchStandard', Status: 'Paused', CpcBid: { Amount: 0.3 } }] },
      'AdGroups/QueryByCampaignId': { AdGroups: [{ Id: '20', AdGroupType: 'SearchStandard', Status: 'Paused' }] },
      'Ads/QueryByIds': { Ads: [{ Id: '30', Type: 'ResponsiveSearch', Status: 'Paused', Headlines: [{ Asset: { Id: '91', Type: 'TextAsset', Text: 'Original headline' }, PinnedField: 'Headline1' }], Descriptions: [{ Asset: { Text: 'Original description' } }] }] },
      'Ads/QueryByAdGroupId': { Ads: [{ Id: '30', Type: 'ResponsiveSearch', Status: 'Paused', Headlines: [{ Asset: { Type: 'TextAsset', Text: 'Actual headline' } }], Descriptions: [{ Asset: { Text: 'Actual description' } }], FinalUrls: ['https://example.com'] }] },
      'Keywords/QueryByIds': { Keywords: ((body.KeywordIds as string[] | undefined) ?? []).map(Id => ({ Id, Text: 'Original keyword', MatchType: 'Exact', Status: 'Paused', Bid: { Amount: 0.3 } })) },
      'Keywords/QueryByAdGroupId': { Keywords: [{ Id: '40', Text: 'Original keyword', MatchType: 'Exact', Status: 'Paused' }] },
      AdGroups: { AdGroupIds: ['21'], PartialErrors: [] }, Ads: { AdIds: ['31'], PartialErrors: [] }, Keywords: { KeywordIds: ['41'], PartialErrors: [] },
    };
    const result = override?.(path, body, init.method ?? 'POST') ?? defaults[path];
    if (result === undefined) throw new Error(`Unmatched Microsoft path ${path}`);
    return Response.json(result);
  });
  const provider = new MicrosoftAdsProvider(new MicrosoftAdsClient({ developerToken: 'test-dev', clientId: 'test-client', refreshToken: 'test-refresh' }, undefined, fetcher as typeof fetch));
  return { provider, calls };
}
const op = (tool: string, payload: Record<string, unknown>, kind: WriteOperation['kind'] = 'update'): WriteOperation => ({ tool, provider: 'microsoft', accountId: '777', kind, payload: { campaign_id: '10', ad_group_id: '20', ...payload } });

describe('Microsoft child entity lifecycle', () => {
  it('reads the scoped hierarchy and renders real RSA content with bound actions', async () => {
    const { provider, calls } = setup();
    const result = await provider.children.listAds({ ...parent, ad_types: ['ResponsiveSearch'], limit: 50 });
    expect(result.creatives[0]).toMatchObject({ id: '30', account_id: '777', headlines: ['Actual headline'], descriptions: ['Actual description'], landing_urls: ['https://example.com'] });
    expect(result.creatives[0]?.actions[0]?.arguments).toEqual({ ...parent, ad_id: '30', ad_type: 'ResponsiveSearch' });
    expect(microsoftTools(provider).find(tool => tool.name === 'microsoft_ads')!.output!.safeParse(result).success).toBe(true);
    const read = calls.find(call => call.path === 'Ads/QueryByAdGroupId')!;
    expect(read.body).toEqual({ AdGroupId: '20', AdTypes: ['ResponsiveSearch'], ReturnAdditionalFields: null });
    expect(read.init.headers).toMatchObject({ CustomerId: '9001', CustomerAccountId: '777' });
    expect(calls.find(call => call.path === 'AdGroups/QueryByIds')!.body.ReturnAdditionalFields).toBe('AdGroupType');
  });

  it('creates a paused SearchStandard group only on apply and uses whole-unit bids', async () => {
    const { provider, calls } = setup();
    const operation = op('microsoft_create_ad_group', { name: 'QA group', language: 'English', cpc_bid: 0.35, status: 'Active' }, 'create');
    await expect(provider.previewWrite(operation, guard)).resolves.toMatchObject({ serverValidated: false, coercions: ['status coerced to Paused by policy (paused_creation)'] });
    expect(calls.some(call => call.path === 'AdGroups')).toBe(false);
    await expect(provider.applyWrite(operation, guard)).resolves.toMatchObject({ resourceIds: ['21'] });
    expect(calls.at(-1)!.body).toEqual({ CampaignId: '10', AdGroups: [{ Name: 'QA group', AdGroupType: 'SearchStandard', Language: 'English', Status: 'Paused', CpcBid: { Amount: 0.35 } }] });
  });

  it('names the field of a final URL that is not a full address', () => {
    const tool = microsoftTools(setup().provider).find(item => item.name === 'microsoft_create_responsive_search_ad')!;
    const result = tool.input.safeParse({ account_id: '777', campaign_id: '10', ad_group_id: '20', headlines: ['One', 'Two', 'Three'], descriptions: ['First', 'Second'], final_urls: ['example.com/page'] });
    expect(result.error?.issues.map(issue => issue.path)).toContainEqual(['final_urls', 0]);
  });

  it('creates a paused RSA with REST polymorphic TextAsset links', async () => {
    const { provider, calls } = setup();
    const operation = op('microsoft_create_responsive_search_ad', { headlines: ['First headline', 'Second headline', 'Third headline'], descriptions: ['First description', 'Second description'], final_urls: ['https://example.com'], status: 'Active', path1: 'ads' }, 'create');
    await provider.previewWrite(operation, guard); expect(calls.some(call => call.path === 'Ads')).toBe(false);
    await provider.applyWrite(operation, guard);
    expect(calls.at(-1)!.init.method).toBe('POST');
    expect(calls.at(-1)!.body).toEqual({ AdGroupId: '20', Ads: [{ Type: 'ResponsiveSearch', Status: 'Paused', Headlines: ['First headline', 'Second headline', 'Third headline'].map(Text => ({ Asset: { Type: 'TextAsset', Text } })), Descriptions: ['First description', 'Second description'].map(Text => ({ Asset: { Type: 'TextAsset', Text } })), FinalUrls: ['https://example.com'], Path1: 'ads' }] });
  });

  it('updates copy via PUT while preserving pinning and leaving omitted fields/status untouched', async () => {
    const { provider, calls } = setup();
    await provider.applyWrite(op('microsoft_update_responsive_search_ad', { ad_id: '30', headlines: ['New first', 'New second', 'New third'] }), guard);
    const update = calls.at(-1)!;
    expect(update.init.method).toBe('PUT');
    expect(update.body).toEqual({ AdGroupId: '20', Ads: [{ Id: '30', Type: 'ResponsiveSearch', Headlines: [
      { Asset: { Type: 'TextAsset', Text: 'New first' }, PinnedField: 'Headline1' }, { Asset: { Type: 'TextAsset', Text: 'New second' } }, { Asset: { Type: 'TextAsset', Text: 'New third' } },
    ] }] });
  });

  it.each(['microsoft_set_ad_group_status', 'microsoft_set_ad_status', 'microsoft_add_keywords', 'microsoft_remove_keywords'])('rejects a wrong parent for %s before mutation', async tool => {
    const { provider, calls } = setup(path => path === 'AdGroups/QueryByIds' ? { AdGroups: [null] } : undefined);
    await expect(provider.applyWrite(op(tool, { status: 'Active', name: 'No', ad_id: '30', ad_type: 'ResponsiveSearch', keywords: [{ text: 'No', match_type: 'Exact' }], keyword_ids: ['40'] }), guard)).rejects.toThrow('selected campaign/account');
    expect(calls.some(call => ['AdGroups', 'Ads', 'Keywords'].includes(call.path))).toBe(false);
  });

  it('finds the type of an ad when only its ID is known', async () => {
    const ad = { Id: '30', Type: 'ExpandedText', Status: 'Paused' };
    const { provider, calls } = setup((path, _body, method) => path === 'Ads/QueryByIds' ? { Ads: [ad] } : path === 'Ads' && method === 'PUT' ? { PartialErrors: [] } : undefined);
    await provider.applyWrite(op('microsoft_set_ad_status', { ad_id: '30', status: 'Active' }), guard);
    expect(calls.find(call => call.path === 'Ads/QueryByIds')!.body.AdTypes).toEqual(['ResponsiveSearch', 'ResponsiveAd', 'DynamicSearch', 'ExpandedText', 'AppInstall', 'Product']);
    expect(calls.at(-1)!.body).toEqual({ AdGroupId: '20', Ads: [{ Id: '30', Type: 'ExpandedText', Status: 'Active' }] });
  });

  it('rejects a foreign ad ID and missing keyword IDs before a PUT/DELETE', async () => {
    const { provider, calls } = setup(path => path === 'Ads/QueryByIds' ? { Ads: [null] } : path === 'Keywords/QueryByIds' ? { Keywords: [null] } : undefined);
    await expect(provider.applyWrite(op('microsoft_set_ad_status', { ad_id: '30', ad_type: 'ResponsiveSearch', status: 'Active' }), guard)).rejects.toThrow('selected ad group/account');
    await expect(provider.applyWrite(op('microsoft_remove_keywords', { keyword_ids: ['40'] }, 'remove'), guard)).rejects.toThrow('selected ad group/account');
    expect(calls.every(call => call.init.method === 'POST')).toBe(true);
  });

  it('creates keywords paused and updates only the requested keyword bid/status fields', async () => {
    const { provider, calls } = setup();
    const preview = await provider.previewWrite(op('microsoft_add_keywords', { keywords: [{ text: 'ad management', match_type: 'Exact', bid: 0.4, status: 'Active' }] }, 'create'), guard);
    expect(preview.coercions).toHaveLength(1);
    await provider.applyWrite(op('microsoft_add_keywords', { keywords: [{ text: 'ad management', match_type: 'Exact', bid: 0.4, status: 'Active' }] }, 'create'), guard);
    expect(calls.at(-1)!.body).toEqual({ AdGroupId: '20', Keywords: [{ Text: 'ad management', MatchType: 'Exact', Status: 'Paused', Bid: { Amount: 0.4 } }] });
    await provider.applyWrite(op('microsoft_set_keyword_bid', { keyword_id: '40', bid: 0.5 }), guard);
    expect(calls.at(-1)!.body).toEqual({ AdGroupId: '20', Keywords: [{ Id: '40', Bid: { Amount: 0.5 } }] });
    await provider.applyWrite(op('microsoft_set_keyword_status', { keyword_id: '40', status: 'Active' }), guard);
    expect(calls.at(-1)!.body).toEqual({ AdGroupId: '20', Keywords: [{ Id: '40', Status: 'Active' }] });
    await provider.applyWrite(op('microsoft_remove_keywords', { keyword_ids: ['40'] }, 'remove'), guard);
    expect(calls.at(-1)!.init.method).toBe('DELETE'); expect(calls.at(-1)!.body).toEqual({ AdGroupId: '20', KeywordIds: ['40'] });
  });

  it('retains successful IDs when a batch partially applies and rejects missing creation receipts', async () => {
    expect(formatPartialErrors([null])).toBeUndefined();
    const { provider } = setup(path => path === 'Keywords' ? { KeywordIds: ['41', null], PartialErrors: [null, { Index: 1, Code: 123, Message: 'Rejected' }] } : undefined);
    await expect(provider.applyWrite(op('microsoft_add_keywords', { keywords: [{ text: 'one', match_type: 'Exact' }, { text: 'two', match_type: 'Exact' }] }, 'create'), guard)).rejects.toMatchObject({ details: { resourceIds: ['41'] } });
    const missing = setup(path => path === 'Ads' ? {} : undefined);
    await expect(missing.provider.applyWrite(op('microsoft_create_responsive_search_ad', { headlines: ['One', 'Two', 'Three'], descriptions: ['First', 'Second'], final_urls: ['https://example.com'] }, 'create'), guard)).rejects.toThrow('Check creation status before retrying');
  });

  it('measures dynamic text by its default and leaves functions to Microsoft', () => {
    const { input } = microsoftTools(setup().provider).find(tool => tool.name === 'microsoft_create_responsive_search_ad')!;
    const accepts = (headline: string, more: Record<string, unknown> = {}) => input.safeParse({ ...parent, headlines: [headline, 'Second', 'Third'], descriptions: ['First', 'Second'], final_urls: ['https://example.com'], ...more }).success;
    expect(['{KeyWord:Premium Running Shoes}', 'x'.repeat(30), '{Param1:20} off {KeyWord:Shoes} today', '{=IF(device=mobile,Order on your phone):Order today}'].map(text => accepts(text))).toEqual([true, true, true, true]);
    expect(['', 'x'.repeat(31), `{KeyWord:${'x'.repeat(31)}}`, `Buy {KeyWord:${'x'.repeat(27)}}`, `{=IF(device=mobile,${'x'.repeat(1000)})}`].map(text => accepts(text))).toEqual([false, false, false, false, false]);
    const description = (length: number) => ({ descriptions: [`{KeyWord:${'x'.repeat(length)}}`, 'Second'] }), path = (length: number) => ({ path1: `{KeyWord:${'x'.repeat(length)}}` });
    expect([description(90), description(91), path(15), path(16)].map(more => accepts('First', more))).toEqual([true, false, true, false]);
  });

  it('exposes the new child writes through the shared two-step registry gate', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'adport-ms-children-')), previous = process.env.ADPORT_HOME; process.env.ADPORT_HOME = directory;
    try {
      const { provider, calls } = setup(), runtime = await createContext({ providerModules: [{ provider, tools: microsoftTools(provider) }] });
      const args = { ...parent, ad_id: '30', ad_type: 'ResponsiveSearch', status: 'Paused' };
      const preview = await runtime.registry.call('microsoft_set_ad_status', args, runtime.ctx) as { pending_operation_id: string };
      expect(calls.every(call => call.init.method === 'POST')).toBe(true);
      await expect(runtime.registry.call('microsoft_set_ad_status', { ...args, pending_operation_id: preview.pending_operation_id }, runtime.ctx)).resolves.toMatchObject({ applied: true });
      expect(calls.at(-1)!.init.method).toBe('PUT');
    } finally { if (previous === undefined) delete process.env.ADPORT_HOME; else process.env.ADPORT_HOME = previous; await rm(directory, { recursive: true, force: true }); }
  });
});

// AdGroup StartDate/EndDate wire shape, applied to a paused live ad group 2026-12-23.
describe('Microsoft ad group dates', () => {
  const group = (fields: Record<string, unknown>) => (path: string) => path === 'AdGroups/QueryByIds'
    ? { AdGroups: [{ Id: '20', Name: 'Group', AdGroupType: 'SearchStandard', Status: 'Paused', StartDate: { Day: 1, Month: 12, Year: 2026 }, EndDate: { Day: 10, Month: 12, Year: 2026 }, ...fields }] } : undefined;
  it('creates and changes dates as whole days', async () => {
    const created = setup();
    await created.provider.applyWrite(op('microsoft_create_ad_group', { name: 'QA', language: 'English', start_date: '2027-01-10', end_date: '2027-01-31' }, 'create'), guard);
    expect(created.calls.at(-1)!.body).toMatchObject({ AdGroups: [{ StartDate: { Day: 10, Month: 1, Year: 2027 }, EndDate: { Day: 31, Month: 1, Year: 2027 } }] });
    const { provider, calls } = setup(group({}));
    const preview = await provider.previewWrite(op('microsoft_set_ad_group_schedule', { end_date: '2049-02-28' }), guard);
    expect(preview.changes).toEqual(['~ ad group 20 end_time 2026-12-10 → 2049-02-28']);
    await provider.applyWrite(op('microsoft_set_ad_group_schedule', { end_date: '2049-02-28' }), guard);
    expect(calls.at(-1)).toMatchObject({ path: 'AdGroups', init: { method: 'PUT' }, body: { CampaignId: '10', AdGroups: [{ Id: '20', EndDate: { Day: 28, Month: 2, Year: 2049 } }] } });
  });
  it('previews an end date that Microsoft would remove as no end date', async () => {
    const { provider, calls } = setup(group({})), late = op('microsoft_set_ad_group_schedule', { end_date: '2099-02-28' });
    expect((await provider.previewWrite(late, guard)).changes).toEqual(['~ ad group 20 end_time 2026-12-10 → no end date']);
    await provider.applyWrite(late, guard);
    expect(calls.at(-1)!.body).toEqual({ CampaignId: '10', AdGroups: [{ Id: '20', EndDate: { Day: 2, Month: 1, Year: 2050 } }] });
  });
  it.each([1, 2])('removes the end date with the documented far date and reads %i January 2050 as no end', async Day => {
    const { provider, calls } = setup(group({ EndDate: { Day, Month: 1, Year: 2050 } }));
    expect((await provider.previewWrite(op('microsoft_set_ad_group_schedule', { end_date: null }), guard)).changes).toEqual(['~ ad group 20 end_time no end date → no end date']);
    await provider.applyWrite(op('microsoft_set_ad_group_schedule', { end_date: null }), guard);
    expect(calls.at(-1)!.body).toEqual({ CampaignId: '10', AdGroups: [{ Id: '20', EndDate: { Day: 2, Month: 1, Year: 2050 } }] });
  });
  it('warns when an expired group can restart and rejects impossible or campaign-owned dates', async () => {
    const expired = setup(group({ Status: 'Expired' }));
    expect((await expired.provider.previewWrite(op('microsoft_set_ad_group_schedule', { end_date: '2049-02-28' }), guard)).changes[1]).toMatch(/^! The ad group has ended/);
    await expect(expired.provider.previewWrite(op('microsoft_set_ad_group_schedule', { end_date: '2026-11-30' }), guard)).rejects.toThrow('must end after it starts');
    const owned = setup(path => path === 'Campaigns/QueryByAccountId' ? { Campaigns: [{ Id: '10', Name: 'Parent', Status: 'Paused', UseCampaignLevelDates: true }] } : undefined);
    await expect(owned.provider.previewWrite(op('microsoft_set_ad_group_schedule', { end_date: '2049-02-28' }), guard)).rejects.toThrow('sets the dates for all its ad groups');
  });
});

// DeleteCampaigns, DeleteAdGroups and DeleteAds are HTTP DELETE with a JSON body; REST v13 reference read 2026-12-23.
describe('Microsoft deletion', () => {
  const gone = (path: string, _body: Record<string, unknown>, method: string) => method === 'DELETE' ? { PartialErrors: [] } : undefined;
  it.each([
    [{ entity: 'campaign' }, 'Campaigns', { AccountId: '777', CampaignIds: ['10'] }, '- campaign 10 "Parent" (Paused)', '10'],
    [{ entity: 'ad_group' }, 'AdGroups', { CampaignId: '10', AdGroupIds: ['20'] }, '- ad group 20 "Group" (Paused)', '20'],
    [{ entity: 'ad', ad_id: '30' }, 'Ads', { AdGroupId: '20', AdIds: ['30'] }, '- ad 30 (Paused)', '30'],
  ])('previews and deletes $entity', async (payload, path, body, change, id) => {
    const { provider, calls } = setup(gone), input = op('microsoft_delete_entity', payload, 'remove');
    const preview = await provider.previewWrite(input, guard);
    expect(preview.summary).toMatch(/^Permanently delete Microsoft/);
    expect(preview.changes[0]).toBe(change);
    expect(calls.every(call => call.init.method !== 'DELETE')).toBe(true);
    expect(await provider.applyWrite(input, guard)).toMatchObject({ applied: true, resourceIds: [id] });
    expect(calls.at(-1)).toMatchObject({ path, body, init: { method: 'DELETE' } });
  });
  it('refuses experiment campaigns and reports partial errors', async () => {
    const experiment = setup(path => path === 'Campaigns/QueryByAccountId' ? { Campaigns: [{ Id: '10', Name: 'Copy', Status: 'Active', ExperimentId: '5' }] } : undefined);
    await expect(experiment.provider.previewWrite(op('microsoft_delete_entity', { entity: 'campaign' }, 'remove'), guard)).rejects.toThrow('microsoft_end_experiment');
    const failed = setup((_path, _body, method) => method === 'DELETE' ? { PartialErrors: [{ Index: 0, Code: 1100, ErrorCode: 'CampaignServiceInvalidCampaignId', Message: 'Invalid' }] } : undefined);
    await expect(failed.provider.applyWrite(op('microsoft_delete_entity', { entity: 'campaign' }, 'remove'), guard)).rejects.toThrow('CampaignServiceInvalidCampaignId');
  });
  it('needs exactly the parents of the chosen level', () => {
    const { input } = microsoftTools(setup().provider).find(tool => tool.name === 'microsoft_delete_entity')!;
    const accepts = (value: Record<string, unknown>) => input.safeParse({ account_id: '777', campaign_id: '10', ...value }).success;
    expect([accepts({ entity: 'campaign' }), accepts({ entity: 'ad_group', ad_group_id: '20' }), accepts({ entity: 'ad', ad_group_id: '20', ad_id: '30' })]).toEqual([true, true, true]);
    expect([accepts({ entity: 'campaign', ad_group_id: '20' }), accepts({ entity: 'ad_group' }), accepts({ entity: 'ad_group', ad_group_id: '20', ad_id: '30' }), accepts({ entity: 'ad', ad_id: '30' })]).toEqual([false, false, false, false]);
  });
});

// PUT Campaigns and PUT AdGroups change only the supplied fields; v13 REST definitions read 2026-12-23.
describe('Microsoft names', () => {
  const updated = (path: string, _body: unknown, method: string) => method === 'PUT' && ['Campaigns', 'AdGroups'].includes(path) ? { PartialErrors: [] } : undefined;
  it('renames a campaign without touching its budget or status', async () => {
    const { provider, calls } = setup(updated), write = { ...op('microsoft_rename_campaign', {}), payload: { campaign_id: '10', name: 'New' } };
    expect(await provider.previewWrite(write, guard)).toMatchObject({ summary: 'Rename Microsoft Advertising campaign "Parent"', changes: ['~ campaign 10 name: Parent → New'], budgetDeltas: [] });
    expect(calls.some(call => call.init.method === 'PUT')).toBe(false);
    expect(await provider.applyWrite(write, guard)).toMatchObject({ applied: true, resourceIds: ['10'] });
    expect(calls.at(-1)).toMatchObject({ path: 'Campaigns', body: { AccountId: '777', Campaigns: [{ Name: 'New' }] }, init: { method: 'PUT' } });
    expect(Object.keys((calls.at(-1)!.body.Campaigns as object[])[0]!).sort()).toEqual(['Id', 'Name']);
  });
  it('shows the current ad group name, and the bid too when both change', async () => {
    const { provider, calls } = setup(updated);
    expect(await provider.previewWrite(op('microsoft_update_ad_group', { name: 'New' }), guard)).toMatchObject({ changes: ['~ ad group 20 name: Group → New'], fieldChanges: [{ field: 'Name', before: 'Group', after: 'New' }] });
    expect((await provider.previewWrite(op('microsoft_update_ad_group', { name: 'New', cpc_bid: 1 }), guard)).changes[0]).toContain('"CpcBid":{"Amount":1}');
    await provider.applyWrite(op('microsoft_update_ad_group', { name: 'New' }), guard);
    expect(calls.at(-1)).toMatchObject({ path: 'AdGroups', body: { CampaignId: '10', AdGroups: [{ Id: '20', Name: 'New' }] } });
  });
});
