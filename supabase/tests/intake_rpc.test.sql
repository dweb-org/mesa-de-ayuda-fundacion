begin;
select plan(14);

-- Only the service role may call the intake functions.
select is(
  has_function_privilege('anon',
    'public.create_ticket_from_intake(public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text)',
    'execute'),
  false, 'anon cannot execute create_ticket_from_intake');
select is(
  has_function_privilege('authenticated',
    'public.create_ticket_from_intake(public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text)',
    'execute'),
  false, 'authenticated cannot execute create_ticket_from_intake');
select is(
  has_function_privilege('anon',
    'public.erase_sender_from_intake(public.ticket_source, uuid, public.sender_kind, text)', 'execute'),
  false, 'anon cannot execute erase_sender_from_intake');
select is(
  has_function_privilege('authenticated',
    'public.erase_sender_from_intake(public.ticket_source, uuid, public.sender_kind, text)', 'execute'),
  false, 'authenticated cannot execute erase_sender_from_intake');

-- One call creates the ticket, the first message, the link and the event.
create temp table first_call as
select public.create_ticket_from_intake(
  'reclutamiento', '00000000-0000-0000-0000-0000000000d1', 'candidate', 'MDL-RPC1',
  'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'Mensaje <b>tal cual</b>', null, repeat('b', 64)
) as r;

select is((select (r ->> 'created')::boolean from first_call), true, 'first call reports created');
select matches((select r ->> 'number' from first_call), '^SOP-\d{6}$', 'first call returns a ticket number');
select is(
  (select count(*)::int from public.tickets t join first_call f on t.number = f.r ->> 'number'),
  1, 'one ticket');
select is(
  (select body from public.messages m join public.tickets t on t.id = m.ticket_id
    join first_call f on t.number = f.r ->> 'number'),
  'Mensaje <b>tal cual</b>', 'one first message, stored as given');
select is(
  (select count(*)::int from public.case_links l join public.tickets t on t.id = l.ticket_id
    join first_call f on t.number = f.r ->> 'number' where l.token_hash = repeat('b', 64)),
  1, 'one case link with the given hash');
select is(
  (select count(*)::int from public.ticket_events e join public.tickets t on t.id = e.ticket_id
    join first_call f on t.number = f.r ->> 'number' where e.kind = 'created'),
  1, 'one created event');

-- The same (source, request_id) returns the same ticket and creates nothing.
select is(
  public.create_ticket_from_intake(
    'reclutamiento', '00000000-0000-0000-0000-0000000000d1', 'candidate', 'MDL-RPC1',
    'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto', 'Mensaje <b>tal cual</b>', null, repeat('c', 64)),
  jsonb_build_object('number', (select r ->> 'number' from first_call), 'created', false),
  'a repeat returns the same number with created = false');
select is(
  (select count(*)::int from public.tickets where sender_ref = 'MDL-RPC1'),
  1, 'a repeat creates no second ticket');

-- Erasure deletes the sender's tickets once; a repeat returns the stored count.
select is(
  public.erase_sender_from_intake('reclutamiento', '00000000-0000-0000-0000-0000000000e1', 'candidate', 'MDL-RPC1'),
  1, 'erase deletes the one ticket');
select is(
  public.erase_sender_from_intake('reclutamiento', '00000000-0000-0000-0000-0000000000e1', 'candidate', 'MDL-RPC1'),
  1, 'a repeated erase returns the stored count');

select * from finish();
rollback;
