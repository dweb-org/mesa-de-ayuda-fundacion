begin;
select plan(62);

-- Tickets: t1 open (link l1 active, l1old revoked), t2 open (link l2), t3 closed (link l3).
insert into public.tickets (id, number, source, sender_kind, sender_ref, contact_name, contact_email, category, subject, status)
values ('00000000-0000-0000-0000-0000000001a1', 'SOP-900301', 'voluntariado', 'volunteer', 'VOL-AR1', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'waiting_on_requester'),
       ('00000000-0000-0000-0000-0000000001a2', 'SOP-900302', 'voluntariado', 'volunteer', 'VOL-AR2', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'waiting_on_requester'),
       ('00000000-0000-0000-0000-0000000001a3', 'SOP-900303', 'voluntariado', 'volunteer', 'VOL-AR3', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'closed');
insert into public.case_links (id, ticket_id, token_hash, revoked_at)
values ('00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-0000000001a1', repeat('1', 64), null),
       ('00000000-0000-0000-0000-0000000001b0', '00000000-0000-0000-0000-0000000001a1', repeat('0', 64), now()),
       ('00000000-0000-0000-0000-0000000001b2', '00000000-0000-0000-0000-0000000001a2', repeat('2', 64), null),
       ('00000000-0000-0000-0000-0000000001b3', '00000000-0000-0000-0000-0000000001a3', repeat('3', 64), null);

-- privileges and shape
select is(
  (select bool_or(has_function_privilege(r, f, 'execute'))
   from unnest(array['public', 'anon', 'authenticated']) r,
        unnest(array['public.attachments_create_slots(uuid, integer)',
                     'public.attachment_set_result(uuid, uuid, boolean, integer, integer, integer, text)',
                     'public.requester_reply(uuid, text, public.ticket_status, uuid[])',
                     'public.attach_to_first_message(uuid, uuid, uuid[])']) f),
  false, 'PUBLIC, anon and authenticated cannot execute the four functions');
select is(
  (select bool_and(has_function_privilege('service_role', f, 'execute'))
   from unnest(array['public.attachments_create_slots(uuid, integer)',
                     'public.attachment_set_result(uuid, uuid, boolean, integer, integer, integer, text)',
                     'public.requester_reply(uuid, text, public.ticket_status, uuid[])',
                     'public.attach_to_first_message(uuid, uuid, uuid[])']) f),
  true, 'service_role executes the four functions');
select is(
  (select bool_or(prosecdef) from pg_proc
   where proname in ('attachments_create_slots', 'attachment_set_result', 'requester_reply', 'attach_to_first_message') and pronamespace = 'public'::regnamespace),
  false, 'none is SECURITY DEFINER');
select is(
  (select bool_and(proconfig @> array['search_path=""']) from pg_proc
   where proname in ('attachments_create_slots', 'attachment_set_result', 'requester_reply', 'attach_to_first_message') and pronamespace = 'public'::regnamespace),
  true, 'each sets search_path to empty');
select is(to_regprocedure('public.requester_reply(uuid, text, public.ticket_status)'), null,
  'the 3-argument requester_reply no longer exists');

-- attachments_create_slots
select is(public.attachments_create_slots('00000000-0000-0000-0000-0000000001b1', 0), '{"result": "limit"}'::jsonb, 'count 0 is limit');
select is(public.attachments_create_slots('00000000-0000-0000-0000-0000000001b1', 4), '{"result": "limit"}'::jsonb, 'count 4 is limit');
select is(public.attachments_create_slots('00000000-0000-0000-0000-0000000001b3', 1), '{"result": "closed"}'::jsonb, 'a closed ticket is closed');
select is(public.attachments_create_slots('00000000-0000-0000-0000-0000000001b0', 1), null, 'a revoked link returns null');
select is(public.attachments_create_slots('00000000-0000-0000-0000-0000000001ff', 1), null, 'an unknown link returns null');
select is((select count(*)::int from public.attachments), 0, 'refused requests create no row');

create temp table slots as
select public.attachments_create_slots('00000000-0000-0000-0000-0000000001b1', 2) as r;
select is((select r ->> 'result' from slots), 'ok', 'count 2 is ok');
select is((select r ->> 'ticket_id' from slots), '00000000-0000-0000-0000-0000000001a1', 'ok names the ticket');
select is((select jsonb_array_length(r -> 'ids') from slots), 2, 'ok returns 2 ids');
select is(
  (select count(*)::int from public.attachments a, slots
   where a.id in (select jsonb_array_elements_text(slots.r -> 'ids')::uuid)
     and a.status = 'pending' and a.link_id = '00000000-0000-0000-0000-0000000001b1'
     and a.ticket_id = '00000000-0000-0000-0000-0000000001a1'
     and a.storage_path ~ '^00000000-0000-0000-0000-0000000001a1/[0-9a-f-]{36}\.webp$'
     and a.storage_path <> a.ticket_id::text || '/' || a.id::text || '.webp'),
  2, 'two pending rows on this link, each with <ticket_id>/<random uuid>.webp');

-- 20 per ticket: 2 exist; add 17 more = 19
insert into public.attachments (ticket_id, link_id, storage_path)
select '00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000001b1',
       '00000000-0000-0000-0000-0000000001a1/' || gen_random_uuid() || '.webp'
from generate_series(1, 17);
-- a rejected row does not count
insert into public.attachments (ticket_id, link_id, storage_path, status)
values ('00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000001b1',
        '00000000-0000-0000-0000-0000000001a1/' || gen_random_uuid() || '.webp', 'rejected');
select is(public.attachments_create_slots('00000000-0000-0000-0000-0000000001b1', 2), '{"result": "limit"}'::jsonb,
  '19 rows and count 2 is limit');
select is((public.attachments_create_slots('00000000-0000-0000-0000-0000000001b1', 1)) ->> 'result', 'ok',
  '19 rows and count 1 is ok (20 is the bound)');
select is(public.attachments_create_slots('00000000-0000-0000-0000-0000000001b1', 1), '{"result": "limit"}'::jsonb,
  'the 21st image is limit');
delete from public.attachments where ticket_id = '00000000-0000-0000-0000-0000000001a1'
  and id not in (select jsonb_array_elements_text(r -> 'ids')::uuid from slots);

-- attachment_set_result
create temp table ids as
select (r -> 'ids' ->> 0)::uuid as a, (r -> 'ids' ->> 1)::uuid as b from slots;
select is(public.attachment_set_result('00000000-0000-0000-0000-0000000001b2', (select a from ids), true, 10, 10, 100, null),
  false, 'another link cannot set the result');
select is((select status::text from public.attachments where id = (select a from ids)), 'pending', 'the row is untouched');
select is(public.attachment_set_result('00000000-0000-0000-0000-0000000001b1', (select a from ids), true, 640, 480, 1234, null),
  true, 'this link sets ready');
select is((select status::text || ' ' || width || 'x' || height || ' ' || bytes from public.attachments where id = (select a from ids)),
  'ready 640x480 1234', 'ready with its size');
select is(public.attachment_set_result('00000000-0000-0000-0000-0000000001b1', (select a from ids), false, null, null, null, 'type'),
  false, 'a row that is no longer pending is not updated');
select is(public.attachment_set_result('00000000-0000-0000-0000-0000000001b1', (select b from ids), true, 10, 10, 100, null),
  true, 'the second id is set ready');

-- rows for the reply checks
insert into public.attachments (id, ticket_id, link_id, storage_path, status, width, height, bytes)
values
  -- t2's ready row
  ('00000000-0000-0000-0000-0000000001c2', '00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', '00000000-0000-0000-0000-0000000001a2/c2.webp', 'ready', 1, 1, 1),
  -- t1's ready row on the revoked link
  ('00000000-0000-0000-0000-0000000001c0', '00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000001b0', '00000000-0000-0000-0000-0000000001a1/c0.webp', 'ready', 1, 1, 1),
  -- t1's pending row
  ('00000000-0000-0000-0000-0000000001c3', '00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-0000000001a1/c3.webp', 'pending', null, null, null),
  -- t1's ready rows c4..c7
  ('00000000-0000-0000-0000-0000000001c4', '00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-0000000001a1/c4.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-0000000001c5', '00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-0000000001a1/c5.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-0000000001c6', '00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-0000000001a1/c6.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-0000000001c7', '00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-0000000001a1/c7.webp', 'ready', 1, 1, 1);

create function pg_temp.reply(p_body text, p_ids uuid[]) returns jsonb language sql as $$
  select public.requester_reply('00000000-0000-0000-0000-0000000001b1', p_body, 'waiting_on_staff', p_ids)
$$;
create function pg_temp.t1_messages() returns int language sql as $$
  select count(*)::int from public.messages where ticket_id = '00000000-0000-0000-0000-0000000001a1'
$$;

select is(pg_temp.reply('hola', array['00000000-0000-0000-0000-0000000001c2']::uuid[]), '{"result": "invalid_attachments"}'::jsonb, 'another ticket''s ready id is invalid');
select is(pg_temp.reply('hola', array['00000000-0000-0000-0000-0000000001c0']::uuid[]), '{"result": "invalid_attachments"}'::jsonb, 'another link''s ready id is invalid');
select is(pg_temp.reply('hola', array['00000000-0000-0000-0000-0000000001c3']::uuid[]), '{"result": "invalid_attachments"}'::jsonb, 'a pending id is invalid');
select is(pg_temp.reply('hola', array['00000000-0000-0000-0000-0000000001c4', '00000000-0000-0000-0000-0000000001c5', '00000000-0000-0000-0000-0000000001c6', '00000000-0000-0000-0000-0000000001c7']::uuid[]),
  '{"result": "invalid_attachments"}'::jsonb, '4 ids are invalid');
select is(pg_temp.reply('hola', array['00000000-0000-0000-0000-0000000001c4', '00000000-0000-0000-0000-0000000001c4']::uuid[]),
  '{"result": "invalid_attachments"}'::jsonb, 'a duplicate id is invalid');
select is(pg_temp.reply('hola', array['00000000-0000-0000-0000-0000000001ff']::uuid[]), '{"result": "invalid_attachments"}'::jsonb, 'an unknown id is invalid');
select is(pg_temp.t1_messages(), 0, 'no message is stored for an invalid set');
select is((select count(*)::int from public.attachments where message_id is not null), 0, 'no attachment is linked for an invalid set');

-- a valid reply with two ids
select is((pg_temp.reply('con fotos', (select array[a, b] from ids))) ->> 'result', 'ok', 'two ready ids of this link are ok');
select is(
  (select count(*)::int from public.attachments a join public.messages m on m.id = a.message_id
   where a.id in ((select a from ids), (select b from ids)) and m.body = 'con fotos' and m.author = 'requester'),
  2, 'both are linked to the new message');
select is(
  (select detail from public.ticket_events where ticket_id = '00000000-0000-0000-0000-0000000001a1' and kind = 'attachment_added'),
  (select jsonb_build_object('count', 2, 'ids', jsonb_build_array(a, b)) from ids),
  'attachment_added names the count and the ids');
select is(
  (select actor from public.ticket_events where ticket_id = '00000000-0000-0000-0000-0000000001a1' and kind = 'attachment_added'),
  'requester', 'attachment_added is by the requester');
select is(pg_temp.reply('otra vez', (select array[a] from ids)), '{"result": "invalid_attachments"}'::jsonb, 'an already attached id is invalid');

-- image-only replies
select is((pg_temp.reply('', array['00000000-0000-0000-0000-0000000001c4']::uuid[])) ->> 'result', 'ok', 'an empty body with one ready id is ok');
select is((pg_temp.reply('   ', array['00000000-0000-0000-0000-0000000001c5']::uuid[])) ->> 'result', 'ok', 'a blank body with one ready id is ok');
select is(
  (select array_agg(m.body order by a.id) from public.attachments a join public.messages m on m.id = a.message_id
   where a.id in ('00000000-0000-0000-0000-0000000001c4', '00000000-0000-0000-0000-0000000001c5')),
  array['', ''], 'both are stored with body '''' and the image linked');
select is(pg_temp.reply('', '{}'::uuid[]), '{"result": "invalid_body"}'::jsonb, 'an empty body without images is invalid_body');
select is(pg_temp.reply('  ', '{}'), '{"result": "invalid_body"}'::jsonb, 'a blank body without images is invalid_body');
select is(pg_temp.t1_messages(), 3, 'invalid_body stores nothing');
select is(public.requester_reply(p_link_id => '00000000-0000-0000-0000-0000000001b1', p_body => 'sin fotos', p_status => 'waiting_on_staff') ->> 'result',
  'ok', 'the 3 named arguments still work (no attachment ids)');

-- messages_body_length: only a requester message may be empty
select throws_ok(
  $$insert into public.messages (ticket_id, author, body) values ('00000000-0000-0000-0000-0000000001a1', 'staff', '')$$,
  '23514', null, 'an empty staff message is refused');
-- A requester message of only spaces is not refused by the constraint: intake
-- keeps text verbatim (min 1 character, no trimming), as before. The RPC above
-- stores a blank body with images as ''.
select throws_ok(
  $$insert into public.messages (ticket_id, author, body, internal) values ('00000000-0000-0000-0000-0000000001a1', 'staff', '', true)$$,
  '23514', null, 'an empty staff note is refused');
select throws_ok(
  $$insert into public.messages (ticket_id, author, body) values ('00000000-0000-0000-0000-0000000001a1', 'requester', repeat('x', 5001))$$,
  '23514', null, 'a requester message over 5000 characters is refused');
select throws_ok(
  $$select public.create_ticket_from_intake('voluntariado', '00000000-0000-0000-0000-0000000001f1', 'volunteer', 'VOL-AR9',
      'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', '', null, repeat('9', 64))$$,
  '23514', null, 'intake with an empty message still fails');
select throws_ok(
  $$select public.staff_reply('SOP-900301', null, '', false, 'waiting_on_requester', repeat('8', 64))$$,
  '23514', null, 'a staff reply with an empty body still fails');

-- attach_to_first_message (TASK-026). t2 (link l2, plus a second link l2b):
-- an internal note first, then the first requester message, then a reply.
insert into public.case_links (id, ticket_id, token_hash)
values ('00000000-0000-0000-0000-0000000001b4', '00000000-0000-0000-0000-0000000001a2', repeat('4', 64));
insert into public.messages (id, ticket_id, author, body, internal, created_at)
values ('00000000-0000-0000-0000-0000000001e0', '00000000-0000-0000-0000-0000000001a2', 'staff', 'nota', true, now() - interval '3 minutes'),
       ('00000000-0000-0000-0000-0000000001e1', '00000000-0000-0000-0000-0000000001a2', 'requester', 'primero', false, now() - interval '2 minutes'),
       ('00000000-0000-0000-0000-0000000001e2', '00000000-0000-0000-0000-0000000001a2', 'requester', 'respuesta', false, now() - interval '1 minute');
insert into public.attachments (id, ticket_id, link_id, message_id, storage_path, status, width, height, bytes) values
  ('00000000-0000-0000-0000-0000000001d1', '00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', null, '00000000-0000-0000-0000-0000000001a2/d1.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-0000000001d2', '00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', null, '00000000-0000-0000-0000-0000000001a2/d2.webp', 'pending', null, null, null),
  ('00000000-0000-0000-0000-0000000001d3', '00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b4', null, '00000000-0000-0000-0000-0000000001a2/d3.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-0000000001d4', '00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', '00000000-0000-0000-0000-0000000001e2', '00000000-0000-0000-0000-0000000001a2/d4.webp', 'ready', 1, 1, 1);

create temp table d_ids as select array['00000000-0000-0000-0000-0000000001d1', '00000000-0000-0000-0000-0000000001d2',
  '00000000-0000-0000-0000-0000000001d3', '00000000-0000-0000-0000-0000000001d4']::uuid[] as ids;
select is(public.attach_to_first_message('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', (select ids from d_ids)),
  1, 'only the ready, unattached row of this ticket and link is attached');
select is((select message_id from public.attachments where id = '00000000-0000-0000-0000-0000000001d1'),
  '00000000-0000-0000-0000-0000000001e1'::uuid, 'it gets the first non-internal message, not the internal note');
select is(
  (select array_agg(coalesce(message_id::text, '-') order by id) from public.attachments
   where id in ('00000000-0000-0000-0000-0000000001d2', '00000000-0000-0000-0000-0000000001d3', '00000000-0000-0000-0000-0000000001d4')),
  array['-', '-', '00000000-0000-0000-0000-0000000001e2'],
  'a pending row, another link''s row and a row attached to another message are untouched');
select is(
  (select array_agg(actor || ' ' || detail::text) from public.ticket_events
   where ticket_id = '00000000-0000-0000-0000-0000000001a2' and kind = 'attachment_added'),
  array['voluntariado {"ids": ["00000000-0000-0000-0000-0000000001d1"], "count": 1}'],
  'one attachment_added event {count, ids} with the source as actor');
select is(public.attach_to_first_message('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', (select ids from d_ids)),
  0, 'a repeat attaches nothing');
select is((select count(*)::int from public.ticket_events
   where ticket_id = '00000000-0000-0000-0000-0000000001a2' and kind = 'attachment_added'),
  1, 'a repeat writes no event');
-- t4: open, a link, no messages.
insert into public.tickets (id, number, source, sender_kind, sender_ref, contact_name, contact_email, category, subject, status)
values ('00000000-0000-0000-0000-0000000001a4', 'SOP-900304', 'voluntariado', 'volunteer', 'VOL-AR4', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'waiting_on_staff');
insert into public.case_links (id, ticket_id, token_hash)
values ('00000000-0000-0000-0000-0000000001b5', '00000000-0000-0000-0000-0000000001a4', repeat('5', 64));
insert into public.attachments (id, ticket_id, link_id, message_id, storage_path, status, width, height, bytes) values
  ('00000000-0000-0000-0000-0000000001d9', '00000000-0000-0000-0000-0000000001a4', '00000000-0000-0000-0000-0000000001b5', null, '00000000-0000-0000-0000-0000000001a4/d9.webp', 'ready', 1, 1, 1);
select is(public.attach_to_first_message('00000000-0000-0000-0000-0000000001a4', '00000000-0000-0000-0000-0000000001b5',
    array['00000000-0000-0000-0000-0000000001d9']::uuid[]),
  0, 'a ticket without messages attaches nothing');

-- At most 3 images per message: e1 already holds d1. Rows made through the
-- case page (same link) cannot push it past 3.
insert into public.attachments (id, ticket_id, link_id, message_id, storage_path, status, width, height, bytes) values
  ('00000000-0000-0000-0000-0000000001d5', '00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', null, '00000000-0000-0000-0000-0000000001a2/d5.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-0000000001d6', '00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', null, '00000000-0000-0000-0000-0000000001a2/d6.webp', 'ready', 1, 1, 1),
  ('00000000-0000-0000-0000-0000000001d7', '00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2', null, '00000000-0000-0000-0000-0000000001a2/d7.webp', 'ready', 1, 1, 1);
select is(public.attach_to_first_message('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2',
    array['00000000-0000-0000-0000-0000000001d5', '00000000-0000-0000-0000-0000000001d6']::uuid[]),
  2, '1 attached + 2 more = 3: both are attached');
select is(public.attach_to_first_message('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000001b2',
    array['00000000-0000-0000-0000-0000000001d7']::uuid[]),
  0, '3 attached + 1 more: nothing is attached');
select is((select message_id from public.attachments where id = '00000000-0000-0000-0000-0000000001d7'), null,
  'the fourth image stays unattached');
select is((select count(*)::int from public.attachments where message_id = '00000000-0000-0000-0000-0000000001e1'), 3,
  'the first message holds 3 images');
select is((select count(*)::int from public.ticket_events
   where ticket_id = '00000000-0000-0000-0000-0000000001a2' and kind = 'attachment_added'),
  2, 'the refused attach writes no event');

-- A closed ticket (t3) gets nothing, even with a first message and a ready row.
insert into public.messages (id, ticket_id, author, body, internal)
values ('00000000-0000-0000-0000-0000000001e3', '00000000-0000-0000-0000-0000000001a3', 'requester', 'primero', false);
insert into public.attachments (id, ticket_id, link_id, message_id, storage_path, status, width, height, bytes) values
  ('00000000-0000-0000-0000-0000000001d8', '00000000-0000-0000-0000-0000000001a3', '00000000-0000-0000-0000-0000000001b3', null, '00000000-0000-0000-0000-0000000001a3/d8.webp', 'ready', 1, 1, 1);
select is(public.attach_to_first_message('00000000-0000-0000-0000-0000000001a3', '00000000-0000-0000-0000-0000000001b3',
    array['00000000-0000-0000-0000-0000000001d8']::uuid[]),
  0, 'a closed ticket attaches nothing');

select * from finish();
rollback;
