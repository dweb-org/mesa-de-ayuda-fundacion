begin;
select plan(41);

-- TASK-017 (APR-007), spec 2026-11-30-staff-accounts-design.md §5.1: staff
-- roles; is_staff() at aal2 with a factor set up inside the setup window and a
-- session not older than sessions_valid_after; staff_role(),
-- staff_member_status(), the author-name column grant, staff_audit and the
-- restricting user foreign key. Synthetic rows in auth.mfa_factors and
-- auth.sessions stand for what Supabase Auth writes.

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-0000-0000-0000000005a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sa-admin@example.com'),
  ('00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sa-lector@example.com'),
  ('00000000-0000-0000-0000-0000000005a3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sa-otra@example.com');
insert into public.staff (user_id, role, display_name, mfa_setup_until)
values
  ('00000000-0000-0000-0000-0000000005a1', 'admin', 'Admin Prueba', null),
  ('00000000-0000-0000-0000-0000000005a2', 'lector', 'Lector Prueba', now() + interval '72 hours');
-- One session per user (a1's session is used to test a foreign session_id).
insert into auth.sessions (id, user_id, created_at, updated_at)
values
  ('00000000-0000-0000-0000-0000000005e1', '00000000-0000-0000-0000-0000000005a1', now(), now()),
  ('00000000-0000-0000-0000-0000000005e2', '00000000-0000-0000-0000-0000000005a2', now(), now()),
  ('00000000-0000-0000-0000-0000000005e3', '00000000-0000-0000-0000-0000000005a3', now(), now());

-- The role is always stated: no default, and only admin or lector.
select col_hasnt_default('public', 'staff', 'role', 'staff.role has no default');
select throws_ok(
  $$insert into public.staff (user_id, role, display_name) values ('00000000-0000-0000-0000-0000000005a3', 'owner', 'X')$$,
  '23514', null, 'staff.role refuses owner');
select throws_ok(
  $$insert into public.staff (user_id, role, display_name) values ('00000000-0000-0000-0000-0000000005a3', 'lector', '')$$,
  '23514', null, 'staff.display_name refuses an empty name');

-- Before any factor: a member at aal1, setup window open.
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal1","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.staff_member_status(), '{"member": true, "has_factor": false, "setup_open": true}'::jsonb,
  'staff_member_status at aal1: member, no verified factor, setup window open');
reset role;

-- The lector sets up a factor inside the window.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values ('00000000-0000-0000-0000-0000000005f2', '00000000-0000-0000-0000-0000000005a2', 'lector', 'totp', 'verified', now(), now());

set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal1","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.is_staff(), false, 'is_staff is false at aal1');
select is(public.staff_role(), null, 'staff_role is null at aal1');
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.is_staff(), true, 'is_staff is true at aal2 with a factor set up inside the window');
select is(public.staff_role(), 'lector', 'staff_role returns lector at aal2');

-- Author names: three columns readable through the session, nothing else, no writes.
select is((select count(*)::int from (select user_id, display_name, role from public.staff) s
           where s.user_id in ('00000000-0000-0000-0000-0000000005a1', '00000000-0000-0000-0000-0000000005a2')), 2,
  'staff at aal2 read user_id, display_name and role of every member');
select throws_ok('select removed_at from public.staff', '42501', null, 'staff cannot read removed_at');
select throws_ok('select * from public.staff', '42501', null, 'staff cannot read the whole row');
select throws_ok(
  $$insert into public.staff (user_id, role, display_name) values ('00000000-0000-0000-0000-0000000005a3', 'admin', 'X')$$,
  '42501', null, 'staff cannot insert into staff');

-- Session checks (S2): the JWT's session must exist, be the caller's, and be
-- created at or after sessions_valid_after. Bad claims give false, no error.
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2"}';
select is(public.is_staff(), false, 'no session_id claim: not staff');
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"no-es-un-uuid"}';
select is(public.is_staff(), false, 'a malformed session_id: not staff, no error');
select is(public.staff_role(), null, 'a malformed session_id: no role');
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005ee"}';
select is(public.is_staff(), false, 'a session_id with no session row: not staff');
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e1"}';
select is(public.is_staff(), false, 'another user''s session: not staff');
reset role;

update public.staff set sessions_valid_after = now() + interval '1 minute' where user_id = '00000000-0000-0000-0000-0000000005a2';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.is_staff(), false, 'a session created before sessions_valid_after: not staff');
select is(public.staff_role(), null, 'a session created before sessions_valid_after: no role');
reset role;
update public.staff set sessions_valid_after = now() - interval '1 minute' where user_id = '00000000-0000-0000-0000-0000000005a2';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.is_staff(), true, 'a session created after sessions_valid_after: staff');
reset role;

-- Setup window checks (S1): only a factor created inside the 72 hours ending
-- at mfa_setup_until counts.
update auth.mfa_factors set created_at = now() - interval '73 hours' where id = '00000000-0000-0000-0000-0000000005f2';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.is_staff(), false, 'a factor created before the window opened: not staff');
-- has_factor uses the same window as is_staff() (R20), so login routing and
-- is_staff() never disagree.
select is(public.staff_member_status() ->> 'has_factor', 'false', 'a factor created before the window opened: not has_factor');
reset role;
update auth.mfa_factors set created_at = now() where id = '00000000-0000-0000-0000-0000000005f2';
update public.staff set mfa_setup_until = now() - interval '1 hour' where user_id = '00000000-0000-0000-0000-0000000005a2';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.is_staff(), false, 'a factor created after the window closed: not staff');
select is(public.staff_role(), null, 'a factor created after the window closed: no role');
select is(public.staff_member_status() ->> 'has_factor', 'false', 'a factor created after the window closed: not has_factor');
reset role;
update public.staff set mfa_setup_until = now() + interval '1 hour' where user_id = '00000000-0000-0000-0000-0000000005a2';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.is_staff(), true, 'the same factor inside a window that is still open: staff');
select is(public.staff_member_status() ->> 'has_factor', 'true', 'the same factor inside a window that is still open: has_factor');
reset role;

-- A non-member: not a member, and the other fields reveal nothing.
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a3","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e3"}';
select is(public.staff_member_status(), '{"member": false, "has_factor": false, "setup_open": false}'::jsonb,
  'staff_member_status for a non-staff user');
select is(public.is_staff(), false, 'a non-staff user at aal2 with a session is not staff');
select is((select count(*)::int from (select user_id from public.staff) s), 0, 'a non-staff user reads no staff row');
reset role;

-- The admin's row has no setup window (null): no factor counts, for has_factor
-- (R20) as for is_staff; an unverified factor never does.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values ('00000000-0000-0000-0000-0000000005f1', '00000000-0000-0000-0000-0000000005a1', 'admin', 'totp', 'unverified', now(), now());
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a1","role":"authenticated","aal":"aal1","session_id":"00000000-0000-0000-0000-0000000005e1"}';
select is(public.staff_member_status() ->> 'has_factor', 'false', 'an unverified factor is not has_factor');
reset role;
update auth.mfa_factors set status = 'verified' where id = '00000000-0000-0000-0000-0000000005f1';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a1","role":"authenticated","aal":"aal1","session_id":"00000000-0000-0000-0000-0000000005e1"}';
select is(public.staff_member_status(), '{"member": true, "has_factor": false, "setup_open": false}'::jsonb,
  'a verified factor with a null setup window is not has_factor; the window is closed');
reset role;
update public.staff set mfa_setup_until = now() + interval '1 hour' where user_id = '00000000-0000-0000-0000-0000000005a1';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a1","role":"authenticated","aal":"aal1","session_id":"00000000-0000-0000-0000-0000000005e1"}';
select is(public.staff_member_status(), '{"member": true, "has_factor": true, "setup_open": true}'::jsonb,
  'the same verified factor inside an open window is has_factor');
reset role;
update public.staff set mfa_setup_until = null where user_id = '00000000-0000-0000-0000-0000000005a1';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a1","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e1"}';
select is(public.is_staff(), false, 'a null mfa_setup_until: no factor counts, not staff');
select is(public.staff_role(), null, 'a null mfa_setup_until: no role');
reset role;

-- A removed member is not staff, even at aal2 with a valid factor and session.
update public.staff set removed_at = now() where user_id = '00000000-0000-0000-0000-0000000005a2';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000005e2"}';
select is(public.is_staff(), false, 'is_staff is false once removed_at is set');
select is(public.staff_member_status() ->> 'member', 'false', 'a removed member is not a member');
reset role;

-- staff_audit is service-role only.
select is(
  (select bool_or(has_table_privilege(r, 'public.staff_audit', p))
   from unnest(array['anon', 'authenticated']) r,
        unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p),
  false, 'anon and authenticated have no privilege on staff_audit');
select is(has_table_privilege('service_role', 'public.staff_audit', 'insert'), true, 'service_role can insert into staff_audit');

-- anon gets nothing new.
select is(
  (select bool_or(has_function_privilege('anon', f, 'execute'))
   from unnest(array['public.is_staff()', 'public.staff_role()', 'public.staff_member_status()']) f),
  false, 'anon cannot execute the staff functions');

-- Deleting a staff member's user is refused (the name stays).
select throws_ok(
  $$delete from auth.users where id = '00000000-0000-0000-0000-0000000005a1'$$,
  '23503', null, 'deleting a staff member''s auth user is refused');

select * from finish();
rollback;
