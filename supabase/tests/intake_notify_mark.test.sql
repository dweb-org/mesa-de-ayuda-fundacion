begin;
select plan(2);

-- A new ticket starts marked "correo no enviado"; the server clears the mark
-- only after the sender's email is sent.
create temp table made as
select public.create_ticket_from_intake(
  'reclutamiento', '00000000-0000-0000-0000-0000000000a9', 'candidate', 'MDL-MARK1',
  'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'Mensaje', null, repeat('f', 64)
) as r;

select isnt(
  (select notify_failed_at from public.tickets where number = (select r ->> 'number' from made)),
  null, 'a new ticket starts with notify_failed_at set');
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
