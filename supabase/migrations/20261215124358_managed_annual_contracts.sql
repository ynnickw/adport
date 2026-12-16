-- Provisioned by the operator before creating a send_invoice subscription.
-- A Stripe price or customer metadata alone cannot grant Enterprise access.
create table private.annual_contracts (
  organization_id uuid primary key references public.organization_groups(id) on delete cascade,
  customer_id text not null unique check (customer_id ~ '^cus_[a-zA-Z0-9]+$'),
  price_id text not null check (price_id ~ '^price_[a-zA-Z0-9]+$'),
  max_accounts integer not null check (max_accounts > 0),
  max_editors integer not null check (max_editors > 0),
  created_at timestamptz not null default now()
);
alter table private.annual_contracts enable row level security;
revoke all on private.annual_contracts from public, anon, authenticated, adport_backend;
grant select on private.annual_contracts to adport_backend;
create policy annual_contract_read on private.annual_contracts for select to adport_backend using (true);

create function private.register_annual_contract(company uuid, customer text, price text, accounts integer, editors integer)
returns void language plpgsql set search_path = '' as $$
declare project_id uuid;
begin
  select default_project_id into strict project_id from public.organization_groups where id = company for update;
  if exists (select 1 from private.billing_checkout_attempts where organization_id = company)
    or exists (select 1 from public.organization_subscriptions where provider_customer_id = customer) then
    raise exception 'Review existing Stripe checkout or customer before registration.';
  end if;
  if editors < private.organization_editing_member_count(company) or accounts < (
    select count(*) from public.organization_ad_accounts a join public.organizations p on p.id = a.organization_id
    where p.organization_group_id = company and p.archived_at is null and a.enabled
      and private.provider_uses_ad_account_slot(a.provider)
  ) then raise exception 'Contract below current usage.'; end if;
  update public.organization_subscriptions set provider_customer_id = customer
    where organization_id = company and provider_customer_id is null and provider_subscription_id is null
      and billing_provider is distinct from 'stripe';
  if not found then raise exception 'Existing billing relationship requires review.'; end if;
  insert into private.annual_contracts (organization_id, customer_id, price_id, max_accounts, max_editors)
    values (company, customer, price, accounts, editors);
  insert into public.audit_events (organization_id, event, provider, tool, account_id, summary, details)
    values (project_id, 'subscription_updated', 'cloud', 'annual_contract', '*', 'Annual billing arranged, awaiting subscription',
      jsonb_build_object('accounts',accounts,'editors',editors));
end;
$$;
revoke all on function private.register_annual_contract(uuid,text,text,integer,integer) from public, anon, authenticated, adport_backend;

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
    allowed_count := case allowed_plan when 'reader' then private.free_account_limit(company_id) when 'operator' then 5 when 'premium' then 20 when 'agency' then 60 when 'enterprise' then (select max_accounts from private.annual_contracts where organization_id = company_id) else null end;
    select count(*) into used_count from public.organization_ad_accounts account
      join public.organizations project on project.id = account.organization_id
      where project.organization_group_id = company_id and project.archived_at is null and account.enabled
        and private.provider_uses_ad_account_slot(account.provider);
    if allowed_count is not null and used_count > allowed_count then
      raise exception 'Organization active account limit reached. Disable an account in another project or upgrade.' using errcode = '23514';
    end if;
  else
    allowed_count := case allowed_plan when 'reader' then 1 when 'operator' then 2 when 'premium' then 5 when 'agency' then 15 when 'enterprise' then (select max_editors from private.annual_contracts where organization_id = company_id) else null end;
    used_count := private.organization_editing_member_count(company_id);
    if allowed_count is not null and used_count > allowed_count then
      raise exception 'Organization member limit reached. Upgrade to add editing members; read-only viewers are free.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_organization_capacity() from public, anon, authenticated;
