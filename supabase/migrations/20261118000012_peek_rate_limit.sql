-- Staff login counts only failed sign-ins (threat model §4): the app checks a
-- bucket before calling Supabase Auth, without counting, and records a hit only
-- after a failure. This is the check. Same fixed windows as hit_rate_limit.
-- True when the current window's count is below the limit.
create function public.peek_rate_limit(p_key text, p_limit int, p_window_seconds int)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select r.count < p_limit
     from public.rate_limits r
     where r.key = p_key
       and r.window_start =
         to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds)),
    true);
$$;

revoke execute on function public.peek_rate_limit(text, int, int) from public, anon, authenticated;
grant execute on function public.peek_rate_limit(text, int, int) to service_role;
