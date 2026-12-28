-- A person who accepts an invitation through company SSO gets a new account ID, so
-- the invitation still names their email account, or nobody. Do not give that person
-- an organization of their own while an invitation to the company's organization waits.
create or replace function private.provision_confirmed_signup_workspace()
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
        and (invitation.recipient_user_id is null or invitation.recipient_user_id = new.id
          or (new.is_sso_user and invitation.previous_role is null and exists (
            select 1 from private.saml_connections connection
            where connection.domain = split_part(lower(new.email), '@', 2)
              and connection.organization_group_id = invitation.organization_group_id)))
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
