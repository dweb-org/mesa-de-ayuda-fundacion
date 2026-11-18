-- A sender's reply from the case page, in one transaction. Called only by the
-- server with the service role, after it has checked the case link (by token
-- hash), Turnstile and the per-link rate limit. SECURITY INVOKER: it runs with
-- the service role's own rights. Events hold no personal data or text: the
-- actor is 'requester' and the detail names statuses only.
--
-- p_status is the status the server's rule (statusAfterRequesterReply) gives
-- for an open ticket. The ticket is locked and re-read here, so a case closed
-- since the server's read is still refused: a closed ticket takes no replies.
--
-- Returns null when the link is no longer active (revoked or its ticket
-- deleted since the lookup), {"result":"closed"} when the ticket is closed,
-- and {"result":"ok","number":…,"source":…} after the reply is stored.
create function public.requester_reply(p_link_id uuid, p_body text, p_status public.ticket_status)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ticket public.tickets%rowtype;
begin
  select t.* into v_ticket
  from public.tickets t
  join public.case_links l on l.ticket_id = t.id
  where l.id = p_link_id and l.revoked_at is null
  for update of t;
  if not found then
    return null;
  end if;
  if v_ticket.status = 'closed' or p_status = 'closed' then
    return jsonb_build_object('result', 'closed');
  end if;

  insert into public.messages (ticket_id, author, body, internal)
  values (v_ticket.id, 'requester', p_body, false);

  if p_status is distinct from v_ticket.status then
    perform public.staff_apply_status(v_ticket.id, p_status);
    insert into public.ticket_events (ticket_id, actor, kind, detail)
    values (v_ticket.id, 'requester', 'status_changed',
            jsonb_build_object('from', v_ticket.status, 'to', p_status));
  end if;
  update public.tickets set last_activity_at = now(), updated_at = now() where id = v_ticket.id;

  insert into public.ticket_events (ticket_id, actor, kind, detail)
  values (v_ticket.id, 'requester', 'requester_reply', '{}'::jsonb);

  return jsonb_build_object('result', 'ok', 'number', v_ticket.number, 'source', v_ticket.source);
end;
$$;

-- Supabase's default privileges grant new functions to anon and authenticated: close that.
revoke execute on function public.requester_reply(uuid, text, public.ticket_status) from public, anon, authenticated;
grant execute on function public.requester_reply(uuid, text, public.ticket_status) to service_role;
