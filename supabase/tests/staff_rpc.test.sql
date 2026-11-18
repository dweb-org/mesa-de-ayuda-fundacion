begin;
select plan(23);

-- Only the service role runs the staff write functions; the server checks
-- is_staff() through the caller's session before calling them.
select is(
  (select bool_or(has_function_privilege(r, f, 'execute'))
   from unnest(array['anon', 'authenticated']) r,
        unnest(array[
          'public.staff_apply_status(uuid, public.ticket_status)',
          'public.staff_reply(text, uuid, text, boolean, public.ticket_status, text)',
          'public.staff_set_status(text, uuid, public.ticket_status)',
          'public.staff_reissue_link(text, uuid, text)',
          'public.staff_delete_ticket(text, uuid)'
        ]) f),
  false, 'anon and authenticated cannot execute any staff function');
select is(has_function_privilege('public', 'public.staff_reply(text, uuid, text, boolean, public.ticket_status, text)', 'execute'),
  false, 'PUBLIC cannot execute staff_reply');

insert into auth.users (id, instance_id, aud, role, email)
values ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staff-rpc@example.com');
insert into public.tickets (id, number, source, sender_kind, sender_ref, contact_name, contact_email, category, subject, status)
values ('00000000-0000-0000-0000-0000000000d2', 'SOP-900101', 'reclutamiento', 'candidate', 'MDL-RPC1', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'waiting_on_staff');
insert into public.case_links (ticket_id, token_hash) values ('00000000-0000-0000-0000-0000000000d2', repeat('1', 64));

-- A note leaves the status and last_activity_at alone.
update public.tickets set last_activity_at = now() - interval '1 day' where number = 'SOP-900101';
select public.staff_reply('SOP-900101', '00000000-0000-0000-0000-0000000000d1', 'Nota', true, null, null);
select is((select status::text from public.tickets where number = 'SOP-900101'), 'waiting_on_staff', 'a note keeps the status');
select ok((select last_activity_at < now() - interval '1 hour' from public.tickets where number = 'SOP-900101'),
  'a note does not count as activity');

-- A reply adds the email's link and sets the status.
select is(
  public.staff_reply('SOP-900101', '00000000-0000-0000-0000-0000000000d1', 'Hola', false, 'resolved', repeat('2', 64)) ->> 'contact_email',
  'prueba@example.com', 'a reply returns the address to mail');
select ok((select resolved_at is not null and status = 'resolved' from public.tickets where number = 'SOP-900101'),
  'resolved stamps resolved_at');
select is((select count(*)::int from public.case_links where ticket_id = '00000000-0000-0000-0000-0000000000d2' and revoked_at is null),
  2, 'a reply adds a link and keeps the earlier one active (owner decision: links stay valid)');
select is((select revoked_at from public.case_links where token_hash = repeat('1', 64)),
  null, 'a reply does not revoke the previous link');

select ok(public.staff_set_status('SOP-900101', '00000000-0000-0000-0000-0000000000d1', 'closed'), 'set_status finds the ticket');
select ok((select closed_at is not null and resolved_at is not null from public.tickets where number = 'SOP-900101'),
  'closed stamps closed_at and keeps resolved_at');

-- Issuing a link marks the ticket in the same transaction; a note does not.
update public.tickets set notify_failed_at = null where number = 'SOP-900101';
select public.staff_reply('SOP-900101', '00000000-0000-0000-0000-0000000000d1', 'Nota', true, null, null);
select is((select notify_failed_at from public.tickets where number = 'SOP-900101'), null, 'a note leaves the mark alone');
select public.staff_reply('SOP-900101', '00000000-0000-0000-0000-0000000000d1', 'Hola', false, null, repeat('4', 64));
select isnt((select notify_failed_at from public.tickets where number = 'SOP-900101'), null, 'a reply with a new link sets the mark');

-- The mark is cleared only by the email of the newest link (the concurrent un-mark race).
select is(public.clear_notify_mark('SOP-900101', repeat('2', 64)), false,
  'an older link''s email does not clear the mark a newer link set');
select isnt((select notify_failed_at from public.tickets where number = 'SOP-900101'), null, 'the mark stays');
select is(public.clear_notify_mark('SOP-900101', repeat('9', 64)), false, 'an unknown link clears nothing');
select is(public.clear_notify_mark('SOP-900101', repeat('4', 64)), true, 'the newest link''s email clears the mark');
select is((select notify_failed_at from public.tickets where number = 'SOP-900101'), null, 'the mark is cleared');
select is(has_function_privilege('anon', 'public.clear_notify_mark(text, text)', 'execute')
       or has_function_privilege('authenticated', 'public.clear_notify_mark(text, text)', 'execute')
       or has_function_privilege('public', 'public.clear_notify_mark(text, text)', 'execute'),
  false, 'only the service role can clear the mark');

-- Reissue revokes every active link and adds one.
update public.tickets set notify_failed_at = null where number = 'SOP-900101';
select public.staff_reissue_link('SOP-900101', '00000000-0000-0000-0000-0000000000d1', repeat('3', 64));
select isnt((select notify_failed_at from public.tickets where number = 'SOP-900101'), null, 'reissue sets the mark');
select is(
  (select array_agg(left(token_hash, 1) order by token_hash) from public.case_links
   where ticket_id = '00000000-0000-0000-0000-0000000000d2' and revoked_at is null),
  array['3'], 'reissue leaves only the new link active');

-- Delete removes the ticket and everything that hangs from it.
select ok(public.staff_delete_ticket('SOP-900101', '00000000-0000-0000-0000-0000000000d1'), 'delete finds the ticket');
select is(
  (select count(*)::int from public.messages where ticket_id = '00000000-0000-0000-0000-0000000000d2')
  + (select count(*)::int from public.case_links where ticket_id = '00000000-0000-0000-0000-0000000000d2')
  + (select count(*)::int from public.ticket_events where ticket_id = '00000000-0000-0000-0000-0000000000d2'),
  0, 'no messages, links or events remain for the deleted ticket');
select is(public.staff_reply('SOP-900101', '00000000-0000-0000-0000-0000000000d1', 'Hola', false, null, null),
  null, 'a reply to a missing ticket returns null');

select * from finish();
rollback;
