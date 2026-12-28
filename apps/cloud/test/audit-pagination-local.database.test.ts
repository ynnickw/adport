import { afterAll, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { decodeAuditCursor, listAuditEventPage } from '@/lib/runtime/audit-history';

const fixtureUrl = process.env.ADPORT_CI_INTEGRATION === '1' ? process.env.ADPORT_AUDIT_TEST_DATABASE_URL : undefined;
if (fixtureUrl && (!['localhost', '127.0.0.1'].includes(new URL(fixtureUrl).hostname) || new URL(fixtureUrl).pathname !== '/adport_audit_fixture')) {
  throw new Error('Audit fixture requires a dedicated local database.');
}
vi.mock('@/lib/db', () => ({ db: () => sql }));
const sql = fixtureUrl ? postgres(fixtureUrl, { prepare: false, transform: { column: postgres.camel.column } }) : undefined;
afterAll(async () => { await sql?.end(); });

it.skipIf(!sql)('walks the retained log without gaps, including microsecond ties and large identifiers', async () => {
  const project = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  await sql!`create table public.audit_events (
    id bigint primary key, organization_id uuid not null, event text not null,
    provider text not null default 'cloud', tool text not null default 'fixture',
    account_id text not null default 'test', summary text not null default 'Fixture',
    pending_id uuid, details jsonb, actor_user_id uuid, api_key_id uuid, created_at timestamptz not null
  )`;
  await sql!`create table public.profiles (user_id uuid primary key, display_name text not null)`;
  await sql!`create index audit_events_org_created_idx on public.audit_events (organization_id, created_at desc, id desc)`;
  await sql!`insert into public.audit_events (id, organization_id, event, created_at)
    select 9007199254740993::bigint + i, ${project}::uuid,
      case when i > 150 then 'applied' when i % 2 = 0 then 'connected' else 'validated' end,
      '2026-11-25T10:20:30.123456Z'::timestamptz - ((i / 2) * interval '1 microsecond')
    from generate_series(0, 219) i`;
  await sql!`insert into public.audit_events (id, organization_id, event, created_at) values (1, ${other}::uuid, 'applied', now())`;
  const expected = await sql!<{ id: string }[]>`select id::text from public.audit_events where organization_id = ${project} order by created_at desc, id desc`;
  const pages: string[][] = [];
  let page = await listAuditEventPage(project, 'all');
  expect(page.newerCursor).toBeUndefined();
  // Insert a newer row after the first page, like a concurrent client would.
  await sql!`insert into public.audit_events (id, organization_id, event, created_at) values (2, ${project}::uuid, 'connected', '2026-11-25T10:20:31Z')`;
  while (true) {
    pages.push(page.rows.map(row => row.id));
    if (!page.olderCursor) break;
    page = await listAuditEventPage(project, 'all', { direction: 'older', position: decodeAuditCursor(page.olderCursor, project, 'all')! });
  }
  expect(pages.map(rows => rows.length)).toEqual([50, 50, 50, 50, 20]);
  expect(pages.flat()).toEqual(expected.map(row => row.id));
  expect((await listAuditEventPage(project, 'all', { direction: 'newer', position: decodeAuditCursor(page.newerCursor, project, 'all')! })).rows.map(row => row.id)).toEqual(pages[3]);
  const applied = await listAuditEventPage(project, 'applied');
  expect(applied.rows).toHaveLength(50);
  expect(applied.rows.every(row => row.event === 'applied' && row.id !== '1')).toBe(true);
  const rest = await listAuditEventPage(project, 'applied', { direction: 'older', position: decodeAuditCursor(applied.olderCursor, project, 'applied')! });
  expect(rest.rows).toHaveLength(19);
  expect(rest.olderCursor).toBeUndefined();
  expect((await listAuditEventPage(project, 'admin')).rows.every(row => row.event === 'connected')).toBe(true);
  await sql!`insert into public.audit_events (id, organization_id, event, details, created_at) values
    (3, ${project}, 'note', '{"phase":"apply_started","outcome":"UNCONFIRMED"}', now()),
    (4, ${project}, 'note', '{"phase":"apply_failed","outcome":"UNCONFIRMED"}', now()),
    (5, ${project}, 'note', '{"phase":"apply_failed","outcome":"NOT_STARTED"}', now()),
    (6, ${other}, 'note', '{"phase":"apply_failed","outcome":"UNCONFIRMED"}', now())`;
  expect((await listAuditEventPage(project, 'unconfirmed')).rows).toMatchObject([{ id: '4', phase: 'apply_failed', outcome: 'UNCONFIRMED' }]);
  expect((await listAuditEventPage(project, 'admin')).rows.every(row => row.event === 'connected')).toBe(true);
  const pending = '33333333-3333-4333-8333-333333333333';
  await sql!`insert into public.audit_events (id, organization_id, event, pending_id, created_at) values
    (7, ${project}, 'validated', ${pending}, '2025-01-01'),
    (8, ${project}, 'applied', ${pending}, '2030-01-01'),
    (9, ${other}, 'applied', ${pending}, '2031-01-01')`;
  const grouped = await listAuditEventPage(project, 'all');
  expect(grouped.rows[0]).toMatchObject({ id: '8', steps: [{ event: 'validated' }, { event: 'applied' }] });
  // A set of changes is one entry. Its confirmed parts stay out of the list, its unconfirmed ones do not.
  const set = '44444444-4444-4444-8444-444444444444';
  await sql!`insert into public.audit_events (id, organization_id, event, pending_id, details, created_at) values
    (10, ${project}, 'validated', ${set}, null, '2032-01-01'),
    (11, ${project}, 'applied', ${set}, '{"change":1,"changes":3}', '2032-01-02'),
    (12, ${project}, 'applied', ${set}, '{"change":2,"changes":3}', '2032-01-03'),
    (13, ${project}, 'note', ${set}, '{"phase":"apply_failed","outcome":"UNCONFIRMED","change":3,"changes":3}', '2032-01-04'),
    (14, ${project}, 'applied', ${set}, '{"counts":{"applied":2,"failed":1,"not_attempted":0}}', '2032-01-05')`;
  expect((await listAuditEventPage(project, 'all')).rows[0]).toMatchObject({ id: '14', steps: [{ event: 'validated' }, { event: 'note', outcome: 'UNCONFIRMED' }, { event: 'applied' }] });
  expect((await listAuditEventPage(project, 'applied')).rows.slice(0, 2).map(row => row.id)).toEqual(['14', '8']);
  expect((await listAuditEventPage(project, 'unconfirmed')).rows.map(row => row.id)).toEqual(['13', '4']);
  // A change that started long ago and never got a result is unconfirmed. A running or finished one is not.
  const [cutOff, running, finished, partly] = ['5', '6', '7', '8'].map(digit => `${digit.repeat(8)}-5555-4555-8555-555555555555`) as [string, string, string, string];
  const started = '{"phase":"apply_started","outcome":"UNCONFIRMED"}';
  await sql!`insert into public.audit_events (id, organization_id, event, pending_id, details, created_at) values
    (15, ${project}, 'note', ${cutOff}, ${started}::text::jsonb, now() - interval '11 minutes'),
    (16, ${project}, 'note', ${running}, ${started}::text::jsonb, now() - interval '9 minutes'),
    (17, ${project}, 'note', ${finished}, ${started}::text::jsonb, now() - interval '12 minutes'),
    (18, ${project}, 'applied', ${finished}, null, now() - interval '11 minutes'),
    (19, ${project}, 'note', ${partly}, ${started}::text::jsonb, now() - interval '13 minutes'),
    (20, ${project}, 'applied', ${partly}, '{"change":1,"changes":3}', now() - interval '12 minutes')`;
  expect((await listAuditEventPage(project, 'unconfirmed')).rows.map(row => row.id)).toEqual(['13', '4', '15', '19']);
  const boundary = { direction: 'older' as const, position: { timestamp: '2026-01-01T00:00:00.000000Z', id: '1' } };
  expect((await listAuditEventPage(project, 'all', boundary)).rows).toHaveLength(0);
  expect((await listAuditEventPage(project, 'previews', boundary)).rows[0]?.id).toBe('7');
});
