begin;
select plan(17);

insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staff@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'otra@example.com');
insert into public.staff (user_id, role, display_name, mfa_setup_until)
values ('00000000-0000-0000-0000-0000000000a1', 'admin', 'Staff Prueba', now() + interval '72 hours');
-- What Supabase Auth writes for an aal2 session (is_staff() checks both): a
-- factor verified inside the setup window, and each user's session.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a1', 'prueba', 'totp', 'verified', now(), now());
insert into auth.sessions (id, user_id, created_at, updated_at)
values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000a1', now(), now()),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000a2', now(), now());

insert into public.tickets (id, number, source, sender_kind, sender_ref, contact_name, contact_email, category, subject)
values ('00000000-0000-0000-0000-0000000000b1', 'SOP-900001', 'reclutamiento', 'candidate', 'MDL-PRUEBA1', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto de prueba');
insert into public.messages (ticket_id, author, body)
values ('00000000-0000-0000-0000-0000000000b1', 'requester', 'Mensaje de prueba');
insert into public.case_links (ticket_id, token_hash)
values ('00000000-0000-0000-0000-0000000000b1', repeat('a', 64));
insert into public.ticket_events (ticket_id, actor, kind, detail)
values ('00000000-0000-0000-0000-0000000000b1', 'system', 'created', '{}');
insert into public.intake_requests (source, request_id, kind, ticket_id, result)
values ('reclutamiento', '00000000-0000-0000-0000-0000000000c1', 'case', '00000000-0000-0000-0000-0000000000b1', '{}');
insert into public.rate_limits (key, window_start, count) values ('k', now(), 1);

-- RLS is on for every table in public (also catches future tables without it).
select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  0, 'RLS enabled on every public table');

-- anon reads nothing: every table refuses it outright.
set local role anon;
select throws_ok('select * from public.tickets', '42501', null, 'anon cannot read tickets');
select throws_ok('select * from public.messages', '42501', null, 'anon cannot read messages');
select throws_ok('select * from public.ticket_events', '42501', null, 'anon cannot read ticket_events');
select throws_ok('select * from public.case_links', '42501', null, 'anon cannot read case_links');
select throws_ok('select * from public.intake_requests', '42501', null, 'anon cannot read intake_requests');
select throws_ok('select * from public.rate_limits', '42501', null, 'anon cannot read rate_limits');
select throws_ok('select * from public.staff', '42501', null, 'anon cannot read staff');
reset role;

-- authenticated but not staff
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000000e2"}';
select is((select count(*)::int from public.tickets), 0, 'non-staff reads 0 tickets');
select is((select count(*)::int from public.messages), 0, 'non-staff reads 0 messages');
select is((select count(*)::int from public.ticket_events), 0, 'non-staff reads 0 ticket_events');
reset role;

-- staff
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000000e1"}';
select is((select count(*)::int from public.tickets), 1, 'staff reads tickets');
select is((select count(*)::int from public.messages), 1, 'staff reads messages');
select is((select count(*)::int from public.ticket_events), 1, 'staff reads ticket_events');
select throws_ok('select * from public.case_links', '42501', null, 'staff cannot read case_links');
select throws_ok(
  $$insert into public.tickets (source, sender_kind, sender_ref, contact_name, contact_email, category, subject)
    values ('reclutamiento', 'candidate', 'MDL-X', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto')$$,
  '42501', null, 'staff cannot insert tickets');
reset role;

-- service role (bypasses RLS) reads case_links
set local role service_role;
select is((select count(*)::int from public.case_links), 1, 'service role reads case_links');
reset role;

select * from finish();
rollback;
