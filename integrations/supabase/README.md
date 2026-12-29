# Adport for Supabase

Sync [Adport](https://adport.dev) account reports into your own Postgres database with a scheduled Edge Function. Each run upserts three completed dates so a retry replaces existing rows. Partial reports stop the batch. Reports include account identifiers and names.

## Install

1. Use a dedicated hosted Supabase project. Run [setup.sql](setup.sql) once in its SQL editor. Leave row level security enabled and keep the table restricted to the service role.
2. In the Edge Function secrets for that project, set `ADPORT_API_KEY` to a project key with only `tools:read`, set `ADPORT_SOURCE` to a stable project label and set `ADPORT_CRON_SECRET` to a fresh random 32-byte value encoded as hex. Store the same scheduler secret in Supabase Vault as `adport_cron`. Never share these values with clients. The function uses the runtime's default Supabase secret key or its legacy service role key.
3. From the Adport repository, deploy with Supabase CLI 3.6. Replace PROJECT_REF with the dedicated project reference. Keep JWT verification on.

```sh
cd integrations
supabase functions deploy adport-sync --remote=PROJECT_REF
```

## Schedule and verify

Use [Supabase Cron](https://supabase.com/docs/guides/functions/schedule-functions) with pg_net and Vault. This example uses the project's legacy anon JWT for gateway verification and a separate scheduler secret for authorization. Store the project URL without a trailing slash as `adport_project_url` and the legacy anon JWT as `adport_anon_jwt` in Vault. A publishable key is not a JWT.

Run the inner SELECT once before scheduling. Confirm an HTTP 200 and three days in the response via the pg_net response log. Verify the dates in the table. Schedule once per source and disable any previous Node scheduler for that source.

```sql
select cron.schedule('adport-daily', '15 13 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'adport_project_url')
      || '/functions/v1/adport-sync',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'adport_anon_jwt'),
      'x-adport-cron', (select decrypted_secret from vault.decrypted_secrets where name = 'adport_cron'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 145000
  );
$job$);

select source, day, synced_at from public.adport_daily order by day desc limit 3;
```

## Node scheduler

Use a dedicated hosted Supabase project. Run [setup.sql](setup.sql)
once in its SQL editor. The table has row-level security and no client policies.
Keep SUPABASE_SERVICE_ROLE_KEY (legacy service role JWT with broad project
access) on the server. Set SUPABASE_URL, ADPORT_API_KEY and ADPORT_SOURCE
(a unique stable label per Adport project). Schedule
`node integrations/supabase/sync.mjs` daily. Each run writes the last three
dates that have ended in every time zone and replaces rows that already exist.
Late conversions and a missed run are therefore corrected. Warnings or partial
results abort the sync.
The stored account report includes identifiers and names. Restrict access
and set retention to fit your data policy.

Inspect recent totals in the SQL editor.

```sql
select source, day, g->>'currency' as currency,
       g->'metrics'->>'spend' as spend, g->'metrics'->>'roas' as roas
from public.adport_daily
cross join lateral jsonb_array_elements(report->'summary'->'groups') g
order by day desc limit 30;
```

## Local verification

From `integrations`, run `node --test supabase/edge.test.mjs`. The tests use synthetic reports and no live credentials. The [Node scheduler](#node-scheduler) uses the same sync implementation.
