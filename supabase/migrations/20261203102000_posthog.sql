-- PostHog projects use the existing credential vault, account selection, reporting profiles and hosted OAuth transactions.
-- Each provider check gains 'posthog' in place rather than being restated, so provider
-- migrations developed in parallel compose in any order.
set local lock_timeout = '5s';
do $$
declare
  target record;
  definition text;
begin
  for target in select * from (values
    ('public.connections'::regclass, 'connections_provider_check'),
    ('private.provider_credentials'::regclass, 'provider_credentials_provider_check'),
    ('public.organization_ad_accounts'::regclass, 'organization_ad_accounts_provider_check'),
    ('private.mcp_tool_catalog_settings'::regclass, 'mcp_tool_catalog_settings_providers_check'),
    ('private.oauth_transactions'::regclass, 'oauth_transactions_provider_check')
  ) as constraints(relation, name) loop
    select pg_get_constraintdef(oid) into definition
      from pg_constraint where conrelid = target.relation and conname = target.name;
    if definition is null or position('ARRAY[' in definition) = 0 then
      raise exception 'Provider constraint %.% has an unexpected definition', target.relation, target.name;
    end if;
    if position('''posthog''::text' in definition) = 0 then
      execute format('alter table %s drop constraint %I', target.relation, target.name);
      execute format('alter table %s add constraint %I %s', target.relation, target.name,
        replace(definition, 'ARRAY[', 'ARRAY[''posthog''::text, '));
    end if;
  end loop;
end $$;

-- Analytics projects do not consume advertising account slots.
create or replace function private.provider_uses_ad_account_slot(provider text)
returns boolean language sql immutable parallel safe set search_path = '' as $$
  select provider is null or provider not in ('gtm', 'ga4', 'gsc', 'matomo', 'plausible', 'posthog');
$$;
revoke all on function private.provider_uses_ad_account_slot(text) from public, anon, authenticated;
grant execute on function private.provider_uses_ad_account_slot(text) to adport_backend;
