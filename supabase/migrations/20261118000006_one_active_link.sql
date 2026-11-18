-- One active link per ticket (controller ruling): every email that carries a
-- case link issues a new link and revokes the ticket's earlier ones in the same
-- transaction. Intake creates the first link (create_ticket_from_intake);
-- staff_reissue_link already revokes; this makes staff_reply revoke too.

-- A staff reply or internal note. A reply (p_internal = false) with
-- p_token_hash revokes every active link of the ticket and adds the new one
-- for the email (one active link per ticket), and sets p_status. A note changes
-- the status only when p_status is given and leaves last_activity_at alone.
-- Returns null when the ticket does not exist.
create or replace function public.staff_reply(
  p_number text,
  p_staff_user_id uuid,
  p_body text,
  p_internal boolean,
  p_status public.ticket_status,
  p_token_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ticket public.tickets%rowtype;
begin
  select * into v_ticket from public.tickets where number = p_number for update;
  if not found then
    return null;
  end if;

  insert into public.messages (ticket_id, author, staff_user_id, body, internal)
  values (v_ticket.id, 'staff', p_staff_user_id, p_body, p_internal);

  if not p_internal then
    update public.tickets set last_activity_at = now(), updated_at = now() where id = v_ticket.id;
    if p_token_hash is not null then
      update public.case_links set revoked_at = now()
      where ticket_id = v_ticket.id and revoked_at is null;
      insert into public.case_links (ticket_id, token_hash) values (v_ticket.id, p_token_hash);
    end if;
  end if;

  if p_status is not null and p_status is distinct from v_ticket.status then
    perform public.staff_apply_status(v_ticket.id, p_status);
    insert into public.ticket_events (ticket_id, actor, kind, detail)
    values (v_ticket.id, 'staff:' || p_staff_user_id, 'status_changed',
            jsonb_build_object('from', v_ticket.status, 'to', p_status));
  end if;

  insert into public.ticket_events (ticket_id, actor, kind, detail)
  values (v_ticket.id, 'staff:' || p_staff_user_id,
          case when p_internal then 'staff_note' else 'staff_reply' end, '{}'::jsonb);

  return jsonb_build_object('contact_email', v_ticket.contact_email);
end;
$$;

-- create or replace keeps the privileges set in 20261118000005; restated for clarity.
revoke execute on function public.staff_reply(text, uuid, text, boolean, public.ticket_status, text)
  from public, anon, authenticated;
grant execute on function public.staff_reply(text, uuid, text, boolean, public.ticket_status, text) to service_role;
