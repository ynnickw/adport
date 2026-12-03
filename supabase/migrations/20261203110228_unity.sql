-- Unity Ads organizations use the existing encrypted key vault and ad account slots.
-- Each provider list gains 'unity' in place, so provider migrations added in parallel compose in any order.
set local lock_timeout = '5s';
do $$
declare
  target record;
  definition text;
begin
  for target in
    select c.conrelid::regclass as relation, c.conname, pg_get_constraintdef(c.oid) as current
    from pg_constraint c
    where (c.conrelid, c.conname) in (
      ('public.connections'::regclass, 'connections_provider_check'),
      ('private.provider_credentials'::regclass, 'provider_credentials_provider_check'),
      ('public.organization_ad_accounts'::regclass, 'organization_ad_accounts_provider_check'),
      ('private.mcp_tool_catalog_settings'::regclass, 'mcp_tool_catalog_settings_providers_check')
    )
  loop
    if target.current like '%''unity''::text%' then
      continue;
    end if;
    if target.current not like '%ARRAY[%' then
      raise exception 'Unexpected provider constraint shape on %.%', target.relation, target.conname;
    end if;
    definition := replace(target.current, 'ARRAY[', 'ARRAY[''unity''::text, ');
    execute format('alter table %s drop constraint %I, add constraint %I %s', target.relation, target.conname, target.conname, definition);
  end loop;
  if (select count(*) from pg_constraint c where (c.conrelid, c.conname) in (
      ('public.connections'::regclass, 'connections_provider_check'),
      ('private.provider_credentials'::regclass, 'provider_credentials_provider_check'),
      ('public.organization_ad_accounts'::regclass, 'organization_ad_accounts_provider_check'),
      ('private.mcp_tool_catalog_settings'::regclass, 'mcp_tool_catalog_settings_providers_check')
    ) and pg_get_constraintdef(c.oid) like '%''unity''::text%') <> 4 then
    raise exception 'Unity provider constraints were not updated';
  end if;
end
$$;
