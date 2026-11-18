-- "Correo no enviado" is set in the same transaction that revokes the old
-- links and issues the new one; the server clears it only after the email with
-- the new link is sent (as intake does, 20261118000004). If the email fails,
-- outlasts its budget, or the function dies before sending, the mark stays and
-- the inbox shows that the sender may hold no working link.

-- As in 20261118000006, plus: a new link sets notify_failed_at.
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
      update public.tickets set notify_failed_at = now() where id = v_ticket.id;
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

-- As in 20261118000005, plus: the new link sets notify_failed_at.
create or replace function public.staff_reissue_link(p_number text, p_staff_user_id uuid, p_token_hash text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ticket public.tickets%rowtype;
  v_revoked int;
begin
  select * into v_ticket from public.tickets where number = p_number for update;
  if not found then
    return null;
  end if;
  update public.case_links set revoked_at = now()
  where ticket_id = v_ticket.id and revoked_at is null;
  get diagnostics v_revoked = row_count;
  insert into public.case_links (ticket_id, token_hash) values (v_ticket.id, p_token_hash);
  update public.tickets set notify_failed_at = now() where id = v_ticket.id;
  insert into public.ticket_events (ticket_id, actor, kind, detail)
  values (v_ticket.id, 'staff:' || p_staff_user_id, 'link_reissued', jsonb_build_object('revoked', v_revoked));
  return jsonb_build_object('contact_email', v_ticket.contact_email);
end;
$$;

-- create or replace keeps the existing privileges; restated for clarity.
revoke execute on function public.staff_reply(text, uuid, text, boolean, public.ticket_status, text)
  from public, anon, authenticated;
revoke execute on function public.staff_reissue_link(text, uuid, text) from public, anon, authenticated;
grant execute on function public.staff_reply(text, uuid, text, boolean, public.ticket_status, text) to service_role;
grant execute on function public.staff_reissue_link(text, uuid, text) to service_role;
