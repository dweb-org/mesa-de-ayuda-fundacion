-- A ticket is created already marked "correo no enviado" (notify_failed_at =
-- now()) in the same transaction; src/server/tickets.ts clears the mark only
-- after the sender's email succeeds. If SMTP hangs and the function is killed,
-- the ticket stays flagged and "reenviar enlace" can send it again.

-- As in 20261118000003, plus notify_failed_at set at creation.
create or replace function public.create_ticket_from_intake(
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
    if v_kind is distinct from 'case' then
      raise exception 'request_id_in_use' using errcode = 'MA001';
    end if;
    if v_number is null then
      return jsonb_build_object('created', false, 'erased', true);
    end if;
    return jsonb_build_object('number', v_number, 'created', false);
  end if;

  -- notify_failed_at starts set; the server clears it once the sender's email
  -- is sent, so a function killed mid-send leaves the ticket flagged.
  insert into public.tickets
    (source, sender_kind, sender_ref, contact_name, contact_email, category, subject, context,
     notify_failed_at)
  values
    (p_source, p_sender_kind, p_sender_ref, p_name, p_email, p_category, p_subject, p_context,
     now())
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

-- Restate the privileges of the replaced function: service role only.
revoke execute on function public.create_ticket_from_intake(
  public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.create_ticket_from_intake(
  public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text
) to service_role;
