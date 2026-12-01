-- Images sent with a new case (plan 2026-12-01, TASK-026, APR-010): the signed
-- confirm route attaches the ready images of the case's intake link to the
-- case's first message. Called only by the server with the service role, after
-- it has verified the site's signature, found the intake link by source and
-- number, applied the per-link confirm limit and checked the files.
-- SECURITY INVOKER and search_path '', as the other attachment functions
-- (20261118000015). Events hold a count and ids only (rule 7).

-- Sets message_id to the ticket's first non-internal message for the rows of
-- p_ids that are ready, unattached and belong to this ticket and link. Each
-- row is updated at most once: a concurrent or repeated call finds message_id
-- set and leaves it. Writes attachment_added {count, ids} (actor: the ticket's
-- source) when it attached any, and returns how many it attached (0 when the
-- ticket has no non-internal message).
create function public.attach_to_first_message(p_ticket_id uuid, p_link_id uuid, p_ids uuid[])
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_message_id uuid;
  v_source public.ticket_source;
  v_ids uuid[];
begin
  select m.id, t.source into v_message_id, v_source
  from public.messages m
  join public.tickets t on t.id = m.ticket_id
  where m.ticket_id = p_ticket_id and not m.internal
  order by m.created_at, m.id
  limit 1;
  if v_message_id is null then
    return 0;
  end if;

  with attached as (
    update public.attachments
    set message_id = v_message_id
    where id = any (coalesce(p_ids, '{}'))
      and ticket_id = p_ticket_id
      and link_id = p_link_id
      and status = 'ready'
      and message_id is null
    returning id
  )
  select coalesce(array_agg(id order by id), '{}') into v_ids from attached;

  if cardinality(v_ids) > 0 then
    insert into public.ticket_events (ticket_id, actor, kind, detail)
    values (p_ticket_id, v_source::text, 'attachment_added',
            jsonb_build_object('count', cardinality(v_ids), 'ids', to_jsonb(v_ids)));
  end if;
  return cardinality(v_ids);
end;
$$;

revoke execute on function public.attach_to_first_message(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.attach_to_first_message(uuid, uuid, uuid[]) to service_role;
