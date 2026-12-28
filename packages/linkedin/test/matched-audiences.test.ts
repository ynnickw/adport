import { describe, expect, it } from 'vitest';
import type { WriteOperation } from '@adport/core';
import { LINKEDIN_INTROSPECTION_URL, LinkedInAdsClient } from '../src/client.js';
import { LinkedInAdsProvider } from '../src/provider.js';
import { linkedinTools } from '../src/tools.js';

// Answers follow Ad Segments, DMP Segments and the Matched Audiences FAQ of Marketing 202608, read on 2026-12-24.
type Row = Record<string, any>;
const A = '551000001', C = '2001', account = `urn:li:sponsoredAccount:${A}`, guard = { forcePausedCreation: true }, LISTS = 'urn:li:adTargetingFacet:audienceMatchingSegments', VISITORS = 'urn:li:adTargetingFacet:dynamicSegments', GEO = { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:101282230'] };
const segments: Row[] = [
  { id: 1, name: 'Newsletter', account, type: 'MARKET_AUTOMATION', status: 'READY', approximateMemberCount: 1200 }, { id: 2, name: 'Pricing page', account, type: 'RETARGETING', status: 'BUILDING' },
  { id: 3, name: 'Old customers', account, type: 'BULK', status: 'EXPIRED' }, { id: 4, name: 'Few', account, type: 'BULK', status: 'READY', approximateMemberCount: 120 }, { id: 5, name: 'Foreign', account: 'urn:li:sponsoredAccount:9', type: 'BULK', status: 'READY' }, { id: 6, name: 'Broken', account, type: 'BULK', status: 'FAILED' },
];
const list = { id: 11204, name: 'Newsletter', account, type: 'USER', sourcePlatform: 'PARTNER_API', destinations: [{ destination: 'LINKEDIN', status: 'READY', destinationSegmentId: 'urn:li:adSegment:1', audienceSize: 1200 }] };
const campaign = { id: Number(C), account, name: 'Spring', status: 'PAUSED', campaignGroup: 'urn:li:sponsoredCampaignGroup:7', type: 'SPONSORED_UPDATES', targetingCriteria: { include: { and: [{ or: GEO }] } } };

function setup(options: { segments?: Row[]; campaigns?: Row[]; scope?: string; answer?: (method: string, path: string) => Response | undefined } = {}) {
  const calls: Array<{ method: string; url: URL; path: string; body?: Row }> = [], own = options.segments ?? segments.filter(value => value.account === account);
  const provider = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'token', ...(options.scope ? { clientId: 'app', clientSecret: 'secret' } : {}) }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    if (String(raw) === LINKEDIN_INTROSPECTION_URL) return Response.json({ active: true, scope: options.scope });
    const url = new URL(String(raw)), path = url.pathname.replace('/rest/', ''), method = init.method!, start = Number(url.searchParams.get('start') ?? 0), count = Number(url.searchParams.get('count') ?? 100);
    calls.push({ method, url, path, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const custom = options.answer?.(method, path); if (custom) return custom;
    const page = (rows: Row[]) => Response.json({ elements: rows.slice(start, start + count), paging: { start, count, links: [] } });
    if (method === 'DELETE' || method === 'POST') return new Response(null, { status: 204 });
    if (path === 'adSegments') return page(own);
    if (path === 'dmpSegments') return page([list]);
    if (path === 'dmpSegments/11204') return Response.json(list);
    if (path === `adAccounts/${A}`) return Response.json({ id: Number(A), name: 'Advertiser', currency: 'EUR', status: 'ACTIVE' });
    if (path === `adAccounts/${A}/adCampaignGroups/7`) return Response.json({ id: 7, account, name: 'Group', status: 'ACTIVE' });
    if (path === `adAccounts/${A}/adCampaigns`) return Response.json({ elements: options.campaigns ?? [campaign], metadata: {} });
    if (path === `adAccounts/${A}/adCampaigns/${C}`) return Response.json(campaign);
    const segment = segments.find(value => path === `adSegments/${value.id}`);
    return segment ? Response.json(segment) : Response.json({ status: 404, message: 'Not found' }, { status: 404 });
  }) as typeof fetch)), tools = linkedinTools(provider);
  const operation = (tool: string, payload: Row): WriteOperation => ({ provider: 'linkedin', accountId: A, tool, payload, kind: 'update' });
  const target = (criteria: Row) => provider.previewWrite(operation('linkedin_update_targeting', { campaign_id: C, targeting_criteria: criteria }), guard);
  return { provider, tools, calls, target, operation, writes: () => calls.filter(call => call.method !== 'GET') };
}
const using = (facet: string, id: number) => ({ include: { and: [{ or: GEO }, { or: { [facet]: [`urn:li:adSegment:${id}`] } }] } });

describe('LinkedIn matched audiences', () => {
  it('lists audiences with what other tools need', async () => {
    const own = setup(), result = await own.provider.matchedAudiences.list(A);
    expect(result.audiences.slice(0, 3)).toEqual([
      { name: 'Newsletter', type: 'List sent by a connected tool', status: 'READY', people: 1200, audience_id: '11204', targeting_facet: LISTS, targeting_urn: 'urn:li:adSegment:1' },
      { name: 'Pricing page', type: 'Retargeting', status: 'BUILDING', targeting_facet: VISITORS, targeting_urn: 'urn:li:adSegment:2' },
      { name: 'Old customers', type: 'List uploaded in Campaign Manager', status: 'EXPIRED', targeting_facet: LISTS, targeting_urn: 'urn:li:adSegment:3' },
    ]);
    expect(result.notes).toEqual([expect.stringContaining('no campaign has used for 90 days')]);
    expect(own.tools.find(tool => tool.name === 'linkedin_matched_audiences')!.output!.parse(result)).toEqual(result);
    expect(own.calls.find(call => call.path === 'adSegments')!.url.search).toContain(`q=accounts&accounts=List(urn%3Ali%3AsponsoredAccount%3A${A})&start=0&count=100`);
    expect(own.calls.find(call => call.path === 'dmpSegments')!.url.search).toContain(`q=account&account=urn%3Ali%3AsponsoredAccount%3A${A}&start=0&count=100`);
  });

  it('reads every page, and lists audiences without the permission for customer lists', async () => {
    const many = Array.from({ length: 230 }, (_, index) => ({ ...segments[1]!, id: index + 1 })), own = setup({ segments: many, answer: (_method, path) => path === 'dmpSegments' ? Response.json({ status: 403, message: 'Not enough permissions' }, { status: 403 }) : undefined }), result = await own.provider.matchedAudiences.list(A);
    expect(result.audiences).toHaveLength(230);
    expect(result.notes).toEqual([expect.stringContaining('rw_dmp_segments')]);
    const closed = setup({ answer: (_method, path) => /segments/i.test(path) ? Response.json({ status: 403, message: 'Not enough permissions' }, { status: 403 }) : undefined });
    await expect(closed.provider.matchedAudiences.list(A)).rejects.toThrow('no permission for customer lists (rw_dmp_segments)');
    await expect(closed.target(using(LISTS, 1))).rejects.toThrow('no permission for customer lists (rw_dmp_segments)');
    await expect(setup({ segments: [segments[4]!] }).provider.matchedAudiences.list(A)).rejects.toThrow('another ad account');
  });

  it('says when an account has more audiences or lists than it reads', async () => {
    const many = (length: number) => Array.from({ length }, (_, index) => ({ ...segments[1]!, id: index + 1 })), partial = [expect.stringContaining('only the first 5,000 audiences or lists')];
    const audiences = await setup({ segments: many(5200) }).provider.matchedAudiences.list(A);
    expect(audiences.audiences).toHaveLength(5000); expect(audiences.notes).toEqual(partial);
    expect((await setup({ segments: many(4950) }).provider.matchedAudiences.list(A)).notes).toBeUndefined();
    let next = 0; const endless = setup({ segments: many(1), answer: (_method, path) => path === 'dmpSegments' ? Response.json({ elements: Array.from({ length: 100 }, () => ({ ...list, id: ++next })) }) : undefined });
    expect((await endless.provider.matchedAudiences.list(A)).notes).toEqual(partial);
  });

  it('describes audiences in the targeting of a campaign', async () => {
    const own = setup(), preview = await own.target({ ...using(LISTS, 1), exclude: { or: { [VISITORS]: ['urn:li:adSegment:2'] } } });
    expect(preview.notes).toEqual(['Shows ads to audience "Newsletter" (ready, about 1,200 people).', 'Leaves out audience "Pricing page" (still being built).']);
    expect(preview.review?.fields).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Audiences', after: ['Newsletter'] }), expect.objectContaining({ label: 'Excluded retargeting audiences', after: ['Pricing page'] })]));
    expect((await own.target(using(LISTS, 4))).notes).toEqual(['Shows ads to audience "Few" (ready, about 120 people). LinkedIn needs at least 300 matched people to show ads.']);
    const create = (criteria: Row) => own.provider.previewWrite({ ...own.operation('linkedin_create_campaign', {
      campaign_group_id: '7', name: 'Customers', type: 'TEXT_AD', objective_type: 'WEBSITE_VISITS', cost_type: 'CPC', unit_cost_micros: 2_000_000, daily_budget_micros: 20_000_000, locale: { country: 'DE', language: 'de' }, targeting_criteria: criteria, status: 'PAUSED', non_political_consent: true,
    }), kind: 'create' }, guard);
    await expect(create(using(LISTS, 1))).resolves.toMatchObject({ notes: ['Shows ads to audience "Newsletter" (ready, about 1,200 people).'] });
    await expect(create(using(LISTS, 5))).rejects.toThrow('no audience urn:li:adSegment:5');
    expect(own.writes()).toEqual([]);
  });

  it.each([
    [using(LISTS, 5), 'no audience urn:li:adSegment:5'], [using(LISTS, 99), 'no audience urn:li:adSegment:99'], [using(LISTS, 2), `"Pricing page" belongs under ${VISITORS}`], [using(LISTS, 3), 'has deleted the people in the audience "Old customers"'], [using(LISTS, 6), 'Its status is FAILED'],
    [{ include: { and: [{ or: GEO }, { or: { [LISTS]: ['urn:li:dmpSegment:1'] } }] } }, /urn:li:dmpSegment:1|URN/],
  ])('refuses an audience that LinkedIn would not take %#', async (criteria, message) => {
    const own = setup();
    await expect(own.target(criteria)).rejects.toThrow(message);
    expect(own.writes()).toEqual([]);
  });

  it('deletes an audience and names the campaigns that use it', async () => {
    const used = { ...campaign, targetingCriteria: using(LISTS, 1) }, own = setup({ campaigns: [used, { ...campaign, id: 2002, name: 'Other' }] }), op = own.operation('linkedin_delete_matched_audience', { audience_id: '11204' }), preview = await own.provider.previewWrite(op, guard);
    expect(preview.review).toMatchObject({ title: 'Delete audience', subject: 'Newsletter', fields: [{ label: 'In the audience now', after: 'About 1,200 people' }, { label: 'Used by', after: '"Spring"' }] });
    await expect(own.provider.applyWrite(op, guard)).resolves.toEqual({ applied: true, resourceIds: ['11204'], details: { deletion: 'DELETED' } });
    expect(own.writes().map(({ method, path }) => [method, path])).toEqual([['DELETE', 'dmpSegments/11204']]);
    const active = setup({ campaigns: [{ ...used, status: 'ACTIVE' }] });
    await expect(active.provider.previewWrite(op, guard)).rejects.toThrow('Pause these first, or take the audience out of their targeting: "Spring".');
    await expect(setup({ scope: 'rw_ads' }).provider.previewWrite(op, guard)).rejects.toThrow('no permission for customer lists (rw_dmp_segments)');
    const refused = setup({ answer: method => method === 'DELETE' ? Response.json({ status: 400, message: 'Segment is in use' }, { status: 400 }) : undefined });
    await expect(refused.provider.applyWrite(op, guard)).rejects.toThrow('a predictive audience is built from it');
  });
});
