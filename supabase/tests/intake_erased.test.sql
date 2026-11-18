begin;
select plan(5);

-- intake_requests rows outlive their ticket (no personal data), so a retry
-- after an erasure cannot create the ticket again.
select is(
  (select confdeltype::text from pg_constraint
    where conrelid = 'public.intake_requests'::regclass and contype = 'f'),
  'n', 'intake_requests.ticket_id is ON DELETE SET NULL');

create temp table made as
select public.create_ticket_from_intake(
  'voluntariado', '00000000-0000-0000-0000-0000000000f1', 'volunteer', 'VOL-ERASED1',
  'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'Mensaje', null, repeat('d', 64)
) as r;

delete from public.tickets where number = (select r ->> 'number' from made);

select is(
  (select count(*)::int from public.intake_requests
    where source = 'voluntariado' and request_id = '00000000-0000-0000-0000-0000000000f1' and ticket_id is null),
  1, 'deleting a ticket leaves its intake_requests row with ticket_id null');

select is(
  public.create_ticket_from_intake(
    'voluntariado', '00000000-0000-0000-0000-0000000000f1', 'volunteer', 'VOL-ERASED1',
    'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'Mensaje', null, repeat('e', 64)),
  jsonb_build_object('created', false, 'erased', true),
  'a repeat of an erased case reports erased');
select is(
  (select count(*)::int from public.tickets where sender_ref = 'VOL-ERASED1'),
  0, 'a repeat of an erased case creates nothing');

select is(
  has_function_privilege('anon',
    'public.create_ticket_from_intake(public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text)',
    'execute')
  or has_function_privilege('authenticated',
    'public.create_ticket_from_intake(public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text)',
    'execute'),
  false, 'anon and authenticated still cannot execute create_ticket_from_intake');

select * from finish();
rollback;
