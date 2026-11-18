begin;
select plan(10);

-- SEC-SUPA-003: objects created later in public by the migration role
-- (postgres) are not granted to anon or authenticated by default.
select is(
  (select count(*)::int from pg_default_acl d
   join pg_namespace n on n.oid = d.defaclnamespace
   cross join lateral aclexplode(d.defaclacl) a
   where pg_get_userbyid(d.defaclrole) = 'postgres' and n.nspname = 'public'
     and pg_get_userbyid(a.grantee) in ('anon', 'authenticated')),
  0, 'postgres default privileges in public grant nothing to anon or authenticated');
select ok(
  not exists (select 1 from pg_default_acl d
              cross join lateral aclexplode(d.defaclacl) a
              where pg_get_userbyid(d.defaclrole) = 'postgres' and d.defaclnamespace = 0
                and d.defaclobjtype = 'f' and a.grantee = 0 and a.privilege_type = 'EXECUTE')
  and exists (select 1 from pg_default_acl d
              where pg_get_userbyid(d.defaclrole) = 'postgres' and d.defaclnamespace = 0 and d.defaclobjtype = 'f'),
  'postgres default privileges no longer grant EXECUTE on new functions to PUBLIC');

-- The same, by behaviour: new objects made here are not reachable by the API roles.
create table public.dp_probe (id int);
create sequence public.dp_probe_seq;
create function public.dp_probe_fn() returns int language sql set search_path = '' as $$ select 1 $$;
select is(has_table_privilege('anon', 'public.dp_probe', 'select'), false, 'anon gets no privilege on a new table');
select is(has_table_privilege('authenticated', 'public.dp_probe', 'insert'), false, 'authenticated gets no privilege on a new table');
select is(has_sequence_privilege('anon', 'public.dp_probe_seq', 'usage'), false, 'anon gets no privilege on a new sequence');
select is(has_function_privilege('anon', 'public.dp_probe_fn()', 'execute'), false, 'anon cannot execute a new function');
select is(has_function_privilege('authenticated', 'public.dp_probe_fn()', 'execute'), false, 'authenticated cannot execute a new function');

-- ticket_seq: only the service role (and the owner) may use it.
select is(has_sequence_privilege('anon', 'public.ticket_seq', 'usage'), false, 'anon cannot use ticket_seq');
select is(has_sequence_privilege('authenticated', 'public.ticket_seq', 'usage')
       or has_sequence_privilege('authenticated', 'public.ticket_seq', 'select')
       or has_sequence_privilege('authenticated', 'public.ticket_seq', 'update'),
  false, 'authenticated has no privilege on ticket_seq');
select is(has_sequence_privilege('service_role', 'public.ticket_seq', 'usage'), true, 'service_role keeps usage on ticket_seq');

select * from finish();
rollback;
