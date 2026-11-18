-- Staff writes, each in one transaction. Called only by the server with the
-- service role, after it has checked the caller with is_staff() through the
-- caller's own session. Events hold no personal data: the actor is the staff
-- user's id and the detail names statuses or the ticket number only.

-- Status change stamps: resolved stamps resolved_at; closed stamps closed_at
-- and keeps resolved_at; any open status clears both.
create function public.staff_apply_status(p_ticket_id uuid, p_status public.ticket_status)
returns void
language sql
set search_path = ''
as $$
  update public.tickets
  set status = p_status,
      resolved_at = case
        when p_status = 'resolved' then now()
        when p_status = 'closed' then resolved_at
        else null end,
      closed_at = case when p_status = 'closed' then now() else null end,
      last_activity_at = now(),
      updated_at = now()
  where id = p_ticket_id and status is distinct from p_status;
$$;

-- A staff reply or internal note. A reply (p_internal = false) may add a new
-- case link (p_token_hash) for the email, and sets p_status. A note changes
-- the status only when p_status is given and leaves last_activity_at alone.
-- Returns null when the ticket does not exist.
create function public.staff_reply(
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

-- Returns false when the ticket does not exist.
create function public.staff_set_status(p_number text, p_staff_user_id uuid, p_status public.ticket_status)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_ticket public.tickets%rowtype;
begin
  select * into v_ticket from public.tickets where number = p_number for update;
  if not found then
    return false;
  end if;
  if p_status is distinct from v_ticket.status then
    perform public.staff_apply_status(v_ticket.id, p_status);
    insert into public.ticket_events (ticket_id, actor, kind, detail)
    values (v_ticket.id, 'staff:' || p_staff_user_id, 'status_changed',
            jsonb_build_object('from', v_ticket.status, 'to', p_status));
  end if;
  return true;
end;
$$;

-- Revokes every active link and adds one. notify_failed_at is cleared by the
-- server only after the new link's email is sent. Returns null when the
-- ticket does not exist.
create function public.staff_reissue_link(p_number text, p_staff_user_id uuid, p_token_hash text)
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
  insert into public.ticket_events (ticket_id, actor, kind, detail)
  values (v_ticket.id, 'staff:' || p_staff_user_id, 'link_reissued', jsonb_build_object('revoked', v_revoked));
  return jsonb_build_object('contact_email', v_ticket.contact_email);
end;
$$;

-- Deletes the ticket (cascading to messages, links and events). The audit
-- event outlives it with ticket_id null and only the number. Returns false
-- when the ticket does not exist.
create function public.staff_delete_ticket(p_number text, p_staff_user_id uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  delete from public.tickets where number = p_number;
  if not found then
    return false;
  end if;
  insert into public.ticket_events (ticket_id, actor, kind, detail)
  values (null, 'staff:' || p_staff_user_id, 'deleted', jsonb_build_object('number', p_number));
  return true;
end;
$$;

-- Supabase's default privileges grant new functions to anon and authenticated: close that.
revoke execute on function public.staff_apply_status(uuid, public.ticket_status) from public, anon, authenticated;
revoke execute on function public.staff_reply(text, uuid, text, boolean, public.ticket_status, text)
  from public, anon, authenticated;
revoke execute on function public.staff_set_status(text, uuid, public.ticket_status) from public, anon, authenticated;
revoke execute on function public.staff_reissue_link(text, uuid, text) from public, anon, authenticated;
revoke execute on function public.staff_delete_ticket(text, uuid) from public, anon, authenticated;

grant execute on function public.staff_apply_status(uuid, public.ticket_status) to service_role;
grant execute on function public.staff_reply(text, uuid, text, boolean, public.ticket_status, text) to service_role;
grant execute on function public.staff_set_status(text, uuid, public.ticket_status) to service_role;
grant execute on function public.staff_reissue_link(text, uuid, text) to service_role;
grant execute on function public.staff_delete_ticket(text, uuid) to service_role;
