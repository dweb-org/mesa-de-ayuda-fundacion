-- An erasure must not be undone by a site's retry. intake_requests rows hold
-- no personal data, so they now outlive their ticket (ticket_id set to null),
-- and a repeat of an erased case reports it instead of creating it again.

alter table public.intake_requests
  drop constraint intake_requests_ticket_id_fkey,
  add constraint intake_requests_ticket_id_fkey
    foreign key (ticket_id) references public.tickets (id) on delete set null;

-- As in 20261118000002, plus: a case row whose ticket is gone (ticket_id null)
-- returns {"created": false, "erased": true} and creates nothing.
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

-- Restate the privileges of the replaced function: service role only.
revoke execute on function public.create_ticket_from_intake(
  public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.create_ticket_from_intake(
  public.ticket_source, uuid, public.sender_kind, text, text, text, public.ticket_category, text, text, text, text
) to service_role;

-- The table keeps no grants for anon or authenticated (RLS on, no policy).
revoke all on public.intake_requests from public, anon, authenticated;
