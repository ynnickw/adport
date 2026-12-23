-- What a project has agreed with its client: background, goals, monthly budgets,
-- enforced rules and dated notes. Only reachable by the backend.
create table private.project_briefs (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  -- Bumped on every save, so nobody overwrites text they have not seen.
  revision integer not null default 0,
  about text not null default '' check (char_length(about) <= 4000),
  guidance text not null default '' check (char_length(guidance) <= 4000),
  time_zone text not null default 'UTC' check (char_length(time_zone) between 1 and 64),
  goals jsonb not null default '[]' check (jsonb_typeof(goals) = 'array'),
  updated_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  -- Budgets and rules change separately, because only owners and admins may save them.
  rules_revision integer not null default 0,
  block_over_budget boolean not null default false,
  budget_recipient_ids uuid[] not null default '{}' check (cardinality(budget_recipient_ids) <= 20),
  blocked_words text[] not null default '{}' check (cardinality(blocked_words) <= 100),
  campaign_name_pattern text check (char_length(campaign_name_pattern) between 1 and 120),
  freezes jsonb not null default '[]' check (jsonb_typeof(freezes) = 'array'),
  rules_updated_at timestamptz,
  rules_updated_by uuid references auth.users(id) on delete set null
);
create index project_briefs_updated_by_idx on private.project_briefs (updated_by);
create index project_briefs_rules_updated_by_idx on private.project_briefs (rules_updated_by);

create table private.project_budgets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references private.project_briefs(organization_id) on delete cascade,
  provider text check (char_length(provider) between 1 and 40),
  account_id text check (char_length(account_id) between 1 and 200),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount double precision not null check (amount > 0 and amount <= 1e12),
  position smallint not null default 0,
  -- The last complete reading. A failed check keeps it and only changes the state.
  month text check (month ~ '^\d{4}-\d{2}$'),
  spent double precision,
  daily_average double precision,
  projected double precision,
  checked_at timestamptz,
  state text not null default 'pending' check (state in ('pending', 'ok', 'error', 'no_accounts')),
  detail text check (char_length(detail) <= 500),
  failing_since timestamptz,
  failure_count integer not null default 0,
  next_check_at timestamptz not null default now(),
  claim_token uuid,
  claimed_until timestamptz,
  unique nulls not distinct (organization_id, provider, account_id, currency),
  check (account_id is null or provider is not null),
  check ((checked_at is null) = (month is null) and (checked_at is null) = (spent is null)
    and (checked_at is null) = (daily_average is null) and (checked_at is null) = (projected is null))
);
create index project_budgets_due_idx on private.project_budgets (next_check_at);

-- Accounts already read by a budget check that ran out of time. The next run
-- continues with the rest instead of starting over, and clears them when done.
create table private.budget_readings (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null check (char_length(provider) between 1 and 40),
  account_id text not null check (char_length(account_id) between 1 and 200),
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  spent double precision not null,
  week double precision not null,
  currency text check (currency ~ '^[A-Z]{3}$'),
  read_at timestamptz not null,
  primary key (organization_id, provider, account_id)
);

create table private.brief_notes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  noted_on date not null,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index brief_notes_project_idx on private.brief_notes (organization_id, noted_on desc, created_at desc);
create index brief_notes_creator_idx on private.brief_notes (created_by);

-- Budget notices share the outbox of alerts and reports.
alter table private.monitoring_emails drop constraint monitoring_emails_kind_check;
alter table private.monitoring_emails add constraint monitoring_emails_kind_check check (kind in
  ('alert_triggered', 'alert_recovered', 'checks_failing', 'report', 'budget_over_pace', 'budget_under_pace', 'budget_exceeded', 'budget_failing'));
alter table private.monitoring_emails add column project_budget_id uuid references private.project_budgets(id) on delete cascade;
create index monitoring_emails_budget_idx on private.monitoring_emails (project_budget_id) where project_budget_id is not null;

alter table private.project_briefs enable row level security;
alter table private.project_budgets enable row level security;
alter table private.budget_readings enable row level security;
alter table private.brief_notes enable row level security;
revoke all on private.project_briefs, private.project_budgets, private.budget_readings, private.brief_notes from public, anon, authenticated;
grant select, insert, update, delete on private.project_briefs, private.project_budgets, private.budget_readings, private.brief_notes to adport_backend;
create policy project_briefs_backend on private.project_briefs for all to adport_backend using (true) with check (true);
create policy project_budgets_backend on private.project_budgets for all to adport_backend using (true) with check (true);
create policy budget_readings_backend on private.budget_readings for all to adport_backend using (true) with check (true);
create policy brief_notes_backend on private.brief_notes for all to adport_backend using (true) with check (true);
