import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import AuditPage from '@/app/dashboard/audit/page';
import { decodeAuditCursor, encodeAuditCursor, listAuditEventPage } from '@/lib/runtime/audit-history';

const project = 'project-a';
const position = { timestamp: '2026-11-25T10:20:30.123456Z', id: '9007199254740993' };
vi.mock('@/lib/auth/dashboard-tenant', () => ({ requireDashboardTenant: async () => ({ organizationId: 'project-a' }) }));
vi.mock('@/lib/runtime/audit-history', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/runtime/audit-history')>(), listAuditEventPage: vi.fn() }));

const query = vi.mocked(listAuditEventPage);
const draw = async (params: Record<string, string | string[] | undefined>) => renderToStaticMarkup(await AuditPage({ searchParams: Promise.resolve(params) }));
beforeEach(() => query.mockReset());

it('uses lossless and project-and-filter-bound cursor positions', () => {
  const token = encodeAuditCursor(project, 'applied', position);
  expect(decodeAuditCursor(token, project, 'applied')).toEqual(position);
  expect(decodeAuditCursor(token, 'project-b', 'applied')).toBeUndefined();
  expect(decodeAuditCursor(token, project, 'all')).toBeUndefined();
  const invalid = [
    { ...position, id: '9223372036854775808' },
    { ...position, timestamp: '2026-02-30T00:00:00.000000Z' },
    { ...position, timestamp: 'not-a-date' },
  ];
  for (const locator of invalid) expect(decodeAuditCursor(encodeAuditCursor(project, 'applied', locator), project, 'applied')).toBeUndefined();
});

it('keeps the active filter on both page links but resets it when switching filters', async () => {
  const token = encodeAuditCursor(project, 'applied', position);
  query.mockResolvedValue({ rows: [{ ...position, createdAt: new Date(position.timestamp), cursorTimestamp: position.timestamp, provider: 'cloud', event: 'applied', tool: 'tool', accountId: 'test', summary: 'Change applied', actorUserId: null, actorName: null, apiKeyId: null }], newerCursor: 'newer-token', olderCursor: 'older-token' });
  const html = await draw({ show: 'applied', older: token });
  expect(query).toHaveBeenCalledWith(project, 'applied', { direction: 'older', position });
  expect(html).toContain('show=applied&amp;older=older-token');
  expect(html).toContain('show=applied&amp;newer=newer-token');
  expect(html).toContain('href="/dashboard/audit?show=rejected"');
});

it('recovers gracefully when older events are no longer retained', async () => {
  const token = encodeAuditCursor(project, 'rejected', position);
  query.mockResolvedValue({ rows: [], newerCursor: undefined, olderCursor: undefined });
  const html = await draw({ show: 'rejected', older: token });
  expect(html).toContain('No events on this page');
  expect(html).toContain('href="/dashboard/audit?show=rejected">Back to latest');
});

it.each(['invalid', 'ambiguous', 'other project', 'repeated'])('starts at latest for an %s cursor', async kind => {
  query.mockResolvedValue({ rows: [], newerCursor: undefined, olderCursor: undefined });
  const token = encodeAuditCursor(kind === 'other project' ? 'project-b' : project, 'all', position);
  await draw(kind === 'ambiguous' ? { older: token, newer: token } : { older: kind === 'repeated' ? [token, token] : kind === 'invalid' ? 'invalid' : token });
  expect(query).toHaveBeenCalledWith(project, 'all', undefined);
});

it('names the teammate behind an entry and its steps', async () => {
  const time = position.timestamp;
  query.mockResolvedValue({ rows: [{ ...position, createdAt: new Date(time), cursorTimestamp: time, provider: 'google', event: 'applied', tool: 'tool', accountId: 'test',
    summary: 'Change applied', actorUserId: 'someone', actorName: 'Anna Example', apiKeyId: null, steps: [
      { event: 'validated', phase: null, outcome: null, time, summary: 'Previewed', actor: 'other', name: 'Ben Example', key: false },
      { event: 'applied', phase: null, outcome: null, time, summary: 'Applied', actor: 'someone', name: 'Anna Example', key: false },
    ] }], newerCursor: undefined, olderCursor: undefined });
  const html = await draw({});
  expect(html).toContain('<span class="history-actor">Anna Example</span>');
  expect(html).toContain('Ben Example');
  expect(html).not.toContain('Teammate');
});

it('says a change in plain words and keeps what was recorded in the details', async () => {
  const recorded = 'Create SEARCH campaign "BLACK FRIDAY" (PAUSED), daily budget 40000000 micros', member = 'Invited jo_ann@example.test';
  const row = { createdAt: new Date(position.timestamp), cursorTimestamp: position.timestamp, tool: 'tool', accountId: 'test', actorUserId: null, actorName: null, apiKeyId: null };
  query.mockResolvedValue({ rows: [{ ...row, id: '1', provider: 'google', event: 'applied', summary: recorded }, { ...row, id: '2', provider: 'cloud', event: 'member_invited', summary: member }], newerCursor: undefined, olderCursor: undefined });
  const html = (await draw({})).replaceAll('&quot;', '"');
  expect(html).toContain('Create search campaign "BLACK FRIDAY" (paused), daily budget 40<');
  expect(html).toContain(`<dt>Recorded as</dt><dd>${recorded}</dd>`);
  expect(html).toContain(`>${member}<`);
  expect(html.match(/Recorded as/g)).toHaveLength(1);
});

it('distinguishes provider attempts and invitation acceptance without exposing raw details', async () => {
  const base = { createdAt: new Date(position.timestamp), cursorTimestamp: position.timestamp, provider: 'google', event: 'note', tool: 'google_add_keywords', accountId: 'test', summary: 'Fixture', actorUserId: null, actorName: null, apiKeyId: null };
  query.mockResolvedValue({ rows: [
    { ...base, id: '1', createdAt: new Date(), phase: 'apply_started', outcome: 'UNCONFIRMED' },
    { ...base, id: '2', phase: 'apply_failed', outcome: 'UNCONFIRMED' },
    { ...base, id: '3', phase: 'apply_failed', outcome: 'NOT_STARTED' },
    { ...base, id: '4', provider: 'cloud', event: 'member_role_updated', tool: 'organization_invitation_accept' },
  ], olderCursor: undefined, newerCursor: undefined });
  const html = await draw({});
  for (const label of ['Approval used', 'Unconfirmed', 'Not started', 'Invitation accepted']) expect(html).toContain('>' + label + '</span>');
  expect(html).not.toContain('apply_failed');
  const started = { event: 'note', phase: 'apply_started', outcome: 'UNCONFIRMED', time: position.timestamp, summary: 'Started', actor: null, name: null, key: false };
  query.mockResolvedValue({ rows: [{ ...base, id: '5', phase: 'apply_started', outcome: 'UNCONFIRMED', steps: [{ ...started, event: 'validated', phase: null, outcome: null }, started] },
    { ...base, id: '6', event: 'applied', steps: [started, { ...started, event: 'applied', phase: null, outcome: null }] }], olderCursor: undefined, newerCursor: undefined });
  const cutOff = await draw({});
  expect(cutOff.match(/>Unconfirmed<\/span>/g)).toHaveLength(2);
  expect(cutOff.match(/>Approval used<\/span>/g)).toHaveLength(1);
  expect(await draw({ show: 'unconfirmed' })).toContain('Check the affected account before retrying');
  expect(query).toHaveBeenLastCalledWith(project, 'unconfirmed', undefined);
});
