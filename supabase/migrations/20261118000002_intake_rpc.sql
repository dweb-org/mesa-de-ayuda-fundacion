-- Intake: create a case and erase a sender, each in one transaction.
-- Called only by the server with the service role (src/server/tickets.ts).

-- Optional context from the site (page, vacancy title).
alter table public.tickets add column context text;

-- Field bounds, again in the database (the zod schema enforces them first).
alter table public.tickets
  add constraint tickets_sender_ref_length check (char_length(sender_ref) between 1 and 64),
  add constraint tickets_contact_name_length check (char_length(contact_name) between 1 and 120),
  add constraint tickets_contact_email_length check (char_length(contact_email) between 3 and 254),
  add constraint tickets_subject_length check (char_length(subject) between 1 and 150),
  add constraint tickets_context_length check (context is null or char_length(context) <= 500);
alter table public.messages
  add constraint messages_body_length check (char_length(body) between 1 and 5000);

-- Creates the ticket, its first message, its link and its event, or, when
-- (source, request_id) was already seen, returns that ticket's number.
-- Returns {"number": "SOP-000123", "created": true|false}.
create function public.create_ticket_from_intake(
  p_source public.ticket_source,
  p_request_id uuid,
  p_sender_kind public.sender_kind,
  p_sender_ref text,
  p_name text,
  p_email text,
  p_category public.ticket_category,
  p_subject text,
  p_message text,
  p_context text,
  p_token_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_kind text;
  v_ticket_id uuid;
  v_number text;
begin
  -- A concurrent twin waits here on the unique key, then sees the committed row.
  insert into public.intake_requests (source, request_id, kind)
  values (p_source, p_request_id, 'case')
  on conflict (source, request_id) do nothing;

  if not found then
    select r.kind, t.number into v_kind, v_number
    from public.intake_requests r
    left join public.tickets t on t.id = r.ticket_id
    where r.source = p_source and r.request_id = p_request_id;
    if v_kind is distinct from 'case' or v_number is null then
      raise exception 'request_id_in_use' using errcode = 'MA001';
    end if;
    return jsonb_build_object('number', v_number, 'created', false);
  end if;

  insert into public.tickets
    (source, sender_kind, sender_ref, contact_name, contact_email, category, subject, context)
  values
    (p_source, p_sender_kind, p_sender_ref, p_name, p_email, p_category, p_subject, p_context)
  returning id, number into v_ticket_id, v_number;

  insert into public.messages (ticket_id, author, body)
  values (v_ticket_id, 'requester', p_message);

  insert into public.case_links (ticket_id, token_hash)
  values (v_ticket_id, p_token_hash);

  insert into public.ticket_events (ticket_id, actor, kind)
  values (v_ticket_id, p_source::text, 'created');

  update public.intake_requests
  set ticket_id = v_ticket_id, result = jsonb_build_object('number', v_number)
  where source = p_source and request_id = p_request_id;

  return jsonb_build_object('number', v_number, 'created', true);
end;
$$;

-- Deletes every ticket of one sender from one source (messages, links and
-- events cascade) and returns the count. A repeated (source, request_id)
-- returns the stored count and deletes nothing. The audit event keeps only
-- the source, the time and the count.
create function public.erase_sender_from_intake(
  p_source public.ticket_source,
  p_request_id uuid,
  p_sender_kind public.sender_kind,
  p_sender_ref text
)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_kind text;
  v_result jsonb;
  v_deleted int;
begin
  insert into public.intake_requests (source, request_id, kind)
  values (p_source, p_request_id, 'erase')
  on conflict (source, request_id) do nothing;

  if not found then
    select r.kind, r.result into v_kind, v_result
    from public.intake_requests r
    where r.source = p_source and r.request_id = p_request_id;
    if v_kind is distinct from 'erase' or v_result is null then
      raise exception 'request_id_in_use' using errcode = 'MA001';
    end if;
    return (v_result ->> 'deleted')::int;
  end if;

  delete from public.tickets
  where source = p_source and sender_kind = p_sender_kind and sender_ref = p_sender_ref;
  get diagnostics v_deleted = row_count;

  update public.intake_requests
  set result = jsonb_build_object('deleted', v_deleted)
  where source = p_source and request_id = p_request_id;

  insert into public.ticket_events (ticket_id, actor, kind, detail)
  values (null, p_source::text, 'erase', jsonb_build_object('deleted', v_deleted));

  return v_deleted;
end;
$$;

-- Supabase's default privileges grant new functions to anon and authenticated: close that.
revoke execute on function public.create_ticket_from_intake(
  public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.create_ticket_from_intake(
  public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text
) to service_role;

revoke execute on function public.erase_sender_from_intake(
  public.ticket_source, uuid, public.sender_kind, text
) from public, anon, authenticated;
grant execute on function public.erase_sender_from_intake(
  public.ticket_source, uuid, public.sender_kind, text
) to service_role;
