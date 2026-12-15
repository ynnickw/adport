import postgres from 'postgres';
import { expect, it } from 'vitest';
import { db, closeDbForTests } from '@/lib/db';
import { isLocalAdportTestDatabase } from './local-adport-database';

it.runIf(process.env.ADPORT_CI_INTEGRATION === '1')('bounds pool waits and slow queries and recovers afterwards', async () => {
  const url = process.env.SUPABASE_DB_URL!;
  if (!isLocalAdportTestDatabase(new URL(url))) throw new Error('Disposable database required.');
  const { queue_timeout, query_timeout, cancel_timeout } = db().options;
  await closeDbForTests();
  expect({ queue_timeout, query_timeout, cancel_timeout }).toEqual({ queue_timeout: 10, query_timeout: 30, cancel_timeout: 5 });
  const sql = postgres(url, { max: 1, prepare: false, queue_timeout: 0.2, query_timeout: 0.5, cancel_timeout: 1 });
  try {
    const held = await sql.reserve();
    try {
      await expect(sql`select 1`).rejects.toMatchObject({ code: 'QUEUE_TIMEOUT' });
    } finally {
      held.release();
    }
    await expect(sql`select pg_sleep(3)`).rejects.toMatchObject({ code: 'QUERY_TIMEOUT' });
    expect(await sql`select 1 as ok`).toMatchObject([{ ok: 1 }]);
  } finally {
    await sql.end({ timeout: 1 });
  }
});
