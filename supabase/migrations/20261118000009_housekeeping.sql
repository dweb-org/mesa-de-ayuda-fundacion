-- Daily housekeeping, in batches. The server decides which tickets are due
-- (src/server/status.ts holds the timers) and passes each one with the
-- timestamps it saw. A function re-checks that nothing moved since, locks the
-- row with skip locked, then acts: a run is safe to repeat and safe beside
-- another run. Events hold no personal data.

-- Closes the listed tickets through staff_apply_status. p_items is
-- [{id, last_activity_at}]. A ticket is skipped when it is locked by someone
-- else, has left resolved / waiting_on_requester, or has had activity since
-- the server read it. Returns the number closed.
create function public.housekeeping_close(p_items jsonb)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_item jsonb;
  v_ticket public.tickets%rowtype;
  v_closed int := 0;
begin
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_ticket from public.tickets
    where id = (v_item ->> 'id')::uuid
      and status in ('resolved', 'waiting_on_requester')
      and last_activity_at = (v_item ->> 'last_activity_at')::timestamptz
    for update skip locked;
    if not found then
      continue;
    end if;
    perform public.staff_apply_status(v_ticket.id, 'closed');
    insert into public.ticket_events (ticket_id, actor, kind, detail)
    values (v_ticket.id, 'system', 'status_changed',
            jsonb_build_object('from', v_ticket.status, 'to', 'closed', 'reason', 'auto_close'));
    v_closed := v_closed + 1;
  end loop;
  return v_closed;
end;
$$;

-- Deletes the listed tickets (cascading to messages, links and events).
-- p_items is [{id, last_activity_at, closed_at}]; a ticket is skipped when it
-- is locked, or its last_activity_at or closed_at moved since the server read
-- it. Returns the number deleted.
create function public.housekeeping_delete(p_items jsonb)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_item jsonb;
  v_id uuid;
  v_deleted int := 0;
begin
  for v_item in select * from jsonb_array_elements(p_items) loop
    select id into v_id from public.tickets
    where id = (v_item ->> 'id')::uuid
      and last_activity_at = (v_item ->> 'last_activity_at')::timestamptz
      and closed_at is not distinct from (v_item ->> 'closed_at')::timestamptz
    for update skip locked;
    if not found then
      continue;
    end if;
    delete from public.tickets where id = v_id;
    v_deleted := v_deleted + 1;
  end loop;
  return v_deleted;
end;
$$;

-- Removes rate-limit rows whose window started more than a day before p_now
-- (every window is an hour at most, so it ended long before). Returns the count.
create function public.housekeeping_prune_rate_limits(p_now timestamptz)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_pruned int;
begin
  delete from public.rate_limits where window_start < p_now - interval '1 day';
  get diagnostics v_pruned = row_count;
  return v_pruned;
end;
$$;

revoke execute on function public.housekeeping_close(jsonb) from public, anon, authenticated;
revoke execute on function public.housekeeping_delete(jsonb) from public, anon, authenticated;
revoke execute on function public.housekeeping_prune_rate_limits(timestamptz) from public, anon, authenticated;
grant execute on function public.housekeeping_close(jsonb) to service_role;
grant execute on function public.housekeeping_delete(jsonb) to service_role;
grant execute on function public.housekeeping_prune_rate_limits(timestamptz) to service_role;
