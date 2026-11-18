-- Staff login reserves a slot in the failure buckets BEFORE calling Supabase Auth
-- (hit_rate_limit, atomic), and gives it back after a successful staff sign-in.
-- That keeps "failures only" true under concurrent attempts, which a
-- peek-then-record check could not (every in-flight attempt would pass the peek).
-- peek_rate_limit (migration 12) is therefore unused and dropped.
drop function public.peek_rate_limit(text, int, int);

-- Gives one hit back in the current window; never below zero.
create function public.refund_rate_limit(p_key text, p_window_seconds int)
returns void
language sql
set search_path = ''
as $$
  update public.rate_limits r
  set count = greatest(r.count - 1, 0)
  where r.key = p_key
    and r.window_start =
      to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
$$;

revoke execute on function public.refund_rate_limit(text, int) from public, anon, authenticated;
grant execute on function public.refund_rate_limit(text, int) to service_role;
