import { describe, expect, it } from 'vitest';
import { renameOnly, renamePreview } from '../src/rename.js';
import { fieldLabel, operationSummary, parseObservedChange, reportedValues, reviewWrite } from '../src/tools/review.js';
import type { WriteOperation, WritePreview } from '../src/provider.js';

const operation = (payload: Record<string, unknown> = {}): WriteOperation => ({ tool: 'google_api_update', provider: 'google', accountId: '123', kind: 'update', payload });
const plan = (extra: Partial<WritePreview> = {}): WritePreview => ({ summary: 'Update "Brand search"', changes: [], budgetDeltas: [], coercions: [], serverValidated: false, ...extra });

describe('shared guarded-write review', () => {
  it('preserves every operation in batch payloads, arbitrary fields, nulls, and booleans', () => {
    const review = reviewWrite(operation({ service: 'Campaigns', updates: [{ update: { name: 'First', enabled: false } }, { update: { name: 'Second', end_time: null } }] }), plan({ changes: ['~ Campaigns {"name":"First"}', '~ Campaigns {"name":"Second"}'] }));
    expect(review.fields).toEqual([{ label: 'Updates', after: [{ update: { name: 'First', enabled: false } }, { update: { name: 'Second', end_time: null } }] }]);
    expect(review.provider).toBe('google'); expect(review.accountId).toBe('123');
  });
  it('only reports observed previous values, never a before value inferred from inputs', () => {
    const review = reviewWrite(operation({ status: 'PAUSED', fields: { name: 'New name' } }), plan({ changes: ['~ campaign 456 status ENABLED → PAUSED'] }));
    expect(review.fields).toEqual([{ label: 'Status', before: 'ENABLED', after: 'PAUSED' }, { label: 'Name', after: 'New name' }]);
    const unknown = reviewWrite(operation({ status: 'PAUSED' }), plan({ changes: ['~ campaign 456 status → PAUSED'] }));
    expect(unknown.fields[0]).not.toHaveProperty('before');
  });
  it('turns field names into words and leaves names in quotes alone', () => {
    expect(fieldLabel('campaign 916866123 dailyBudget')).toBe('Campaign 916866123 daily budget');
    expect(fieldLabel('campaign 1 lifetime_spend_cap')).toBe('Campaign 1 lifetime spend cap');
    expect(fieldLabel('new campaign "DE_BrandSearch v1.2" dailyBudget')).toBe('New campaign "DE_BrandSearch v1.2" daily budget');
    expect(fieldLabel('finalURL')).toBe('Final URL');
  });

  it('uses the exact structured budget delta and avoids duplicate input amounts', () => {
    const review = reviewWrite(operation({ daily_budget_micros: 1000001 }), plan({ budgetDeltas: [{ target: 'Daily budget', currency: 'USD', fromMicros: 1000000, toMicros: 1000001 }] }));
    expect(review.fields).toEqual([{ label: 'Daily budget', format: 'money', currency: 'USD', before: 1000000, after: 1000001 }]);
  });
  it('does not present requested active statuses as effective when policy adjusted them, even in batches', () => {
    const review = reviewWrite({ ...operation({ status: 'ACTIVE', body: { campaigns: [{ name: 'A', Status: 'Active' }, { name: 'B', entity_status: 'ACTIVE' }] } }), kind: 'create' }, plan({ coercions: ['status coerced to PAUSED by policy'] }));
    expect(JSON.stringify(review.fields)).not.toContain('ACTIVE'); expect(JSON.stringify(review.fields)).not.toContain('Active');
    expect(JSON.stringify(review.fields)).toContain('A'); expect(JSON.stringify(review.fields)).toContain('B');
  });
  it('keeps destructive IDs visible, flags shared scope, and preserves provider-authored rich fields', () => {
    const review = reviewWrite({ ...operation({ object_id: '456' }), kind: 'remove' }, plan({ changes: ['! shared resource affects other campaigns'] }));
    expect(review.fields).toEqual([{ label: 'Object id', after: '456' }]); expect(review.notices).toHaveLength(1);
    expect(reviewWrite(operation(), plan({ review }))).toBe(review);
  });
  it('names the level and the deleted item, not its parent, for tools that cover several levels', () => {
    const remove = (tool: string, payload: Record<string, unknown>, extra: Partial<WritePreview>) => reviewWrite({ ...operation(payload), tool, provider: tool.split('_')[0]!, kind: 'remove' }, plan(extra));
    expect(remove('google_remove_entity', { entity: 'ad', resource_id: '9', ad_group_id: '8' }, { summary: 'Permanently delete Google Ads ad 9' }))
      .toMatchObject({ title: 'Remove ad', subject: 'Ad 9', fields: [{ label: 'Resource id', after: '9' }, { label: 'Ad group id', after: '8' }] });
    expect(remove('microsoft_delete_entity', { entity: 'ad_group', campaign_id: '7', ad_group_id: '8' }, { summary: 'Permanently delete Microsoft ad group 8 "Old"', changes: ['- ad group 8 "Old" (Paused)', '! All its ads and keywords are deleted too.'] }))
      .toMatchObject({ title: 'Delete ad group', subject: 'Old', notices: ['All its ads and keywords are deleted too.'] });
    expect(remove('snapchat_delete_entity', { entity: 'adsquads', resource_id: '9' }, { summary: 'Delete' })).toMatchObject({ title: 'Delete ad squad', subject: 'Ad squad 9' });
  });
  it('shows a rename as one field with the current name', () => {
    const rename = renamePreview({ provider: 'google', platform: 'Google Ads', label: 'campaign', id: '7', before: 'Old', name: 'New' });
    expect(reviewWrite({ ...operation({ campaign_id: '7', name: 'New' }), tool: 'campaign_rename' }, plan(rename)))
      .toMatchObject({ title: 'Rename campaign', subject: 'Old', fields: [{ label: 'Name', before: 'Old', after: 'New' }], notices: [] });
    expect(() => renamePreview({ provider: 'google', platform: 'Google Ads', label: 'campaign', id: '7', before: 'New', name: 'New' })).toThrow('already has this name');
    const names = { provider: 'x', platform: 'X', label: 'line item', id: '7', before: 'Old' };
    expect(renameOnly({ name: 'New', cpc_bid: undefined }, names).summary).toBe('Rename X line item "Old"');
    expect(renameOnly({ name: 'New', cpc_bid: 1 }, names)).toEqual({});
  });
  it('names a change in one sentence when its tool has no wording of its own', () => {
    const summary = (platform: string, tool: string, payload: Record<string, unknown> = {}, name?: unknown, count?: number) => operationSummary(platform, { tool, provider: tool.split('_')[0]!, accountId: '1', kind: /_create_/.test(tool) ? 'create' : 'update', payload }, name, count);
    expect(summary('TikTok', 'tiktok_create_ads', { name: 'Spring' })).toBe('Create TikTok ad "Spring"');
    expect(summary('TikTok', 'tiktok_create_ads', {}, 'Spring', 3)).toBe('Create 3 TikTok ads');
    expect(summary('Snapchat', 'snapchat_set_adsquad_bidding', {}, 'Winter')).toBe('Change bidding of Snapchat ad squad "Winter"');
    expect(summary('Reddit', 'reddit_archive_entity', { entity: 'ad_groups' }, 'Winter')).toBe('Archive Reddit ad group "Winter"');
    // An unknown name is left out, never replaced with the requested one.
    expect(summary('Pinterest', 'pinterest_update_ad', { name: 'New name' })).toBe('Update Pinterest ad');
  });
  it('compares reported JSON field by field and shows only what changes', () => {
    const fields = (change: string, payload = {}) => reviewWrite(operation(payload), plan({ changes: [change] })).fields;
    expect(fields('~ ad 1 {"name":"A → B","status":"ACTIVE","budget":{"mode":"DAY"}} → {"name":"A → B","status":"PAUSED","budget":{"mode":"TOTAL"}}'))
      .toEqual([{ label: 'Status', before: 'ACTIVE', after: 'PAUSED' }, { label: 'Budget mode', before: 'DAY', after: 'TOTAL' }]);
    expect(fields('~ ad 33 headlines ["Old"] → ["New","Newer"]', { headlines: ['New', 'Newer'] })).toEqual([{ label: 'Headlines', before: ['Old'], after: ['New', 'Newer'] }]);
    // JSON that cannot be compared never passes for a value. The request is shown instead.
    expect(fields('~ PATCH /ads/1 {"status":"PAUSED"}', { status: 'PAUSED' })).toEqual([{ label: 'Status', after: 'PAUSED' }]);
  });
  it('omits credentials in nested inputs and uses metadata for binary uploads', () => {
    const review = reviewWrite(operation({ access_token: 'do-not-show', expected_parent_hash: 'f'.repeat(64), body: { objects: [{ client_secret: 'secret', expected_snapshot_hash: '0'.repeat(64), name: 'A' }], content_base64: 'AAAA' } }), plan());
    expect(JSON.stringify(review)).not.toContain('do-not-show'); expect(JSON.stringify(review)).not.toContain('secret');
    expect(JSON.stringify(review)).not.toContain('f'.repeat(64)); expect(JSON.stringify(review)).not.toContain('0'.repeat(64)); expect(JSON.stringify(review)).toContain('A');
    expect(review.fields).toContainEqual({ label: 'Content base64', after: 'Attached content (4 characters)' });
  });
  it('keeps customer records and nested conversion identifiers out of fallback reviews', () => {
    const review = reviewWrite(operation({ records_sha256: ['a'.repeat(64), 'b'.repeat(64)], hashes: ['d'.repeat(64)], events: [{ event_name: 'purchase', user: { email: 'private@example.com', ip_address: '192.0.2.1' }, user_identifiers: [{ hashed_email: 'e'.repeat(64) }] }], body: { user_data: [['c'.repeat(64)]] } }), plan());
    for (const value of ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64), 'd'.repeat(64), 'e'.repeat(64), 'private@example.com', '192.0.2.1']) expect(JSON.stringify(review)).not.toContain(value);
    expect(review.fields).toContainEqual({ label: 'Records sha256', after: expect.stringMatching(/^Protected data \(2 records; SHA-256 [a-f0-9]{64}\)$/) });
    expect(JSON.stringify(review)).toContain('purchase');
  });
});

it('collects the current values that a plan reports, for the comparison before it applies', () => {
  expect(reportedValues(plan({ changes: ['~ campaign 1 status ACTIVE → PAUSED', '~ campaign 1 status ? → PAUSED', '+ ad "New"'] }))).toEqual(['ACTIVE']);
  expect(reportedValues(plan({ changes: ['~ campaign 1 status ACTIVE → PAUSED'], review: reviewWrite(operation(), plan()) }))).toEqual([]);
});

// The pre-hardening pattern, kept only as an oracle on short inputs: it is
// polynomial on long whitespace runs, so production parses observations
// without it.
const legacyObservation = /^~\s+.*?\b(status|configured_status|entity_status|operation_status|bidding_strategy|delivery|name|bid|cpc_bid_ceiling_micros|DailyBudget|dailyBudget\.value|value|startTime|endTime|start_time|end_time)\s*:?\s*(.*?)\s*→\s*(.+)$/i;
const legacyParse = (change: string) => {
  const match = change.match(legacyObservation);
  return match ? { key: match[1]!, before: match[2]!.trim(), after: match[3]!.trim() } : undefined;
};

describe('observed change parsing', () => {
  it('matches the legacy observation pattern on every single-line change', () => {
    const tokens = ['~', ' ', '  ', '\t', '\u00a0', ':', '::', '→', ' → ', 'status', 'STATUS', 'configured_status', 'bidding_strategy', 'bid', 'bids', 'name', 'names', 'DailyBudget', 'dailyBudget.value', 'value', 'startTime', 'end_time', 'cpc_bid_ceiling_micros', 'delivery', 'campaign', '456', 'x', '"', '.', '_', '-', '?', 'unknown', 'é', '{', '}'];
    let seed = 7;
    const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
    const cases = [
      '~ campaign 456 status ENABLED → PAUSED', '~ campaign 456 status → PAUSED', '~ Campaigns {"name":"First"}', '~ ad group 9 cpc_bid_ceiling_micros: 1000000 → 2000000',
      '~ budget dailyBudget.value: 10 → 20', '~ campaign "Spring status sale" name: Old → New → Newer', '~ status: unknown → ACTIVE', '~ status →', '~status: A → B', '~  bidding_strategy :  MAX_CLICKS  →  TARGET_CPA  ',
    ];
    const pick = (values: string[]) => values[next() % values.length]!;
    const some = (count: number) => Array.from({ length: next() % (count + 1) }, () => pick(tokens)).join('');
    for (let index = 0; index < 20_000; index++) {
      const start = pick(['~ ', '~ ', '~ ', '~\t', '~  ', '~', ' ~ ', '']);
      const key = pick(tokens.slice(9, 24));
      cases.push(`${start}${some(3)}${key}${some(3)}${next() % 5 ? pick(['→', ' → ', '→ ']) : ''}${some(3)}`);
    }
    for (const change of cases) expect(parseObservedChange(change), JSON.stringify(change)).toEqual(legacyParse(change));
  });
  it('parses long adversarial observations in linear time', () => {
    const inputs = [
      '~ ' + ' '.repeat(100_000), '~ status' + ' '.repeat(100_000) + 'x', '~ ' + 'status '.repeat(20_000),
      '~' + ' '.repeat(50_000) + 'status:' + ' '.repeat(50_000) + '→', '~ name: ' + 'a '.repeat(50_000) + '→ ' + ' '.repeat(50_000) + 'b',
    ];
    const started = performance.now();
    const parsed = inputs.map(parseObservedChange);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(parsed.slice(0, 4)).toEqual([undefined, undefined, undefined, undefined]);
    expect(parsed[4]).toEqual({ key: 'name', before: 'a '.repeat(50_000).trim(), after: 'b' });
    expect(reviewWrite(operation(), plan({ changes: inputs })).fields).toEqual([{ label: 'Name', before: 'a '.repeat(50_000).trim(), after: 'b' }]);
  });
});
