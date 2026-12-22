import 'server-only';
import postgres from 'postgres';
import { env } from '@/lib/env';

let client: ReturnType<typeof postgres> | undefined;

export function db() {
  client ??= postgres(env().SUPABASE_DB_URL, {
    max: 10,
    // A transaction pooler can stall when a second query is sent before
    // the first reply. Keep parallelism across sockets, not within one.
    max_pipeline: 1,
    idle_timeout: 20,
    connect_timeout: 10,
    queue_timeout: 10,
    query_timeout: 30,
    cancel_timeout: 5,
    prepare: false,
    // Type Date, boolean, Buffer and bigint parameters on the client, as
    // postgres 3 did. Version 4 leaves them to the server, which reads them as
    // text wherever a query does not fix the type (jsonb_build_object, select
    // lists, values lists), so a boolean would be stored as the string 'true'.
    infer: true,
    connection: { application_name: 'adport-cloud', role: env().ADPORT_DB_ROLE },
    // Transform SQL column names only. postgres.camel's value transform also
    // rewrites JSON object keys, which would corrupt snake_case policy data.
    transform: { column: postgres.camel.column },
  });
  return client;
}

export async function closeDbForTests(): Promise<void> {
  if (client) await client.end({ timeout: 2 });
  client = undefined;
}
