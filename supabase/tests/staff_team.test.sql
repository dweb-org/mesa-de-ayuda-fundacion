begin;
select plan(41);

-- TASK-022 (APR-008), spec 2026-11-30-staff-accounts-design.md §5.3:
-- staff_team_action(), the one transaction behind each Equipo action. Times
-- from the database clock, one staff_audit row per successful action, the
-- self and last-admin guards, and execution for the service role only. The
-- lock that serialises two concurrent removals is exercised with parallel
-- calls in tests/integration/team.test.ts (one pgTAP transaction cannot run
-- two sessions).

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tm-admin@example.com'),
  ('00000000-0000-0000-0000-0000000007a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tm-lector@example.com'),
  ('00000000-0000-0000-0000-0000000007a3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tm-nuevo@example.com'),
  ('00000000-0000-0000-0000-0000000007a4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tm-activo@example.com');
-- Only these rows count as admins in this transaction.
update public.staff set removed_at = now() where role = 'admin' and removed_at is null;
insert into public.staff (user_id, role, display_name, mfa_setup_until)
values
  ('00000000-0000-0000-0000-0000000007a1', 'admin', 'Admin Equipo', now() + interval '72 hours'),
  ('00000000-0000-0000-0000-0000000007a2', 'lector', 'Lector Equipo', now() + interval '72 hours'),
  ('00000000-0000-0000-0000-0000000007a4', 'lector', 'Activo Equipo', now() + interval '72 hours');
-- a4 has set up a factor that counts.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values ('00000000-0000-0000-0000-0000000007f4', '00000000-0000-0000-0000-0000000007a4', 'activo', 'totp', 'verified', now(), now());

-- Executable by the service role only.
select ok(has_function_privilege('service_role', 'public.staff_team_action(uuid, uuid, text, text, text)', 'execute'),
  'service_role may execute staff_team_action');
select ok(not has_function_privilege('authenticated', 'public.staff_team_action(uuid, uuid, text, text, text)', 'execute'),
  'authenticated may not execute staff_team_action');
select ok(not has_function_privilege('anon', 'public.staff_team_action(uuid, uuid, text, text, text)', 'execute'),
  'anon may not execute staff_team_action');
select ok(not has_function_privilege('public', 'public.staff_team_action(uuid, uuid, text, text, text)', 'execute'),
  'public may not execute staff_team_action');
select is((select p.prosecdef from pg_proc p where p.proname = 'staff_team_action'), true, 'staff_team_action is security definer');
select ok((select p.proconfig @> array['search_path=""'] from pg_proc p where p.proname = 'staff_team_action'),
  'staff_team_action pins an empty search_path');

-- Invite: a row with the stated role, invited_at and a 72-hour window from the database clock; one audit row.
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a3', 'invite', 'lector', '  Nueva Persona '),
  'ok', 'invite: ok');
select is((select role from public.staff where user_id = '00000000-0000-0000-0000-0000000007a3'), 'lector', 'invite: role as stated');
select is((select display_name from public.staff where user_id = '00000000-0000-0000-0000-0000000007a3'), 'Nueva Persona', 'invite: name trimmed');
select ok((select invited_at between now() and clock_timestamp() from public.staff where user_id = '00000000-0000-0000-0000-0000000007a3'),
  'invite: invited_at from the database clock');
select is((select mfa_setup_until - invited_at from public.staff where user_id = '00000000-0000-0000-0000-0000000007a3'),
  interval '72 hours', 'invite: setup window of 72 hours');
select is((select count(*)::int from public.staff_audit where target_user_id = '00000000-0000-0000-0000-0000000007a3' and action = 'invite'
             and actor_user_id = '00000000-0000-0000-0000-0000000007a1'), 1, 'invite: one audit row with the ids');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a3', 'invite', 'lector', 'Otra'),
  'exists', 'invite: an existing row is refused with exists');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a1', 'invite', 'lector', 'Yo'),
  'self', 'invite: self refused');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', gen_random_uuid(), 'invite', 'owner', 'X'),
  'invalid', 'invite: an unknown role is refused');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', gen_random_uuid(), 'invite', 'lector', '   '),
  'invalid', 'invite: an empty name is refused');

-- Resend: only for an invited person; reopens the window.
update public.staff set mfa_setup_until = now() - interval '1 hour' where user_id = '00000000-0000-0000-0000-0000000007a3';
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a3', 'resend'),
  'ok', 'resend: ok for an invited person');
select ok((select mfa_setup_until > now() + interval '71 hours' from public.staff where user_id = '00000000-0000-0000-0000-0000000007a3'),
  'resend: window reopened for 72 hours');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a4', 'resend'),
  'invalid', 'resend: refused for a member whose factor counts');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', gen_random_uuid(), 'resend'),
  'not_found', 'resend: unknown person');

-- Reset factor: cutoff and window from the database clock.
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a4', 'reset_factor'),
  'ok', 'reset_factor: ok');
select ok((select sessions_valid_after between now() and clock_timestamp()
             and mfa_setup_until = sessions_valid_after + interval '72 hours'
           from public.staff where user_id = '00000000-0000-0000-0000-0000000007a4'),
  'reset_factor: sessions_valid_after now and window reopened');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a1', 'reset_factor'),
  'self', 'reset_factor: self refused');

-- Remove and restore.
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2', 'remove'),
  'ok', 'remove: ok');
select ok((select removed_at is not null and sessions_valid_after = removed_at from public.staff where user_id = '00000000-0000-0000-0000-0000000007a2'),
  'remove: removed_at and sessions_valid_after set together');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2', 'remove'),
  'invalid', 'remove: already removed');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2', 'reset_factor'),
  'invalid', 'reset_factor: refused for a removed member');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2', 'restore'),
  'ok', 'restore: ok');
select ok((select removed_at is null and sessions_valid_after is not null from public.staff where user_id = '00000000-0000-0000-0000-0000000007a2'),
  'restore: clears removed_at, keeps the cutoff');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2', 'restore'),
  'invalid', 'restore: refused for an active member');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a1', 'remove'),
  'self', 'remove: self refused');

-- Only an active admin may act.
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a2', '00000000-0000-0000-0000-0000000007a4', 'remove'),
  'forbidden', 'a lector actor is refused');
select is(public.staff_team_action(gen_random_uuid(), '00000000-0000-0000-0000-0000000007a4', 'remove'),
  'forbidden', 'an unknown actor is refused');

-- The last active admin is never removed, by anyone.
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a2', '00000000-0000-0000-0000-0000000007a1', 'remove'),
  'last_admin', 'removing the only active admin: last_admin');
select is((select removed_at from public.staff where user_id = '00000000-0000-0000-0000-0000000007a1'), null, 'the only admin stays active');
-- With a second admin, one may remove the other, and then the survivor is the last.
update public.staff set role = 'admin' where user_id = '00000000-0000-0000-0000-0000000007a4';
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a4', 'remove'),
  'ok', 'one of two admins removes the other');
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a4', '00000000-0000-0000-0000-0000000007a1', 'remove'),
  'last_admin', 'the removed admin cannot then remove the last one');

-- Unknown actions and nulls.
select is(public.staff_team_action('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2', 'promote'),
  'invalid', 'an unknown action is refused');
select is(public.staff_team_action(null, '00000000-0000-0000-0000-0000000007a2', 'remove'), 'invalid', 'a null actor is refused');

-- One audit row per successful action, none for a refusal: invite, resend, reset, remove, restore, remove.
select is((select count(*)::int from public.staff_audit where actor_user_id in
             ('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2', '00000000-0000-0000-0000-0000000007a4')),
  6, 'exactly one audit row per successful action');
select is((select array_agg(action order by at, action) from public.staff_audit where actor_user_id = '00000000-0000-0000-0000-0000000007a1'),
  array['invite', 'resend', 'reset_factor', 'remove', 'restore', 'remove'], 'audit rows name the actions in order');

select * from finish();
rollback;
