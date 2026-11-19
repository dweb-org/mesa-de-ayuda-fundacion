begin;
select plan(25);

-- Addendum 5.4: every way an attachments row disappears (the three ticket
-- deletion paths cascade to it, and the daily expiry deletes it directly)
-- queues its clean path and its quarantine path in storage_deletions, in the
-- same transaction. The server then deletes the files and the queue rows.

insert into auth.users (id, instance_id, aud, role, email)
values ('00000000-0000-0000-0000-00000000f0a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sd-staff@example.com');

-- Four tickets: "Eliminar caso", erasure, retention, and one for the expiry rules.
insert into public.tickets (id, number, source, sender_kind, sender_ref, contact_name, contact_email, category, subject, last_activity_at)
values
  ('00000000-0000-0000-0000-00000000f0b1', 'SOP-900301', 'reclutamiento', 'candidate', 'MDL-SD1', 'Persona Prueba', 'sd@example.com', 'otro', 'Asunto', now()),
  ('00000000-0000-0000-0000-00000000f0b2', 'SOP-900302', 'reclutamiento', 'candidate', 'MDL-SD2', 'Persona Prueba', 'sd@example.com', 'otro', 'Asunto', now()),
  ('00000000-0000-0000-0000-00000000f0b3', 'SOP-900303', 'reclutamiento', 'candidate', 'MDL-SD3', 'Persona Prueba', 'sd@example.com', 'otro', 'Asunto', now() - interval '13 months'),
  ('00000000-0000-0000-0000-00000000f0b4', 'SOP-900304', 'reclutamiento', 'candidate', 'MDL-SD4', 'Persona Prueba', 'sd@example.com', 'otro', 'Asunto', now());
insert into public.case_links (id, ticket_id, token_hash)
values
  ('00000000-0000-0000-0000-00000000f0d1', '00000000-0000-0000-0000-00000000f0b1', repeat('a', 64)),
  ('00000000-0000-0000-0000-00000000f0d2', '00000000-0000-0000-0000-00000000f0b2', repeat('b', 64)),
  ('00000000-0000-0000-0000-00000000f0d3', '00000000-0000-0000-0000-00000000f0b3', repeat('c', 64)),
  ('00000000-0000-0000-0000-00000000f0d4', '00000000-0000-0000-0000-00000000f0b4', repeat('d', 64));
insert into public.messages (id, ticket_id, author, body)
values
  ('00000000-0000-0000-0000-00000000f0c1', '00000000-0000-0000-0000-00000000f0b1', 'requester', 'x'),
  ('00000000-0000-0000-0000-00000000f0c2', '00000000-0000-0000-0000-00000000f0b2', 'requester', 'x'),
  ('00000000-0000-0000-0000-00000000f0c3', '00000000-0000-0000-0000-00000000f0b3', 'requester', 'x'),
  ('00000000-0000-0000-0000-00000000f0c4', '00000000-0000-0000-0000-00000000f0b4', 'requester', 'x');
-- One ready, attached attachment on each of the first three tickets.
insert into public.attachments (id, ticket_id, link_id, message_id, storage_path, status, width, height, bytes)
values
  ('00000000-0000-0000-0000-00000000f0e1', '00000000-0000-0000-0000-00000000f0b1', '00000000-0000-0000-0000-00000000f0d1',
   '00000000-0000-0000-0000-00000000f0c1', '00000000-0000-0000-0000-00000000f0b1/e1.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-00000000f0e2', '00000000-0000-0000-0000-00000000f0b2', '00000000-0000-0000-0000-00000000f0d2',
   '00000000-0000-0000-0000-00000000f0c2', '00000000-0000-0000-0000-00000000f0b2/e2.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-00000000f0e3', '00000000-0000-0000-0000-00000000f0b3', '00000000-0000-0000-0000-00000000f0d3',
   '00000000-0000-0000-0000-00000000f0c3', '00000000-0000-0000-0000-00000000f0b3/e3.webp', 'ready', 1, 1, 1);

select is((select count(*)::int from public.storage_deletions), 0, 'the queue starts empty');

-- "Eliminar caso"
select ok(public.staff_delete_ticket('SOP-900301', '00000000-0000-0000-0000-00000000f0a1'), 'staff_delete_ticket deletes the ticket');
select results_eq(
  $$select bucket, storage_path from public.storage_deletions
    where storage_path like '00000000-0000-0000-0000-00000000f0b1/%' order by bucket$$,
  $$values ('attachments', '00000000-0000-0000-0000-00000000f0b1/e1.webp'),
           ('attachments-incoming', '00000000-0000-0000-0000-00000000f0b1/00000000-0000-0000-0000-00000000f0e1')$$,
  'staff_delete_ticket queues the clean path and the quarantine path');

-- Erasure
select is(public.erase_sender_from_intake('reclutamiento', '00000000-0000-0000-0000-00000000f0f1', 'candidate', 'MDL-SD2'), 1,
  'erase_sender_from_intake deletes the ticket');
select results_eq(
  $$select bucket, storage_path from public.storage_deletions
    where storage_path like '00000000-0000-0000-0000-00000000f0b2/%' order by bucket$$,
  $$values ('attachments', '00000000-0000-0000-0000-00000000f0b2/e2.webp'),
           ('attachments-incoming', '00000000-0000-0000-0000-00000000f0b2/00000000-0000-0000-0000-00000000f0e2')$$,
  'erase_sender_from_intake queues the clean path and the quarantine path');

-- Retention
select is(public.housekeeping_delete(
  (select jsonb_build_array(jsonb_build_object('id', id, 'last_activity_at', last_activity_at, 'closed_at', closed_at))
   from public.tickets where number = 'SOP-900303')), 1, 'housekeeping_delete deletes the ticket');
select results_eq(
  $$select bucket, storage_path from public.storage_deletions
    where storage_path like '00000000-0000-0000-0000-00000000f0b3/%' order by bucket$$,
  $$values ('attachments', '00000000-0000-0000-0000-00000000f0b3/e3.webp'),
           ('attachments-incoming', '00000000-0000-0000-0000-00000000f0b3/00000000-0000-0000-0000-00000000f0e3')$$,
  'housekeeping_delete queues the clean path and the quarantine path');
select is((select count(*)::int from public.storage_deletions), 6, 'two rows per deleted attachment');
select ok((select bool_and(attempts = 0 and requested_at = now()) from public.storage_deletions), 'new rows: 0 attempts, requested now');

-- A path queued twice stays one row.
insert into public.attachments (id, ticket_id, link_id, storage_path)
values ('00000000-0000-0000-0000-00000000f0e4', '00000000-0000-0000-0000-00000000f0b4', '00000000-0000-0000-0000-00000000f0d4',
        '00000000-0000-0000-0000-00000000f0b4/dup.webp');
delete from public.attachments where id = '00000000-0000-0000-0000-00000000f0e4';
insert into public.attachments (id, ticket_id, link_id, storage_path)
values ('00000000-0000-0000-0000-00000000f0e4', '00000000-0000-0000-0000-00000000f0b4', '00000000-0000-0000-0000-00000000f0d4',
        '00000000-0000-0000-0000-00000000f0b4/dup.webp');
delete from public.attachments where id = '00000000-0000-0000-0000-00000000f0e4';
select is((select count(*)::int from public.storage_deletions), 8, 'a path already queued is not queued twice');

-- storage_deletions_failed counts one attempt per listed path of that bucket.
select public.storage_deletions_failed('attachments', array['00000000-0000-0000-0000-00000000f0b1/e1.webp', 'no/such/path']);
select is((select attempts from public.storage_deletions where bucket = 'attachments' and storage_path = '00000000-0000-0000-0000-00000000f0b1/e1.webp'),
  1, 'storage_deletions_failed adds one attempt');
select is((select attempts from public.storage_deletions where bucket = 'attachments-incoming' and storage_path like '00000000-0000-0000-0000-00000000f0b1/%'),
  0, 'the other bucket''s row of the same ticket is untouched');
select throws_ok($$insert into public.storage_deletions (bucket, storage_path) values ('avatars', 'x')$$,
  '23514', null, 'only the two attachment buckets can be queued');

-- attachments_expire (p_now = now()).
delete from public.storage_deletions;
insert into public.attachments (id, ticket_id, link_id, message_id, storage_path, status, width, height, bytes, created_at)
values
  ('00000000-0000-0000-0000-0000000f1001', '00000000-0000-0000-0000-00000000f0b4', '00000000-0000-0000-0000-00000000f0d4',
   null, '00000000-0000-0000-0000-00000000f0b4/pending-old.webp', 'pending', null, null, null, now() - interval '61 minutes'),
  ('00000000-0000-0000-0000-0000000f1002', '00000000-0000-0000-0000-00000000f0b4', '00000000-0000-0000-0000-00000000f0d4',
   null, '00000000-0000-0000-0000-00000000f0b4/pending-new.webp', 'pending', null, null, null, now() - interval '59 minutes'),
  ('00000000-0000-0000-0000-0000000f1003', '00000000-0000-0000-0000-00000000f0b4', '00000000-0000-0000-0000-00000000f0d4',
   null, '00000000-0000-0000-0000-00000000f0b4/rejected.webp', 'rejected', null, null, null, now() - interval '61 minutes'),
  ('00000000-0000-0000-0000-0000000f1004', '00000000-0000-0000-0000-00000000f0b4', '00000000-0000-0000-0000-00000000f0d4',
   null, '00000000-0000-0000-0000-00000000f0b4/ready-unattached.webp', 'ready', 1, 1, 1, now() - interval '25 hours'),
  ('00000000-0000-0000-0000-0000000f1005', '00000000-0000-0000-0000-00000000f0b4', '00000000-0000-0000-0000-00000000f0d4',
   '00000000-0000-0000-0000-00000000f0c4', '00000000-0000-0000-0000-00000000f0b4/ready-attached.webp', 'ready', 1, 1, 1, now() - interval '25 hours'),
  ('00000000-0000-0000-0000-0000000f1006', '00000000-0000-0000-0000-00000000f0b4', '00000000-0000-0000-0000-00000000f0d4',
   null, '00000000-0000-0000-0000-00000000f0b4/ready-recent.webp', 'ready', 1, 1, 1, now() - interval '23 hours');

select is(public.attachments_expire(now()), 3, 'attachments_expire deletes 3 rows');
select set_eq(
  $$select id from public.attachments where ticket_id = '00000000-0000-0000-0000-00000000f0b4'$$,
  $$values ('00000000-0000-0000-0000-0000000f1002'::uuid), ('00000000-0000-0000-0000-0000000f1005'::uuid),
           ('00000000-0000-0000-0000-0000000f1006'::uuid)$$,
  'kept: the 59-minute-old pending row, the attached ready row and the 23-hour-old unattached ready row');
select set_eq(
  $$select storage_path from public.storage_deletions where bucket = 'attachments'$$,
  $$values ('00000000-0000-0000-0000-00000000f0b4/pending-old.webp'), ('00000000-0000-0000-0000-00000000f0b4/rejected.webp'),
           ('00000000-0000-0000-0000-00000000f0b4/ready-unattached.webp')$$,
  'the expired rows'' clean paths are queued (a pending row''s stale clean object included)');
select is((select count(*)::int from public.storage_deletions where bucket = 'attachments-incoming'), 3,
  'the expired rows'' quarantine paths are queued');
select is(public.attachments_expire(now()), 0, 'a second run deletes nothing');

-- attachments_queue_stale_incoming (objects inserted as postgres, rolled back).
delete from public.storage_deletions;
insert into storage.objects (bucket_id, name, created_at)
values
  ('attachments-incoming', '00000000-0000-0000-0000-00000000f0b4/stale', now() - interval '2 hours'),
  ('attachments-incoming', '00000000-0000-0000-0000-00000000f0b4/fresh', now() - interval '10 minutes'),
  ('attachments', '00000000-0000-0000-0000-00000000f0b4/old-clean.webp', now() - interval '2 hours');
select is(public.attachments_queue_stale_incoming(now()), 1, 'one stale quarantine object is queued');
select results_eq(
  $$select bucket, storage_path from public.storage_deletions$$,
  $$values ('attachments-incoming', '00000000-0000-0000-0000-00000000f0b4/stale')$$,
  'only the 2-hour-old quarantine object; not the 10-minute-old one, not a clean object');
select is(public.attachments_queue_stale_incoming(now()), 0, 'an object already queued is not counted again');

-- Privileges: service role only.
select is(
  (select bool_or(has_table_privilege(r, 'public.storage_deletions', p))
   from unnest(array['anon', 'authenticated']) r,
        unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p),
  false, 'anon and authenticated have no privilege on storage_deletions');
select is(
  (select bool_or(has_function_privilege(r, f, 'execute'))
   from unnest(array['public', 'anon', 'authenticated']) r,
        unnest(array[
          'public.storage_deletions_failed(text, text[])',
          'public.attachments_expire(timestamptz)',
          'public.attachments_queue_stale_incoming(timestamptz)',
          'public.attachments_queue_files()'
        ]) f),
  false, 'PUBLIC, anon and authenticated cannot execute the cleanup functions');
select ok(
  has_table_privilege('service_role', 'public.storage_deletions', 'select')
  and has_table_privilege('service_role', 'public.storage_deletions', 'delete')
  and has_function_privilege('service_role', 'public.storage_deletions_failed(text, text[])', 'execute')
  and has_function_privilege('service_role', 'public.attachments_expire(timestamptz)', 'execute')
  and has_function_privilege('service_role', 'public.attachments_queue_stale_incoming(timestamptz)', 'execute'),
  'service_role reads and deletes the queue and runs the functions');
select is((select relrowsecurity from pg_class where oid = 'public.storage_deletions'::regclass), true, 'RLS on storage_deletions');

select * from finish();
rollback;
