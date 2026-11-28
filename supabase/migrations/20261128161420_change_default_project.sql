-- Organization IDs already match the Stripe metadata and checkout references.
-- Project creation used to add an unused Free subscription for every project.
do $$
begin
  if exists (
    select 1 from public.organization_subscriptions subscription
    where not exists (select 1 from public.organization_groups company where company.id = subscription.organization_id)
      and (subscription.plan <> 'reader' or subscription.status <> 'active'
        or subscription.billing_provider is not null or subscription.provider_customer_id is not null
        or subscription.provider_subscription_id is not null or subscription.current_period_end is not null
        or subscription.cancel_at_period_end or subscription.cancel_at is not null or subscription.canceled_at is not null
        or subscription.cancellation_reason is not null or subscription.last_synced_at is not null
        or subscription.last_reconciliation_attempt_at is not null)
  ) then
    raise exception 'Reconcile legacy project subscriptions with billing data before changing their ownership.';
  end if;
end;
$$;

delete from public.organization_subscriptions subscription
where not exists (select 1 from public.organization_groups company where company.id = subscription.organization_id);

alter table public.organization_subscriptions
  drop constraint organization_subscriptions_organization_id_fkey,
  add constraint organization_subscriptions_organization_id_fkey
    foreign key (organization_id) references public.organization_groups(id) on delete cascade;

alter table private.billing_checkout_attempts
  drop constraint billing_checkout_attempts_organization_id_fkey,
  add constraint billing_checkout_attempts_organization_id_fkey
    foreign key (organization_id) references public.organization_groups(id) on delete cascade;

create or replace function private.create_default_organization_subscription()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.organization_subscriptions (organization_id)
  values (new.organization_group_id)
  on conflict (organization_id) do nothing;
  return new;
end;
$$;

alter policy project_access_select on public.organization_subscriptions
  using (exists (
    select 1 from public.organization_groups company where company.id = organization_subscriptions.organization_id
      and private.has_project_access(company.default_project_id)
  ));

alter table public.organizations
  add constraint organizations_id_organization_group_id_key unique (id, organization_group_id);

alter table public.organization_groups
  drop constraint organization_group_billing_anchor,
  drop constraint organization_groups_default_project_id_fkey,
  add constraint organization_groups_default_project_id_fkey
    foreign key (default_project_id, id) references public.organizations(id, organization_group_id)
    on delete cascade deferrable initially deferred;

create function private.require_active_default_project()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.organizations project
    where project.id = new.default_project_id and project.organization_group_id = new.id
      and project.archived_at is null
    for no key update;
  if not found then
    raise exception 'The default project must be an active project in this organization.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.require_active_default_project() from public, anon, authenticated;

create trigger require_active_default_project before update of default_project_id on public.organization_groups
  for each row when (old.default_project_id is distinct from new.default_project_id)
  execute function private.require_active_default_project();

-- Keep validating the original signed claim when an existing organization
-- connection is moved to the new default project.
alter table private.mcp_oauth_access_tokens
  add column signed_organization_id uuid,
  add check (signed_organization_id is null or organization_group_id is not null);

create or replace function private.enforce_organization_capacity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare company_id uuid; allowed_count integer; used_count integer; allowed_plan public.cloud_plan;
begin
  if tg_table_name = 'organization_ad_accounts' then
    if not new.enabled then return new; end if;
    select organization_group_id into company_id from public.organizations where id = new.organization_id and archived_at is null;
    if company_id is null then raise exception 'Archived projects cannot enable agent account access.' using errcode = '23514'; end if;
    if not private.provider_uses_ad_account_slot(new.provider) then return new; end if;
  else
    if new.role = 'viewer' then return new; end if;
    if tg_op = 'UPDATE' and old.role <> 'viewer' then return new; end if;
    company_id := new.organization_group_id;
  end if;
  perform 1 from public.organization_groups where id = company_id for update;
  select case when subscription.status not in ('active', 'trialing', 'past_due') then 'reader'::public.cloud_plan
    else subscription.plan end into strict allowed_plan
    from public.organization_subscriptions subscription where subscription.organization_id = company_id;
  if tg_table_name = 'organization_ad_accounts' then
    allowed_count := case allowed_plan when 'reader' then 3 when 'operator' then 5 when 'premium' then 20 when 'agency' then 60 else null end;
    select count(*) into used_count from public.organization_ad_accounts account
      join public.organizations project on project.id = account.organization_id
      where project.organization_group_id = company_id and project.archived_at is null and account.enabled
        and private.provider_uses_ad_account_slot(account.provider);
    if allowed_count is not null and used_count > allowed_count then
      raise exception 'Organization active account limit reached. Disable an account in another project or upgrade.' using errcode = '23514';
    end if;
  else
    allowed_count := case allowed_plan when 'reader' then 1 when 'operator' then 2 when 'premium' then 5 when 'agency' then 15 else null end;
    used_count := private.organization_editing_member_count(company_id);
    if allowed_count is not null and used_count > allowed_count then
      raise exception 'Organization member limit reached. Upgrade to add editing members; read-only viewers are free.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_organization_capacity() from public, anon, authenticated;
