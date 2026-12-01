# Staff accounts (Equipo): Design

**Date:** 2026-11-30 · **Status:** approved by the owner on 2026-11-30 (design only; implementation still needs the named approval in §6 step 1) · **Owner:** the repository owner (the help desk's administrator)

## 1. Intent

Soporte has one staff user, the owner, created by hand in the Supabase dashboard and added to `public.staff` with SQL (`docs/operations/deployment.md`). The foundation's **director** now needs access. They will **read cases and leave internal notes**, and do nothing else.

What this project adds:
- the owner invites people from inside soporte, on a new **Equipo** screen;
- the invited person gets a branded email with a one-time link and sets their own password (no temporary password is ever sent);
- staff who forget their password reset it themselves;
- every staff login needs a code from an authenticator app (two-factor), and the login form has a CAPTCHA;
- idle sessions are closed.

**Why now:** the director is the second staff user. The threat model ties two-factor and a login CAPTCHA to that moment (`docs/security/threat-model.md` §5, the "second staff user" deferral). The owner chose to build both into this project.

## 2. Goals, non-goals, anti-goals

**Goals**
- Two roles. `admin` can do everything soporte does today, plus manage the Equipo screen. `lector` can read cases, messages and photos, and add internal notes, nothing else.
- The owner can invite, resend an invite, reset someone's second factor, and remove access, all without the Supabase dashboard or SQL.
- Notes and replies show their author's name to staff, so the owner can tell the director's notes from their own.
- Two-factor (TOTP) is required for every staff session, the owner's included.
- Sessions close after 30 minutes without activity and 12 hours after login, whichever comes first.

**Non-goals**
- More roles, per-case permissions or assigning cases to people.
- Self sign-up (it stays off).
- SMS, email codes, passkeys or recovery codes as second factors. A lost phone is handled by the admin resetting the factor (§5.6).
- Changing anything the candidate sees: messages to candidates keep saying "Equipo".
- A way for the director to reply to candidates or change a case's status.

**Anti-goals (failure even if it works)**
- A `lector` who can reply, change a status, issue a link or delete a case by calling a server action directly, even though the buttons are hidden.
- A password or second-factor reset link that works without the second factor, or that lets someone find out which emails belong to staff.
- An invite or reset token in a log, a URL saved in browser history after use, or an email sent to anyone other than the account's owner.
- Locking the owner out with no documented way back in.
- Removing someone in a way that erases the author of their earlier notes.

## 3. Constraints

- **Security level:** ASVS 5.0.0 L2 for authentication (V6), sessions (V7) and authorization (V8) (threat model §1). This project closes the two-factor gap recorded against V6.
- **Every check stays on the server.** The proxy is a convenience (SEC-NEXT-005). Each page and each server action checks the caller again, and RLS checks it a third time in the database.
- **Approvals:** this changes the database schema, permissions and login (GOV-AUTH-008). Implementation needs an approval record that names those changes (GOV-AUTH-012), plus a recorded ADR for the role and two-factor model (GOV-PRIN-009). That ADR explicitly supersedes ADR-014 §11 (no second factor in version 1), which `src/server/auth-actions.ts` and threat model §5 cite.
- **Email:** the app already sends through Brevo's SMTP relay (`src/server/mail.ts`) with branded templates (`src/server/mail-templates.ts`). Supabase's own mailer is not used.
- **Libraries:** no new dependency is needed. Invite and reset links come from `auth.admin.generateLink` (it returns a `hashed_token`), the app's page exchanges it with `auth.verifyOtp({ token_hash, type })`, and two-factor uses `auth.mfa.enroll / challenge / verify` and `getAuthenticatorAssuranceLevel`. These are all in the pinned `@supabase/supabase-js` 2.119.1. The QR code for enrollment comes back from `mfa.enroll` as an SVG, so no QR library is needed.
- **Supabase plan:** TOTP two-factor is available on every plan. It is off in the local stack today (`[auth.mfa.totp] enroll_enabled = false`, `verify_enabled = false` in `supabase/config.toml`); both are turned on so the local and test stacks match. The hosted project's Auth settings (TOTP enabled, sign-up off, email OTP expiry) are checked and recorded during the work.
- **Cloudflare Turnstile** is already used on the case page (`src/server/turnstile.ts`). The login and "forgot password" forms reuse it.

## 4. Approaches

Considered for onboarding and password reset:

- **A. Supabase sends the account emails through Brevo.** Configure custom SMTP in the Supabase dashboard; the owner invites from the dashboard; the app adds only "forgot password" and "set password" pages. This is the least code, but the email texts live in the dashboard, not the repo, and inviting still happens outside soporte.
- **B. Soporte sends the account emails itself, plus an Equipo screen.** **Chosen by the owner.** Invites and resets are done in soporte; links come from `generateLink` and go out through the app's Brevo mailer with templates in the repo, tested like the case emails. It is roughly three times the work of A.
- (Dropped) A one-off invite script run from a laptop: it would need the production service-role key and SMTP password on a local machine.

Considered for permissions:
- **A role column on `public.staff`**, checked in the single existing staff check. This was the only sensible way: a second table or a second check function would split one rule across two places.

Considered for idle logout:
- **Soporte enforces it** (chosen, the builder's call accepted by the owner) rather than Supabase's session timeouts, so it works on any plan and is tested in the repo.

## 5. What gets built

### 5.1 Data model (one migration)

- `public.staff` gains:
  - `role text not null check (role in ('admin','lector'))`. The existing row becomes `admin`; there is no default, so every insert states the role.
  - `display_name text not null` (1–80 characters). The existing row gets the owner's name, set in the migration by the owner when it is applied (the builder leaves a clearly marked placeholder value, never a real name in the repo).
  - `invited_at timestamptz`, `removed_at timestamptz` (null while active).
  - `mfa_setup_until timestamptz`: the person may set up an authenticator only while this is in the future (§5.5). Set by an invite, a resend and a factor reset (72 hours); for the existing owner row, set by the migration (72 hours from when it is applied).
  - `sessions_valid_after timestamptz`: sessions that signed in before it are refused (§5.5). Set by "Quitar acceso" and "Restablecer segundo factor".
- **The foreign key `staff.user_id → auth.users` changes from `on delete cascade` to `on delete restrict`.** Deleting a staff member's user in the Supabase dashboard then fails instead of silently erasing their name. `messages.staff_user_id` stays `on delete set null`. The deployment guide says: never delete a staff user in the dashboard; use "Quitar acceso".
- **Removing access never deletes the row or the Supabase user.** It sets `removed_at`. Messages keep `staff_user_id`, so earlier notes keep their author.
- `is_staff()` becomes true only for a row with `removed_at is null` **and** a session at `aal2` (`auth.jwt()->>'aal' = 'aal2'`). Every existing RLS policy uses `is_staff()`, so all reads require two-factor with no policy rewritten. It also enforces, in the database, the setup window and the session cutoff (security review of TASK-017, findings S1 and S2): the caller must have a verified factor in `auth.mfa_factors` created inside the 72 hours ending at `mfa_setup_until` (a null `mfa_setup_until` means no factor counts), so an authenticator set up directly against Supabase Auth outside the window never gives staff access; and the JWT's `session_id` must name a row in `auth.sessions` for the caller created at or after `sessions_valid_after`, so a factor reset or removal cuts off existing `aal2` tokens on their next request, through RLS too. A missing or malformed `session_id` gives false, never an error. `staff_role()` applies the same checks. Both read `auth.mfa_factors` and `auth.sessions` as their owner; the hosted database must allow that, verified before the migration is applied there.
- New `staff_role()` (security definer, same pattern as `is_staff()`): the caller's role when `is_staff()` is true, else null.
- New `staff_member_status()` for the login steps that come before two-factor: whether the caller has an active staff row, whether they have a verified factor created inside their setup window (`has_factor`: the same predicate as `is_staff()`, the 72 hours ending at `mfa_setup_until`; a null window means false; TASK-019, ruling R20), and whether `mfa_setup_until` is open, regardless of `aal`. It grants no data access; it only routes the caller to the right step. `signIn` and the account pages use it; `staffUserId`'s successor and `requireStaffSession` keep using `is_staff()`, so they require `aal2`.
- Author names: a `select` policy on `public.staff` (`using (is_staff())`) **plus a column-level grant** `grant select (user_id, display_name, role) on public.staff to authenticated`, because RLS filters rows, not columns, and `authenticated` has no table grants by default. The other columns stay unreadable through the session. Writes to `staff` stay service-role only.
- New `public.staff_audit` (service role only, RLS on with no policy, like `storage_deletions`): `id`, `at`, `actor_user_id`, `action` (`invite`, `resend`, `reset_factor`, `remove`, `restore`), `target_user_id`. Ids only: no names or emails. Kept while the staff row exists.
- The `staff_reply` RPC is not changed. The role rule is enforced in the server code (§5.2), which already checks the caller before every service-role call.

### 5.2 Permissions

`staffUserId()` in `src/server/staff.ts` becomes `staffCaller()`, returning `{ userId, role }` or null, and it also enforces the session limits (§5.5). Every action states what it needs:

| Action | admin | lector |
|---|---|---|
| Read the inbox, a case, its messages | yes | yes |
| `attachmentUrls` (view photos) | yes | yes |
| `staffReply` with `internal: true` and **no** `newStatus` | yes | yes |
| `staffReply` as a reply, or a note with `newStatus` | yes | no (`forbidden`) |
| `setStatus`, `reissueLink`, `deleteTicket` | yes | no |
| Everything on the Equipo screen | yes | no |

- The ticket page hides the controls a `lector` cannot use: the reply mode of the composer, the status select and the ticket actions. A `lector` sees a composer for notes only.
- The Equipo link in the sidebar shows only for `admin`; the Equipo page and its actions check `admin` on the server.
- Staff see each staff message's author name (from `staff.display_name`, removed members included). "Equipo" shows only when `staff_user_id` is null. The candidate's case page is unchanged.

### 5.3 Equipo screen (admin only)

Route `/equipo`. A table of staff members with name, email, role, two-factor status (set up or not), last sign-in, and state (invited, active, removed). Actions:

- **Invitar** — name, email, role (`lector` preselected). Creates the user with `auth.admin.generateLink({ type: 'invite' })`, inserts the `staff` row and sends the invite email (§5.4). An email that already has an account is refused with a plain message.
- **States:** *invited* = active row, no verified factor; *active* = active row with a verified factor; *removed* = `removed_at` set.
- **Reenviar invitación** — for an *invited* person. Issues a new link (the old one stops working) and reopens `mfa_setup_until`. The link type is `invite` while the Supabase user is unconfirmed, else `recovery`; both land on the same page, which continues with whatever step is missing (password, then authenticator).
- **Restablecer segundo factor** — deletes the person's TOTP factors (`auth.admin.mfa.deleteFactor`), sets `sessions_valid_after` to now (their open sessions are refused at once, §5.5), reopens `mfa_setup_until`, and emails them a notice that their authenticator was reset and they set it up again at next login.
- **Quitar acceso** — sets `removed_at` and `sessions_valid_after`. `is_staff()` refuses them on their next request. **Restaurar acceso** clears `removed_at`.
- Every action writes one `staff_audit` row.
- **Guards:** an admin cannot remove themselves, reset their own factor from this screen, or change their own role, and the last active admin can never be removed or demoted. Each action asks for confirmation.
- Role changes after the invite: **left out** (YAGNI); remove and re-invite instead. The owner can ask for it later.

### 5.4 Emails and one-time links

- Two new templates in `src/server/mail-templates.ts`, in the existing branded layout: **invitation** ("Te invitaron a la mesa de ayuda de la Fundación…") and **password reset**. Both say what the link is for, that it expires, and that the recipient can ignore the email if they did not expect it.
- The link points to soporte, not to Supabase: `${APP_URL}/cuenta/enlace#t=<hashed_token>&tipo=invite|recovery`. The token travels in the fragment, like case links, so it never reaches server logs as part of a URL.
- **Email scanners open links.** The page therefore does nothing on load: it shows a "Continuar" button, and only the button's POST calls `verifyOtp`. A scanner that fetches the link does not use it up.
- Links expire after Supabase's configured email OTP expiry (one hour; checked and recorded for the hosted project) and work once.

### 5.5 Login, two-factor and sessions

**Sign-in steps** (all under `/login` and `/cuenta`):
1. Email, password and Turnstile. The existing limits in `signIn` stay as they are; Turnstile is checked first, before the limits, and a failed check gets the same generic message. **`signIn` changes:** after the password it checks membership with `staff_member_status()`, not `is_staff()` (which now needs `aal2`), and goes to step 2 or 3 instead of `/inbox`. The reserved failure slots are refunded only when the code is accepted (step 4), so a correct password with a wrong code still counts as a failure.
2. If the person has no verified TOTP factor and `mfa_setup_until` is open: **set up the authenticator** (QR code and the text secret, then one code to confirm). If the window is closed: the generic message and sign-out; the admin resends the invite or resets the factor.
3. Otherwise: **enter the 6-digit code.**
4. At `aal2`, the session cookie (below) is set, the failure slots are refunded, and the person goes to `/inbox`.

A person who is not an active staff member, at any step, gets the same generic message and their session is signed out, exactly as `signIn` does today.

**Messages (TASK-019 review, ruling R22).** "The generic message" is one per step. The password step (step 1, including a failed Turnstile check, a limit, a non-member and a closed setup window) always answers "Correo o contraseña incorrectos.". The code step (steps 2 and 3) answers every refusal with one uniform message, "El código no es válido. Intenta de nuevo.": a wrong, malformed, already-used or over-the-limit code, a factor that is not the caller's, and a person who is not (or no longer) an active member or has no step open (who is also signed out). Reaching the code step already proves the password, so its own uniform message reveals nothing more, and the password text would mislead a real user there.

**Two-factor code attempts are limited** with the existing `hit_rate_limit`: 5 failed codes per 15 minutes per user, then the code-step message until the window ends. Keys are HMACs under `LOGIN_LIMIT_SECRET`, like the login keys.

**Codes are single-use** (TASK-019 review, ruling R23; ASVS L2). Supabase Auth accepts the same TOTP code again while it is valid, so before Supabase sees a code the server reserves the key `login:mfa-used:` + HMAC-SHA256 of `mfa-used:<user id>|<code>` under `LOGIN_LIMIT_SECRET` (limit 1, 90-second window, never given back), right or wrong. Because `hit_rate_limit` counts in fixed windows, a use recorded in another recent window of the same key also refuses the code. A code already tried gets the code-step message without reaching Supabase and **without spending one of the 5 failure slots**, so replaying an observed code cannot lock the person out.

**Residual risk, recorded in the threat model:** during an open setup window, someone who knows the person's password could set up their own authenticator first. The window is 72 hours, opens only on an admin action, and the person sees an error at their own setup (a factor already exists) and tells the admin.

**Invite flow:** link → Continuar (`verifyOtp`, session at `aal1`) → set password (12+ characters, same rule as Supabase's setting) → set up the authenticator → `/inbox`.

**Forgot password:** "¿Olvidaste tu contraseña?" on the login page → email and Turnstile → always the same answer ("Si el correo corresponde a una cuenta, te enviamos un enlace"). A `recovery` link is generated and mailed **only for an active staff member with a verified factor**. Anyone else (unknown email, removed, or invited but not set up) gets no email, so email access alone can never lead to setting up an authenticator; an invited person asks the admin to resend the invite. Limits: per IP and per email, using the login limit pattern. Link → Continuar (`verifyOtp`, `aal1`) → **enter the two-factor code first** → set the new password → `/inbox`. A reset link alone never changes a password without the second factor. Someone who lost both their password and their phone asks the admin to reset their factor first.

**The owner's own first login after release** goes through step 2: they set up their authenticator. Until they do, they cannot reach cases.

**Session limits** (idle 30 minutes, absolute 12 hours):
- At sign-in (when the session reaches `aal2`), the server sets an httpOnly, SameSite=Lax, Secure cookie holding the login time and the time of last activity, signed with HMAC-SHA256 under a new secret `SESSION_LIMIT_SECRET` (32+ characters, server only, added to `.env.example` and the deployment guide).
- `staffCaller()` and the staff page check read it: missing, badly signed, idle for over 30 minutes, older than 12 hours, or with a login time before the person's `sessions_valid_after` → the Supabase session of **this browser** is signed out (`scope: 'local'`) and the user is sent to `/login?motivo=sesion` ("Tu sesión se cerró por inactividad o por tiempo. Vuelve a entrar."). A missing cookie counts as expired, so an older session without one is closed. Each browser has its own cookie, so other devices hit their own limits; removal and factor reset reach every device through `sessions_valid_after` and `is_staff()`.
- Activity means a staff page request or a staff action. The proxy re-signs the cookie with a new last-activity time on each staff request; actions do the same. The proxy's matcher is widened to `/equipo` and `/cuenta/:path*`. Reading a page without clicking for 30 minutes ends the session (accepted by the owner).
- "Cerrar sesión" signs out the Supabase session and clears the cookie.

### 5.6 Recovery and the owner's lock-out path

- **Director loses their phone:** the owner uses "Restablecer segundo factor".
- **Owner loses their phone:** the owner deletes their own factor in the Supabase dashboard (Authentication → Users), which only they can reach. The deployment guide gets this procedure, written and checked during the work.
- **Login lock-out** stays as documented in threat model §5.

### 5.7 Documents updated with the work

- Threat model: two-factor and the login CAPTCHA move from "deferred" to "implemented"; new threats and controls for invites, reset links, the role check and the session cookie.
- `docs/design/api-contract.md`: new and changed actions and routes.
- `docs/design/interface-spec.md`: Equipo, the account pages and the lector's ticket view.
- `docs/operations/deployment.md`: `SESSION_LIMIT_SECRET`, the hosted Auth settings, and the owner's recovery procedure.
- An ADR for roles, two-factor and session limits, superseding ADR-014 §11.
- Registers: requirements, tasks and test cases, following the existing numbering.

## 6. Order of work

1. ADR, requirements and threat model update; the owner approves the design set and names the schema, permission and login changes (GOV-AUTH-012, GOV-AUTH-008).
2. Migration and SQL tests (pgTAP): role, removal, `aal2` in `is_staff()`, the staff `select` policy.
3. Roles in the server code and the lector's ticket view, with tests that a `lector` is refused on every write action called directly.
4. Two-factor sign-in, Turnstile on login, code limits.
5. Session limits.
6. Emails, one-time link page, invite and reset flows.
7. Equipo screen.
8. Release: the owner sets up their authenticator, then invites the director.

Steps 2–5 change the owner's own login. Releasing step 2 alone would lock everyone out of cases (no one has a factor yet), so steps 2–4 ship together.

## 7. Decided by the owner

- Approach B: Equipo screen in soporte, emails sent by soporte.
- The director's role: read cases and add internal notes only.
- Two-factor and the login CAPTCHA are part of this project.
- Session limits: 30 minutes idle, 12 hours absolute.
- The data protection adviser's approval does not need to name the director, so inviting the director (step 8) does not wait for it (owner, 2026-11-30). The existing open item, the adviser's approval before real data goes in, is unchanged.

## 8. Proposed and left to the builder

- Names: roles `admin` and `lector`; routes `/equipo`, `/cuenta/enlace`, `/cuenta/contrasena`, `/cuenta/segundo-factor`; secret `SESSION_LIMIT_SECRET`.
- Authors' names shown to staff on notes and replies.
- No role change after invite; remove and re-invite.
- "Forgot password" asks for the second factor before the new password, and sends nothing to an account without a verified factor.
- Setting up an authenticator only inside a 72-hour window opened by an admin action (or by the migration, for the owner).
- `sessions_valid_after` so that removal and factor reset end open sessions at once.
- Failed-login slots refunded only after the code is accepted.
- Idle and absolute expiry sign out only the browser that hit the limit.
- `staff.user_id` foreign key changed to `on delete restrict`.
- A `staff_audit` table for Equipo actions (ids only).
- Exact Spanish wording of screens and emails, following the existing tone.