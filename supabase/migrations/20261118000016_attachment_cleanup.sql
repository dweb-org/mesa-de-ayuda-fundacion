-- Attachment deletion and cleanup (addendum 5.4).
--
-- storage_deletions is the queue of Storage objects to delete. A row trigger
-- on attachments adds a row's clean path and quarantine path whenever the row
-- is deleted, in the deleting transaction. Row triggers also fire for
-- `on delete cascade` from tickets, so "Eliminar caso" (staff_delete_ticket),
-- erasure (erase_sender_from_intake) and retention (housekeeping_delete) are
-- all covered without changing them. The server (src/server/attachment-cleanup.ts)
-- deletes the objects and then the rows that succeeded; the daily cron retries
-- the rest, so a ticket's files are gone within a day even if Storage is down.
--
-- Service role only: RLS on with no policy, revoked from the API roles.

create table public.storage_deletions (
  bucket text not null check (bucket in ('attachments', 'attachments-incoming')),
  storage_path text not null,
  requested_at timestamptz not null default now(),
  attempts int not null default 0,
  primary key (bucket, storage_path)
);
create index storage_deletions_requested_idx on public.storage_deletions (requested_at);

alter table public.storage_deletions enable row level security;
revoke all on public.storage_deletions from public, anon, authenticated;
grant select, insert, update, delete on public.storage_deletions to service_role;

-- Queues both objects of a deleted attachments row: the clean WebP and the
-- quarantine upload (`<ticket_id>/<attachment id>`). Either may not exist
-- (a pending row has no clean object yet; a ready row's quarantine object was
-- already removed); deleting a missing object succeeds.
create function public.attachments_queue_files()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.storage_deletions (bucket, storage_path)
  values ('attachments', old.storage_path),
         ('attachments-incoming', old.ticket_id || '/' || old.id)
  on conflict do nothing;
  return old;
end;
$$;

create trigger attachments_queue_files
after delete on public.attachments
for each row execute function public.attachments_queue_files();

-- Counts one failed attempt for the listed paths of one bucket.
create function public.storage_deletions_failed(p_bucket text, p_paths text[])
returns void
language sql
set search_path = ''
as $$
  update public.storage_deletions
  set attempts = attempts + 1
  where bucket = p_bucket and storage_path = any (p_paths);
$$;

-- Deletes quarantine leftovers and images never attached (Global Constraints
-- "Timers"): pending and rejected rows older than 1 hour, and ready rows with
-- no message older than 24 hours. The trigger queues their files. Returns the
-- number of rows deleted.
create function public.attachments_expire(p_now timestamptz)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_deleted int;
begin
  delete from public.attachments
  where (status in ('pending', 'rejected') and created_at < p_now - interval '1 hour')
     or (status = 'ready' and message_id is null and created_at < p_now - interval '24 hours');
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

-- Queues every quarantine object older than 1 hour. Works on the objects, not
-- on rows: a signed upload URL lives 2 hours, so an upload can land after its
-- row was deleted. Only reads storage.objects. Returns the number queued.
create function public.attachments_queue_stale_incoming(p_now timestamptz)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_queued int;
begin
  insert into public.storage_deletions (bucket, storage_path)
  select 'attachments-incoming', o.name
  from storage.objects o
  where o.bucket_id = 'attachments-incoming'
    and o.name is not null
    and o.created_at < p_now - interval '1 hour'
  on conflict do nothing;
  get diagnostics v_queued = row_count;
  return v_queued;
end;
$$;

revoke execute on function public.attachments_queue_files() from public, anon, authenticated;
revoke execute on function public.storage_deletions_failed(text, text[]) from public, anon, authenticated;
revoke execute on function public.attachments_expire(timestamptz) from public, anon, authenticated;
revoke execute on function public.attachments_queue_stale_incoming(timestamptz) from public, anon, authenticated;
grant execute on function public.storage_deletions_failed(text, text[]) to service_role;
grant execute on function public.attachments_expire(timestamptz) to service_role;
grant execute on function public.attachments_queue_stale_incoming(timestamptz) to service_role;
