import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { LinkedInAdsClient } from '../src/client.js';
import { LinkedInAdsProvider } from '../src/provider.js';
import { NON_POLITICAL_CONSENT } from '../src/schemas.js';
import { linkedinTools } from '../src/tools.js';

const dirs: string[] = [];
// Shapes from LinkedIn's docs create-and-manage-campaigns, create-and-manage-creatives, document-ads and spotlight-ads, read on 2026-12-26.
type Row = Record<string, any>;
const A = '551000001', AU = `urn:li:sponsoredAccount:${A}`, DAY = 86_400_000, NOW = Date.parse('2026-12-26T10:00:00Z');
const targetingCriteria = { include: { and: [{ or: { 'urn:li:adTargetingFacet:locations': ['urn:li:geo:103644278'] } }] } };
const campaign: Row = {
  id: 101, account: AU, name: 'Summer', campaignGroup: 'urn:li:sponsoredCampaignGroup:77', status: 'ACTIVE', type: 'SPONSORED_UPDATES', objectiveType: 'WEBSITE_VISIT', format: 'STANDARD_UPDATE', costType: 'CPC', unitCost: { amount: '4.5', currencyCode: 'EUR' }, optimizationTargetType: 'NONE',
  dailyBudget: { amount: '25', currencyCode: 'EUR' }, locale: { country: 'DE', language: 'de' }, targetingCriteria, associatedEntity: 'urn:li:organization:9', audienceExpansionEnabled: false, offsiteDeliveryEnabled: true, offsitePreferences: { iabCategories: { exclude: ['urn:li:iabCategory:IAB20'], include: [] } },
  connectedTelevisionOnly: false, creativeSelection: 'OPTIMIZED', politicalIntent: 'NOT_POLITICAL', runSchedule: { start: NOW - 30 * DAY, end: NOW + 30 * DAY }, test: false, servingStatuses: ['RUNNABLE'], version: { versionTag: '4' }, changeAuditStamps: { created: { time: 1 } },
};
const other: Row = { ...campaign, id: 102, name: 'Clips', format: 'SINGLE_VIDEO' };
const group: Row = { id: 77, account: AU, name: 'Always on', status: 'ACTIVE' };
const creative = (id: number, more: Row): Row => ({ id: `urn:li:sponsoredCreative:${id}`, account: AU, campaign: 'urn:li:sponsoredCampaign:101', intendedStatus: 'ACTIVE', isServing: true, review: { status: 'APPROVED' }, createdAt: 1, ...more });
const post = creative(1, { name: 'Post ad', content: { reference: 'urn:li:share:555' } }), text = creative(2, { intendedStatus: 'PAUSED', content: { textAd: { headline: 'Fast', description: 'Try it', landingPage: 'https://acme.com', image: 'urn:li:image:C4E' } } });

async function setup(change: { campaign?: Row; group?: Row; account?: Row; ads?: Row[]; conversions?: string[] | null; link?: number } = {}) {
  const writes: Array<[string, string, Row]> = [], ads = change.ads ?? [post, text], own = { ...campaign, ...change.campaign };
  let next = 900;
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input)), route = decodeURIComponent(url.pathname.replace('/rest/', '')), headers = new Headers(init.headers);
    expect(headers.get('linkedin-version')).toBe('202608');
    if (init.method !== 'GET') {
      writes.push([init.method!, route, JSON.parse(String(init.body))]);
      if (init.method === 'PUT') return new Response(null, { status: change.link ?? 204 });
      return new Response(null, { status: 201, headers: { 'x-restli-id': route.endsWith('/creatives') ? `urn:li:sponsoredCreative:${++next}` : '900' } });
    }
    if (route === `adAccounts/${A}`) return Response.json({ id: Number(A), name: 'Acme', currency: 'EUR', status: 'ACTIVE', ...change.account });
    if (route === `adAccounts/${A}/adCampaigns/101`) return Response.json(own);
    if (route === `adAccounts/${A}/adCampaigns/102`) return Response.json(other);
    if (route === `adAccounts/${A}/adCampaignGroups/77`) return Response.json({ ...group, ...change.group });
    if (route === 'campaignConversions') { const found = change.conversions === undefined ? ['31'] : change.conversions; return found ? Response.json({ elements: found.map(id => ({ campaign: 'urn:li:sponsoredCampaign:101', conversion: `urn:lla:llaPartnerConversion:${id}` })), paging: { start: 0, count: 100, total: found.length } }) : Response.json({ message: 'no' }, { status: 403 }); }
    if (route === `adAccounts/${A}/creatives`) { expect(decodeURIComponent(url.search)).toContain('intendedStatuses=List(ACTIVE,PAUSED,DRAFT)'); return Response.json({ elements: ads }); }
    const one = ads.find(ad => route === `adAccounts/${A}/creatives/${ad.id}`);
    return one ? Response.json(one) : Response.json({ message: 'not found' }, { status: 404 });
  }) as unknown as typeof fetch;
  const provider = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'token' }, fetchImpl)), dir = await mkdtemp(path.join(tmpdir(), 'adport-linkedin-copies-'));
  dirs.push(dir);
  const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(dir, 'pending')), new AuditLog(path.join(dir, 'audit'))), providerModules: [{ provider, tools: linkedinTools(provider) }] });
  const call = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'linkedin', account_id: A, ...input }, runtime.ctx) as Promise<Row>;
  return { call, writes, run: async (tool: string, input: Row) => call(tool, { ...input, pending_operation_id: (await call(tool, input)).pending_operation_id }), notices: async (tool: string, input: Row) => (await call(tool, input)).preview.review.notices.join('\n') as string };
}

const { id: _id, account: _account, name: _name, status: _status, runSchedule: _dates, test: _test, servingStatuses: _serving, version: _version, changeAuditStamps: _stamps, ...writable } = campaign;
const copy = { campaign_id: '101', name: 'Copy' }, soon = NOW + 5 * 60_000;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('copies on LinkedIn', () => {
  it('shows a campaign copy with the political statement first and sends nothing', async () => {
    const own = await setup(), { preview } = await own.call('campaign_duplicate', copy);
    expect(own.writes).toEqual([]);
    expect(preview.budgetDeltas).toEqual([{ target: 'new campaign "Copy" daily budget', kind: 'daily', toMicros: 25_000_000, currency: 'EUR' }, { target: 'new campaign "Copy" bid', kind: 'bid', toMicros: 4_500_000, currency: 'EUR' }]);
    expect(preview.review.notices.join()).toContain(NON_POLITICAL_CONSENT);
    expect(preview.review.notices.join()).toContain('same post or message');
    expect(preview.review.notices.join()).not.toContain('Not copied');
    expect(await own.notices('campaign_duplicate', { ...copy, include: 'ad_groups' })).toContain('settings of the campaign and nothing inside');
  });

  it('creates the campaign paused in the same group, links its conversions, then adds the ads', async () => {
    const own = await setup(), { result } = await own.run('campaign_duplicate', copy);
    expect(own.writes).toEqual([
      ['POST', `adAccounts/${A}/adCampaigns`, { ...writable, account: AU, name: 'Copy', status: 'PAUSED', runSchedule: { start: soon, end: NOW + 30 * DAY } }],
      ['PUT', 'campaignConversions/(campaign:urn:li:sponsoredCampaign:900,conversion:urn:lla:llaPartnerConversion:31)', { campaign: 'urn:li:sponsoredCampaign:900', conversion: 'urn:lla:llaPartnerConversion:31' }],
      ['POST', `adAccounts/${A}/creatives`, { campaign: 'urn:li:sponsoredCampaign:900', intendedStatus: 'ACTIVE', name: 'Post ad', content: { reference: 'urn:li:share:555' } }],
      ['POST', `adAccounts/${A}/creatives`, { campaign: 'urn:li:sponsoredCampaign:900', intendedStatus: 'PAUSED', content: { textAd: { headline: 'Fast', description: 'Try it', landingPage: 'https://acme.com', image: 'urn:li:image:C4E' } } }],
    ]);
    expect(result.resourceIds).toEqual(['900', 'urn:li:sponsoredCreative:901', 'urn:li:sponsoredCreative:902']);
    expect(result.warnings).toBeUndefined();
  });

  it('takes other dates and stops when a conversion cannot be linked', async () => {
    const own = await setup({ link: 500 });
    await expect(own.run('campaign_duplicate', { ...copy, start_time: '2027-01-05T08:00:00Z', end_time: null })).rejects.toThrow('campaign 900 is paused, but conversion 31 could not be linked');
    expect(own.writes[0]![2].runSchedule).toEqual({ start: Date.parse('2027-01-05T08:00:00Z') });
    expect(own.writes).toHaveLength(2);
  });

  it('keeps drafts as drafts and lead forms on their ads', async () => {
    const form = { destination: 'urn:li:adForm:12', label: 'SIGN_UP' }, own = await setup({ campaign: { status: 'DRAFT', objectiveType: 'LEAD_GENERATION' }, conversions: [], ads: [creative(1, { name: 'Lead', intendedStatus: 'DRAFT', content: { reference: 'urn:li:ugcPost:5' }, leadgenCallToAction: form }), creative(3, { name: 'PDF', content: { documentAd: { reference: 'urn:li:share:6' } }, leadgenCallToAction: form })] });
    const notices = await own.notices('campaign_duplicate', copy);
    expect(notices).toContain('the copy is a draft too');
    expect(notices).toContain('Ad "PDF" is not copied. LinkedIn does not allow the same document');
    await own.run('campaign_duplicate', copy);
    expect(own.writes.map(([, , body]) => body.status ?? body.intendedStatus)).toEqual(['DRAFT', 'DRAFT']);
    expect(own.writes[1]![2]).toMatchObject({ content: { reference: 'urn:li:ugcPost:5' }, leadgenCallToAction: form });
  });

  it('uses the budget of a group that shares it and names what it cannot take over', async () => {
    const own = await setup({ conversions: null, campaign: { optimizationTargetType: 'MAX_CLICK', pacingStrategy: 'LIFETIME', newSetting: 'X', offsitePreferences: { publisherRestrictionFiles: { exclude: ['urn:li:adPublisherFile:1'] } } }, group: { budgetOptimization: { budgetOptimizationStrategy: 'DYNAMIC' }, dailyBudget: { amount: '90', currencyCode: 'EUR' }, runSchedule: { start: 1, end: NOW - 1 } }, ads: [creative(4, { name: 'New kind', content: { hologramAd: { a: 1 } } })] });
    const { preview } = await own.call('campaign_duplicate', copy), notices = preview.review.notices.join('\n');
    expect(preview.budgetDeltas).toEqual([]);
    for (const part of ['shares the budget of campaign group "Always on"', 'has ended', 'did not show which conversions', 'lists of websites and apps', 'Not copied: newSetting.', 'Ad "New kind" is not copied. LinkedIn\'s API cannot create this kind of ad (hologramAd).']) expect(notices).toContain(part);
    await own.run('campaign_duplicate', copy);
    expect(own.writes).toHaveLength(1);
    for (const key of ['dailyBudget', 'pacingStrategy', 'newSetting', 'conversions']) expect(own.writes[0]![2]).not.toHaveProperty(key);
  });

  it('copies one ad as paused, also by its short ID, and checks the new campaign', async () => {
    const own = await setup();
    await own.run('ad_duplicate', { ad_id: post.id });
    await own.run('ad_duplicate', { ad_id: '1', name: 'Second' });
    expect(own.writes).toEqual(['Post ad - Copy', 'Second'].map(name => ['POST', `adAccounts/${A}/creatives`, { campaign: 'urn:li:sponsoredCampaign:101', intendedStatus: 'PAUSED', name, content: { reference: 'urn:li:share:555' } }]));
    expect(await own.notices('ad_duplicate', { ad_id: post.id })).toContain(NON_POLITICAL_CONSENT);
    await expect(own.call('ad_duplicate', { ad_id: post.id, to_campaign_id: '102' })).rejects.toThrow('"Clips" takes another ad format');
  });

  it('takes a new end date for a total budget without one', async () => {
    const own = await setup({ campaign: { dailyBudget: undefined, totalBudget: { amount: '500', currencyCode: 'EUR' }, runSchedule: { start: 1 } } });
    await own.run('campaign_duplicate', { ...copy, include: 'nothing', end_time: '2027-03-01T00:00:00Z' });
    expect(own.writes[0]![2]).toMatchObject({ totalBudget: { amount: '500' }, runSchedule: { start: soon, end: Date.parse('2027-03-01T00:00:00Z') } });
  });

  it('refuses what cannot be copied before approval', async () => {
    const refused = async (change: Parameters<typeof setup>[0], reason: string, tool = 'campaign_duplicate', input: Row = copy) => { const own = await setup(change); await expect(own.call(tool, input)).rejects.toThrow(reason); expect(own.writes).toEqual([]); };
    await refused({ campaign: { account: 'urn:li:sponsoredAccount:2' } }, 'account/ID mismatch');
    await refused({ campaign: { status: 'ARCHIVED' } }, 'archived or deleted');
    await refused({ campaign: { politicalIntent: 'POLITICAL' } }, 'political campaign');
    await refused({ campaign: { politicalIntent: undefined } }, 'does not say');
    await refused({ campaign: { targetingCriteria: undefined } }, 'old kind of targeting');
    await refused({ campaign: { dailyBudget: undefined } }, 'did not return a budget');
    await refused({ campaign: { dailyBudget: undefined, totalBudget: { amount: '500', currencyCode: 'EUR' }, runSchedule: { start: 1 } } }, 'needs an end date');
    await refused({ campaign: { dailyBudget: undefined, totalBudget: { amount: '500', currencyCode: 'EUR' } } }, 'needs an end date', 'campaign_duplicate', { ...copy, end_time: null });
    await refused({}, 'campaign names of up to 200 characters', 'campaign_duplicate', { ...copy, name: 'x'.repeat(201) });
    await refused({}, 'ad names of up to 200 characters', 'ad_duplicate', { ad_id: post.id, name: 'x'.repeat(201) });
    await refused({ group: { status: 'ARCHIVED' } }, 'takes no new campaign');
    await refused({ group: { buyingType: 'RESERVATION' } }, 'reserved ad space');
    await refused({ ads: [{ ...post, intendedStatus: 'REMOVED' }] }, 'archived or deleted', 'ad_duplicate', { ad_id: post.id });
    await refused({ ads: [{ ...post, account: 'urn:li:sponsoredAccount:2' }] }, 'mismatch', 'ad_duplicate', { ad_id: post.id });
  });
});
