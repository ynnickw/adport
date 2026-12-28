-- A login can be deleted although the person once created or connected something
-- in an organization that they have left. The organization keeps the row.
alter table public.organizations
  alter column created_by drop not null,
  drop constraint organizations_created_by_fkey,
  add constraint organizations_created_by_fkey foreign key (created_by) references auth.users(id) on delete set null;
alter table public.organization_groups
  alter column created_by drop not null,
  drop constraint organization_groups_created_by_fkey,
  add constraint organization_groups_created_by_fkey foreign key (created_by) references auth.users(id) on delete set null;
alter table public.connections
  alter column connected_by drop not null,
  drop constraint connections_connected_by_fkey,
  add constraint connections_connected_by_fkey foreign key (connected_by) references auth.users(id) on delete set null;
alter table public.api_keys
  alter column created_by drop not null,
  drop constraint api_keys_created_by_fkey,
  add constraint api_keys_created_by_fkey foreign key (created_by) references auth.users(id) on delete set null;

-- Deleting a project used to leave its editors on an editing seat. Release the
-- seats of members who can no longer edit any project.
update public.organization_group_memberships member set role = 'viewer'
where member.role = 'member'
  and not exists (select 1 from public.organization_memberships access
    join public.organizations project on project.id = access.organization_id
    where project.organization_group_id = member.organization_group_id
      and access.user_id = member.user_id and access.role <> 'viewer');
