-- Removes objects that the application does not read or write. Safe before the
-- application. The application of the previous release keeps working.
--
-- The migration changes nothing and stops when one of the two dropped tables
-- still holds rows. Look at the rows first, then empty the table and run it again.
--
-- Dropping the tables briefly locks auth.users and public.organizations. It comes
-- first, so nothing else is locked while it waits. After two seconds the migration
-- gives up without a change and can be run again.
set local lock_timeout = '2s';

-- Projects are deleted directly, so nothing ever filled public.deletion_requests.
create or replace function private.apply_data_retention()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.audit_events event
  using public.organizations project
  left join public.organization_subscriptions subscription on subscription.organization_id = project.organization_group_id
  where event.organization_id = project.id
    and event.created_at < now() - make_interval(days => case
      when subscription.status in ('active', 'trialing', 'past_due') then
        case subscription.plan when 'pro' then 90 when 'growth' then 365 when 'business' then 730 when 'enterprise' then 3650 else 30 end
      else 30 end);

  delete from public.pending_operations where coalesce(consumed_at, expires_at) < now() - interval '30 days';
  delete from public.findings where updated_at < now() - interval '30 days';
  delete from private.oauth_transactions where expires_at < now() - interval '1 day';
  delete from private.rate_limit_buckets where window_start < now() - interval '1 hour';
  delete from private.billing_events where processed_at < now() - interval '400 days';
end;
$$;

do $$
begin
  if exists (select 1 from public.deletion_requests) then
    raise exception 'public.deletion_requests is not empty, so it was not dropped.'
      using hint = 'Handle the open requests and delete the rows. Then run this migration again.';
  end if;
  if exists (select 1 from private.synthetic_reviewer_workspaces) then
    raise exception 'private.synthetic_reviewer_workspaces is not empty, so it was not dropped.'
      using hint = 'It holds sample campaigns of the retired reviewer workspace. Check the rows and delete them. Then run this migration again.';
  end if;
end;
$$;
drop table public.deletion_requests;
drop type public.deletion_status;
drop table private.synthetic_reviewer_workspaces;

-- A unique key on the leading column already finds the single row.
drop index private.oauth_transactions_active_idx;
drop index private.provider_credentials_connection_tenant_provider_idx;
-- No query searches by these columns. mcp_oauth_authorization_codes_expiry_idx and
-- mcp_oauth_refresh_tokens_expiry_idx stay, because live queries use them.
drop index private.mcp_oauth_access_tokens_expiry_idx;
drop index public.api_keys_active_prefix_idx;
drop index public.feedback_status_created_idx;

-- The server-only policies already close these tables. 20261031144325 added a
-- project-wide read policy to every table with a project ID.
drop policy project_access_select on public.api_keys;
drop policy project_access_select on public.pending_operations;

-- The application saves profiles and support messages through adport_backend.
-- Signed-in users keep read access to their own rows.
drop policy profiles_update_self on public.profiles;
drop policy feedback_insert_member on public.feedback;
revoke all on public.profiles, public.feedback from anon, authenticated;
grant select on public.profiles, public.feedback to authenticated;

-- 20261002090000 replaced 'vscode' with 'mcp'. The application running at that
-- time could still save the old value, so replace it once more.
update public.organization_onboarding set selected_agent = 'mcp' where selected_agent = 'vscode';
alter table public.organization_onboarding
  drop constraint organization_onboarding_selected_agent_check,
  add constraint organization_onboarding_selected_agent_check
    check (selected_agent in ('chatgpt', 'codex', 'claude-code', 'claude', 'cursor', 'mcp'));
