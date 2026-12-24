-- Project limits and retention are changed only by the application, which checks
-- the plan and records who changed them. Signed-in users keep read access.
drop policy organization_settings_update_admin on public.organization_settings;
revoke all on public.organization_settings from anon, authenticated;
grant select on public.organization_settings to authenticated;
