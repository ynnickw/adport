// Runs only on the randomly named local integration stack. No remote URL or source dump is accepted.
export function restoreDrill(command, project) {
  if (!/^adport_ci_[a-f0-9]{12}$/.test(project)) throw new Error('Expected a disposable integration stack.');
  const run = (...args) => command('docker', ['exec', 'supabase_db_' + project, ...args]);
  const sql = (database, statement) => run('psql', '-X', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-Atc', statement);
  sql('postgres', `
    insert into auth.users (id, email, email_confirmed_at, is_anonymous)
      values (gen_random_uuid(), 'restore-fixture@example.test', now(), false);
    select private.register_annual_contract(
      (select id from public.organization_groups where created_by =
        (select id from auth.users where email = 'restore-fixture@example.test')),
      'cus_recovery', 'price_recovery', 150, 40);
  `);
  const archive = '/tmp/annual-recovery.dump';
  run('pg_dump', '-U', 'postgres', '-Fc', '-f', archive, '-t', 'public.organization_groups',
    '-t', 'public.organization_subscriptions', '-t', 'private.annual_contracts', 'postgres');
  sql('postgres', 'create database annual_restore_fixture');
  const plans = sql('postgres', "select string_agg(quote_literal(p::text), ',') from unnest(enum_range(null::public.cloud_plan)) p").trim();
  sql('annual_restore_fixture', 'create schema private; create type public.cloud_plan as enum (' + plans + ')');
  // The scoped archive intentionally excludes auth, projects and triggers. Test data recovery only.
  run('pg_restore', '-U', 'postgres', '-d', 'annual_restore_fixture', '--exit-on-error', '--no-owner', '--no-acl',
    '--section=pre-data', '--section=data', archive);
  const count = sql('annual_restore_fixture', `
    select count(*) from private.annual_contracts c
      join public.organization_groups g on g.id = c.organization_id
      join public.organization_subscriptions s on s.organization_id = g.id and s.provider_customer_id = c.customer_id
      where c.customer_id = 'cus_recovery' and c.price_id = 'price_recovery' and c.max_accounts = 150 and c.max_editors = 40
  `);
  if (count.trim() !== '1') throw new Error('Restored customer, subscription and contract did not match.');
  console.log('Verified a synthetic annual agreement in a separate restored database.');
}
