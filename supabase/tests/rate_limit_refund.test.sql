begin;
select plan(9);

select is(public.hit_rate_limit('r', 2, 60), true, '1st hit');
select is(public.hit_rate_limit('r', 2, 60), true, '2nd hit');
select is(public.hit_rate_limit('r', 2, 60), false, '3rd hit refused (count 3)');
select public.refund_rate_limit('r', 60);
select public.refund_rate_limit('r', 60);
select is((select count from public.rate_limits where key = 'r'), 1, 'two refunds bring 3 down to 1');
select public.refund_rate_limit('r', 60);
select public.refund_rate_limit('r', 60);
select is((select count from public.rate_limits where key = 'r'), 0, 'never below zero');
select lives_ok($$select public.refund_rate_limit('sin-fila', 60)$$, 'a key with no row is a no-op');
select is(public.hit_rate_limit('r', 2, 60), true, 'a refunded bucket allows again');

select is(
  (select bool_or(has_function_privilege(role, 'public.refund_rate_limit(text, int)', 'execute')) from unnest(array['anon', 'authenticated']) as role),
  false, 'anon and authenticated cannot execute refund_rate_limit');
select is(
  (select bool_or(has_function_privilege(role, 'public.hit_rate_limit(text, int, int)', 'execute')) from unnest(array['anon', 'authenticated']) as role),
  false, 'anon and authenticated cannot execute hit_rate_limit');

select * from finish();
rollback;
