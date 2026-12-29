create table private.slack_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  installed_by uuid not null references auth.users(id) on delete cascade,
  team_id text not null,
  channel_id text not null,
  channel_name text not null,
  team_name text not null,
  encrypted_webhook text not null,
  threshold numeric check (threshold > 0),
  currency text check (currency ~ '^[A-Z]{3}$'),
  last_command_at timestamptz,
  last_daily date,
  delivery_status text check (delivery_status in ('sending','sent','failed')),
  check ((threshold is null) = (currency is null)),
  unique(team_id, channel_id)
);
alter table private.slack_reports enable row level security;
revoke all on private.slack_reports from public, anon, authenticated;
grant select, insert, update, delete on private.slack_reports to adport_backend;
create policy slack_reports_backend on private.slack_reports for all to adport_backend using (true) with check (true);
