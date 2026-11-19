-- Photo attachments (addendum 5.2): upload slots, the check result, and the
-- reply that links ready images to the new message. Called only by the server
-- with the service role, after it has found the active case link by token hash
-- and applied the per-link rate limits. SECURITY INVOKER, search_path ''.
-- Events hold ids, counts and reasons only (rule 7): never a file name.

-- Pending rows for up to 3 uploads on an active link. The ticket is locked, so
-- two requests cannot both pass the 20-per-ticket limit (pending + ready rows).
-- Returns null for an inactive link, {"result":"closed"} for a closed ticket,
-- {"result":"limit"} for a count outside 1-3 or past 20 per ticket, and
-- {"result":"ok","ticket_id":…,"ids":[…]} otherwise. The clean file's path is
-- <ticket_id>/<random uuid>.webp, fixed here; no original file name is kept.
create function public.attachments_create_slots(p_link_id uuid, p_count int)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ticket_id uuid;
  v_status public.ticket_status;
  v_used int;
  v_ids jsonb;
begin
  select t.id, t.status into v_ticket_id, v_status
  from public.tickets t
  join public.case_links l on l.ticket_id = t.id
  where l.id = p_link_id and l.revoked_at is null
  for update of t;
  if not found then
    return null;
  end if;
  if v_status = 'closed' then
    return jsonb_build_object('result', 'closed');
  end if;
  if p_count is null or p_count not between 1 and 3 then
    return jsonb_build_object('result', 'limit');
  end if;

  select count(*)::int into v_used
  from public.attachments
  where ticket_id = v_ticket_id and status in ('pending', 'ready');
  if v_used + p_count > 20 then
    return jsonb_build_object('result', 'limit');
  end if;

  with created as (
    insert into public.attachments (ticket_id, link_id, storage_path)
    select v_ticket_id, p_link_id, v_ticket_id::text || '/' || gen_random_uuid()::text || '.webp'
    from generate_series(1, p_count)
    returning id
  )
  select jsonb_agg(id) into v_ids from created;

  return jsonb_build_object('result', 'ok', 'ticket_id', v_ticket_id, 'ids', v_ids);
end;
$$;

revoke execute on function public.attachments_create_slots(uuid, int) from public, anon, authenticated;
grant execute on function public.attachments_create_slots(uuid, int) to service_role;

-- The server's verdict on one upload. Updates only a pending row of this link
-- (true), otherwise changes nothing (false). A rejection is audited as
-- attachment_rejected {id, reason}, reason one of type, size, decode, missing
-- or expired.
create function public.attachment_set_result(
  p_link_id uuid,
  p_id uuid,
  p_ready boolean,
  p_width int,
  p_height int,
  p_bytes int,
  p_reason text
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_ticket_id uuid;
begin
  if not p_ready and (p_reason is null or p_reason not in ('type', 'size', 'decode', 'missing', 'expired')) then
    raise exception 'attachment_set_result: unknown reason' using errcode = '22023';
  end if;

  update public.attachments
  set status = case when p_ready then 'ready'::public.attachment_status else 'rejected'::public.attachment_status end,
      width = case when p_ready then p_width end,
      height = case when p_ready then p_height end,
      bytes = case when p_ready then p_bytes end
  where id = p_id and link_id = p_link_id and status = 'pending'
  returning ticket_id into v_ticket_id;
  if not found then
    return false;
  end if;

  if not p_ready then
    insert into public.ticket_events (ticket_id, actor, kind, detail)
    values (v_ticket_id, 'system', 'attachment_rejected', jsonb_build_object('id', p_id, 'reason', p_reason));
  end if;
  return true;
end;
$$;

revoke execute on function public.attachment_set_result(uuid, uuid, boolean, int, int, int, text) from public, anon, authenticated;
grant execute on function public.attachment_set_result(uuid, uuid, boolean, int, int, int, text) to service_role;

-- Only a requester message may be empty, for a reply that carries images
-- (owner, 2026-11-18). requester_reply below is the only writer that stores ''.
-- Staff and intake messages keep the 1-5000 rule.
alter table public.messages drop constraint messages_body_length;
alter table public.messages
  add constraint messages_body_length
  check (char_length(body) between 1 and 5000 or (author = 'requester' and body = ''));

-- As in 20261118000004, plus a length guard on the intake message: it is a
-- requester message, which the constraint above now lets be empty.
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
  -- The intake message is a requester message, which messages_body_length now
  -- lets be empty (for image-only replies). Intake keeps the 1-5000 rule.
  if p_message is null or char_length(p_message) not between 1 and 5000 then
    raise exception 'intake message length' using errcode = '23514';
  end if;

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

-- A sender's reply, now with up to 3 attachment ids. Replaces the 3-argument
-- version of 20261118000008 (same behaviour when no ids are given; callers
-- with 3 named arguments still work through the default).
--
-- Returns null for an inactive link and {"result":"closed"} for a closed
-- ticket, as before. {"result":"invalid_attachments"} stores nothing unless
-- every id is distinct, ready, not yet attached, and belongs to this ticket
-- and this link, with at most 3 ids; the rows are locked for update.
-- {"result":"invalid_body"} stores nothing when the body is blank and there
-- are no ids; with ids, a blank body is stored as ''. On success the rows get
-- the new message's id and the event attachment_added {count, ids} is written.
drop function public.requester_reply(uuid, text, public.ticket_status);

create function public.requester_reply(
  p_link_id uuid,
  p_body text,
  p_status public.ticket_status,
  p_attachment_ids uuid[] default '{}'
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ticket public.tickets%rowtype;
  v_ids uuid[] := coalesce(p_attachment_ids, '{}');
  v_count int := cardinality(coalesce(p_attachment_ids, '{}'));
  v_valid int;
  v_body text := p_body;
  v_message_id uuid;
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

  if v_count > 0 then
    if v_count > 3
       or array_position(v_ids, null) is not null
       or (select count(distinct x) from unnest(v_ids) x) <> v_count then
      return jsonb_build_object('result', 'invalid_attachments');
    end if;
    perform 1 from public.attachments where id = any (v_ids) order by id for update;
    select count(*)::int into v_valid
    from public.attachments
    where id = any (v_ids)
      and status = 'ready'
      and message_id is null
      and ticket_id = v_ticket.id
      and link_id = p_link_id;
    if v_valid <> v_count then
      return jsonb_build_object('result', 'invalid_attachments');
    end if;
  end if;

  if v_body is null or v_body ~ '^[[:space:]]*$' then
    if v_count = 0 then
      return jsonb_build_object('result', 'invalid_body');
    end if;
    v_body := '';
  end if;

  insert into public.messages (ticket_id, author, body, internal)
  values (v_ticket.id, 'requester', v_body, false)
  returning id into v_message_id;

  if p_status is distinct from v_ticket.status then
    perform public.staff_apply_status(v_ticket.id, p_status);
    insert into public.ticket_events (ticket_id, actor, kind, detail)
    values (v_ticket.id, 'requester', 'status_changed',
            jsonb_build_object('from', v_ticket.status, 'to', p_status));
  end if;
  update public.tickets set last_activity_at = now(), updated_at = now() where id = v_ticket.id;

  insert into public.ticket_events (ticket_id, actor, kind, detail)
  values (v_ticket.id, 'requester', 'requester_reply', '{}'::jsonb);

  if v_count > 0 then
    update public.attachments set message_id = v_message_id where id = any (v_ids);
    insert into public.ticket_events (ticket_id, actor, kind, detail)
    values (v_ticket.id, 'requester', 'attachment_added',
            jsonb_build_object('count', v_count, 'ids', to_jsonb(v_ids)));
  end if;

  return jsonb_build_object('result', 'ok', 'number', v_ticket.number, 'source', v_ticket.source);
end;
$$;

revoke execute on function public.requester_reply(uuid, text, public.ticket_status, uuid[]) from public, anon, authenticated;
grant execute on function public.requester_reply(uuid, text, public.ticket_status, uuid[]) to service_role;
