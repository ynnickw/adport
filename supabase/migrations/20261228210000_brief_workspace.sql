-- Guidance and history cannot carry execution rights.
alter table private.project_briefs
  add column objective jsonb,
  add column priorities text[] not null default '{}',
  add column notes_revision integer not null default 0;
alter table private.brief_notes
  add column kind text not null default 'note' check (kind in ('note','decision','experiment','learning','reminder','restriction')),
  add column state text not null default 'active' check (state in ('active','resolved','superseded')),
  add column review_on date,
  add column provider text,
  add column account_id text,
  add column entity text,
  add column rationale text,
  add column evidence text,
  add column version integer not null default 1,
  add constraint brief_note_scope check (provider is not null or account_id is null);
create index brief_notes_due on private.brief_notes (organization_id,review_on) where state = 'active';

create table private.brief_history (
  organization_id uuid not null references private.project_briefs on delete cascade,
  section text not null check (section in ('brief','rules','note')),
  revision integer not null,
  snapshot jsonb not null,
  changed_at timestamptz not null default clock_timestamp(),
  changed_by uuid references auth.users on delete set null,
  primary key (organization_id, section, revision)
);
create index brief_history_time on private.brief_history (organization_id,changed_at desc);
create index brief_history_actor on private.brief_history (changed_by);

create table private.brief_suggestions (
  organization_id uuid not null references public.organizations on delete cascade,
  source text not null,
  disposition text not null check (disposition in ('accepted','dismissed')),
  primary key (organization_id,source)
);

-- Last successful tool result per project and credential. No tokens or note bodies.
create table private.brief_reads (
  organization_id uuid not null references public.organizations on delete cascade,
  connection_key text not null,
  read_at timestamptz not null default clock_timestamp(),
  providers text[],
  revision integer not null,
  rules_revision integer not null,
  notes_revision integer not null,
  scope_ids uuid[] not null,
  authority_revision integer not null default 0,
  campaign_read_only boolean not null default false,
  primary key (organization_id,connection_key)
);

create table private.brief_authority (
  organization_id uuid primary key references public.organizations on delete cascade,
  revision integer not null,
  mode text not null check (mode in ('standard','read','preview','pause')),
  provider text,
  account_id text,
  campaign_id text,
  attempt_limit integer check (attempt_limit between 1 and 10),
  expires_at timestamptz,
  changed_at timestamptz not null default clock_timestamp(),
  check (mode <> 'pause' or (provider is not null and account_id is not null and campaign_id is not null
    and attempt_limit is not null and expires_at is not null))
);
-- Separate from audit retention. Reissuing a grant never resets its rolling counter.
create table private.brief_attempts (
  organization_id uuid not null references public.organizations on delete cascade,
  pending_id uuid not null,
  revision integer not null,
  claimed_at timestamptz not null default clock_timestamp(),
  primary key (organization_id,pending_id)
);
create index brief_attempt_window on private.brief_attempts (organization_id,claimed_at);

do $$
declare relation text;
begin
  foreach relation in array array['brief_history','brief_suggestions','brief_reads','brief_authority','brief_attempts'] loop
    execute format('alter table private.%I enable row level security', relation);
    execute format('revoke all on private.%I from public, anon, authenticated', relation);
    execute format('grant select, insert, update, delete on private.%I to adport_backend', relation);
    execute format('create policy backend on private.%I for all to adport_backend using (true) with check (true)', relation);
  end loop;
end $$;

-- Bind the review route at issue time. Old and dashboard-only previews never
-- become executable just because a later owner grants or widens authority.
alter table public.pending_operations add column authority_revision integer not null default 0;
alter table public.pending_operations add column delegated boolean not null default false;
