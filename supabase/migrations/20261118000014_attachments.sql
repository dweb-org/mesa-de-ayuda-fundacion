-- Photo attachments (addendum 5.1): two private buckets and the attachments table.
--
-- Both buckets are private and have NO storage.objects policies on purpose
-- (SEC-SUPA-010, reason recorded): only the server, with the service role,
-- reads or writes them. Staff and requesters see images through short-lived
-- signed URLs issued by the server. The storage schema is read-only for
-- migrations except for the bucket insert below.
--
-- attachments-incoming: quarantine for the raw upload (JPEG, PNG, WebP, HEIC/HEIF).
-- attachments: the re-encoded WebP only.
-- 8388608 bytes = 8 MiB, below the 50 MB global limit of the free plan.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('attachments-incoming', 'attachments-incoming', false, 8388608,
   '{image/jpeg,image/png,image/webp,image/heic,image/heif}'),
  ('attachments', 'attachments', false, 8388608, '{image/webp}')
on conflict (id) do nothing;

create type public.attachment_status as enum ('pending', 'ready', 'rejected');

create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  -- Not in addendum 5.1's table: implements 5.2 step 4 and 5.6, "the same active link".
  link_id uuid not null references public.case_links (id) on delete cascade,
  message_id uuid references public.messages (id) on delete cascade,
  storage_path text not null unique,
  width int,
  height int,
  bytes int,
  status public.attachment_status not null default 'pending',
  created_at timestamptz not null default now(),
  constraint attachments_ready_has_size
    check (status <> 'ready' or (width is not null and height is not null and bytes is not null))
);
create index attachments_ticket_idx on public.attachments (ticket_id);
create index attachments_message_idx on public.attachments (message_id);
create index attachments_status_created_idx on public.attachments (status, created_at);

alter table public.attachments enable row level security;
create policy attachments_staff_select on public.attachments
  for select to authenticated using (public.is_staff());

revoke all on public.attachments from public, anon, authenticated;
grant select on public.attachments to authenticated;
grant select, insert, update, delete on public.attachments to service_role;
