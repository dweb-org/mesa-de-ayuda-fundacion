begin;
select plan(5);

select is(public.hit_rate_limit('k', 2, 60), true, '1st call allowed');
select is(public.hit_rate_limit('k', 2, 60), true, '2nd call allowed');
select is(public.hit_rate_limit('k', 2, 60), false, '3rd call refused');
select is(public.hit_rate_limit('otra', 2, 60), true, 'another key is independent');

-- A new window allows again: age the stored window beyond its length.
update public.rate_limits set window_start = window_start - interval '120 seconds' where key = 'k';
select is(public.hit_rate_limit('k', 2, 60), true, 'a new window allows again');

select * from finish();
rollback;
