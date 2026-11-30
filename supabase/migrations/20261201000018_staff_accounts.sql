-- TASK-017 (APR-007): staff roles, two-factor staff check and staff_audit.
-- Design: docs/superpowers/specs/2026-11-30-staff-accounts-design.md §5.1
-- (and §5.5 for mfa_setup_until and sessions_valid_after); ADR-0003.
--
-- - public.staff gains role (admin | lector, no default), display_name,
--   invited_at, removed_at, mfa_setup_until and sessions_valid_after. The
--   existing row becomes admin.
-- - staff.user_id -> auth.users becomes ON DELETE RESTRICT: deleting a staff
--   member's user fails instead of erasing their name. Access is removed with
--   removed_at, never by deleting the row or the user.
-- - is_staff() needs an active row AND an aal2 session. Every RLS policy uses
--   it, so every staff read now needs the second factor.
-- - staff_role(): the caller's role while is_staff() is true, else null.
-- - staff_member_status(): routing for the login steps before two-factor
--   (member regardless of aal, verified factor, open setup window). It grants
--   no data access.
-- - Author names: a select policy on staff plus a column grant on
--   (user_id, display_name, role) to authenticated. Writes stay service-role.
-- - public.staff_audit: service role only (RLS on, no policy).

-- 1. New columns, nullable while the existing row is filled.
alter table public.staff
  add column role text,
  add column display_name text,
  add column invited_at timestamptz,
  add column removed_at timestamptz,
  add column mfa_setup_until timestamptz,
  add column sessions_valid_after timestamptz;

-- 2. The existing row (the owner) becomes admin and gets 72 hours to set up
-- an authenticator. '__OWNER_NAME__' is a placeholder: the owner replaces it
-- with their own name when applying this migration to the hosted database.
-- No real name is kept in the repository.
update public.staff
set role = 'admin',
    display_name = '__OWNER_NAME__',
    mfa_setup_until = now() + interval '72 hours';

-- 3. Required from now on; no default, so every insert states the role.
alter table public.staff
  alter column role set not null,
  alter column display_name set not null,
  add constraint staff_role_check check (role in ('admin', 'lector')),
  add constraint staff_display_name_check check (char_length(display_name) between 1 and 80);

-- 4. Deleting a staff member's user is refused.
alter table public.staff drop constraint staff_user_id_fkey;
alter table public.staff
  add constraint staff_user_id_fkey foreign key (user_id) references auth.users (id) on delete restrict;

-- 5. is_staff(): active row and an aal2 session.
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (select 1 from public.staff
                 where user_id = (select auth.uid()) and removed_at is null);
$$;

-- 6. The caller's role while is_staff() holds, else null.
create function public.staff_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.role from public.staff s
  where s.user_id = (select auth.uid())
    and s.removed_at is null
    and coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2';
$$;

-- 7. Where the login steps send the caller, regardless of aal. For anyone
-- without an active row every field is false, so it says nothing about
-- non-members.
create function public.staff_member_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select s.user_id, s.mfa_setup_until from public.staff s
    where s.user_id = (select auth.uid()) and s.removed_at is null
  )
  select jsonb_build_object(
    'member', exists (select 1 from me),
    'has_factor', exists (select 1 from me join auth.mfa_factors f on f.user_id = me.user_id
                          where f.status = 'verified'),
    'setup_open', coalesce((select me.mfa_setup_until > now() from me), false)
  );
$$;

revoke execute on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated, service_role;
revoke execute on function public.staff_role() from public, anon;
grant execute on function public.staff_role() to authenticated, service_role;
revoke execute on function public.staff_member_status() from public, anon;
grant execute on function public.staff_member_status() to authenticated, service_role;

-- 8. Author names: rows for staff sessions only (RLS), three columns only
-- (column grant). No table-level privilege for authenticated or anon.
revoke all on table public.staff from anon, authenticated;
grant select (user_id, display_name, role) on public.staff to authenticated;
create policy staff_staff_select on public.staff
  for select to authenticated using (public.is_staff());

-- 9. Audit of the Equipo actions: ids only, service role only.
create table public.staff_audit (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  actor_user_id uuid not null,
  action text not null check (action in ('invite', 'resend', 'reset_factor', 'remove', 'restore')),
  target_user_id uuid not null
);
alter table public.staff_audit enable row level security;
revoke all on table public.staff_audit from public, anon, authenticated;
grant select, insert, update, delete on table public.staff_audit to service_role;
