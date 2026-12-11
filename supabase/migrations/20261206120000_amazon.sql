-- Amazon Ads Sponsored Products connections use the encrypted grant vault, ad account
-- slots and the hosted Login with Amazon flow. Each provider check is extended in
-- place rather than restated, so this composes with other provider migrations.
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
    if position('''amazon''::text' in definition) = 0 then
      execute format('alter table %s drop constraint %I', target.relation, target.name);
      execute format('alter table %s add constraint %I %s', target.relation, target.name,
        replace(definition, 'ARRAY[', 'ARRAY[''amazon''::text, '));
    end if;
  end loop;
end $$;
