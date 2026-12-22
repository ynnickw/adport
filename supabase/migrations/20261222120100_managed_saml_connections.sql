-- Only operators can bind a verified company domain to a Supabase SAML provider.
create table private.saml_connections (
  domain text primary key check (domain = lower(btrim(domain)) and domain <> ''),
  provider_id uuid not null unique,
  organization_group_id uuid not null references public.organization_groups(id) on delete cascade
);
alter table private.saml_connections enable row level security;
revoke all on private.saml_connections from public, anon, authenticated, adport_backend;
grant select on private.saml_connections to adport_backend;
create policy saml_connection_read on private.saml_connections for select to adport_backend using (true);

-- Supabase permits separate SAML and email identities with the same address.
-- Email links must continue to target only the ordinary email account.
create or replace function private.find_auth_user_id(target_email text)
returns uuid language sql stable security definer set search_path = ''
as $$
  select id from auth.users where lower(email) = lower(target_email) and is_sso_user is not true limit 1
$$;
