import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MicrosoftAdsClient } from '../src/client.js';
import { HISTORY_COLUMNS } from '../src/history.js';
import { MicrosoftAdsProvider } from '../src/provider.js';
import { microsoftTools } from '../src/tools.js';

// Lines above the table, columns, item names, attributes and value formats: 189 rows of a live test account read on 2026-12-23.
// Names, IDs and addresses are replaced.
type Row = Record<string, string>;
const place = { EntityId: '30', EntityName: 'Shoes', CampaignId: '20', CampaignName: 'Spring', AdGroupId: '30', AdGroupName: 'Shoes' };
const row = (item: string, how: string, attribute: string, before: string, after: string, more: Row = {}): Row => ({ DateTime: '12/23/2026 09:15:00', ChangedBy: 'kim@example.com', Tool: 'Web client (manual)', ItemChanged: item, HowChanged: how, AttributeChanged: attribute, OldValue: before, NewValue: after, ...place, ...more });
const campaign = { EntityId: '20', EntityName: 'Spring', AdGroupId: '', AdGroupName: '' }, ad = { EntityId: '40', EntityName: '8192 | {Responsive search ad}' };
const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`;

function setup(rows: Row[] | undefined, head = 'DateTime') {
  const requests: Array<Record<string, any>> = [], provider = new MicrosoftAdsProvider(new MicrosoftAdsClient({ developerToken: 'd', clientId: 'c', refreshToken: 'r' }, undefined, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace(/^.*\/v13\//, '');
    if (url.host === 'login.microsoftonline.com') return Response.json({ access_token: 'token', expires_in: 3600 });
    if (url.host === 'download.example') {
      const top = ['Report Name: Change history', 'Time Zone: (GMT+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna', `Rows: ${rows!.length}`].map(quoted).join('\r\n');
      const table = [[head, ...HISTORY_COLUMNS.slice(1)], ...rows!.map(item => HISTORY_COLUMNS.map(name => item[name] ?? ''))].map(cells => cells.map(quoted).join(',')).join('\r\n');
      return new Response(zipSync({ 'report.csv': new TextEncoder().encode(`﻿${top}\r\n\r\n${table}\r\n`) }));
    }
    if (path === 'GenerateReport/Submit') requests.push((JSON.parse(String(init.body)) as { ReportRequest: Row }).ReportRequest);
    return Response.json({ 'User/Query': { User: { Id: '1' } }, 'Accounts/Search': { Accounts: [{ Id: '777', CurrencyCode: 'USD', ParentCustomerId: '9001' }] }, 'GenerateReport/Submit': { ReportRequestId: 'r1' }, 'GenerateReport/Poll': { ReportRequestStatus: { Status: 'Success', ReportDownloadUrl: rows ? 'https://download.example/report.zip' : null } } }[path]);
  }) as typeof fetch), { pollIntervalMs: 1 }), tool = microsoftTools(provider).find(item => item.name === 'microsoft_change_history')!;
  const run = async (input: Record<string, unknown> = {}) => { const result = await tool.handler(tool.input.parse({ account_id: '777', ...input }) as never, {} as never); expect(tool.output!.safeParse(result).success).toBe(true); return result as { changes: Row[]; next_cursor?: string } & Record<string, unknown>; };
  return { run, tool, requests };
}
const one = async (...rows: Row[]) => { const { changes } = await setup(rows).run(); expect(changes).toHaveLength(1); return changes[0]!; };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Microsoft change history', () => {
  it('names the person, the tool, the object and both values', async () => {
    const own = setup([row('Keyword', 'Changed', 'Bid', '0.1', '0.15', { EntityId: '50', EntityName: 'running shoes' })]);
    expect(await own.run()).toEqual({ time_zone: '(GMT+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna', since: '2026-12-16', until: '2026-12-23', truncated: false, changes: [
      { time: '2026-12-23 09:15', by: 'kim@example.com', with: 'Web client (manual)', change: 'Keyword changed: bid', object: 'keyword', id: '50', name: 'running shoes', campaign: 'Spring', ad_group: 'Shoes', before: '0.10 USD', after: '0.15 USD' }] });
    // It can already be tomorrow where the account is.
    expect(own.requests).toEqual([expect.objectContaining({ Type: 'SearchCampaignChangeHistoryReportRequest', ExcludeReportHeader: false, Columns: HISTORY_COLUMNS, Scope: { AccountIds: ['777'] }, Time: { CustomDateRangeStart: { Day: 16, Month: 12, Year: 2026 }, CustomDateRangeEnd: { Day: 24, Month: 12, Year: 2026 } } })]);
    expect(own.requests[0]).not.toHaveProperty('Aggregation');
    expect(own.tool.annotations).toMatchObject({ readOnly: true });
  });

  it('turns the many rows of a new ad into one line', async () => {
    const asset = (attribute: string, value: string) => row('Responsive search ad', 'Added', attribute, '', value, { ...ad, EntityName: value });
    expect(await one(asset('Headline', 'Shoes | Sale'), asset('Ad asset pin type', 'None'), row('Ad', 'Added', 'Final URL', '', 'https://example.com', ad), asset('Headline', 'Free returns'), asset('Description', 'Order today.'), row('Ad', 'Added', 'None', '', '{Responsive search ad}', ad)))
      .toEqual({ time: '2026-12-23 09:15', by: 'kim@example.com', with: 'Web client (manual)', change: 'Ad added', object: 'ad', id: '40', campaign: 'Spring', ad_group: 'Shoes', after: 'Headline: Shoes | Sale / Free returns; Final URL: https://example.com; Description: Order today.' });
  });

  it('shows a new headline of an existing ad as a change of the ad', async () => {
    const asset = { ...ad, EntityName: 'Free returns' };
    expect(await one(row('Responsive search ad', 'Removed', 'Headline', 'Sale', '', asset), row('Responsive search ad', 'Added', 'Headline', '', 'Free returns', asset))).toMatchObject({ change: 'Ad changed: headline', before: 'Sale', after: 'Free returns' });
  });

  it.each([
    [row('Campaign', 'Changed', 'Pause status', 'Not paused', 'Paused', campaign), { change: 'Campaign paused', name: 'Spring' }],
    [row('Ad group', 'Changed', 'Status', 'Paused', 'Active'), { change: 'Ad group enabled', name: 'Shoes', campaign: 'Spring' }],
    [row('Budget', 'Changed', 'Daily Budget amount', '1', '1.01', { EntityId: '60', EntityName: 'Shared', CampaignId: '', CampaignName: '', AdGroupId: '', AdGroupName: '' }), { change: 'Budget changed: daily budget amount', name: 'Shared', before: '1.00 USD', after: '1.01 USD' }],
    [row('Ad group', 'Changed', 'End date', '2050-01-01 23:59:59', '2027-01-12 23:59:59'), { before: '2050-01-01', after: '2027-01-12' }],
    [row('Ad group', 'Changed', 'Start date', '01/10/2027 00:00:00', '01/12/2027 00:00:00'), { before: '2027-01-10', after: '2027-01-12' }],
    [row('Campaign', 'Added', 'Distance', '', '20|kilometers|Berlin|0%', campaign), { change: 'Campaign changed: distance', after: '20 kilometers, Berlin, 0%' }],
    [row('Remarketing list targeting association', 'Changed', 'Bid adjustment', '0.00', '15.00', { EntityId: '70', EntityName: 'Buyers' }), { change: 'Remarketing list targeting association changed: bid adjustment', before: '0%', after: '15%' }],
    [row('Account', 'Changed', 'Financial status', 'No hold', 'Hold', { ChangedBy: 'Administrator', Tool: 'Other' }), { by: 'Microsoft', change: 'Account changed: financial status' }],
  ])('writes values the way people read them %#', async (event, expected) => { expect(await one(event)).toMatchObject(expected); });

  it.each(['Paused', 'Active'])('calls a new object with the status %s added', async status => {
    expect(await one(row('Ad group', 'Added', 'None', '', 'Shoes'), row('Ad group', 'Added', 'Status', '', status))).toMatchObject({ change: 'Ad group added', after: `Status: ${status}` });
  });

  it('keeps two changes of one setting in the same minute apart, and the newest state first', async () => {
    const bids = (from: string, to: string) => row('Ad group', 'Changed', 'Default bid', from, to);
    const { changes } = await setup([row('Ad group', 'Added', 'None', '', 'Shoes'), bids('1', '2'), bids('2', '3'), row('Ad group', 'Changed', 'Status', 'Active', 'Deleted'), row('Ad group', 'Changed', 'Status', 'Active', 'Paused', { DateTime: '12/22/2026 23:59:00' })]).run();
    expect(changes.map(change => [change.time, change.change, change.after])).toEqual([
      ['2026-12-23 09:15', 'Ad group removed', undefined], ['2026-12-23 09:15', 'Ad group changed: default bid', '2.00 USD'], ['2026-12-23 09:15', 'Ad group changed: default bid', '3.00 USD'], ['2026-12-23 09:15', 'Ad group added', undefined], ['2026-12-22 23:59', 'Ad group paused', 'Paused']]);
  });

  it('narrows the list to a campaign, an ad group or a kind', async () => {
    const own = setup([row('Campaign', 'Changed', 'Daily budget', '1', '2', campaign), row('Ad group', 'Added', 'Negative keyword', '', 'free'), row('Ad', 'Changed', 'Status', 'Active', 'Paused', ad), row('Campaign', 'Changed', 'Status', 'Active', 'Paused', { ...campaign, EntityId: '21', CampaignId: '21' }), row('Sitelink extension', 'Changed', 'Display text', 'A', 'B', { EntityId: '80', CampaignId: '' })]);
    const names = async (input: Record<string, unknown>) => (await own.run(input)).changes.map(change => change.object);
    expect(await names({ campaign_id: '20' })).toEqual(['ad', 'ad group', 'campaign']); expect(await names({ ad_group_id: '30', kind: 'ads' })).toEqual(['ad']);
    expect(await names({ kind: 'campaigns' })).toHaveLength(2); expect(await names({ kind: 'budget' })).toEqual(['campaign']); expect(await names({ kind: 'ad_groups' })).toEqual(['ad group']);
    expect(await names({ kind: 'keywords' })).toEqual(['ad group']); expect(await names({ kind: 'other' })).toEqual(['sitelink extension']);
    await expect(own.run({ campaign_id: '20', ad_group_id: '30' })).rejects.toThrow('Choose campaign_id or ad_group_id');
  });

  it('continues inside a minute without losing or repeating a change', async () => {
    const rows = Array.from({ length: 5 }, (_, index) => row('Keyword', 'Added', 'None', '', `shoe ${index}`, { EntityId: String(50 + index), EntityName: `shoe ${index}`, DateTime: index < 4 ? '12/23/2026 09:15:00' : '12/20/2026 08:00:00' })), own = setup(rows), seen: string[] = [];
    let cursor: string | undefined, pages = 0;
    do { const page = await own.run({ limit: 2, cursor }); seen.push(...page.changes.map(change => change.id!)); cursor = page.next_cursor; pages++; rows.unshift(row('Keyword', 'Added', 'None', '', 'late', { EntityId: `9${pages}`, DateTime: '12/23/2026 09:59:00' })); } while (cursor);
    expect(seen).toEqual(['50', '51', '52', '53', '54']); expect(pages).toBe(3);
    await expect(own.run({ cursor: 'something else' })).rejects.toThrow('does not belong to microsoft_change_history');
  });

  it('reads quiet periods, checks the dates and stops at a table it does not know', async () => {
    expect(await setup(undefined).run({ since: '2025-01-01', until: '2025-01-05' })).toEqual({ since: '2025-01-01', until: '2025-01-05', truncated: false, changes: [] });
    await expect(setup([]).run({ since: '2026-12-20', until: '2026-12-10' })).rejects.toThrow('since must not be after until');
    await expect(setup([], 'Date').run()).rejects.toThrow('cannot read');
  });

  it('accepts a day that has already started where the account is', async () => {
    vi.setSystemTime(new Date('2026-12-23T23:30:00Z'));
    const own = setup([row('Ad group', 'Added', 'None', '', 'Shoes', { DateTime: '12/24/2026 00:20:00' })]), day = { Day: 24, Month: 12, Year: 2026 };
    for (const input of [{ since: '2026-12-24' }, { since: '2026-12-24', until: '2026-12-24' }]) expect(await own.run(input)).toMatchObject({ since: '2026-12-24', until: '2026-12-24', changes: [{ time: '2026-12-24 00:20' }] });
    expect(own.requests.map(request => request.Time)).toEqual([0, 1].map(() => ({ CustomDateRangeStart: day, CustomDateRangeEnd: day })));
    await expect(own.run({ since: '2026-12-25' })).rejects.toThrow('in the future');
  });
});
