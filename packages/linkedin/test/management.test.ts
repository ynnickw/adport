import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, type WriteOperation } from '@adport/core';
import { z } from 'zod';
import { LinkedInAdsClient } from '../src/client.js';
import { LinkedInAdsProvider } from '../src/provider.js';
import { linkedinTools } from '../src/tools.js';
import { targetingEntitiesInput } from '../src/management-tools.js';

// Reviewed against LinkedIn-owned Marketing202608 campaign/group, targeting
// entity and Rest.li docs, fetched2026-11-03. These are wire-contract fixtures.
const A = '518121035', C = '145282384', G = '635137195', AU = `urn:li:sponsoredAccount:${A}`;
const targeting = { include: { and: [{ or: { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:101282230'] } }] }, exclude: { or: { 'urn:li:adTargetingFacet:industries': ['urn:li:industry:4'] } } };
const campaign = { id: Number(C), account: AU, name: 'Campaign', status: 'PAUSED', campaignGroup: `urn:li:sponsoredCampaignGroup:${G}`, type: 'TEXT_AD', unitCost: { amount: '1.000001', currencyCode: 'EUR' }, targetingCriteria: targeting, audienceExpansionEnabled: true, runSchedule: { start: 1_800_000_000_000, end: 1_800_086_400_000 } };
const group = { id: Number(G), account: AU, name: 'Group', status: 'PAUSED', totalBudget: { amount: '20.000001', currencyCode: 'EUR' }, runSchedule: { start: 1_800_000_000_000, end: 1_800_086_400_000 } };
type Call = { url: URL; init: RequestInit };
const body = (call: Call) => JSON.parse(String(call.init.body));
const writes = (calls: Call[]) => calls.filter(call => call.init.method !== 'GET');
const op = (tool: string, payload: Record<string, unknown>, kind: WriteOperation['kind'] = 'update'): WriteOperation => ({ provider: 'linkedin', accountId: A, tool, payload, kind });
const guard = { forcePausedCreation: true };
function fixture(handler?: (call: Call) => unknown) {
  const calls: Call[] = []; let currentGroup = structuredClone(group), currentCampaign = structuredClone(campaign);
  const client = new LinkedInAdsClient({ accessToken: 'access' }, async (url, init = {}) => {
    const call = { url: new URL(String(url)), init }; calls.push(call);
    const custom = handler?.(call); if (custom !== undefined) return custom instanceof Response ? custom : Response.json(custom);
    const native = decodeURIComponent(call.url.pathname).replace('/rest/', '');
    if (init.method === 'GET') {
      const values: Record<string, unknown> = { [`adAccounts/${A}`]: { id: Number(A), name: 'Account', currency: 'EUR', status: 'ACTIVE' }, [`adAccounts/${A}/adCampaignGroups/${G}`]: currentGroup, [`adAccounts/${A}/adCampaigns/${C}`]: currentCampaign, [`adAccounts/${A}/adCampaigns`]: { elements: [] }, [`adAccounts/${A}/creatives`]: { elements: [] }, adTargetingFacets: { elements: [{ facetName: 'locations', adTargetingFacetUrn: 'urn:li:adTargetingFacet:locations' }] }, adTargetingEntities: { elements: [{ urn: 'urn:li:geo:101282230', name: 'Germany', facetUrn: 'urn:li:adTargetingFacet:locations' }], paging: { start: 0, count: 50, total: 1 } } };
      if (values[native]) return Response.json(values[native]);
    }
    if (init.method === 'POST' && native === `adAccounts/${A}/adCampaignGroups`) { currentGroup = { ...currentGroup, ...body(call) }; return new Response(null, { status: 201, headers: { 'x-restli-id': G } }); }
    if (init.method === 'POST' && native.endsWith(`/adCampaignGroups/${G}`)) { currentGroup = { ...currentGroup, ...body(call).patch.$set }; return new Response(null, { status: 204 }); }
    if (init.method === 'POST' && native.endsWith(`/adCampaigns/${C}`)) { currentCampaign = { ...currentCampaign, ...body(call).patch.$set }; return new Response(null, { status: 204 }); }
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error(`Unexpected fixture ${init.method} ${native}`);
  });
  return { calls, provider: new LinkedInAdsProvider(client) };
}
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe('LinkedIn targeting finder wire contracts (official Marketing202608 docs, checked 2026-11-04)', () => {
  const facet = 'urn:li:adTargetingFacet:locations';
  const entity = { urn: 'urn:li:geo:101282230', name: 'Germany', facetUrn: facet };
  const response = (value: unknown) => fixture(call => call.url.pathname.endsWith('/adTargetingEntities') ? value : undefined);
  it('retains native browsing for supported non-geographic facets', async () => {
    const { provider, calls } = response({ elements: [{ urn: 'urn:li:industry:4', facetUrn: 'urn:li:adTargetingFacet:industries' }], paging: { start: 0, count: 50, total: 1 } });
    await provider.management.entities({ account_id: A, facet: 'urn:li:adTargetingFacet:industries' });
    expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toEqual({ q: 'adTargetingFacet', facet: 'urn:li:adTargetingFacet:industries', queryVersion: 'QUERY_USES_URNS', start: '0', count: '50' });
  });
  it('encodes typeahead search text and documented optional filters without adding a second finder', async () => {
    const { provider, calls } = response({ elements: [], paging: { start: 0, count: 50, total: 0 } });
    await provider.management.entities({ account_id: A, facet: 'urn:li:adTargetingFacet:fieldsOfStudy', query: 'eco & (business), +', entity_type: 'FIELD_OF_STUDY', use_case: 'CONNECTED_TELEVISION_ONLY_CAMPAIGN' });
    expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({ q: 'typeahead', query: 'eco & (business), +', entityType: 'FIELD_OF_STUDY', useCase: 'CONNECTED_TELEVISION_ONLY_CAMPAIGN' });
    expect(calls.at(-1)!.url.searchParams.has('entities')).toBe(false); expect(writes(calls)).toEqual([]);
  });
  it.each(['locations', 'profileLocations'])('requires a modern typeahead query for %s before any provider request', async geo => {
    const { provider, calls } = fixture();
    await expect(provider.management.entities({ account_id: A, facet: `urn:li:adTargetingFacet:${geo}` })).rejects.toThrow('typeahead query'); expect(calls).toEqual([]);
  });
  it.each([
    { query: ' ' }, { query: 'x'.repeat(256) }, { entity_type: 'SKILL' }, { use_case: 'CONNECTED_TELEVISION_ONLY_CAMPAIGN' },
    { query: 'geo', entity_type: 'LOCATION' }, { count: 101 }, { start: Number.MAX_SAFE_INTEGER }, { query: 'geo', ignored_filter: true },
  ])('rejects empty, unsupported or silently ignored finder input: %j', invalid => {
    expect(targetingEntitiesInput.safeParse({ account_id: A, facet: 'urn:li:adTargetingFacet:industries', ...invalid }).success).toBe(false);
  });
  it.each([
    { ...entity, urn: 'urn:li:countryGroup:EU' }, { name: 'Germany', facetUrn: facet }, { ...entity, facetUrn: 'urn:li:adTargetingFacet:profileLocations' },
  ])('rejects legacy, missing and foreign-facet location identifiers', async native => {
    const { provider, calls } = response({ elements: [native], paging: { start: 0, count: 50, total: 1 } });
    await expect(provider.management.entities({ account_id: A, facet, query: 'Germany' })).rejects.toThrow(/geo URN|different facet/); expect(writes(calls)).toEqual([]);
  });
  it('advances native offset pages by requested count, even with a short page and a next link', async () => {
    const { provider } = response({ elements: [entity], paging: { start: 10, count: 10, total: 30, links: [{ rel: 'next', href: 'https://api.linkedin.com/rest/adTargetingEntities?start=20' }] } });
    expect(await provider.management.entities({ account_id: A, facet, query: 'Germany', start: 10, count: 10 })).toMatchObject({ complete: false, truncated: true, next_start: 20 });
  });
  it('preserves a contradictory native total without inventing completeness or continuation', async () => {
    const { provider } = response({ elements: [entity], paging: { start: 0, count: 10, total: 0 } });
    const value = await provider.management.entities({ account_id: A, facet, query: 'Germany', count: 10 });
    expect(value).toMatchObject({ paging: { total: 0 }, complete: null, truncated: null, notes: [expect.stringContaining('contradicts')] }); expect(value).not.toHaveProperty('next_start');
  });
  it('offers another verified full page while retaining unknown completeness for a placeholder total', async () => {
    const { provider } = response({ elements: [entity], paging: { start: 0, count: 1, total: 0 } });
    expect(await provider.management.entities({ account_id: A, facet, query: 'Germany', count: 1 })).toMatchObject({ complete: null, truncated: true, next_start: 1 });
  });
  it.each([undefined, { start: 0, count: 2147483647 }])('does not fabricate an offset when native paging is absent or its count changed', async paging => {
    const { provider } = response({ elements: [entity], ...(paging ? { paging } : {}) });
    const value = await provider.management.entities({ account_id: A, facet, query: 'Germany', count: 1 });
    expect(value).toMatchObject({ complete: null, truncated: null }); expect(value).not.toHaveProperty('next_start');
  });
  it.each([
    { elements: [entity], paging: { start: 0, count: 10 } },
    { elements: [entity, entity], paging: { start: 10, count: 1 } },
  ])('rejects ignored offsets and oversized pages instead of repeating entities', async native => {
    const { provider } = response(native);
    await expect(provider.management.entities({ account_id: A, facet, query: 'Germany', start: 10, count: 1 })).rejects.toThrow(/offset|page size/);
  });
});

describe('LinkedIn targeting, metadata and monetary updates', () => {
  it('uses native facet/entity discovery with URN output, locale and bounded paging', async () => {
    const { provider, calls } = fixture(); expect((await provider.management.facets(A)).elements).toHaveLength(1);
    const result = await provider.management.entities({ account_id: A, facet: 'urn:li:adTargetingFacet:locations', query: ' Germany ', locale: { language: 'de', country: 'DE' }, start: 0, count: 50 }); expect(result).toMatchObject({ complete: true, truncated: false });
    const url = calls.at(-1)!.url; expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: 'typeahead', query: 'Germany', facet: 'urn:li:adTargetingFacet:locations', queryVersion: 'QUERY_USES_URNS', locale: '(language:de,country:DE)', start: '0', count: '50' }); expect(calls.at(-1)!.init.headers).toMatchObject({ 'X-RestLi-Method': 'FINDER', 'Linkedin-Version': '202608', 'X-Restli-Protocol-Version': '2.0.0' });
  });
  it('preserves an omitted exclusion and expansion flag when replacing include clauses', async () => {
    const { provider, calls } = fixture(), include = { and: [{ or: { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:103644278'] } }] };
    await provider.applyWrite(op('linkedin_update_targeting', { campaign_id: C, targeting_criteria: { include } }), guard);
    expect(body(writes(calls)[0]!)).toEqual({ patch: { $set: { targetingCriteria: { include, exclude: targeting.exclude } } } });
    await provider.applyWrite(op('linkedin_update_targeting', { campaign_id: C, audience_expansion_enabled: false }), guard); expect(body(writes(calls)[1]!)).toEqual({ patch: { $set: { audienceExpansionEnabled: false } } });
  });
  it.each([
    { include: { and: [{ or: { 'urn:li:adTargetingFacet:skills': ['urn:li:skill:1'] } }] } },
    { include: { and: [{ or: { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:1'], 'urn:li:adTargetingFacet:profileLocations': ['urn:li:geo:1'] } }] } },
    { include: { and: [{ or: { 'urn:li:adTargetingFacet:locations': ['urn:li:country:de'] } }] } },
  ])('rejects invalid geo and facet edits before mutation', async targeting_criteria => {
    const { provider, calls } = fixture(); await expect(provider.previewWrite(op('linkedin_update_targeting', { campaign_id: C, targeting_criteria }), guard)).rejects.toThrow(/modern (geo facet|urn:li:geo identifiers)/); expect(writes(calls)).toEqual([]);
  });
  it('refuses unsupported current targeting instead of silently dropping unknown fields', async () => {
    const { provider, calls } = fixture(call => call.url.pathname.endsWith(`/adCampaigns/${C}`) ? { ...campaign, targetingCriteria: { ...targeting, future_native_dimension: true } } : undefined);
    await expect(provider.previewWrite(op('linkedin_update_targeting', { campaign_id: C, targeting_criteria: { include: targeting.include } }), guard)).rejects.toThrow('unsupported'); expect(writes(calls)).toEqual([]);
  });
  it('preserves schedule bounds during metadata edits and rejects an inverted merged schedule', async () => {
    const { provider, calls } = fixture(); await provider.applyWrite(op('linkedin_update_campaign', { campaign_id: C, name: 'Edited', start_time: 1_800_000_000_001 }), guard);
    expect(body(writes(calls)[0]!)).toEqual({ patch: { $set: { name: 'Edited', runSchedule: { start: 1_800_000_000_001, end: campaign.runSchedule.end } } } });
    await expect(provider.previewWrite(op('linkedin_update_campaign', { campaign_id: C, start_time: 1_800_086_400_001 }), guard)).rejects.toThrow('later than start'); expect(writes(calls)).toHaveLength(1);
  });
  it('uses current exact unitCost micros and native decimal strings without changing strategy', async () => {
    const { provider, calls } = fixture(), operation = op('linkedin_set_bid', { campaign_id: C, bid_micros: 1_100_001 });
    expect((await provider.previewWrite(operation, guard)).budgetDeltas).toEqual([{ target: `adCampaigns/${C} unitCost`, kind: 'bid', fromMicros: 1_000_001, toMicros: 1_100_001 }]); expect(writes(calls)).toEqual([]); await provider.applyWrite(operation, guard); expect(body(writes(calls)[0]!)).toEqual({ patch: { $set: { unitCost: { amount: '1.100001', currencyCode: 'EUR' } } } });
  });
  it('accepts semantically identical decimal readback and rejects a foreign current currency', async () => {
    let applied = false;
    const normalized = fixture(call => { if (call.init.method === 'POST') { applied = true; return undefined; } if (applied && call.url.pathname.endsWith(`/adCampaigns/${C}`)) return { ...campaign, unitCost: { amount: '1.1', currencyCode: 'EUR' } }; });
    await expect(normalized.provider.applyWrite(op('linkedin_set_bid', { campaign_id: C, bid_micros: 1_100_000 }), guard)).resolves.toMatchObject({ applied: true });
    const foreign = fixture(call => call.url.pathname.endsWith(`/adCampaigns/${C}`) ? { ...campaign, unitCost: { amount: '1', currencyCode: 'USD' } } : undefined); await expect(foreign.provider.previewWrite(op('linkedin_set_bid', { campaign_id: C, bid_micros: 1_100_000 }), guard)).rejects.toThrow('currency differs'); expect(writes(foreign.calls)).toEqual([]);
  });
  it('refuses bids managed by a dynamic group, missing money and foreign parents', async () => {
    const dynamic = fixture(call => call.url.pathname.endsWith(`/adCampaignGroups/${G}`) ? { ...group, budgetOptimization: { budgetOptimizationStrategy: 'DYNAMIC' } } : undefined); await expect(dynamic.provider.previewWrite(op('linkedin_set_bid', { campaign_id: C, bid_micros: 1_100_001 }), guard)).rejects.toThrow('dynamic campaign group'); expect(writes(dynamic.calls)).toEqual([]);
    const foreign = fixture(call => call.url.pathname.endsWith(`/adCampaignGroups/${G}`) ? { ...group, account: 'urn:li:sponsoredAccount:999' } : undefined); await expect(foreign.provider.previewWrite(op('linkedin_set_bid', { campaign_id: C, bid_micros: 1_100_001 }), guard)).rejects.toThrow('mismatch');
    const missing = fixture(call => call.url.pathname.endsWith(`/adCampaigns/${C}`) ? { ...campaign, unitCost: null } : undefined); await expect(missing.provider.previewWrite(op('linkedin_set_bid', { campaign_id: C, bid_micros: 1_100_001 }), guard)).rejects.toThrow('current native money');
  });
  it('applies the normal exact-argument and budget/protected-account policies to bids', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'linkedin-management-')); dirs.push(directory); const { provider, calls } = fixture(), audit = new AuditLog(path.join(directory, 'audit')), engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(directory, 'pending')), audit), runtime = await createContext({ engine, providerModules: [{ provider, tools: linkedinTools(provider) }] });
    const args = { account_id: A, campaign_id: C, bid_micros: 1_100_001 }, pending = await runtime.registry.call('linkedin_set_bid', args, runtime.ctx) as { pending_operation_id: string }; expect(writes(calls)).toEqual([]);
    await expect(runtime.registry.call('linkedin_set_bid', { ...args, bid_micros: 1_100_002, pending_operation_id: pending.pending_operation_id }, runtime.ctx)).rejects.toThrow('differs'); await runtime.registry.call('linkedin_set_bid', { ...args, pending_operation_id: pending.pending_operation_id }, runtime.ctx); expect(writes(calls)).toHaveLength(1);
    await expect(runtime.registry.call('linkedin_set_bid', { ...args, bid_micros: 2_000_001 }, runtime.ctx)).rejects.toThrow('budget-delta cap'); const protectedEngine = new PolicyEngine({ ...DEFAULT_POLICY, protected_accounts: [A] }, new PendingStore(path.join(directory, 'protected')), audit); await expect(protectedEngine.validate(provider, op('linkedin_set_bid', { campaign_id: C, bid_micros: 1_100_001 }))).rejects.toThrow('protected');
  });
});

describe('LinkedIn campaign-group lifecycle', () => {
  const create = { name: 'QA group', start_time: group.runSchedule.start, end_time: group.runSchedule.end, total_budget_micros: 20_000_001, status: 'ACTIVE' };
  it('coerces requested ACTIVE creation to native non-serving DRAFT and verifies its readback', async () => {
    const { provider, calls } = fixture(), operation = op('linkedin_create_campaign_group', create, 'create'), preview = await provider.previewWrite(operation, guard);
    expect(preview.changes).toEqual(expect.arrayContaining(['~ new campaign group start_time not set → 2027-01-15T08:00:00.000Z', '~ new campaign group end_time no end date → 2027-01-16T08:00:00.000Z']));
    expect(preview.coercions[0]).toContain('non-serving DRAFT'); expect(preview.budgetDeltas[0]?.toMicros).toBe(20_000_001); expect(writes(calls)).toEqual([]); await provider.applyWrite(operation, guard);
    expect(body(writes(calls)[0]!)).toEqual({ account: AU, name: 'QA group', runSchedule: group.runSchedule, status: 'DRAFT', totalBudget: { amount: '20.000001', currencyCode: 'EUR' } });
  });
  it('requires advertiser confirmation for ACTIVE creation when policy permits it and for activation', async () => {
    const { provider, calls } = fixture(); await expect(provider.previewWrite(op('linkedin_create_campaign_group', create, 'create'), { forcePausedCreation: false })).rejects.toThrow('explicit advertiser'); await expect(provider.previewWrite(op('linkedin_set_campaign_group_status', { campaign_group_id: G, status: 'ACTIVE' }), guard)).rejects.toThrow('explicit advertiser'); expect(writes(calls)).toEqual([]);
    await provider.applyWrite(op('linkedin_set_campaign_group_status', { campaign_group_id: G, status: 'PAUSED' }), guard); expect(body(writes(calls)[0]!)).toEqual({ patch: { $set: { status: 'PAUSED' } } });
  });
  it.each([
    ['linkedin_create_campaign_group', { ...create, end_time: undefined, total_budget_micros: undefined, start_time: 1_893_456_000 }, 'create'],
    ['linkedin_update_campaign_group', { campaign_group_id: G, start_time: 1_893_456_000 }, 'update'], ['linkedin_update_campaign', { campaign_id: C, start_time: 1_893_456_000 }, 'update'],
  ] as const)('refuses a start in seconds and names the unit: %s', async (tool, payload, kind) => {
    const { provider, calls } = fixture(); await expect(provider.previewWrite(op(tool, payload, kind), guard)).rejects.toThrow('Unix milliseconds'); expect(writes(calls)).toEqual([]);
    const input = z.toJSONSchema(linkedinTools(provider).find(item => item.name === tool)!.input, { io: 'input' });
    expect(input.properties).toMatchObject({ start_time: { description: 'Unix milliseconds' }, end_time: { description: 'Unix milliseconds' } });
  });
  it('bounds UTF-8 names and requires an end for group lifetime caps', async () => {
    const { provider, calls } = fixture(); await expect(provider.previewWrite(op('linkedin_create_campaign_group', { ...create, name: '界'.repeat(67) }, 'create'), guard)).rejects.toThrow('200 UTF-8 bytes'); await expect(provider.previewWrite(op('linkedin_create_campaign_group', { ...create, end_time: undefined }, 'create'), guard)).rejects.toThrow('requires end_time'); expect(writes(calls)).toEqual([]);
  });
  it('updates ordinary lifetime caps with current exact micros and preserves metadata schedules', async () => {
    const { provider, calls } = fixture(), operation = op('linkedin_set_campaign_group_budget', { campaign_group_id: G, budget_micros: 22_000_001 }); expect((await provider.previewWrite(operation, guard)).budgetDeltas[0]).toMatchObject({ fromMicros: 20_000_001, toMicros: 22_000_001 }); await provider.applyWrite(operation, guard); expect(body(writes(calls)[0]!)).toEqual({ patch: { $set: { totalBudget: { amount: '22.000001', currencyCode: 'EUR' } } } });
    await provider.applyWrite(op('linkedin_update_campaign_group', { campaign_group_id: G, end_time: group.runSchedule.end + 1 }), guard); expect(body(writes(calls)[1]!)).toEqual({ patch: { $set: { runSchedule: { start: group.runSchedule.start, end: group.runSchedule.end + 1 } } } });
  });
  it.each([
    { ...group, budgetOptimization: { budgetOptimizationStrategy: 'DYNAMIC' } },
    { ...group, runSchedule: { start: group.runSchedule.start } },
    { ...group, totalBudget: null },
  ])('rejects unsupported group cap modes without mutation', async value => {
    const { provider, calls } = fixture(call => call.url.pathname.endsWith(`/adCampaignGroups/${G}`) ? value : undefined); await expect(provider.previewWrite(op('linkedin_set_campaign_group_budget', { campaign_group_id: G, budget_micros: 22_000_001 }), guard)).rejects.toThrow(); expect(writes(calls)).toEqual([]);
  });
  it('deletes empty draft groups and reports non-draft deletion as pending', async () => {
    const existing = fixture(); expect((await existing.provider.applyWrite(op('linkedin_delete_campaign_group', { campaign_group_id: G }, 'remove'), guard)).details).toEqual({ deletion: 'PENDING_DELETION' }); expect(body(writes(existing.calls)[0]!)).toEqual({ patch: { $set: { status: 'PENDING_DELETION' } } });
    const draft = fixture(call => call.init.method === 'GET' && call.url.pathname.endsWith(`/adCampaignGroups/${G}`) ? { ...group, status: 'DRAFT' } : undefined); expect((await draft.provider.applyWrite(op('linkedin_delete_campaign_group', { campaign_group_id: G }, 'remove'), guard)).details).toEqual({ deletion: 'DELETED' }); expect(writes(draft.calls)[0]!.init.method).toBe('DELETE');
  });
  it('requires child-first cleanup for groups and campaigns', async () => {
    const groupWithChild = fixture(call => call.url.pathname.endsWith('/adCampaigns') ? { elements: [campaign] } : undefined); await expect(groupWithChild.provider.previewWrite(op('linkedin_delete_campaign_group', { campaign_group_id: G }, 'remove'), guard)).rejects.toThrow('contained campaigns'); expect(writes(groupWithChild.calls)).toEqual([]);
    const campaignWithAd = fixture(call => call.url.pathname.endsWith('/creatives') ? { elements: [{ id: 'urn:li:sponsoredCreative:123', account: AU, campaign: `urn:li:sponsoredCampaign:${C}`, intendedStatus: 'PAUSED' }] } : undefined); await expect(campaignWithAd.provider.previewWrite(op('linkedin_delete_campaign', { campaign_id: C }, 'remove'), guard)).rejects.toThrow('contained creatives'); expect(writes(campaignWithAd.calls)).toEqual([]);
  });
  describe.each([
    ['linkedin_delete_campaign_group', { campaign_group_id: G }, '/adCampaigns', (status: string, index: number): object => ({ ...campaign, id: 900 + index, status }), 'campaigns in this group'],
    ['linkedin_delete_campaign', { campaign_id: C }, '/creatives', (status: string, index: number): object => ({ id: `urn:li:sponsoredCreative:${900 + index}`, account: AU, campaign: `urn:li:sponsoredCampaign:${C}`, intendedStatus: status }), 'ads in this campaign'],
  ] as const)('%s with children that cannot be edited any more', (tool, payload, path, child, contained) => {
    // Like LinkedIn, the creative finder returns only the requested statuses.
    const holding = (...statuses: string[]) => fixture(call => call.init.method === 'GET' && call.url.pathname.endsWith(path)
      ? { elements: statuses.filter(status => path === '/adCampaigns' || decodeURIComponent(call.url.search).includes(status)).map(child) } : undefined);
    it('ignores canceled ones', async () => {
      const { provider, calls } = holding('CANCELED');
      expect((await provider.applyWrite(op(tool, payload, 'remove'), guard)).details).toEqual({ deletion: 'PENDING_DELETION' });
      expect(writes(calls).map(call => body(call))).toEqual([{ patch: { $set: { status: 'PENDING_DELETION' } } }]);
    });
    it('says that LinkedIn is still deleting them', async () => {
      const { provider, calls } = holding('CANCELED', 'PENDING_DELETION');
      await expect(provider.previewWrite(op(tool, payload, 'remove'), guard)).rejects.toThrow(`still deleting the ${contained}`); expect(writes(calls)).toEqual([]);
    });
    it('asks to remove the others first', async () => {
      const { provider, calls } = holding('PENDING_DELETION', 'ARCHIVED');
      await expect(provider.previewWrite(op(tool, payload, 'remove'), guard)).rejects.toThrow('remove contained'); expect(writes(calls)).toEqual([]);
    });
  });
  it('retains the resource ID when native readback changes delivery unexpectedly', async () => {
    const { provider } = fixture(call => call.url.pathname.endsWith(`/adCampaignGroups/${G}`) && call.init.method === 'GET' ? { ...group, status: 'ACTIVE' } : undefined); await expect(provider.applyWrite(op('linkedin_update_campaign_group', { campaign_group_id: G, name: 'Edited' }), guard)).rejects.toMatchObject({ details: { resource_ids: [G] } });
  });
});

describe('LinkedIn names', () => {
  it('shows the current name when nothing else changes', async () => {
    const { provider, calls } = fixture(), rename = op('linkedin_update_campaign', { campaign_id: C, name: 'New' });
    expect(await provider.previewWrite(rename, guard)).toMatchObject({ summary: 'Rename LinkedIn campaign "Campaign"', changes: [`~ campaign ${C} name: Campaign → New`] });
    await provider.applyWrite(rename, guard);
    expect(body(writes(calls)[0]!)).toEqual({ patch: { $set: { name: 'New' } } });
    expect((await provider.previewWrite(op('linkedin_update_campaign', { campaign_id: C, name: 'New', start_time: 1_800_000_000_001 }), guard)).summary).toBe('Update LinkedIn campaign "New"');
  });
  // The URN finder of Marketing202608 is the one that linkedin_resolve_targeting_entities uses.
  it('shows targeting with the names of LinkedIn instead of its URNs', async () => {
    const names = [['urn:li:geo:101282230', 'Germany'], ['urn:li:geo:103883259', 'Austria'], ['urn:li:title:9', 'Software Engineer'], ['urn:li:staffCountRange:(11,50)', '11-50 employees'], ['urn:li:industry:4', 'Software Development']];
    const { provider, calls } = fixture(call => call.url.searchParams.get('q') === 'urns' ? { elements: names.map(([urn, name]) => ({ urn, name })) } : undefined);
    const include = { and: [{ or: { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:101282230', 'urn:li:geo:103883259'] } }, { or: { 'urn:li:adTargetingFacet:titles': ['urn:li:title:9'], 'urn:li:adTargetingFacet:staffCountRanges': ['urn:li:staffCountRange:(11,50)'] } }, { or: { 'urn:li:adTargetingFacet:interfaceLocales': ['urn:li:interfaceLocale:de_DE'] } }] };
    const change = op('linkedin_update_targeting', { campaign_id: C, targeting_criteria: { include, exclude: { or: { 'urn:li:adTargetingFacet:genders': ['urn:li:gender:MALE'] } } } }), preview = await provider.previewWrite(change, guard);
    expect(preview.summary).toBe('Change targeting of LinkedIn campaign "Campaign"');
    expect(preview.review?.fields).toEqual([
      { label: 'Locations', before: ['Germany'], after: ['Austria', 'Germany'] },
      { label: 'Excluded industries', before: ['Software Development'], after: 'None' },
      { label: 'Job titles or company sizes', before: 'None', after: ['11-50 employees', 'Software Engineer'] },
      { label: 'Languages', before: 'None', after: ['German (Germany)'] },
      { label: 'Excluded genders', before: 'None', after: ['Male'] },
    ]);
    expect(calls.filter(call => call.url.searchParams.get('q') === 'urns')).toHaveLength(1);
    expect(writes(calls)).toEqual([]);
  });
  it('takes ranges, names them in the preview and keeps values it does not know', async () => {
    const facet = (name: string, ...values: string[]) => ({ or: { [`urn:li:adTargetingFacet:${name}`]: values } }), place = facet('locations', 'urn:li:geo:101282230'), exclude = facet('newFacet', 'urn:li:newKind:a/b,c');
    const and = [place, facet('ageRanges', 'urn:li:ageRange:(18,24)', 'urn:li:ageRange:(55, 2147483647)'), facet('growthRate', 'urn:li:growthRate:(-2147483647,0)', 'urn:li:growthRate:(3,10)'), facet('staffCountRanges', 'urn:li:staffCountRange:(11,50)')];
    let current: Record<string, unknown> = { ...campaign, targetingCriteria: { include: { and: [place, facet('ageRanges', 'urn:li:ageRange:(25,34)')] }, exclude } };
    const { provider, calls } = fixture(call => {
      if (call.url.searchParams.get('q') === 'urns') return { elements: [] };
      if (!call.url.pathname.endsWith(`/adCampaigns/${C}`)) return undefined;
      if (call.init.method === 'GET') return current;
      current = { ...current, ...body(call).patch.$set }; return new Response(null, { status: 204 });
    });
    const change = op('linkedin_update_targeting', { campaign_id: C, targeting_criteria: { include: { and } } });
    expect((await provider.previewWrite(change, guard)).review?.fields).toEqual([
      { label: 'Ages', before: ['25–34'], after: ['18–24', '55+'] }, { label: 'Company growth rate (%)', before: 'None', after: ['3–10', 'Up to 0'] }, { label: 'Company sizes', before: 'None', after: ['11–50'] },
    ]);
    expect(await provider.applyWrite(change, guard)).toMatchObject({ applied: true });
    expect(body(writes(calls)[0]!)).toEqual({ patch: { $set: { targetingCriteria: { include: { and }, exclude } } } });
    await expect(provider.previewWrite(op('linkedin_update_targeting', { campaign_id: C, targeting_criteria: { include: { and: [place, facet('ageRanges', 'urn:li:ageRange:(18,x)')] } } }), guard)).rejects.toThrow();
  });
  it('shows each changed condition when several use the same facet', async () => {
    const skills = (...ids: number[]) => ids.map(id => ({ or: { 'urn:li:adTargetingFacet:skills': [`urn:li:skill:${id}`] } })), place = { or: { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:101282230'] } };
    const { provider } = fixture(call => call.init.method !== 'GET' ? undefined : call.url.pathname.endsWith(`/adCampaigns/${C}`) ? { ...campaign, targetingCriteria: { include: { and: [place, ...skills(1, 2, 3, 4)] } } } : call.url.searchParams.get('q') === 'urns' ? { elements: [] } : undefined);
    const shown = async (...ids: number[]) => (await provider.previewWrite(op('linkedin_update_targeting', { campaign_id: C, targeting_criteria: { include: { and: [place, ...skills(...ids)] } } }), guard)).review?.fields;
    expect(await shown(1, 2, 5, 6)).toEqual([{ label: 'Skills (also required 2)', before: ['ID 3'], after: ['ID 5'] }, { label: 'Skills (also required 3)', before: ['ID 4'], after: ['ID 6'] }]);
    expect(await shown(1, 7, 3)).toEqual([{ label: 'Skills (also required)', before: ['ID 2'], after: ['ID 7'] }, { label: 'Skills (also required 3)', before: ['ID 4'], after: 'None' }]);
  });
  it.each([['a server error', 503], ['no connection', undefined]] as const)('asks to try again and keeps the approval when the names are missing for a moment: %s', async (_reason, status) => {
    let down = false;
    const { provider, calls } = fixture(call => {
      if (call.url.searchParams.get('q') !== 'urns') return undefined;
      if (down && !status) throw new TypeError('fetch failed');
      return down ? Response.json({ message: 'later' }, { status: status! }) : { elements: [{ urn: 'urn:li:geo:101282230', name: 'Germany' }, { urn: 'urn:li:geo:103883259', name: 'Austria' }] };
    });
    const dir = await mkdtemp(path.join(tmpdir(), 'linkedin-names-')); dirs.push(dir);
    const { registry, ctx } = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(dir, 'pending')), new AuditLog(path.join(dir, 'audit'))), providerModules: [{ provider, tools: linkedinTools(provider) }] });
    const input = { account_id: A, campaign_id: C, targeting_criteria: { include: { and: [{ or: { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:103883259'] } }] } } };
    const { pending_operation_id } = await registry.call('linkedin_update_targeting', input, ctx) as { pending_operation_id: string };
    down = true;
    await expect(registry.call('linkedin_update_targeting', { ...input, pending_operation_id }, ctx)).rejects.toThrow('Nothing was changed. Try again');
    await expect(registry.call('linkedin_update_targeting', input, ctx)).rejects.toThrow('Try again');
    expect(writes(calls)).toEqual([]);
    down = false;
    expect(await registry.call('linkedin_update_targeting', { ...input, pending_operation_id }, ctx)).toMatchObject({ applied: true });
  });
  it.each([403, 429])('still previews targeting when LinkedIn refuses to give names: HTTP %s', async status => {
    const { provider } = fixture(call => call.url.searchParams.get('q') === 'urns' ? Response.json({ message: 'denied' }, { status }) : undefined);
    const preview = await provider.previewWrite(op('linkedin_update_targeting', { campaign_id: C, targeting_criteria: { include: { and: [{ or: { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:103883259'] } }] } } }), guard);
    expect(preview.review?.fields).toEqual([{ label: 'Locations', before: ['ID 101282230'], after: ['ID 103883259'] }]);
  });
});

describe('LinkedIn campaign dates', () => {
  it('sends milliseconds, keeps the other date and warns that an ended campaign can spend again', async () => {
    const ended = { ...campaign, status: 'ACTIVE', runSchedule: { start: Date.parse('2026-01-01T00:00:00Z'), end: Date.parse('2026-02-01T00:00:00Z') } }, end = '2099-01-01T01:00:00+01:00';
    let current: Record<string, unknown> = ended;
    const { provider, calls } = fixture(call => {
      if (!call.url.pathname.endsWith(`/adCampaigns/${C}`)) return undefined;
      if (call.init.method === 'GET') return current;
      current = { ...current, ...body(call).patch.$set }; return new Response(null, { status: 204 });
    });
    const change = op('linkedin_set_campaign_schedule', { campaign_id: C, end_time: end }), preview = await provider.previewWrite(change, guard);
    expect(preview).toMatchObject({ summary: 'Change dates of LinkedIn campaign "Campaign"', budgetDeltas: [] });
    expect(preview.changes).toEqual([`~ campaign ${C} end_time 2026-02-01T00:00:00.000Z → 2099-01-01T00:00:00.000Z`, expect.stringMatching(/^! The campaign has ended but is still enabled/)]);
    expect((await provider.previewWrite(op('linkedin_update_campaign', { campaign_id: C, end_time: Date.parse(end) }), guard)).changes.at(-1)).toMatch(/restart delivery/);
    expect(writes(calls)).toHaveLength(0);
    expect(await provider.applyWrite(change, guard)).toMatchObject({ applied: true, resourceIds: [C] });
    expect(body(writes(calls)[0]!)).toEqual({ patch: { $set: { runSchedule: { start: ended.runSchedule.start, end: Date.parse(end) } } } });
  });
  it('refuses to remove the end, empty changes and dates in the wrong order', async () => {
    const { provider, calls } = fixture();
    for (const dates of [{ end_time: null }, {}, { end_time: '2020-01-01T00:00:00Z' }]) await expect(provider.previewWrite(op('linkedin_set_campaign_schedule', { campaign_id: C, ...dates }), guard)).rejects.toThrow();
    expect(writes(calls)).toHaveLength(0);
  });
});
