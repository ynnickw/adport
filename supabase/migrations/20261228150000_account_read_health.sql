-- These are observations only. Never change account selection or grant status from a read.
set lock_timeout = '3s';
alter table public.organization_ad_accounts
  add column read_checked_at timestamptz,
  add column read_succeeded_at timestamptz,
  add column read_status text check (read_status in ('connected','reconnect','limited','rate_limit','temporary','unknown'));
reset lock_timeout;
