-- Dismissed and applied findings are decisions that later audits must respect, so
-- only open findings are deleted after 30 days.
--
-- The nightly job also deletes old assistant logins (MCP OAuth). Nothing called
-- private.purge_expired_mcp_oauth_records before.
--
-- Safe before or after the application.
create or replace function private.purge_expired_mcp_oauth_records()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  delete from private.mcp_oauth_authorization_codes where expires_at < now() - interval '1 day';
  -- Every used token has a newer one that stands for the connection. The last one
  -- stays for 30 days after it expires, so the connection is still listed as ended.
  delete from private.mcp_oauth_refresh_tokens
    where consumed_at < now() - interval '1 day' or expires_at < now() - interval '30 days';
  -- The list of connections reads the last use from access tokens. They live for an
  -- hour, but the connection is listed for up to 60 days after the last one was issued.
  delete from private.mcp_oauth_access_tokens where expires_at < now() - interval '60 days';
end;
$$;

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
  delete from public.findings where status = 'open' and updated_at < now() - interval '30 days';
  delete from private.oauth_transactions where expires_at < now() - interval '1 day';
  delete from private.rate_limit_buckets where window_start < now() - interval '1 hour';
  delete from private.billing_events where processed_at < now() - interval '400 days';
  perform private.purge_expired_mcp_oauth_records();
end;
$$;
