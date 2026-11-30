begin;
select plan(19);

-- TASK-013: service_role holds the privileges the app needs on objects whose
-- access used to come only from the platform default privileges.

select ok(
  bool_and(has_table_privilege('service_role', format('public.%I', t), 'select')
       and has_table_privilege('service_role', format('public.%I', t), 'insert')
       and has_table_privilege('service_role', format('public.%I', t), 'update')
       and has_table_privilege('service_role', format('public.%I', t), 'delete')),
  'service_role has select, insert, update, delete on ' || t)
from unnest(array['tickets', 'messages', 'ticket_events', 'case_links',
                  'intake_requests', 'rate_limits', 'staff']) as t
group by t
order by t;

select ok(has_function_privilege('service_role', 'public.hit_rate_limit(text, integer, integer)', 'execute'),
  'service_role can execute hit_rate_limit');
select ok(has_function_privilege('service_role', 'public.next_ticket_number()', 'execute'),
  'service_role can execute next_ticket_number');
select ok(has_function_privilege('service_role', 'public.is_staff()', 'execute'),
  'service_role can execute is_staff');
select ok(has_function_privilege('service_role', 'public.attachments_queue_files()', 'execute'),
  'service_role can execute attachments_queue_files');

select ok(has_sequence_privilege('service_role', 'public.case_links_issued_seq_seq', 'usage')
      and has_sequence_privilege('service_role', 'public.case_links_issued_seq_seq', 'select')
      and has_sequence_privilege('service_role', 'public.case_links_issued_seq_seq', 'update'),
  'service_role has usage, select, update on case_links_issued_seq_seq');
select ok(has_sequence_privilege('service_role', 'public.ticket_seq', 'usage')
      and has_sequence_privilege('service_role', 'public.ticket_seq', 'select')
      and has_sequence_privilege('service_role', 'public.ticket_seq', 'update'),
  'service_role has usage, select, update on ticket_seq');

-- postgres's default privileges in public grant service_role new objects.
select ok(
  (select count(distinct a.privilege_type) from pg_default_acl d
   join pg_namespace n on n.oid = d.defaclnamespace
   cross join lateral aclexplode(d.defaclacl) a
   where pg_get_userbyid(d.defaclrole) = 'postgres' and n.nspname = 'public'
     and d.defaclobjtype = 'r' and pg_get_userbyid(a.grantee) = 'service_role'
     and a.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) = 4,
  'postgres default privileges in public grant tables to service_role');
select ok(
  (select count(distinct a.privilege_type) from pg_default_acl d
   join pg_namespace n on n.oid = d.defaclnamespace
   cross join lateral aclexplode(d.defaclacl) a
   where pg_get_userbyid(d.defaclrole) = 'postgres' and n.nspname = 'public'
     and d.defaclobjtype = 'S' and pg_get_userbyid(a.grantee) = 'service_role'
     and a.privilege_type in ('USAGE', 'SELECT', 'UPDATE')) = 3,
  'postgres default privileges in public grant sequences to service_role');
select ok(
  exists (select 1 from pg_default_acl d
          join pg_namespace n on n.oid = d.defaclnamespace
          cross join lateral aclexplode(d.defaclacl) a
          where pg_get_userbyid(d.defaclrole) = 'postgres' and n.nspname = 'public'
            and d.defaclobjtype = 'f' and pg_get_userbyid(a.grantee) = 'service_role'
            and a.privilege_type = 'EXECUTE'),
  'postgres default privileges in public grant functions to service_role');

-- The same, by behaviour, on objects created now.
create table public.srg_probe (id int);
create sequence public.srg_probe_seq;
create function public.srg_probe_fn() returns int language sql set search_path = '' as $$ select 1 $$;
select ok(has_table_privilege('service_role', 'public.srg_probe', 'select, insert, update, delete'),
  'service_role gets select, insert, update, delete on a new table');
select ok(has_sequence_privilege('service_role', 'public.srg_probe_seq', 'usage, select, update'),
  'service_role gets usage, select, update on a new sequence');
select ok(has_function_privilege('service_role', 'public.srg_probe_fn()', 'execute'),
  'service_role can execute a new function');

select * from finish();
rollback;
