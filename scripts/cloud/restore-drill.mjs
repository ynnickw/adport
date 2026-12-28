// Runs only on the randomly named local integration stack. No remote URL or source dump is accepted.
export async function restoreDrill(command, project, verify) {
  if (!/^adport_ci_[a-f0-9]{12}$/.test(project)) throw new Error('Expected a disposable integration stack.');
  const run = (...args) => command('docker', ['exec', 'supabase_db_' + project, ...args]);
  const sql = (database, statement) => run('psql', '-X', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-Atc', statement);
  await sql('postgres', `
    insert into auth.users (id, email, email_confirmed_at, is_anonymous)
      values (gen_random_uuid(), 'restore-fixture@example.test', now(), false);
    select private.register_annual_contract(
      (select id from public.organization_groups where created_by =
        (select id from auth.users where email = 'restore-fixture@example.test')),
      'cus_recovery', 'price_recovery', 150, 40);
  `);
  await verify('seed', 'postgres');
  const started = Date.now();
  const archive = '/tmp/annual-recovery.dump';
  await run('pg_dump', '-U', 'postgres', '-Fc', '-f', archive, '-t', 'public.organization_groups',
    '-t', 'public.organization_subscriptions', '-t', 'private.annual_contracts',
    ...['auth.users', 'public.organizations', 'public.organization_memberships', 'public.connections', 'private.provider_credentials',
      'public.organization_ad_accounts', 'public.pending_operations', 'public.audit_events'].flatMap(name => ['-t', name]), 'postgres');
  await sql('postgres', 'create database annual_restore_fixture');
  const enums = await sql('postgres', `
    select format('create type %I.%I as enum (%s);', n.nspname,t.typname,string_agg(quote_literal(e.enumlabel),',' order by e.enumsortorder))
    from pg_type t join pg_namespace n on t.typnamespace=n.oid join pg_enum e on e.enumtypid=t.oid
    where n.nspname in ('public','private','auth') group by n.nspname,t.typname`);
  await sql('annual_restore_fixture', 'create schema private; create schema auth; ' + enums);
  // Restore data into a separate database. Production migrations and access policies are tested on the source stack.
  await run('pg_restore', '-U', 'postgres', '-d', 'annual_restore_fixture', '--exit-on-error', '--no-owner', '--no-acl',
    '--section=pre-data', '--section=data', archive);
  const count = await sql('annual_restore_fixture', `
    select count(*) from private.annual_contracts c
      join public.organization_groups g on g.id = c.organization_id
      join public.organization_subscriptions s on s.organization_id = g.id and s.provider_customer_id = c.customer_id
      where c.customer_id = 'cus_recovery' and c.price_id = 'price_recovery' and c.max_accounts = 150 and c.max_editors = 40
  `);
  if (count.trim() !== '1') throw new Error('Restored customer, subscription and contract did not match.');
  await verify('restored', 'annual_restore_fixture');
  console.log('Verified recovery of tenant data and billing in ' + (Date.now() - started) + 'ms.');
}
