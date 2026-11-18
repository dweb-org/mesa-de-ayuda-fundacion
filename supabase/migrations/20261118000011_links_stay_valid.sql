-- Owner decision (2026-11-18): case links stay valid. It reverses the
-- one-active-link rule of 20261118000006: a staff reply issues a new link for
-- its email and revokes nothing; only staff_reissue_link ("Reenviar enlace")
-- revokes every earlier link.
--
-- "Correo no enviado" keeps its rule (20261118000004, 20261118000007): it is
-- set in the transaction that issues a link and cleared only after that
-- link's email is sent. clear_notify_mark clears it only when no newer link
-- has been issued since, so an earlier email that finishes late cannot clear
-- the mark a newer, unsent link set.
--
-- "Newer" is the order in which links were issued: issued_seq, taken from an
-- identity while the ticket row is locked, so it follows the lock order. (The
-- created_at default, now(), is the transaction's start time and can disagree
-- with that order when two transactions overlap.)

alter table public.case_links add column issued_seq bigint generated always as identity;
revoke all on sequence public.case_links_issued_seq_seq from public, anon, authenticated;

-- As in 20261118000007, minus the revocation of earlier links.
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

-- Clears "correo no enviado" after the email carrying the link with this hash
-- was sent, but only while that link is active and is the ticket's newest
-- link. The ticket row is locked first (as staff_reply, staff_reissue_link and
-- create_ticket_from_intake lock or create it while issuing a link), so a link
-- issued concurrently is either committed and seen here, or waits for this.
-- Returns true when the mark was cleared.
create function public.clear_notify_mark(p_number text, p_token_hash text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_ticket_id uuid;
  v_link public.case_links%rowtype;
begin
  select id into v_ticket_id from public.tickets where number = p_number for update;
  if not found then
    return false;
  end if;
  select * into v_link from public.case_links
  where ticket_id = v_ticket_id and token_hash = p_token_hash and revoked_at is null;
  if not found then
    return false;
  end if;
  if exists (
    select 1 from public.case_links
    where ticket_id = v_ticket_id and issued_seq > v_link.issued_seq
  ) then
    return false;
  end if;
  update public.tickets set notify_failed_at = null where id = v_ticket_id;
  return true;
end;
$$;

revoke execute on function public.staff_reply(text, uuid, text, boolean, public.ticket_status, text)
  from public, anon, authenticated;
grant execute on function public.staff_reply(text, uuid, text, boolean, public.ticket_status, text) to service_role;
revoke execute on function public.clear_notify_mark(text, text) from public, anon, authenticated;
grant execute on function public.clear_notify_mark(text, text) to service_role;
