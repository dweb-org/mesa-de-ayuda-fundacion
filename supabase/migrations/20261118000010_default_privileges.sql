-- SEC-SUPA-003 (MUST): objects created later by the migration role (postgres)
-- in public are no longer granted to anon and authenticated by default, and
-- new functions are no longer executable by PUBLIC. Every migration so far
-- revokes per object; this closes the default for the next ones.
--
-- Which defaults apply (checked in pg_default_acl on the local stack,
-- 2026-11-18): postgres and supabase_admin both grant tables, functions and
-- sequences in public to anon and authenticated. Only postgres's defaults are
-- changed here: the migration role is not a member of supabase_admin
-- ("permission denied to change default privileges"), and every object of this
-- project is created by postgres through migrations. supabase_admin's defaults
-- cover objects the platform itself creates; supabase db advisors and the
-- catalog tests in supabase/tests/default_privileges.test.sql watch for them.

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;
-- PostgreSQL grants EXECUTE on new functions to PUBLIC through the global
-- default; a per-schema rule cannot remove it, so it is revoked globally.
alter default privileges for role postgres
  revoke execute on functions from public;

-- ticket_seq was created before the revoke above and kept the default grants.
-- Only the service role inserts tickets (next_ticket_number() runs as it).
revoke all on sequence public.ticket_seq from public, anon, authenticated;
grant usage, select on sequence public.ticket_seq to service_role;
