-- Run only with the read-only Supabase CLI flag. Counts cover the previous 24 hours unless marked as a snapshot.
with activity as (
  select count(distinct p.organization_group_id) as active_organizations,
         count(distinct a.organization_id) as active_projects,
         count(distinct a.organization_id) filter (where a.event='rejected') as projects_with_rejections
  from public.audit_events a join public.organizations p on p.id=a.organization_id
  where a.created_at >= now()-interval '24 hours'
), inventory as (
  select count(*) as enabled_resources,
         count(*) filter (where read_succeeded_at >= greatest(c.connected_at, now()-interval '24 hours')) as resources_with_recent_reads,
         count(*) filter (where read_checked_at >= greatest(c.connected_at, now()-interval '24 hours') and read_status='reconnect') as resources_needing_reconnect,
         count(distinct a.organization_id) filter (where read_checked_at >= greatest(c.connected_at, now()-interval '24 hours') and read_status='reconnect') as projects_needing_reconnect,
         count(*) filter (where a.provider not in ('ga4','gtm','gsc','matomo','posthog')) as enabled_ad_accounts
  from public.organization_ad_accounts a join public.connections c on c.id=a.connection_id where a.enabled
), deliveries as (
  select count(*) filter (where status='pending' and next_attempt_at <= now()) as due_emails,
         count(*) filter (where status='pending' and attempts>0) as retrying,
         count(*) filter (where status='failed' and created_at>=now()-interval '24 hours') as failed,
         count(*) filter (where status='sent' and kind='report' and sent_at>=now()-interval '24 hours') as report_deliveries
  from private.monitoring_emails
)
select activity.*, inventory.*, deliveries.*,
  (select count(*) from private.alert_rules where enabled and next_check_at <= now()) as due_alerts,
  (select count(*) from private.report_schedules where enabled and coalesce(retry_at,next_run_at) <= now()) as due_reports,
  (select coalesce(sum(byte_length),0) from private.creative_media where status='ready') as stored_media_bytes,
  (select count(*) from private.creative_media where finalized_at >= now()-interval '24 hours') as media_finalizations,
  (select count(*) from pg_stat_activity where backend_type='client backend') as database_clients,
  (select count(*) from pg_stat_activity where wait_event_type='Lock') as lock_waits,
  current_setting('max_connections')::int as connection_limit
from activity, inventory, deliveries;
