-- How long the audit history is kept follows the organization's plan and is not a
-- project setting. The nightly job reads the plan itself, so upgrades, new projects,
-- transfers and plans set by an operator all take effect without a copied value.
-- The days match maxRetentionDays in apps/cloud/lib/billing/plan-catalog.json.
--
-- Used and expired previews hold the full inputs of a change, which can include
-- customer identifiers. They are deleted after 30 days on every plan.
--
-- Safe before or after the application. organization_settings.data_retention_days
-- is no longer read. It stays for now so that an older application still works.
set local lock_timeout = '4s';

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
  delete from public.deletion_requests where requested_at < now() - interval '30 days';
  delete from private.oauth_transactions where expires_at < now() - interval '1 day';
  delete from private.rate_limit_buckets where window_start < now() - interval '1 hour';
  delete from private.billing_events where processed_at < now() - interval '400 days';
end;
$$;

comment on column public.organization_settings.data_retention_days is
  'Unused since 20261224110000. The plan sets the period, see private.apply_data_retention.';
