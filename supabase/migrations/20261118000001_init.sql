-- Help desk schema, row-level security, ticket numbering and rate limits.
-- All writes use the service role; staff only read, through RLS.

create type public.ticket_status as enum
  ('new', 'waiting_on_staff', 'waiting_on_requester', 'resolved', 'closed');
create type public.ticket_source as enum ('reclutamiento', 'voluntariado');
create type public.sender_kind as enum ('candidate', 'volunteer', 'manager');
create type public.ticket_category as enum
  ('postulacion', 'cuenta', 'documentos', 'eventos_horas', 'otro');

create sequence public.ticket_seq;

create function public.next_ticket_number()
returns text
language sql
set search_path = ''
as $$
  select 'SOP-' || lpad(nextval('public.ticket_seq')::text, 6, '0');
$$;

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  number text not null unique default public.next_ticket_number(),
  source public.ticket_source not null,
  sender_kind public.sender_kind not null,
  sender_ref text not null,
  contact_name text not null,
  contact_email text not null,
  category public.ticket_category not null,
  subject text not null,
  status public.ticket_status not null default 'new',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  resolved_at timestamptz,
  closed_at timestamptz,
  notify_failed_at timestamptz
);
create index tickets_sender_idx on public.tickets (source, sender_ref);
create index tickets_status_activity_idx on public.tickets (status, last_activity_at desc);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  author text not null check (author in ('staff', 'requester')),
  staff_user_id uuid references auth.users (id) on delete set null,
  body text not null,
  internal boolean not null default false,
  created_at timestamptz not null default now()
);
create index messages_ticket_idx on public.messages (ticket_id, created_at);

create table public.case_links (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index case_links_ticket_idx on public.case_links (ticket_id);

-- Audit trail. ticket_id is null for run-level events (for example a cron summary).
-- detail must never hold personal data.
create table public.ticket_events (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid references public.tickets (id) on delete cascade,
  actor text not null,
  kind text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index ticket_events_ticket_idx on public.ticket_events (ticket_id, created_at);

create table public.intake_requests (
  source public.ticket_source not null,
  request_id uuid not null,
  kind text not null check (kind in ('case', 'erase')),
  ticket_id uuid references public.tickets (id) on delete cascade,
  result jsonb,
  created_at timestamptz not null default now(),
  unique (source, request_id)
);
create index intake_requests_ticket_idx on public.intake_requests (ticket_id);

create table public.staff (
  user_id uuid primary key references auth.users (id) on delete cascade
);

create table public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  count int not null,
  primary key (key, window_start)
);

-- True when the call is allowed. Atomic: one upsert counts the hit.
create function public.hit_rate_limit(p_key text, p_limit int, p_window_seconds int)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_window timestamptz :=
    to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_count int;
begin
  insert into public.rate_limits as r (key, window_start, count)
  values (p_key, v_window, 1)
  on conflict (key, window_start) do update set count = r.count + 1
  returning r.count into v_count;
  return v_count <= p_limit;
end;
$$;

create function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.staff where user_id = (select auth.uid()));
$$;

alter table public.tickets enable row level security;
alter table public.messages enable row level security;
alter table public.case_links enable row level security;
alter table public.ticket_events enable row level security;
alter table public.intake_requests enable row level security;
alter table public.staff enable row level security;
alter table public.rate_limits enable row level security;

create policy tickets_staff_select on public.tickets
  for select to authenticated using (public.is_staff());
create policy messages_staff_select on public.messages
  for select to authenticated using (public.is_staff());
create policy ticket_events_staff_select on public.ticket_events
  for select to authenticated using (public.is_staff());

revoke all on all tables in schema public from anon, authenticated;
grant select on public.tickets, public.messages, public.ticket_events to authenticated;

-- Functions are executable by PUBLIC by default: close that.
revoke execute on function public.next_ticket_number() from public, anon, authenticated;
revoke execute on function public.hit_rate_limit(text, int, int) from public, anon, authenticated;
revoke execute on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;
