# Staff Accounts (Equipo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The admin invites staff from soporte; a `lector` role reads cases and adds notes only; every staff login needs a TOTP code and Turnstile; staff reset their own password; sessions close after 30 minutes idle or 12 hours.

**Architecture:** One migration adds `role`, `display_name`, setup and session columns to `public.staff`, makes `is_staff()` require `aal2`, and adds `staff_audit`. The single server check (`staffUserId`, renamed `staffCaller`) returns the role and enforces session limits from an HMAC-signed cookie. Account emails are built from `auth.admin.generateLink` tokens and sent through the existing Brevo mailer; the link page only acts on a POST.

**Tech Stack:** Next.js 16.4.6 (App Router, server actions, `src/proxy.ts`), `@supabase/supabase-js` 2.119.1 and `@supabase/ssr` 0.12.7, Postgres with pgTAP, Vitest, Cloudflare Turnstile, nodemailer (Brevo). No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-30-staff-accounts-design.md` (approved 2026-11-30). Read it before any task.

## Global Constraints

- **Approval gate:** Task 1 has no code. Tasks 2–8 start only after the owner has recorded `docs/registers/approvals/APR-007.json` naming TASK-016…TASK-023 and the schema, permission and login changes (GOV-AUTH-004, GOV-AUTH-008, GOV-AUTH-012). Without it, stop.
- **Next.js:** before writing route, page, server action or proxy code, read the matching guide in `node_modules/next/dist/docs/` (project `AGENTS.md`). This is not the Next.js of training data.
- Roles: exactly `admin` and `lector`. `display_name` 1–80 characters.
- Session limits: idle 30 minutes (`1800` s), absolute 12 hours (`43200` s). Secret `SESSION_LIMIT_SECRET`, at least 32 characters, server only.
- Setup window `mfa_setup_until`: 72 hours from the admin action (or from the migration, for the existing row).
- Two-factor code limit: 5 failed codes per 15 minutes (`900` s) per user, keys HMAC under `LOGIN_LIMIT_SECRET`.
- Password minimum: 12 characters (same as `minimum_password_length` in `supabase/config.toml`).
- Generic messages (copy exact): login `Correo o contraseña incorrectos.`; forgot password `Si el correo corresponde a una cuenta, te enviamos un enlace.`; session end `Tu sesión se cerró por inactividad o por tiempo. Vuelve a entrar.`
- Candidates' case page and emails are unchanged; messages to candidates keep saying "Equipo".
- Logs never contain an email, name, token, code or password (rule 7, `safeErrorCode`).
- Every server action checks the caller on the server; the proxy is a convenience only (SEC-NEXT-005).
- After each task: `npm run check`, and `npm run test:integration` plus `supabase test db` against the local stack. Each task ends with a T3 implementation report (AI-CONDUCT-003) and goes to a reviewer in a separate session (CQ-REVIEW-007); tasks touching auth get a separate security pass (CQ-REVIEW-004).
- Branch: `claude/soporte-user-creation-01d378`. Nothing deploys until Task 8; Tasks 2–5 ship together in one release (Task 2 alone locks everyone out of cases).

## Review Focus

1. **A `lector` calling a write action directly** (bypassing hidden buttons), including `staffReply` with `internal: true` **and** a `newStatus` → `forbidden`, no row written. Tests in Task 3.
2. **A session at `aal1`** (password right, no code yet) calling any staff page, action or RLS read → treated as not signed in. Tests in Tasks 2 and 3.
3. **An email link opened by a mail scanner** (GET only) → the token still works afterwards for the person's POST. Test in Task 6.
4. **The last active admin** trying to remove themselves, reset their own factor or being the target of removal → refused. Tests in Task 7.
5. **A forged, missing or old session cookie**, or a login before `sessions_valid_after` → signed out and redirected, never a 500. Tests in Task 5.

---

### Task 1: Decision record, requirements and threat model (TASK-016, no code)

**Files:**
- Create: `docs/architecture/decisions/ADR-0003-staff-roles-two-factor-sessions.md`
- Create: `docs/registers/requirements/REQ-009.json` … `REQ-013.json`
- Create: `docs/registers/tasks/TASK-016.json` … `TASK-023.json` (one per task in this plan, `work_status: "PROPOSED"`, `approval_id: "APR-007"`)
- Modify: `docs/security/threat-model.md`

- [ ] **Step 1:** Write ADR-0003 in the format of ADR-0001/0002. Decision: two roles on `public.staff`; TOTP required for every staff session through `is_staff()` at `aal2`; app-enforced session limits. Status line states it **supersedes ADR-014 §11** (FUNDACION repo). Alternatives: approach A of the spec (Supabase sends the emails), Supabase session timeouts.
- [ ] **Step 2:** Requirements, one per area: REQ-009 roles and the permission table (spec §5.2); REQ-010 invite and Equipo actions (§5.3); REQ-011 two-factor sign-in and Turnstile (§5.5); REQ-012 forgot password (§5.5); REQ-013 session limits (§5.5). Same JSON shape as REQ-008.
- [ ] **Step 3:** Threat model: in §5 move "no second factor" and "CAPTCHA on login" from deferred to planned (implemented when Task 8 ships); add rows for invite and reset links (scanner GET, expiry, fragment token), the role check, the session cookie, the setup-window residual risk (spec §5.5) and Equipo actions. Add the "never delete a staff user in the dashboard" rule.
- [ ] **Step 4:** Validate the new JSON against the harness schemas in `06-schemas/` (task, requirement). Run: `npm run check` (docs only, must still pass).
- [ ] **Step 5:** Commit `docs: ADR-0003, requirements and threat model for staff accounts (TASK-016)`. Then **stop and ask the owner to record APR-007**, stating exactly: the migration in Task 2 (columns, FK change to `on delete restrict`, `is_staff()` requiring `aal2`, new functions, column grant and policy on `staff`, `staff_audit`), the role rules of Task 3, the login changes of Tasks 4–6, the new secret `SESSION_LIMIT_SECRET`, and turning TOTP on in local and hosted Auth settings (AI-LLMSEC-010).

---

### Task 2: Migration, local TOTP, and test fixtures at `aal2` (TASK-017)

**Files:**
- Create: `supabase/migrations/20261201000018_staff_accounts.sql`
- Create: `supabase/tests/staff_accounts.test.sql`
- Create: `tests/helpers/totp.ts`, `tests/helpers/staff-session.ts`
- Modify: `supabase/config.toml` (`[auth.mfa.totp] enroll_enabled = true`, `verify_enabled = true`)
- Modify (fixtures only): `supabase/tests/rls.test.sql:8`, `supabase/tests/attachments.test.sql:8` and every `request.jwt.claims` there (add `"aal":"aal2"`, insert `role`, `display_name`); `tests/integration/staff-actions.test.ts:38`, `login.test.ts:88`, `attachment-deletion.test.ts:103`, `attachments-view.test.ts:43` (use the new helper)

**Interfaces:**
- Produces (SQL): columns `staff.role text not null check (role in ('admin','lector'))`, `staff.display_name text not null check (char_length(display_name) between 1 and 80)`, `staff.invited_at`, `staff.removed_at`, `staff.mfa_setup_until`, `staff.sessions_valid_after` (all `timestamptz`, nullable); `public.is_staff() returns boolean` (active row and `auth.jwt()->>'aal' = 'aal2'`); `public.staff_role() returns text`; `public.staff_member_status() returns jsonb` → `{"member": bool, "has_factor": bool, "setup_open": bool}` (member = active row, regardless of aal); table `public.staff_audit (id uuid pk default gen_random_uuid(), at timestamptz not null default now(), actor_user_id uuid not null, action text not null check (action in ('invite','resend','reset_factor','remove','restore')), target_user_id uuid not null)`.
- Produces (TS): `totpCode(secret: string, at?: number): string` (RFC 6238, SHA-1, 6 digits, 30 s, base32 secret, with `node:crypto`); `staffSession(db: SupabaseClient, opts: { label: string; role: "admin" | "lector"; run: string }): Promise<{ client: SupabaseClient; userId: string; email: string; password: string; factorSecret: string }>` — creates the user, inserts the staff row, signs in, enrolls TOTP, verifies with `totpCode`, returns a client at `aal2`.

- [ ] **Step 1: Write `supabase/tests/staff_accounts.test.sql`** (pgTAP, same style as `staff_rpc.test.sql`). Assertions:
  - `role` has no default (`col_hasnt_default('public','staff','role')`) and its check rejects `'owner'` (`throws_ok`, `23514`);
  - `is_staff()` is false with claims `{"sub":<staff>,"role":"authenticated","aal":"aal1"}`, true with `aal2`, false with `aal2` once `removed_at` is set;
  - `staff_role()` returns `'lector'` for a lector at `aal2`, null at `aal1`;
  - `staff_member_status()` at `aal1` returns `member: true`, and `member: false` for a non-staff user;
  - as `authenticated` at `aal2`: `select user_id, display_name, role from public.staff` works; `select removed_at from public.staff` raises `42501`; `insert into public.staff` raises `42501`;
  - `authenticated` and `anon` have no privilege on `public.staff_audit`;
  - deleting an `auth.users` row that has a staff row raises `23503` (FK restrict).
- [ ] **Step 2:** Run `supabase test db`. Expected: FAIL (columns and functions missing).
- [ ] **Step 3: Write the migration.** Order: add columns nullable → `update public.staff set role = 'admin', display_name = '__OWNER_NAME__', mfa_setup_until = now() + interval '72 hours'` (placeholder replaced by the owner when applying; a comment says so, never a real name in the repo) → set `not null` and checks → replace FK `staff_user_id_fkey` with `on delete restrict` → `create or replace` `is_staff()` (same `security definer`, `set search_path = ''`) → new functions with `revoke … from public, anon; grant execute … to authenticated` → `grant select (user_id, display_name, role) on public.staff to authenticated` and policy `staff_staff_select … for select to authenticated using (public.is_staff())` → `staff_audit` with RLS on, revoked from `anon, authenticated`, granted to `service_role`. Header comment cites TASK-017, APR-007 and the spec.
- [ ] **Step 4:** Turn TOTP on in `supabase/config.toml`; `supabase stop && supabase start`; `supabase db reset`.
- [ ] **Step 5:** Update the pgTAP fixtures (staff inserts state `role`/`display_name`; claims carry `"aal":"aal2"`). Run `supabase test db`. Expected: PASS, all files.
- [ ] **Step 6: Write `tests/helpers/totp.ts`** and a unit test `tests/unit/totp.test.ts` against the RFC 6238 SHA-1 vector: secret `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ` (ASCII `12345678901234567890`), `at = 59` → `"287082"`, `at = 1111111109` → `"081804"`.
- [ ] **Step 7: Write `tests/helpers/staff-session.ts`** (enroll with `client.auth.mfa.enroll({ factorType: "totp" })`, read `data.totp.secret`, then `challengeAndVerify` with `totpCode`). Replace the four integration fixtures' staff helpers with it; behaviour asserted by those tests stays the same. Run `npm test` and `npm run test:integration`. Expected: PASS.
- [ ] **Step 8:** `npm run check`. Commit `feat(db): staff roles, aal2 staff check, staff_audit (TASK-017)`.

---

### Task 3: Roles in the server and the lector's ticket view (TASK-018)

**Files:**
- Modify: `src/server/staff.ts` (rename `staffUserId` → `staffCaller`, role checks), `src/server/staff-pages.ts`, `src/server/auth-actions.ts:16,68` (import only; logic changes in Task 4), `src/server/staff-queries.ts` (author names), `src/app/(staff)/tickets/[number]/page.tsx`, `composer.tsx`, `src/components/staff-shell.tsx`, `src/app/(staff)/inbox/page.tsx` (pass role to the shell)
- Test: `tests/integration/staff-roles.test.ts`, `tests/integration/staff-actions.test.ts` (unchanged assertions)
- Docs: `docs/design/api-contract.md` (action table: who may call), `docs/design/interface-spec.md` (lector view)

**Interfaces:**
- Consumes: `staff_role()`, `is_staff()`, `staffSession()` (Task 2).
- Produces: `type StaffRole = "admin" | "lector"`; `staffCaller(session: SupabaseClient): Promise<{ userId: string; role: StaffRole } | null>` in `src/server/staff.ts` (Task 5 adds the session-limit check inside it); `requireStaffSession(): Promise<{ session: SupabaseClient; role: StaffRole }>`; `requireAdminSession(): Promise<{ session: SupabaseClient; userId: string }>` (redirects a lector to `/inbox`); `TicketDetail.messages[n].author_name: string | null` (null for requester messages); `StaffShell` prop `role: StaffRole`; `Composer` prop `canReply: boolean`.

- [ ] **Step 1: Write `tests/integration/staff-roles.test.ts`.** With a lector from `staffSession`: `staffReply(s, n, "x", true)` → `{ ok: true }`; `staffReply(s, n, "x", true, "resolved")` → `{ ok: false, error: "forbidden" }` and the ticket status is unchanged; `staffReply(s, n, "x", false)` → `forbidden`, no message row; `setStatus`, `reissueLink`, `deleteTicket` → `forbidden`, nothing changed; `attachmentUrls` → not `forbidden`. With an admin: all succeed as before. With a staff user at `aal1` (password only): every action → `forbidden`. `getTicket` for an admin's note returns `author_name` equal to the admin's `display_name`.
- [ ] **Step 2:** Run `npm run test:integration -- staff-roles`. Expected: FAIL.
- [ ] **Step 3:** Implement `staffCaller` (one `getUser`, one `staff_role` rpc; null on error or null role) and the role checks of spec §5.2 at the top of each function in `staff.ts`. `requireStaffSession` callers switch to the new return shape.
- [ ] **Step 4:** `getTicket` adds `staff_user_id` to the messages select and resolves names with one `session.from("staff").select("user_id, display_name")` query; `author_name` null when `staff_user_id` is null.
- [ ] **Step 5:** UI: the page shows `author_name ?? "Equipo"` for staff messages; for a lector it renders `Composer canReply={false}` (notes tab only, no status select), and omits `StatusSelect`, `ReissueLinkButton`, `DeleteTicketButton`. `StaffShell` shows an "Equipo" nav link (`UsersIcon`, href `/equipo`) only for `admin`.
- [ ] **Step 6:** Run `npm run test:integration` and `npm run check`. Expected: PASS. Update the two design docs. Commit `feat(staff): admin and lector roles (TASK-018)`.

---

### Task 4: Two-factor sign-in and Turnstile on login (TASK-019)

**Files:**
- Modify: `src/server/auth-actions.ts`, `src/app/(staff)/login/login-form.tsx`, `src/proxy.ts` (matcher adds `/cuenta/:path*`)
- Create: `src/components/turnstile-widget.tsx` (shared widget, below)
- Create: `src/server/mfa-actions.ts`, `src/server/mfa-limit.ts`, `src/app/(staff)/cuenta/segundo-factor/page.tsx`, `src/app/(staff)/cuenta/segundo-factor/factor-form.tsx`
- Test: `tests/integration/login.test.ts` (extend), `tests/integration/mfa.test.ts`, `tests/unit/mfa-limit.test.ts`
- Docs: `docs/design/api-contract.md` (`signIn`, new actions)

**Interfaces:**
- Consumes: `staff_member_status()` (Task 2), `staffSession`/`totpCode` (Task 2), `verifyTurnstile(token)` (`src/server/turnstile.ts`), `hitRateLimit`/`refundRateLimit` (`src/server/tickets.ts`), `loginLimitKeys` (`src/server/login-limit.ts`).
- Produces: `TurnstileWidget({ resetKey }: { resetKey?: unknown })` in `src/components/turnstile-widget.tsx`: a client component that loads `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` once, renders with `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, puts the token in a hidden input `cf-turnstile-response` of the surrounding form, and resets when `resetKey` changes. Follows the render/remove/reset pattern of `src/app/c/[number]/CaseView.tsx:330-370`; `CaseView` itself is **not** changed in this plan (moving it onto the widget is a separate task).
- Produces: `signIn` redirects to `/cuenta/segundo-factor` (not `/inbox`) after a correct password of an active member; stores the reserved login keys for the refund in an httpOnly cookie `login_pending` signed under `LOGIN_LIMIT_SECRET` (HMAC, 10-minute expiry). `mfaKey(userId: string): string` in `mfa-limit.ts` (`login:mfa:` + HMAC). Server actions in `mfa-actions.ts`: `startFactorSetup(): Promise<{ ok: true; qrSvg: string; secret: string; factorId: string } | { ok: false; error: "forbidden" | "failed" }>`; `confirmFactor(_prev: FactorState, form: FormData): Promise<FactorState>` (fields `factorId`, `code`); `verifyCode(_prev: FactorState, form: FormData): Promise<FactorState>` (fields `code`, optional `siguiente`; with `siguiente=contrasena` it redirects to `/cuenta/contrasena` instead of `/inbox`, used by the reset flow in Task 6). `type FactorState = { error: string | null }`. On success both redirect to `/inbox` after `onAal2(userId)` — a function in `mfa-actions.ts` that refunds the login slots from `login_pending` and (Task 5) sets the session cookie.

- [ ] **Step 1: Extend `login.test.ts`.** New cases: a missing or failed Turnstile token → generic message, `signInWithPassword` not called, no limit bucket hit; a correct password of an active member → `redirect:/cuenta/segundo-factor` (not `/inbox`), and the failure slots are **still counted**; a correct password of a removed member → generic message and sign-out. Mock `@/server/turnstile` (`verifyTurnstile` resolves true unless the test says otherwise). Existing cases keep their assertions, adjusted only for the redirect target.
- [ ] **Step 2: Write `tests/integration/mfa.test.ts`.** At `aal1` without a factor and `setup_open`: `startFactorSetup` returns a `qrSvg` starting `<svg` and `confirmFactor` with `totpCode(secret)` → `redirect:/inbox`, session now `aal2`, login slots refunded. Setup window closed → `startFactorSetup` → `forbidden`. With a factor: `verifyCode` with a right code → `redirect:/inbox`; 5 wrong codes then a right one within 15 minutes → the right one is refused with the generic message. A non-member at `aal1` → `forbidden`.
- [ ] **Step 3:** Run both. Expected: FAIL.
- [ ] **Step 4:** Implement. `signIn`: Turnstile first (read `cf-turnstile-response`), then the existing limits and password, then `staff_member_status()` instead of `staffCaller`. The `/cuenta/segundo-factor` page shows the setup form (QR from `mfa.enroll`, the secret as text for manual entry, one code field) when `has_factor` is false, else the code form; a non-member is signed out and sent to `/login`. Code field: `inputMode="numeric"`, `autoComplete="one-time-code"`, pattern `\d{6}`.
- [ ] **Step 5:** Build `TurnstileWidget`. Confirm the CSP in `next.config.ts` allows `challenges.cloudflare.com` (script and frame) on `/login` and `/cuenta/*`, not only the case page. Login form renders `TurnstileWidget` and a link "¿Olvidaste tu contraseña?" to `/cuenta/olvide` (page built in Task 6).
- [ ] **Step 6:** Run `npm run test:integration`, `npm test`, `npm run check`. Expected: PASS. Commit `feat(auth): TOTP sign-in and Turnstile on login (TASK-019)`.

---

### Task 5: Session limits (TASK-020)

**Files:**
- Create: `src/server/session-limit.ts`
- Modify: `src/server/env.ts` (`sessionLimitSecret()`), `.env.example`, `src/server/staff.ts` (`staffCaller`), `src/server/staff-pages.ts`, `src/server/mfa-actions.ts` (`onAal2` sets the cookie), `src/server/auth-actions.ts` (`signOut` clears it), `src/proxy.ts` (re-sign on staff requests; matcher adds `/equipo`), `src/app/(staff)/login/page.tsx` (`motivo=sesion` message)
- Test: `tests/unit/session-limit.test.ts`, `tests/integration/session-limit.test.ts`

**Interfaces:**
- Produces: `SESSION_COOKIE = "staff_session_limit"`; `SESSION_LIMITS = { idleSeconds: 1800, maxSeconds: 43200 }`; `signSessionLimit(v: { userId: string; loginAt: number; lastAt: number }): string`; `readSessionLimit(raw: string | undefined, userId: string, now: number): { ok: true; loginAt: number } | { ok: false; reason: "missing" | "bad" | "idle" | "max" }` (HMAC-SHA256 under `sessionLimitSecret()`, `timingSafeEqual`, rejects a value signed for another `userId`). `staffCaller` returns null when `readSessionLimit` fails or `loginAt < sessions_valid_after` (read with the service role by `userId`, since that column is not granted to `authenticated`); pages then call `session.auth.signOut({ scope: "local" })` and redirect to `/login?motivo=sesion`. Cookie attributes: `httpOnly`, `sameSite: "lax"`, `secure` in production, `path: "/"`, `maxAge: 43200`.

- [ ] **Step 1: Unit tests** for `readSessionLimit`: fresh value → ok; `lastAt` 1801 s ago → `idle`; `loginAt` 43201 s ago with recent `lastAt` → `max`; one changed character → `bad`; signed for another user → `bad`; `undefined` → `missing`; malformed base64/JSON → `bad` (no throw).
- [ ] **Step 2: Integration test:** an admin at `aal2` with a valid cookie value can `setStatus`; with no cookie → `forbidden`; after the admin's row gets `sessions_valid_after = now()` → `forbidden` with a cookie whose `loginAt` is earlier. (Mock `next/headers` `cookies()` as `login.test.ts` mocks `headers()`.)
- [ ] **Step 3:** Run. Expected: FAIL. Implement. Add `SESSION_LIMIT_SECRET=` with a comment to `.env.example`.
- [ ] **Step 4:** Proxy: for a staff path with a user, re-sign the cookie with `lastAt = now` when it reads ok; leave it (pages decide) otherwise. Server actions re-sign in `staffCaller` on success.
- [ ] **Step 5:** `npm test`, `npm run test:integration`, `npm run check`. Expected: PASS. Commit `feat(auth): 30-minute idle and 12-hour session limits (TASK-020)`.

---

### Task 6: Account emails, link page, set password, forgot password (TASK-021)

**Files:**
- Modify: `src/server/mail-templates.ts`
- Create: `src/server/account-links.ts`, `src/server/account-actions.ts`, `src/app/(staff)/cuenta/enlace/page.tsx` (+ client form), `src/app/(staff)/cuenta/contrasena/page.tsx` (+ form), `src/app/(staff)/cuenta/olvide/page.tsx` (+ form)
- Test: `tests/unit/mail-templates.test.ts` (extend), `tests/integration/account-links.test.ts`
- Docs: `docs/design/api-contract.md`, `docs/design/interface-spec.md`

**Interfaces:**
- Consumes: `sendMail`, `appUrl()`, `verifyTurnstile`, `hitRateLimit`, `staffSession` (tests).
- Produces: `inviteEmail(name: string, link: string): Email`, `passwordResetEmail(link: string): Email`, `factorResetNoticeEmail(): Email` (same layout and escaping as `staffReplyEmail`). `accountLink(type: "invite" | "recovery", hashedToken: string): string` → `${appUrl()}/cuenta/enlace#t=<token>&tipo=<type>`. `sendAccountLink(type: "invite" | "recovery", email: string, name: string): Promise<{ userId: string; mailed: boolean }>` (service role `generateLink`; for `invite` creates the user). Actions: `redeemAccountLink(_prev, form)` (fields `t`, `tipo`; calls `verifyOtp({ token_hash, type })` on the cookie session, then redirects to `/cuenta/contrasena` for invite or `/cuenta/segundo-factor?siguiente=contrasena` for recovery); `setPassword(_prev, form)` (field `password`, ≥ 12, ≤ 1024; requires an active member; a member who already has a verified factor must be at `aal2`, so only an invited person sets a password at `aal1`; then redirects to `/cuenta/segundo-factor` if no factor, else `/inbox` after `onAal2`); `requestPasswordReset(_prev, form)` (fields `email`, `cf-turnstile-response`; always returns the generic message).

- [ ] **Step 1: Unit tests** for the three templates: subject and text contain no email address; the link appears in text and HTML, HTML-escaped; Spanish copy says the link expires in one hour and can be ignored if unexpected.
- [ ] **Step 2: Integration tests** (mail mocked, link captured from `sendMail`):
  - an invite link: fetching `/cuenta/enlace` content does not consume it (call nothing, then `redeemAccountLink` still succeeds) — the page has no server-side effect on GET;
  - `redeemAccountLink` with the same token twice → second fails with a plain message "El enlace ya se usó o venció.";
  - after invite: `setPassword` with 11 characters → error; 12+ → redirect to `/cuenta/segundo-factor`;
  - `requestPasswordReset` for an unknown email, a removed member, and an invited member without a factor → same message, `sendMail` not called; for an active member with a factor → same message, one mail;
  - recovery link then `setPassword` at `aal1` → refused; after `verifyCode` (aal2) → accepted and the old password no longer signs in;
  - limits: 5 requests per 15 minutes per email+IP and 20 per IP, then the same message without mail.
- [ ] **Step 3:** Run. Expected: FAIL. Implement. The link page reads the fragment in the client and puts `t` and `tipo` in hidden inputs of a form whose only button is "Continuar"; after use it calls `history.replaceState` to drop the fragment.
- [ ] **Step 4:** `npm test`, `npm run test:integration`, `npm run check`. Expected: PASS. Commit `feat(auth): invite and password reset links (TASK-021)`.

---

### Task 7: Equipo screen (TASK-022)

**Files:**
- Create: `src/server/team.ts`, `src/server/team-actions.ts`, `src/app/(staff)/equipo/page.tsx`, `src/app/(staff)/equipo/invite-form.tsx`, `src/app/(staff)/equipo/member-actions.tsx`
- Test: `tests/integration/team.test.ts`
- Docs: `docs/design/api-contract.md`, `docs/design/interface-spec.md`

**Interfaces:**
- Consumes: `requireAdminSession`, `staffCaller` (Tasks 3 and 5), `sendAccountLink`, `factorResetNoticeEmail` (Task 6).
- Produces: `type TeamMember = { userId: string; name: string; email: string; role: StaffRole; state: "invited" | "active" | "removed"; hasFactor: boolean; lastSignInAt: string | null }`; `listTeam(): Promise<TeamMember[]>` (service role, after the admin check); actions, each `ActionResult` and writing one `staff_audit` row: `inviteMember(input: { name: string; email: string; role: StaffRole })` (error `exists` for a known email), `resendInvite(userId)`, `resetFactor(userId)`, `removeMember(userId)`, `restoreMember(userId)`. `ActionError` gains `"exists"` and `"last_admin"` and `"self"`.

- [ ] **Step 1: Write `team.test.ts`.** As admin: invite a lector → staff row with `role = 'lector'`, `invited_at` and `mfa_setup_until` ≈ now + 72 h, one mail, one audit row `invite`; invite the same email → `exists`; `resendInvite` → new mail, old token rejected by `verifyOtp`; `resetFactor` on an active lector → factors gone, `sessions_valid_after` set, notice mailed, the lector's existing aal2 client gets `forbidden`; `removeMember` → lector `forbidden` on the next call, row kept, their old note still has `author_name`; `restoreMember` → back. Guards: admin on self (`removeMember`, `resetFactor`) → `self`; removing the only active admin → `last_admin`. As lector: every action → `forbidden`, `listTeam` page redirects to `/inbox`.
- [ ] **Step 2:** Run. Expected: FAIL. Implement. State: `removed` if `removed_at`; `active` if a verified factor exists (`auth.admin.mfa.listFactors({ userId })`); else `invited`. `resendInvite` uses `invite` while `email_confirmed_at` is null, else `recovery` (spec §5.3).
- [ ] **Step 3:** Page: table (name, email, role, two-factor yes/no, last sign-in via `formatDate`, state badge), invite form (name, email, role select with `lector` preselected), per-row actions behind `alert-dialog` confirmation. Self row shows no actions.
- [ ] **Step 4:** `npm test`, `npm run test:integration`, `npm run check`. Expected: PASS. Commit `feat(staff): Equipo screen (TASK-022)`.

---

### Task 8: Release preparation (TASK-023)

**Files:**
- Modify: `docs/operations/deployment.md`, `docs/security/threat-model.md` (status of the controls), `docs/registers/test-cases/` (TC-029… for the new tests), `docs/registers/tasks/TASK-016…023.json` (evidence)

- [ ] **Step 1:** Deployment guide: new secret `SESSION_LIMIT_SECRET` (Vercel Production, generated by the owner); hosted Auth settings to set and read back (TOTP enroll and verify on, sign-up off, email OTP expiry 3600 s); applying migration 018 with the owner's name replacing `__OWNER_NAME__`; the owner's lock-out procedure (delete own factor in the dashboard, Authentication → Users); "never delete a staff user in the dashboard"; release order: deploy → owner signs in and sets up their authenticator within 72 hours → owner invites the director from Equipo.
- [ ] **Step 2:** Record test cases and evidence (`npm run check`, integration and pgTAP run logs under `docs/test-runs/`).
- [ ] **Step 3:** Commit `docs: release steps for staff accounts (TASK-023)`. Production deploy only with the owner's explicit go-ahead through the existing workflow (GOV-AUTH-006).
