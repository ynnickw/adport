create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_name text := coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), nullif(split_part(new.email, '@', 1), ''), 'Member');
begin
  insert into public.profiles (user_id, display_name) values (new.id, left(base_name, 120));
  return new;
end;
$$;

create index member_invitations_open_by_email_idx
  on private.member_invitations (email)
  where accepted_at is null and canceled_at is null;

create function private.provision_confirmed_signup_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_id uuid := gen_random_uuid();
begin
  if new.invited_at is not null or new.is_anonymous then
    return new;
  end if;

  -- A pending invitation can also target a user who started signing up independently.
  if exists (select 1 from public.organization_group_memberships where user_id = new.id)
    or exists (select 1 from public.organization_groups where created_by = new.id)
    or exists (
      select 1 from private.member_invitations invitation
      where invitation.email = lower(new.email)
        and (invitation.recipient_user_id is null or invitation.recipient_user_id = new.id)
        and invitation.accepted_at is null and invitation.canceled_at is null
        and invitation.expires_at > now()
        and (invitation.sent_at is not null or invitation.created_at > now() - interval '2 minutes')
    )
  then
    return new;
  end if;

  insert into public.organizations (id, name, slug, created_by)
    values (project_id, 'General', 'org-' || project_id::text, new.id);
  update public.organization_groups set name = 'My organization' where id = project_id;
  insert into public.organization_memberships (organization_id, user_id, role)
    values (project_id, new.id, 'owner');
  insert into public.organization_settings (organization_id) values (project_id);
  return new;
end;
$$;

revoke all on function private.provision_confirmed_signup_workspace() from public, anon, authenticated;

-- Social signups may already be confirmed when Auth inserts the user.
create trigger on_auth_user_workspace_setup
  after insert on auth.users
  for each row when (new.email_confirmed_at is not null)
  execute function private.provision_confirmed_signup_workspace();

create trigger on_auth_user_workspace_confirmation
  after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function private.provision_confirmed_signup_workspace();
