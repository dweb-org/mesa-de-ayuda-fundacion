begin;
select plan(7);

-- peek_rate_limit reads the current window without counting: true while the
-- count is below the limit (so one more hit would still be allowed).
select is(public.peek_rate_limit('p', 2, 60), true, 'no hits yet: open');
select is(public.hit_rate_limit('p', 2, 60), true, '1st hit');
select is(public.peek_rate_limit('p', 2, 60), true, '1 of 2: open');
select is(public.peek_rate_limit('p', 2, 60), true, 'peeking does not count');
select is(public.hit_rate_limit('p', 2, 60), true, '2nd hit');
select is(public.peek_rate_limit('p', 2, 60), false, '2 of 2: closed');

update public.rate_limits set window_start = window_start - interval '120 seconds' where key = 'p';
select is(public.peek_rate_limit('p', 2, 60), true, 'a new window is open again');

select * from finish();
rollback;
