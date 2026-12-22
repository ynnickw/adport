-- Metric alerts, scheduled reports and their email outbox. Everything is
-- project-scoped, lives outside the Data API and is only reachable by the backend.
create table private.alert_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  name text not null check (char_length(name) between 1 and 120),
  provider text not null check (char_length(provider) between 1 and 40),
  account_id text not null check (char_length(account_id) between 1 and 200),
  campaign_id text check (char_length(campaign_id) between 1 and 200),
  campaign_name text check (char_length(campaign_name) <= 300),
  metric text not null check (metric in ('spend', 'impressions', 'clicks', 'conversions', 'conversion_value', 'ctr', 'cpc', 'cpm', 'cpa', 'roas')),
  condition text not null check (condition in ('above', 'below')),
  threshold double precision not null check (threshold >= 0 and threshold <= 1e12),
  minimum_spend double precision check (minimum_spend >= 0 and minimum_spend <= 1e12),
  time_window text not null check (time_window in ('today', '1_day', '3_days', '7_days', '14_days', '30_days')),
  conversion_delay_days smallint not null default 0 check (conversion_delay_days between 0 and 14),
  time_zone text not null check (char_length(time_zone) between 1 and 64),
  recipient_ids uuid[] not null check (cardinality(recipient_ids) <= 20),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Incidents and email cooldowns from before this moment belong to a different condition.
  condition_changed_at timestamptz not null default now(),
  next_check_at timestamptz not null default now(),
  claim_token uuid,
  claimed_until timestamptz,
  status text not null default 'pending' check (status in ('pending', 'ok', 'triggered', 'no_data', 'error', 'plan_limit', 'account_unavailable', 'no_recipients')),
  status_detail text check (char_length(status_detail) <= 500),
  last_value double precision,
  currency text check (currency ~ '^[A-Z]{3}$'),
  range_start date,
  range_end date,
  last_checked_at timestamptz,
  failing_since timestamptz,
  failure_count integer not null default 0,
  failure_notified_at timestamptz,
  unique (id, organization_id),
  check (time_window <> 'today' or (condition = 'above' and metric in ('spend', 'impressions', 'clicks', 'conversions', 'conversion_value')))
);
create index alert_rules_project_idx on private.alert_rules (organization_id, created_at);
create index alert_rules_creator_idx on private.alert_rules (created_by);
create index alert_rules_due_idx on private.alert_rules (next_check_at) where enabled;

create table private.alert_incidents (
  id uuid primary key default gen_random_uuid(),
  alert_rule_id uuid not null,
  organization_id uuid not null,
  opened_at timestamptz not null default now(),
  opened_value double precision,
  range_start date not null,
  range_end date not null,
  notified_at timestamptz,
  resolved_at timestamptz,
  resolved_value double precision,
  resolution text check (resolution in ('recovered', 'period_ended', 'rule_changed', 'paused')),
  check ((resolved_at is null) = (resolution is null)),
  foreign key (alert_rule_id, organization_id) references private.alert_rules(id, organization_id) on delete cascade
);
-- The database, not only the worker, guarantees one ongoing incident per alert.
create unique index alert_incidents_one_open_idx on private.alert_incidents (alert_rule_id) where resolved_at is null;
create index alert_incidents_rule_idx on private.alert_incidents (alert_rule_id, opened_at desc);

create table private.report_schedules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  name text not null check (char_length(name) between 1 and 120),
  frequency text not null check (frequency in ('daily', 'weekly', 'monthly')),
  weekday smallint check (weekday between 1 and 7),
  day_of_month smallint check (day_of_month between 1 and 28),
  hour smallint not null check (hour between 0 and 23),
  time_zone text not null check (char_length(time_zone) between 1 and 64),
  provider text check (char_length(provider) between 1 and 40),
  account_id text check (char_length(account_id) between 1 and 200),
  recipient_ids uuid[] not null check (cardinality(recipient_ids) <= 20),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The occurrence being produced. retry_at moves on a temporary failure; next_run_at does not.
  next_run_at timestamptz not null,
  retry_at timestamptz,
  attempts smallint not null default 0,
  claim_token uuid,
  claimed_until timestamptz,
  status text not null default 'pending' check (status in ('pending', 'sent', 'partial', 'error', 'plan_limit', 'account_unavailable', 'no_recipients')),
  status_detail text check (char_length(status_detail) <= 500),
  last_run_at timestamptz,
  unique (id, organization_id),
  check ((frequency = 'weekly') = (weekday is not null)),
  check ((frequency = 'monthly') = (day_of_month is not null)),
  check ((provider is null) = (account_id is null))
);
create index report_schedules_project_idx on private.report_schedules (organization_id, created_at);
create index report_schedules_creator_idx on private.report_schedules (created_by);
create index report_schedules_due_idx on private.report_schedules (coalesce(retry_at, next_run_at)) where enabled;

create table private.monitoring_emails (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  alert_rule_id uuid,
  report_schedule_id uuid,
  kind text not null check (kind in ('alert_triggered', 'alert_recovered', 'checks_failing', 'report')),
  dedupe_key text not null unique check (char_length(dedupe_key) <= 300),
  -- Accounts whose data the message contains. All must still be enabled when it is sent.
  accounts jsonb not null,
  -- Cleared as soon as the message is sent or dropped.
  message jsonb,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped')),
  detail text check (char_length(detail) <= 200),
  attempts smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  claim_token uuid,
  claimed_until timestamptz,
  provider_message_id text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  foreign key (alert_rule_id, organization_id) references private.alert_rules(id, organization_id) on delete cascade,
  foreign key (report_schedule_id, organization_id) references private.report_schedules(id, organization_id) on delete cascade
);
create index monitoring_emails_project_idx on private.monitoring_emails (organization_id);
create index monitoring_emails_user_idx on private.monitoring_emails (user_id);
create index monitoring_emails_rule_idx on private.monitoring_emails (alert_rule_id, organization_id);
create index monitoring_emails_schedule_idx on private.monitoring_emails (report_schedule_id, organization_id);
create index monitoring_emails_due_idx on private.monitoring_emails (next_attempt_at) where status = 'pending';

-- Operator notices already sent, so a retry storm does not flood support.
create table private.email_notices (
  key text primary key check (char_length(key) <= 300),
  created_at timestamptz not null default now()
);

alter table private.alert_rules enable row level security;
alter table private.alert_incidents enable row level security;
alter table private.report_schedules enable row level security;
alter table private.monitoring_emails enable row level security;
alter table private.email_notices enable row level security;
revoke all on private.alert_rules, private.alert_incidents, private.report_schedules, private.monitoring_emails,
  private.email_notices
  from public, anon, authenticated;
grant select, insert, update, delete on private.alert_rules, private.alert_incidents, private.report_schedules,
  private.monitoring_emails, private.email_notices to adport_backend;
create policy alert_rules_backend on private.alert_rules for all to adport_backend using (true) with check (true);
create policy alert_incidents_backend on private.alert_incidents for all to adport_backend using (true) with check (true);
create policy report_schedules_backend on private.report_schedules for all to adport_backend using (true) with check (true);
create policy monitoring_emails_backend on private.monitoring_emails for all to adport_backend using (true) with check (true);
create policy email_notices_backend on private.email_notices for all to adport_backend using (true) with check (true);
