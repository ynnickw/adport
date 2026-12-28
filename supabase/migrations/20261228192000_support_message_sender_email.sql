-- The sender of a support message can leave the project before the hourly job
-- emails the message. The member directory no longer lists them then.
create function private.user_email(target_user uuid)
returns text
language sql stable security definer set search_path = '' as $$
  select email::text from auth.users where id = target_user;
$$;
revoke all on function private.user_email(uuid) from public, anon, authenticated;
grant execute on function private.user_email(uuid) to adport_backend;
