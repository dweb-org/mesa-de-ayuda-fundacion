begin;
select plan(3);

-- Sequence changes are transactional here, so this starts from 1 and rolls back.
alter sequence public.ticket_seq restart with 1;

insert into public.tickets (source, sender_kind, sender_ref, contact_name, contact_email, category, subject)
values ('reclutamiento', 'candidate', 'MDL-PRUEBA1', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto de prueba');
insert into public.tickets (source, sender_kind, sender_ref, contact_name, contact_email, category, subject)
values ('voluntariado', 'volunteer', 'VOL-PRUEBA2', 'Persona Prueba', 'prueba@example.com', 'otro', 'Asunto de prueba');

select is((select count(*)::int from public.tickets), 2, 'two tickets inserted');
select ok(exists (select 1 from public.tickets where number = 'SOP-000001'), 'first ticket is SOP-000001');
select ok(exists (select 1 from public.tickets where number = 'SOP-000002'), 'second ticket is SOP-000002');

select * from finish();
rollback;
