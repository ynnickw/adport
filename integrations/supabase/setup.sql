create table public.adport_daily (
  source text not null,
  day date not null,
  report jsonb not null,
  synced_at timestamptz not null default now(),
  primary key (source, day)
);
alter table public.adport_daily enable row level security;
revoke all on public.adport_daily from anon, authenticated;
grant select, insert, update on public.adport_daily to service_role;
