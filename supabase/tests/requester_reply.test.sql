begin;
select plan(13);

select is(
  (select bool_or(has_function_privilege(r, 'public.requester_reply(uuid, text, public.ticket_status, uuid[])', 'execute'))
   from unnest(array['public', 'anon', 'authenticated']) r),
  false, 'PUBLIC, anon and authenticated cannot execute requester_reply');
select is(
  (select prosecdef from pg_proc where oid = 'public.requester_reply(uuid, text, public.ticket_status, uuid[])'::regprocedure),
  false, 'requester_reply is not SECURITY DEFINER');

insert into public.tickets (id, number, source, sender_kind, sender_ref, contact_name, contact_email, category, subject, status, resolved_at, last_activity_at)
values ('00000000-0000-0000-0000-0000000000e1', 'SOP-900201', 'voluntariado', 'volunteer', 'VOL-RR1', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'resolved', now() - interval '1 day', now() - interval '1 day'),
       ('00000000-0000-0000-0000-0000000000e2', 'SOP-900202', 'voluntariado', 'volunteer', 'VOL-RR2', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'closed', null, now() - interval '1 day');
insert into public.case_links (id, ticket_id, token_hash, revoked_at)
values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e1', repeat('a', 64), null),
       ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000e2', repeat('b', 64), null),
       ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000e1', repeat('c', 64), now());

-- A reply on resolved reopens the ticket as waiting_on_staff.
select is(
  public.requester_reply('00000000-0000-0000-0000-0000000000f1', '<b>hola</b>', 'waiting_on_staff'),
  '{"result": "ok", "number": "SOP-900201", "source": "voluntariado"}'::jsonb, 'a reply returns ok, number and source');
select is((select status::text from public.tickets where number = 'SOP-900201'), 'waiting_on_staff', 'resolved reopens as waiting_on_staff');
select is((select resolved_at from public.tickets where number = 'SOP-900201'), null, 'reopening clears resolved_at');
select ok((select last_activity_at > now() - interval '1 minute' from public.tickets where number = 'SOP-900201'), 'a reply bumps last_activity_at');
select is((select body from public.messages where ticket_id = '00000000-0000-0000-0000-0000000000e1'), '<b>hola</b>', 'the body is stored verbatim');
select is((select author || ':' || internal from public.messages where ticket_id = '00000000-0000-0000-0000-0000000000e1'), 'requester:false', 'stored as a non-internal requester message');
select is(
  (select array_agg(kind || ' ' || actor || ' ' || detail::text order by kind) from public.ticket_events where ticket_id = '00000000-0000-0000-0000-0000000000e1'),
  array['requester_reply requester {}', 'status_changed requester {"to": "waiting_on_staff", "from": "resolved"}'],
  'the audit trail names statuses only');

-- A second reply keeps the status and adds no status event.
select public.requester_reply('00000000-0000-0000-0000-0000000000f1', 'otra', 'waiting_on_staff');
select is((select count(*)::int from public.ticket_events where ticket_id = '00000000-0000-0000-0000-0000000000e1' and kind = 'status_changed'), 1, 'no status event when the status stays');

-- A closed ticket takes no replies; a revoked or unknown link finds nothing.
select is(public.requester_reply('00000000-0000-0000-0000-0000000000f2', 'hola', 'waiting_on_staff'), '{"result": "closed"}'::jsonb, 'closed is refused');
select is((select count(*)::int from public.messages where ticket_id = '00000000-0000-0000-0000-0000000000e2'), 0, 'nothing is stored on a closed ticket');
select is(
  (select count(*)::int from (values
     (public.requester_reply('00000000-0000-0000-0000-0000000000f3', 'hola', 'waiting_on_staff')),
     (public.requester_reply('00000000-0000-0000-0000-0000000000ff', 'hola', 'waiting_on_staff'))) v(r)
   where r is null),
  2, 'a revoked or unknown link returns null');

select * from finish();
rollback;
