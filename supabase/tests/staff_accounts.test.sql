begin;
select plan(22);

-- TASK-017 (APR-007), spec 2026-11-30-staff-accounts-design.md §5.1: staff
-- roles, is_staff() at aal2 only, staff_role(), staff_member_status(), the
-- author-name column grant, staff_audit and the restricting user foreign key.

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-0000-0000-0000000005a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sa-admin@example.com'),
  ('00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sa-lector@example.com'),
  ('00000000-0000-0000-0000-0000000005a3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sa-otra@example.com');
insert into public.staff (user_id, role, display_name, mfa_setup_until)
values
  ('00000000-0000-0000-0000-0000000005a1', 'admin', 'Admin Prueba', null),
  ('00000000-0000-0000-0000-0000000005a2', 'lector', 'Lector Prueba', now() + interval '72 hours');

-- The role is always stated: no default, and only admin or lector.
select col_hasnt_default('public', 'staff', 'role', 'staff.role has no default');
select throws_ok(
  $$insert into public.staff (user_id, role, display_name) values ('00000000-0000-0000-0000-0000000005a3', 'owner', 'X')$$,
  '23514', null, 'staff.role refuses owner');
select throws_ok(
  $$insert into public.staff (user_id, role, display_name) values ('00000000-0000-0000-0000-0000000005a3', 'lector', '')$$,
  '23514', null, 'staff.display_name refuses an empty name');

-- is_staff() needs an active row and an aal2 session.
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal1"}';
select is(public.is_staff(), false, 'is_staff is false at aal1');
select is(public.staff_role(), null, 'staff_role is null at aal1');
select is(public.staff_member_status(), '{"member": true, "has_factor": false, "setup_open": true}'::jsonb,
  'staff_member_status at aal1: member, no verified factor, setup window open');
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2"}';
select is(public.is_staff(), true, 'is_staff is true at aal2');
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
reset role;

-- A non-member: not a member, and the other fields reveal nothing.
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a3","role":"authenticated","aal":"aal2"}';
select is(public.staff_member_status(), '{"member": false, "has_factor": false, "setup_open": false}'::jsonb,
  'staff_member_status for a non-staff user');
select is((select count(*)::int from (select user_id from public.staff) s), 0, 'a non-staff user reads no staff row');
reset role;

-- A verified factor shows as has_factor; an unverified one does not.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values ('00000000-0000-0000-0000-0000000005f1', '00000000-0000-0000-0000-0000000005a1', 'prueba', 'totp', 'unverified', now(), now());
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a1","role":"authenticated","aal":"aal1"}';
select is(public.staff_member_status() ->> 'has_factor', 'false', 'an unverified factor is not has_factor');
reset role;
update auth.mfa_factors set status = 'verified' where id = '00000000-0000-0000-0000-0000000005f1';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a1","role":"authenticated","aal":"aal1"}';
select is(public.staff_member_status(), '{"member": true, "has_factor": true, "setup_open": false}'::jsonb,
  'a verified factor is has_factor; a null setup window is closed');
reset role;

-- A removed member is not staff, even at aal2.
update public.staff set removed_at = now() where user_id = '00000000-0000-0000-0000-0000000005a2';
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000005a2","role":"authenticated","aal":"aal2"}';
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
