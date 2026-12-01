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
-- - is_staff() needs an active row, an aal2 session, a verified factor created
--   inside the person's 72-hour setup window (mfa_setup_until), and a session
--   (auth.sessions, by the JWT's session_id) created at or after
--   sessions_valid_after. Every RLS policy uses it, so every staff read needs
--   the second factor, and the setup window and the session cutoff are
--   enforced in the database, not only by the app (security review S1, S2).
-- - staff_role(): the caller's role while is_staff() is true, else null.
--
-- is_staff() and staff_member_status() read auth.mfa_factors and
-- auth.sessions as their owner (postgres, security definer). On the local
-- stack postgres has SELECT on both. The hosted database must allow the same:
-- to be verified before this migration is applied there (APR-007 excludes the
-- hosted apply).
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
-- The update below has no where clause, so refuse to run it when more than
-- one staff row exists (hosted: exactly the owner's row; local: none).
do $$
begin
  if (select count(*) from public.staff) > 1 then
    raise exception 'staff_accounts: expected at most one staff row, found %',
      (select count(*) from public.staff);
  end if;
end $$;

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

-- 5. is_staff(): an active row, an aal2 session, a verified factor set up
-- inside the 72-hour window ending at mfa_setup_until (null: no factor
-- counts), and a live session created at or after sessions_valid_after. A
-- missing or malformed session_id claim gives false, never an error.
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (
       select 1 from public.staff s
       where s.user_id = (select auth.uid())
         and s.removed_at is null
         and exists (
           select 1 from auth.mfa_factors f
           where f.user_id = s.user_id
             and f.status = 'verified'
             and f.created_at <= s.mfa_setup_until
             and f.created_at >= s.mfa_setup_until - interval '72 hours')
         and exists (
           select 1 from auth.sessions se
           where se.id = (select case
                            when (auth.jwt() ->> 'session_id')
                                 ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                            then (auth.jwt() ->> 'session_id')::uuid
                          end)
             and se.user_id = (select auth.uid())
             and se.created_at >= coalesce(s.sessions_valid_after, '-infinity'::timestamptz)));
$$;

-- 6. The caller's role while is_staff() holds, else null (the same checks,
-- by calling it).
create function public.staff_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.role from public.staff s
  where s.user_id = (select auth.uid())
    and public.is_staff();
$$;

-- 7. Where the login steps send the caller, regardless of aal. has_factor
-- counts only a verified factor created inside the setup window, exactly as
-- is_staff() does. For anyone without an active row every field is false, so
-- it says nothing about non-members.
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
    -- The same window as is_staff(), so routing never sends a member to the
    -- code step with a factor is_staff() would not count (R20).
    'has_factor', exists (select 1 from me join auth.mfa_factors f on f.user_id = me.user_id
                          where f.status = 'verified'
                            and f.created_at <= me.mfa_setup_until
                            and f.created_at >= me.mfa_setup_until - interval '72 hours'),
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

-- 10. The Equipo actions (TASK-022, APR-008; spec §5.3), one transaction
-- each, called only by the server with the service role after it checked
-- the caller is an admin. Auth-side steps (generateLink, deleteFactor, mail)
-- stay in the app: it calls this first (the cutoff is set before any factor
-- is deleted or any link or notice is sent) and writes nothing else here.
--   invite       inserts the row (p_role, p_display_name), invited_at and a
--                72-hour setup window; 'exists' when the row is there.
--   resend       reopens the window, only for an invited person (active row,
--                no factor that counts: reopening it for a set-up member
--                would stop their factor counting).
--   reset_factor sets sessions_valid_after and reopens the window (active row).
--   remove       sets removed_at and sessions_valid_after (active row).
--   restore      clears removed_at (removed row); nothing else.
-- Times come from the database clock (clock_timestamp(), read after the
-- locks). Every action first locks the active admin rows (in user_id order,
-- so two calls never deadlock): two admins removing each other run one after
-- the other, and the second sees the first's result. Guards: the actor never
-- acts on themselves ('self'), the last active admin is never removed
-- ('last_admin'), and the actor must be an active admin ('forbidden'). On
-- success exactly one staff_audit row (ids only) is written in the same
-- transaction. Returns 'ok' or the refusal code; no data is returned.
create function public.staff_team_action(
  p_actor uuid,
  p_target uuid,
  p_action text,
  p_role text default null,
  p_display_name text default null
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_target public.staff%rowtype;
  v_now timestamptz;
  v_admins int;
  v_counted boolean;
  v_exists boolean;
begin
  if p_actor is null or p_target is null
     or p_action is null or p_action not in ('invite', 'resend', 'reset_factor', 'remove', 'restore') then
    return 'invalid';
  end if;
  if p_actor = p_target then
    return 'self';
  end if;

  perform 1 from public.staff s
  where s.role = 'admin' and s.removed_at is null
  order by s.user_id
  for update;
  v_now := clock_timestamp();

  select * into v_target from public.staff s where s.user_id = p_target for update;
  v_exists := found;

  if p_action = 'remove' and v_exists and v_target.role = 'admin' and v_target.removed_at is null then
    select count(*) into v_admins from public.staff s where s.role = 'admin' and s.removed_at is null;
    if v_admins <= 1 then
      return 'last_admin';
    end if;
  end if;

  if not exists (select 1 from public.staff a
                 where a.user_id = p_actor and a.role = 'admin' and a.removed_at is null) then
    return 'forbidden';
  end if;

  if p_action = 'invite' then
    if v_exists then
      return 'exists';
    end if;
    if p_role is null or p_role not in ('admin', 'lector')
       or p_display_name is null or char_length(btrim(p_display_name)) not between 1 and 80 then
      return 'invalid';
    end if;
    begin
      insert into public.staff (user_id, role, display_name, invited_at, mfa_setup_until)
      values (p_target, p_role, btrim(p_display_name), v_now, v_now + interval '72 hours');
    exception when unique_violation then
      return 'exists';
    end;
  elsif not v_exists then
    return 'not_found';
  elsif p_action = 'resend' then
    if v_target.removed_at is not null then
      return 'invalid';
    end if;
    select exists (select 1 from auth.mfa_factors f
                   where f.user_id = p_target
                     and f.status = 'verified'
                     and f.created_at <= v_target.mfa_setup_until
                     and f.created_at >= v_target.mfa_setup_until - interval '72 hours')
      into v_counted;
    if v_counted then
      return 'invalid';
    end if;
    update public.staff set mfa_setup_until = v_now + interval '72 hours' where user_id = p_target;
  elsif p_action = 'reset_factor' then
    if v_target.removed_at is not null then
      return 'invalid';
    end if;
    update public.staff
    set sessions_valid_after = v_now, mfa_setup_until = v_now + interval '72 hours'
    where user_id = p_target;
  elsif p_action = 'remove' then
    if v_target.removed_at is not null then
      return 'invalid';
    end if;
    update public.staff set removed_at = v_now, sessions_valid_after = v_now where user_id = p_target;
  else -- restore
    if v_target.removed_at is null then
      return 'invalid';
    end if;
    update public.staff set removed_at = null where user_id = p_target;
  end if;

  insert into public.staff_audit (at, actor_user_id, action, target_user_id)
  values (v_now, p_actor, p_action, p_target);
  return 'ok';
end;
$$;

revoke execute on function public.staff_team_action(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.staff_team_action(uuid, uuid, text, text, text) to service_role;
