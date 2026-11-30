-- TASK-013 (APR-004): make the service_role grants explicit.
--
-- Migrations 20261118000001-16 grant service_role by name only on the objects
-- created after the platform defaults were noticed. The objects below got
-- their service_role access from the platform's default privileges for role
-- postgres in public, which a hosted project created with "Grant API access to
-- new tables automatically" off does not have (2026-11-30: intake failed with
-- hit_rate_limit:42501). Granting them here makes a fresh project match the
-- local stack whatever that setting was.
--
-- Grants only. GRANT and ALTER DEFAULT PRIVILEGES ... GRANT by the same grantor
-- (postgres, the migration role) are no-ops where the privilege is already
-- held, so this is safe on the local stack and on the hosted project fixed by
-- hand. anon, authenticated and PUBLIC are not touched (SEC-SUPA-003,
-- 20261118000010 keeps them closed).

grant select, insert, update, delete on table
  public.tickets,
  public.messages,
  public.ticket_events,
  public.case_links,
  public.intake_requests,
  public.rate_limits,
  public.staff
to service_role;

grant execute on function
  public.hit_rate_limit(text, integer, integer),
  public.next_ticket_number(),
  public.is_staff(),
  public.attachments_queue_files()
to service_role;

-- case_links.issued_seq (20261118000011) is an identity column; its sequence
-- needs these for inserts made as service_role.
grant usage, select, update on sequence public.case_links_issued_seq_seq to service_role;
-- 20261118000010 granted usage and select; nextval/setval also need update.
grant update on sequence public.ticket_seq to service_role;

-- Objects later migrations create in public reach service_role the same way.
alter default privileges for role postgres in schema public
  grant all on tables to service_role;
alter default privileges for role postgres in schema public
  grant all on sequences to service_role;
alter default privileges for role postgres in schema public
  grant execute on functions to service_role;
