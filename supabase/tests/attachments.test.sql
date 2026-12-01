begin;
select plan(22);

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
insert into public.case_links (id, ticket_id, token_hash)
values ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1', repeat('a', 64));

-- buckets
select is((select public from storage.buckets where id = 'attachments-incoming'), false, 'quarantine bucket is private');
select is((select public from storage.buckets where id = 'attachments'), false, 'clean bucket is private');
select is((select file_size_limit from storage.buckets where id = 'attachments-incoming'), 8388608::bigint, 'quarantine limit 8 MiB');
select is((select file_size_limit from storage.buckets where id = 'attachments'), 8388608::bigint, 'clean limit 8 MiB');
select is((select allowed_mime_types from storage.buckets where id = 'attachments-incoming'), '{image/jpeg,image/png,image/webp,image/heic,image/heif}'::text[], 'quarantine types');
select is((select allowed_mime_types from storage.buckets where id = 'attachments'), '{image/webp}'::text[], 'clean bucket WebP only');
select is((select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'
           and (qual ilike '%attachments%' or with_check ilike '%attachments%')), 0, 'no storage policy names either bucket');

-- one object per bucket (as postgres, rolled back)
insert into storage.objects (bucket_id, name)
values ('attachments-incoming', '00000000-0000-0000-0000-0000000000b1/x'),
       ('attachments', '00000000-0000-0000-0000-0000000000b1/x.webp');

insert into public.attachments (id, ticket_id, link_id, storage_path)
values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000b1',
        '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1/x.webp');

select is((select status::text from public.attachments), 'pending', 'default status is pending');
select throws_ok(
  $$update public.attachments set status = 'ready' where id = '00000000-0000-0000-0000-0000000000e1'$$,
  '23514', null, 'ready needs width, height and bytes');
select lives_ok(
  $$update public.attachments set status = 'ready', width = 10, height = 10, bytes = 100 where id = '00000000-0000-0000-0000-0000000000e1'$$,
  'ready with dimensions is accepted');

-- anon
set local role anon;
select is((select count(*)::int from storage.objects where bucket_id in ('attachments-incoming', 'attachments')), 0, 'anon reads no object of either bucket');
select throws_ok('select * from public.attachments', '42501', null, 'anon cannot read attachments');
reset role;

-- authenticated, non-staff
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000000e2"}';
select is((select count(*)::int from public.attachments), 0, 'non-staff reads 0 attachments');
reset role;

-- staff
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2","session_id":"00000000-0000-0000-0000-0000000000e1"}';
select is((select count(*)::int from storage.objects where bucket_id in ('attachments-incoming', 'attachments')), 0, 'staff reads no object of either bucket');
select is((select count(*)::int from public.attachments), 1, 'staff reads attachments');
select throws_ok(
  $$insert into public.attachments (ticket_id, link_id, storage_path) values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1', 'p')$$,
  '42501', null, 'staff cannot insert attachments');
select throws_ok($$update public.attachments set bytes = 1$$, '42501', null, 'staff cannot update attachments');
select throws_ok($$delete from public.attachments$$, '42501', null, 'staff cannot delete attachments');
reset role;

select is(has_table_privilege('anon', 'public.attachments', 'select'), false, 'anon has no privilege on attachments');
select is(has_table_privilege('authenticated', 'public.attachments', 'insert'), false, 'authenticated cannot insert');
select is(has_table_privilege('service_role', 'public.attachments', 'insert'), true, 'service_role writes');
select is((select relrowsecurity from pg_class where oid = 'public.attachments'::regclass), true, 'RLS on attachments');

select * from finish();
rollback;
