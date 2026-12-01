# ADR-0003: Staff roles, required two-factor and app-enforced session limits

| Field | Value |
|---|---|
| ID | ADR-0003 (never reused) |
| Status | PROPOSED. Supersedes ADR-014 §11 (FUNDACION repository, `docs/decisions/ADR-014-privacy-retention-and-consent-decisions.md`, "SEC-48: breached-password check now, second factor later") for the help desk |
| Date | 2026-11-30 |
| Deciders | Karina Vargas Rios (owner, approver); Claude (agent, author) |
| Supersedes / superseded by | Supersedes ADR-014 §11 (FUNDACION repository) for the help desk / — |
| Related | Spec `docs/superpowers/specs/2026-11-30-staff-accounts-design.md`; plan `docs/superpowers/plans/2026-11-30-staff-accounts.md`; REQ-009, REQ-010, REQ-011, REQ-012, REQ-013; TASK-016 to TASK-023; threat model `docs/security/threat-model.md` §4 and §5; ADR-0001 (CSP, Turnstile origin); K010 GOV-PRIN-009, K011 GOV-AUTH-008, GOV-AUTH-012 |

## Context

- Fact: the help desk has one staff user, the owner, created by hand in the Supabase dashboard and added to `public.staff` with SQL (`docs/operations/deployment.md`). `public.staff` has a single column, `user_id uuid primary key references auth.users (id) on delete cascade` (`supabase/migrations/20261118000001_init.sql:85-87`).
- Fact: every staff RLS policy uses `public.is_staff()`, which today is true for any row in `staff` for `auth.uid()`, with no check of the session's assurance level (`supabase/migrations/20261118000001_init.sql:115-147`; `supabase/migrations/20261118000014_attachments.sql:43`).
- Fact: staff login is email and password only. `src/server/auth-actions.ts:3-4` cites "no second factor: ADR-014 §11". ADR-014 §11 (FUNDACION) defers a TOTP second factor "until a second administrator exists", because with one administrator nobody could recover a lost factor. The threat model records this as a known gap against the chosen ASVS 5.0.0 L2 level for V6 (§1, and §5 "Second factor for staff", headed "Deferred: second factor for staff" when this ADR was written; renamed "Planned: …" by TASK-016 and "Second factor for staff: implemented, pending release (was deferred, then planned)" by TASK-023), and ties a login CAPTCHA to the second staff user (§5 "Accepted: targeted login lockout").
- Fact: TOTP is off in the local stack (`supabase/config.toml:310-312`, `enroll_enabled = false`, `verify_enabled = false`). `minimum_password_length = 12` (`supabase/config.toml:184`); email `otp_expiry = 3600` (`supabase/config.toml:240`). The hosted project's Auth settings are not recorded in the repository (unknown until checked in TASK-023).
- Fact: the foundation's director is to become the second staff user, with read access and internal notes only (spec §1, §7). That is the event ADR-014 §11 and the threat model named for revisiting two-factor and the login CAPTCHA.
- Fact: the app already sends email through Brevo's SMTP relay with branded templates in the repository (`src/server/mail.ts`, `src/server/mail-templates.ts`) and already uses Cloudflare Turnstile on the case page (`src/server/turnstile.ts`; ADR-0001).
- Fact (spec §3): `@supabase/supabase-js` 2.119.1, already pinned, provides `auth.admin.generateLink`, `auth.verifyOtp`, `auth.mfa.enroll / challenge / verify` and `getAuthenticatorAssuranceLevel`. No new dependency is needed.
- Assumption: the owner keeps sole access to the Supabase dashboard, which is the documented recovery path if the owner loses their own authenticator (spec §5.6).

## Options considered

### Permissions

1. **A `role` column on `public.staff` (`admin`, `lector`), checked in the single existing staff check** (chosen). One table, one check function; RLS policies keep using `is_staff()`.
2. A second table or a second check function for roles. Splits one rule across two places; rejected (spec §4).
3. Keep the current approach (every staff user can do everything). Fails the owner's requirement that the director only reads cases and adds internal notes (spec §1, §7).

### Second factor

1. **TOTP required for every staff session, enforced in the database through `is_staff()` requiring `aal2`** (chosen). Every existing RLS policy then requires two-factor with no policy rewritten. A lost factor is recovered by the admin ("Restablecer segundo factor"), or by the owner in the Supabase dashboard for their own factor.
2. Keep the current approach (ADR-014 §11: no second factor). Its reason, one administrator and nobody to recover a lost factor, no longer holds once a second staff user exists; it leaves the V6 L2 gap open.
3. SMS, email codes, passkeys or recovery codes. Out of scope (spec §2 non-goals).

### Onboarding and password reset emails

1. **Approach B: soporte sends the account emails itself, plus an Equipo screen** (chosen by the owner). Links come from `auth.admin.generateLink` and go out through the app's Brevo mailer with templates in the repository, tested like the case emails. About three times the work of A.
2. **Approach A: Supabase sends the account emails through Brevo** (custom SMTP in the Supabase dashboard; the owner invites from the dashboard; the app adds only "forgot password" and "set password" pages). Least code, but the email texts live in the dashboard, not the repository, and inviting still happens outside soporte.
3. A one-off invite script run from a laptop. Dropped: it would need the production service-role key and SMTP password on a local machine.

### Idle and absolute session limits

1. **Enforced by soporte** (chosen; the builder's call, accepted by the owner): an httpOnly, SameSite=Lax, Secure cookie with the login time and last activity, signed with HMAC-SHA256 under a new server secret `SESSION_LIMIT_SECRET`, checked by `staffCaller()` and the staff pages. Works on any Supabase plan and is tested in the repository.
2. **Supabase's own session timeouts.** Not chosen: time-boxed sessions and the inactivity timeout are Supabase Pro-plan features and this project is on the Free plan, so it would mean upgrading, cost class paid, recurring (GOV-PRIN-021; source: Supabase docs, "User sessions" guide, supabase.com/docs/guides/auth/sessions, read 2026-11-30; recorded in `docs/operations/deployment.md`, "Open decision for the owner"), and the behaviour is configured outside the repository and not tested here.
3. Keep the current approach (no idle or absolute limit). Leaves the help desk with no idle or absolute session timeout, while the threat model holds the Session Management chapter (V7) to ASVS L2 (`docs/security/threat-model.md` §1) and the owner decided both limits (spec §7; REQ-013).

## Decision

1. **Two roles on `public.staff`:** `role text not null check (role in ('admin','lector'))`, no default. `admin` can do everything soporte does today plus the Equipo screen; `lector` reads the inbox, cases, messages and photos and adds internal notes without a status change, nothing else (spec §5.2). The role is checked on the server in every action (`staffCaller()`), never only by hiding buttons; RLS stays the third check.
2. **TOTP required for every staff session:** `public.is_staff()` is true only for a row with `removed_at is null` and a session whose JWT has `aal = 'aal2'`. A new `staff_member_status()` routes callers through the login steps before two-factor and grants no data access. Setting up an authenticator is allowed only while `staff.mfa_setup_until` (72 hours, opened by an admin action or, for the existing owner row, by the migration) is in the future.
3. **App-enforced session limits:** 30 minutes idle and 12 hours absolute, whichever comes first, through the signed cookie above. Removal and factor reset end open sessions on every device through `staff.sessions_valid_after` and `is_staff()`.
4. **Account emails are sent by soporte** (approach B), with one-time links that carry the token in the URL fragment and are used only by a POST.
5. **Removing access never deletes the row or the Supabase user** (`removed_at`), and the foreign key `staff.user_id → auth.users` becomes `on delete restrict`, so earlier notes keep their author. Staff users are never deleted in the Supabase dashboard.
6. This decision supersedes ADR-014 §11 for the help desk. The comment in `src/server/auth-actions.ts` that cites ADR-014 §11 is updated by the work that changes `signIn` (TASK-019).

Rules for later work: no third role, per-case permission or second check function without revisiting this ADR; any new staff action states which role it needs and checks it on the server.

## Consequences

- Easier: a second staff user with limited rights; invites, resends, factor resets and removals done in soporte, with an audit row (`staff_audit`, ids only) for each; author names on staff notes.
- Harder: every staff login gains a code step and a Turnstile check; the owner's first login after release must set up an authenticator within the 72-hour window opened by the migration, or the owner is locked out of cases until the window is reopened (service role) or the factor is handled in the dashboard.
- Risk (recorded in the threat model): during an open setup window, someone who knows the person's password could set up their own authenticator first. Mitigated by the 72-hour window opened only by an admin action, and by the person seeing an error at their own setup.
- Risk: releasing the migration alone would lock everyone out of cases (no one has a factor yet), so TASK-017 to TASK-020 ship together (plan, Global Constraints).
- Cost class: none. TOTP is available on every Supabase plan (spec §3); Brevo and Turnstile are already in use on their free plans.
- New secret: `SESSION_LIMIT_SECRET` (32+ characters, server only).
- Migration and rollback: one migration (TASK-017). Rolling back means restoring the old `is_staff()` and dropping the new columns, functions, grant, policy and `staff_audit`; the FK change back to `on delete cascade` would again allow a dashboard delete to erase a staff row. The exact rollback steps, including deleting every staff row except the owner's first (the old `is_staff()` would give any row full access), are in `docs/operations/deployment.md`, "Staff accounts release" (TASK-023).
- Revisit when: a third role or per-case permissions are requested; Supabase session timeouts become available and tested for this project; recovery codes or passkeys are requested; or at the next security review.

## Status history

| Date | Status | By |
|---|---|---|
| 2026-11-30 | PROPOSED | Claude (agent) |
