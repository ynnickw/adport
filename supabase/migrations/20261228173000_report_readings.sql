-- Accounts already read for a report that could not be completed. The next try
-- reads only the rest. Sending the report clears them.
create table private.report_readings (
  report_schedule_id uuid not null references private.report_schedules(id) on delete cascade,
  provider text not null check (char_length(provider) between 1 and 40),
  account_id text not null check (char_length(account_id) between 1 and 200),
  -- The occurrence the rows belong to, as in report_schedules.next_run_at.
  scheduled_for timestamptz not null,
  rows_before jsonb not null,
  rows_after jsonb not null,
  read_at timestamptz not null default now(),
  primary key (report_schedule_id, provider, account_id)
);

alter table private.report_readings enable row level security;
revoke all on private.report_readings from public, anon, authenticated;
grant select, insert, update, delete on private.report_readings to adport_backend;
create policy report_readings_backend on private.report_readings for all to adport_backend using (true) with check (true);
