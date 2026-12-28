-- Support messages are read by their author and by the backend, not by the whole project.
-- 20261031144325 gave every table with a project ID the same project-wide read policy.
-- The dashboard reads and writes this table only through adport_backend.
set local lock_timeout = '4s';

drop policy project_access_select on public.feedback;
create policy feedback_select_creator
  on public.feedback for select to authenticated
  using (created_by = (select auth.uid()));
