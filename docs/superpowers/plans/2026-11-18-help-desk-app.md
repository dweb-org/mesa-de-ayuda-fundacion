# Help Desk App (mesa-de-ayuda): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the separate help desk: an intake API the two PHP sites call, a case page senders reach with a private link, and an interface where the owner answers and changes status.

**Architecture:**
- **App:** a new Next.js App Router repository hosted on Vercel, with Supabase Postgres for data and Supabase Auth for the one staff user.
- **Access:** every write goes through server code using the service key. Row-level security lets staff read through their session, and no anonymous role can read anything.
- **Logic:** status rules, signing and tokens are pure modules with unit tests. Database behaviour is tested with pgTAP against the local Supabase stack.

**Tech stack:**
- Node 24, Next.js 16.4.6 (App Router, TypeScript strict), shadcn/ui and Tailwind;
- `@supabase/supabase-js` 2.119.1 and `@supabase/ssr` 0.12.7;
- Supabase CLI 3.1.0 for local Postgres, migrations and `supabase test db` (pgTAP);
- `zod` 4.6.7, `nodemailer` 10.6.0, Vitest 5.1.1;
- npm.

**Spec:** `docs/superpowers/specs/2026-11-18-help-desk-design.md` (approved 2026-11-18), in this repository. A copy of the approved design also sits on the FUNDACION branch `docs/help-desk-design`; this repository's copy is the one to keep up to date. Read it with this plan.

**Second plan:** the FUNDACION changes (ADR, helper, permission, three forms, erase calls) are a separate plan, written after Task 3 here, when the intake contract and the test vector exist.

## Global Constraints

- **Location:** repository `~/code/fundacion/mesa-de-ayuda` (exists, with the design and this plan), local git, no remote until the owner says so.
- **Harness (K082):** before Task 1 the owner grants one approval record covering Tasks 1–8. Each task is recorded in `docs/registers/tasks/` and verified by a session other than its author. Nothing is pushed.
- **Language:** all interface text and all email text are in Spanish.
- **Personal data (rule 7):**
  - No name, email, phone or case text in URLs, logs, notifications to the owner, or the audit trail.
  - Logs and owner notifications name only the ticket number and source.
- **Ticket numbers:** `SOP-` followed by 6 digits from a sequence, for example `SOP-000123`.
- **Statuses:** `new`, `waiting_on_staff`, `waiting_on_requester`, `resolved`, `closed`.
- **Sources:** `reclutamiento`, `voluntariado`.
- **Sender kinds:** `candidate`, `volunteer`, `manager`.
- **Categories (key → label):** `postulacion` → Mi postulación, `cuenta` → Mi cuenta, `documentos` → Documentos, `eventos_horas` → Eventos y horas, `otro` → Otro.
- **Field bounds (plan's call):** `name` ≤ 120, `email` ≤ 254 (valid address), `subject` 1–150, `message` 1–5000, `sender_ref` 1–64, `context` ≤ 500, `request_id` a UUID. A requester reply is 1–5000.
- **Signing:**
  - Header names: `X-Source`, `X-Timestamp` (Unix seconds), `X-Signature` (lowercase hex HMAC-SHA256 of `timestamp + "." + rawBody`).
  - Skew allowed: 300 s.
  - Secrets: environment variables `SUPPORT_SECRET_RECLUTAMIENTO` and `SUPPORT_SECRET_VOLUNTARIADO`.
- **Signing test vector (shared with the FUNDACION plan):**
  - secret `test-secret-reclutamiento`;
  - timestamp `1763481600`;
  - body `{"sender_kind":"candidate","sender_ref":"MDL-ABC123"}`;
  - signature `cd4b1ea11ae9b0a43371424e27d8f30ea3aa22d9db1c190aa8b676fddfb030c9`.
- **Case link:** `${APP_URL}/c/SOP-000123#k=<token>`.
  - The token is 32 random bytes, base64url-encoded, stored only as its SHA-256 hex.
  - The token never travels in a path or query string.
- **Case page headers:** `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`.
- **Rate limits (plan's call):**
  - intake: 60 per minute per source, 5 per hour per `source + sender_ref`;
  - requester reply: 10 per hour per link;
  - case read: 60 per hour per link.
- **Timers:**
  - auto-close 14 days after `resolved_at`;
  - auto-close 30 days in `waiting_on_requester` after `last_activity_at`;
  - delete 12 months after `closed_at`;
  - delete any ticket 12 months after `last_activity_at`.
- **Staff login:** email and password only, no second factor in version 1 (ADR-014 §11). Allowed users are listed in `staff`.
- **Mail:** SMTP via `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`. The owner's notification address is `OWNER_NOTIFY_EMAIL`. Sender emails never contain the answer text.
- **Secrets:** `SUPABASE_SERVICE_ROLE_KEY` is imported only from `src/server/**`; a check fails the build if any client bundle references it (K060 CHK-SERVICE-KEY-CLIENT).
- **Regions:** Supabase `sa-east-1`, Vercel functions `gru1`.

## Review Focus

1. **A site retries after a timeout:** the second identical intake (same `source` + `request_id`) returns the same ticket number with 200 and sends no second email. Test added in Task 3.
2. **A wrong, old or swapped token:** a revoked link, another ticket's token, or a malformed fragment gets the same 404 body as an unknown number, and the page says "Enlace no válido". Test added in Task 5.
3. **Replying to a finished case:** a reply to `resolved` reopens it as `waiting_on_staff`; a reply to `closed` is refused with 409 and the page offers "abrir un caso nuevo". Test added in Task 5.
4. **Markup, emoji or very long text in a message:** stored as given, always rendered as text (never as HTML); over-limit input is rejected with 422 and no ticket is created. Tests added in Tasks 3 and 5.
5. **SMTP is down when a case arrives:** the ticket is still created and intake still answers 201. The ticket gets `notify_failed_at`, the inbox shows "correo no enviado", and "reissue link" sends it again. Test added in Task 3.

---

### Task 1: Repository, harness and standards

**Files:**
- Create: the Next.js app inside the existing repository `~/code/fundacion/mesa-de-ayuda`, which already holds `docs/` and a first commit. Because `create-next-app` refuses a folder with files, scaffold into a scratch folder (`npx create-next-app@16.4.6 scaffold --ts --app --src-dir --tailwind --eslint --use-npm --no-turbopack --skip-install --disable-git`), copy its contents into the repository without overwriting `docs/`, then `npm install`
- Create: `components.json` (`npx shadcn@latest init`, style "new-york", base colour neutral), `vitest.config.ts`, `.env.example`, `.gitignore` (adds `.env*.local`, `supabase/.temp`)
- Create: `AGENTS.md` and `CLAUDE.md` from `python3 -I ~/code/personal/GLOBAL_ENGINEERING_HARNESS/kb/tools/gen_adapters.py --out . --kb-path ../../personal/GLOBAL_ENGINEERING_HARNESS`
- Create: `docs/standards/engineering-standard.md` (TypeScript strict, server-only modules under `src/server`, zod at every boundary, no `dangerouslySetInnerHTML`, naming), `docs/security/threat-model.md` (data map, trust boundaries, the accepted outage leak, the deferred second factor)
- Create: `scripts/check-service-key.mjs`, `.github/workflows/ci.yml`
- Test: `tests/unit/sanity.test.ts`

**Interfaces:**
- Produces:
  - `npm run lint`, `npm run typecheck` (`tsc --noEmit`), `npm test` (Vitest), `npm run check:keys`, and `npm run check`, which runs all four;
  - the env names listed in `.env.example`: everything named in Global Constraints, plus `APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `CRON_SECRET` and `TURNSTILE_SECRET`/`NEXT_PUBLIC_TURNSTILE_SITE_KEY`.

- [ ] **Step 1:** Scaffold with the command above, delete the scratch folder, and check that `git status` shows only the new app files.
- [ ] **Step 2:** Write `scripts/check-service-key.mjs`.
  - After `next build`, it scans `.next/static/**` for the string `SUPABASE_SERVICE_ROLE_KEY` and for the value of `process.env.SUPABASE_SERVICE_ROLE_KEY` when that is set.
  - It exits 1 on a match.
- [ ] **Step 3:** Write `tests/unit/sanity.test.ts`, which asserts that `.env.example` lists every env name above.
- [ ] **Step 4:** Run `npm run check`. Expected: lint, typecheck and tests pass; `check:keys` passes after `npm run build`.
- [ ] **Step 5:** Write the adapters, the engineering standard and the threat model.
  - The threat model proposes ASVS 5.0.0 level L2 for the authentication, session management and authorization chapters, and L1 elsewhere.
  - Its approver and date lines stay blank for the owner (SEC-TM-009).
- [ ] **Step 6:** Write CI. It runs `npm ci`, `npm run check`, `npm run build`, `npm run check:keys`, and `supabase start` with `supabase test db` (from Task 2 onward), on pull requests.
- [ ] **Step 7:** Commit: `chore: scaffold mesa-de-ayuda with harness adapters and standards`.

### Task 2: Database schema, RLS and rate limits

**Files:**
- Create: `supabase/config.toml` (`supabase init`)
- Create: `supabase/migrations/20261118000001_init.sql`
- Test: `supabase/tests/rls.test.sql`, `supabase/tests/rate_limit.test.sql`, `supabase/tests/numbering.test.sql`

**Interfaces:**
- Produces:
  - **Enums:** `ticket_status`, `ticket_source`, `sender_kind`, `ticket_category`, with the Global Constraints values.
  - **`tickets`:** as in spec §5.3, plus `notify_failed_at timestamptz null`; `number text unique default next_ticket_number()`.
  - **Other tables:** `messages`, `case_links`, `ticket_events` (`actor text`, `kind text`, `detail jsonb` with no personal data), `intake_requests` (`source`, `request_id uuid`, `kind text check in ('case','erase')`, `ticket_id uuid null`, `result jsonb`, unique `(source, request_id)`), `staff` (`user_id uuid primary key references auth.users`), `rate_limits` (`key text`, `window_start timestamptz`, `count int`, primary key `(key, window_start)`).
  - **`next_ticket_number() returns text`:** `'SOP-' || lpad(nextval('ticket_seq')::text, 6, '0')`.
  - **`hit_rate_limit(p_key text, p_limit int, p_window_seconds int) returns boolean`:** true when allowed. It is atomic (`insert … on conflict do update … returning count`).
  - **`is_staff() returns boolean`:** `security definer`, `search_path = ''`, checks `auth.uid()` in `staff`.
  - **RLS:**
    - enabled on every table;
    - `select` for `is_staff()` on `tickets`, `messages`, `ticket_events`;
    - no policies for `anon`;
    - no `insert`/`update`/`delete` policies, since all writes use the service role;
    - `case_links`, `intake_requests` and `rate_limits` have no policies at all.
  - **Grants:** `revoke all on all tables in schema public from anon, authenticated`, then `grant select` to `authenticated` on the three readable tables.

- [ ] **Step 1:** Write `supabase/tests/rls.test.sql` (pgTAP). It asserts that:
  - an `anon` role reads 0 rows from every table;
  - an `authenticated` user not in `staff` reads 0 tickets;
  - a staff user reads tickets and messages but cannot `insert` into `tickets` (`throws_ok`);
  - nobody but the service role reads `case_links`.
- [ ] **Step 2:** Write the other two test files.
  - `rate_limit.test.sql`: the 3rd call of `hit_rate_limit('k', 2, 60)` returns false, and a new window allows again.
  - `numbering.test.sql`: two inserts get `SOP-000001` and `SOP-000002`.
- [ ] **Step 3:** Run `supabase start && supabase test db`. Expected: FAIL (no schema).
- [ ] **Step 4:** Write the migration with the interfaces above.
- [ ] **Step 5:** Run `supabase db reset && supabase test db`. Expected: all pass.
- [ ] **Step 6:** Commit: `feat(db): schema, RLS, numbering and rate limits`.

### Task 3: Intake and erase API

**Files:**
- Create: `src/server/signing.ts`, `src/server/intake-schema.ts`, `src/server/supabase-admin.ts`, `src/server/tickets.ts`, `src/server/tokens.ts`, `src/server/mail.ts`, `src/server/mail-templates.ts`
- Create: `src/app/api/intake/v1/cases/route.ts`, `src/app/api/intake/v1/erase/route.ts`
- Test: `tests/unit/signing.test.ts`, `tests/unit/tokens.test.ts`, `tests/unit/intake-schema.test.ts`, `tests/integration/intake.test.ts` (against local Supabase, mail stubbed)

**Interfaces:**
- Consumes: Task 2 tables and `hit_rate_limit`.
- Produces:
  - **Signing:** `signBody(secret: string, timestamp: string, rawBody: string): string`, and `verifySignedRequest(headers: Headers, rawBody: string, nowSeconds: number): { ok: true; source: 'reclutamiento' | 'voluntariado' } | { ok: false; status: 401; code: 'unknown_source' | 'bad_signature' | 'stale' }`, which compares with `timingSafeEqual`.
  - **Tokens:** `newCaseToken(): { token: string; hash: string }`, `hashToken(token: string): string`.
  - **Schemas:** `IntakeCase` (zod, Global Constraints bounds) and `EraseRequest` (`request_id`, `sender_kind`, `sender_ref`).
  - **Case creation:** `createTicketFromIntake(source, input: IntakeCase): Promise<{ number: string; created: boolean }>`. In one transaction (an RPC function `create_ticket_from_intake` added to the Task 2 migration as a new migration file) it does the idempotency check, the ticket, the first message, the link and the event. After commit it emails the sender the link and notifies the owner. A mail failure sets `notify_failed_at`.
  - **Erasure:** `eraseSender(source, input: EraseRequest): Promise<{ deleted: number }>`. It deletes the tickets (cascading to messages, links and events) and records an `intake_requests` row with `kind = 'erase'` and `result = {deleted}`; it is idempotent.
  - **Mail:** `sendMail(to: string, subject: string, text: string): Promise<void>`, which throws on failure. Templates: `caseCreatedEmail(number, link)`, `staffReplyEmail(number, link)`, `ownerNotifyEmail(number, source, kind: 'nuevo' | 'respuesta')`, each returning `{ subject, text }`.
  - **HTTP:**
    - `POST /api/intake/v1/cases` → 201 `{ number }` when new, 200 `{ number }` on a repeat;
    - `POST /api/intake/v1/erase` → 200 `{ deleted }`;
    - errors: 401 (signature), 422 `{ error: 'invalid', fields: string[] }`, 429 `{ error: 'rate_limited' }`;
    - no response echoes a submitted value.

- [ ] **Step 1:** Write `signing.test.ts`, asserting:
  - `signBody('test-secret-reclutamiento','1763481600','{"sender_kind":"candidate","sender_ref":"MDL-ABC123"}') === 'cd4b1ea11ae9b0a43371424e27d8f30ea3aa22d9db1c190aa8b676fddfb030c9'`;
  - verify fails with `stale` at `now = 1763481600 + 301`;
  - verify fails with `bad_signature` on a one-character body change;
  - verify fails with `unknown_source` for `X-Source: otro`.
- [ ] **Step 2:** Write `tokens.test.ts` and `intake-schema.test.ts`.
  - Tokens: 43 base64url characters; `hashToken(token) === hash`.
  - Schema: rejects `subject` of 151 characters, a `message` of 5001, a bad email and an unknown category; accepts `<script>` and emoji text unchanged.
- [ ] **Step 3:** Write `intake.test.ts`, covering:
  - a signed case → 201 with `number` matching `/^SOP-\d{6}$/`, one `messages` row and one `case_links` row; the sender and owner mail stubs are called once each, and the owner mail text contains no name, email or message;
  - **Review Focus 1:** the same `request_id` again → 200 with the same number and no extra mail call;
  - **Review Focus 5:** with the mail stub throwing → still 201, and `notify_failed_at` is set;
  - **Review Focus 4:** an over-limit message → 422 and 0 tickets;
  - a 6th case in an hour for the same `sender_ref` → 429;
  - erase for that `sender_ref` → `{ deleted: 1 }`; again with the same `request_id` → `{ deleted: 1 }` and nothing else deleted.
- [ ] **Step 4:** Run `npm test`. Expected: FAIL (modules missing).
- [ ] **Step 5:** Implement the modules and routes with the signatures above. The routes read the raw body with `await request.text()` before parsing.
- [ ] **Step 6:** Run `npm test && supabase test db`. Expected: all pass.
- [ ] **Step 7:** Commit: `feat(api): signed intake and erase with idempotency`.

### Task 4: Status rules and the owner's interface

**Files:**
- Create: `src/server/status.ts`, `src/server/staff-actions.ts`, `src/server/supabase-server.ts`, `src/middleware.ts`
- Create: `src/app/(staff)/login/page.tsx`, `src/app/(staff)/inbox/page.tsx`, `src/app/(staff)/tickets/[number]/page.tsx`
- Create: shadcn components `table`, `badge`, `button`, `textarea`, `select`, `card`, `input`, `label`, `sonner`
- Test: `tests/unit/status.test.ts`, `tests/integration/staff-actions.test.ts`

**Interfaces:**
- Consumes: `tickets`, `messages`, `case_links`; `newCaseToken`, `sendMail`, `staffReplyEmail`, `caseCreatedEmail` from Task 3.
- Produces:
  - **Status rules:**
    - `statusAfterRequesterReply(s: TicketStatus): TicketStatus | 'refused'`: `closed` → `'refused'`; anything else → `waiting_on_staff`.
    - `statusAfterStaffReply(s: TicketStatus, chosen?: TicketStatus): TicketStatus`: `chosen ?? 'waiting_on_requester'`.
    - `autoCloseDue(t: { status; resolved_at; last_activity_at }, now: Date): boolean`.
    - `retentionDue(t: { closed_at; last_activity_at }, now: Date): boolean`.
  - **Staff actions** (server actions, each checking `is_staff` first):
    - `staffReply(number, body, internal: boolean, newStatus?)`, which emails the sender with `staffReplyEmail` only when `internal` is false;
    - `setStatus(number, status)`;
    - `reissueLink(number)`, which revokes old links, creates one, emails it and clears `notify_failed_at`;
    - `deleteTicket(number)`.
  - **Routing:** the middleware sends any `(staff)` route to `/login` without a staff session.

- [ ] **Step 1:** Write `status.test.ts`, asserting:
  - `statusAfterRequesterReply('resolved') === 'waiting_on_staff'`;
  - `statusAfterRequesterReply('closed') === 'refused'`;
  - `autoCloseDue` is true at `resolved_at + 14 d + 1 s` and false at 14 d − 1 s;
  - `autoCloseDue` is true for `waiting_on_requester` at `last_activity_at + 30 d + 1 s`, and false for `new` and `waiting_on_staff` at any age;
  - `retentionDue` is true at `closed_at + 12 months + 1 s`, and true at `last_activity_at + 12 months + 1 s` when `closed_at` is null.
- [ ] **Step 2:** Write `staff-actions.test.ts`, asserting:
  - a non-staff session gets an error from every action;
  - an internal note sends no mail;
  - `reissueLink` makes the old token's hash revoked;
  - `deleteTicket` leaves no rows for that ticket.
- [ ] **Step 3:** Run `npm test`. Expected: FAIL.
- [ ] **Step 4:** Implement `status.ts`, `staff-actions.ts` and the middleware.
- [ ] **Step 5:** Build the pages.
  - **Login:** email and password.
  - **Inbox:** a table with number, subject, source, sender kind, status badge, age and a "correo no enviado" badge when `notify_failed_at` is set. It has filters for status, source and kind, search by number or subject, and per-status counts, sorted by `last_activity_at` desc.
  - **Ticket view:** the thread with internal notes shaded; a reply box with an "enviar y dejar en…" status select; a status select; the sender details; "reenviar enlace"; "eliminar caso", which asks for confirmation.
  - All text is rendered as plain text.
- [ ] **Step 6:** Run `npm run check && npm test`. Expected: all pass.
- [ ] **Step 7:** Commit: `feat(staff): status rules, inbox and ticket view`.

### Task 5: The sender's case page

**Files:**
- Create: `src/server/case-access.ts`, `src/app/api/case/route.ts`, `src/app/api/case/reply/route.ts`, `src/app/c/[number]/page.tsx`, `src/app/c/[number]/CaseView.tsx` (client component)
- Modify: `next.config.ts` (headers for `/c/:path*` and `/api/case/:path*`)
- Test: `tests/integration/case-access.test.ts`, `tests/unit/case-headers.test.ts`

**Interfaces:**
- Consumes: `hashToken`, `hit_rate_limit`, `statusAfterRequesterReply`, `ownerNotifyEmail`.
- Produces:
  - **Reading a case:** `getCase(number, token): Promise<{ subject; status; firstName; messages: { author: 'staff' | 'requester'; body; created_at }[] } | null>`. It returns non-internal messages only, and `firstName` is the first word of `contact_name`.
  - **Replying:** `requesterReply(number, token, body): Promise<'ok' | 'refused' | 'not_found' | 'rate_limited'>`.
  - **HTTP:**
    - `POST /api/case` with `{ number, token }` → 200 with the case, or 404 `{ error: 'not_found' }`;
    - `POST /api/case/reply` with `{ number, token, body, turnstileToken }` → 200, 404, 409 `{ error: 'closed' }`, 422 or 429.

- [ ] **Step 1:** Write `case-access.test.ts`, covering:
  - the right token reads the case, and internal notes are absent;
  - **Review Focus 2:** a revoked token, another ticket's token and the string `"x"` each get exactly the same 404 body as an unknown number;
  - **Review Focus 3:** a reply on `resolved` → `ok` and the status becomes `waiting_on_staff`; a reply on `closed` → `refused` (HTTP 409);
  - **Review Focus 4:** a reply body of `<img src=x onerror=alert(1)>` is stored verbatim;
  - an 11th reply in an hour → 429;
  - every reply notifies the owner with no message text.
- [ ] **Step 2:** Write `case-headers.test.ts`, which asserts that `next.config.ts` headers give both paths the three case-page headers.
- [ ] **Step 3:** Run `npm test`. Expected: FAIL.
- [ ] **Step 4:** Implement the server code and routes. The reply route verifies Turnstile with `TURNSTILE_SECRET` before anything else.
- [ ] **Step 5:** Build the page.
  - `CaseView` reads `window.location.hash` (`#k=`), posts to `/api/case`, then clears nothing from the URL, so the link keeps working.
  - It renders the thread as text.
  - On 404 it shows "Enlace no válido".
  - On 409 it shows "Este caso está cerrado. Para una consulta nueva, abre un caso nuevo desde el sitio donde lo enviaste."
- [ ] **Step 6:** Run `npm test && npm run build`. Expected: all pass. A manual check with the dev server shows the network tab never carries the token in a URL.
- [ ] **Step 7:** Commit: `feat(case): private case page with fragment token`.

### Task 6: Daily cron: auto-close and retention

**Files:**
- Create: `src/server/housekeeping.ts`, `src/app/api/cron/daily/route.ts`, `vercel.json`
- Test: `tests/integration/housekeeping.test.ts`

**Interfaces:**
- Consumes: `autoCloseDue`, `retentionDue`.
- Produces:
  - `runHousekeeping(now: Date): Promise<{ closed: number; deleted: number }>`, which records one `ticket_events` row per auto-close and one summary event per run;
  - `GET /api/cron/daily`, which requires `Authorization: Bearer ${CRON_SECRET}` (401 otherwise);
  - `vercel.json` with `crons: [{ path: '/api/cron/daily', schedule: '0 7 * * *' }]` and `regions: ['gru1']`.

- [ ] **Step 1:** Write `housekeeping.test.ts`. It seeds tickets just before and just after each timer from Global Constraints and asserts the exact `closed` and `deleted` counts. It also asserts that a missing bearer token gets 401.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement `runHousekeeping` and the route.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(cron): auto-close and retention`.

### Task 7: Deploy to Vercel and Supabase (free plans, test data)

**Files:**
- Create: `docs/operations/deployment.md`, covering the accounts (foundation-owned), regions, env vars by name, `supabase db push`, adding the staff user, rotating secrets, the DNS record for `soporte.fundacionmujeresdeluz.org`, and the go-live gate checklist from spec §6 step 8.
- Test: `scripts/smoke.mjs`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `node scripts/smoke.mjs <APP_URL> <source> <secret>`: sends a signed test case, then checks a 201 and a `SOP-` number, then reads `/api/case` with a wrong token and expects 404. It exits 0 on success.

- [ ] **Step 1:** The owner creates the foundation-owned Vercel and Supabase projects in the regions above. This is the owner's step; the plan does not hold the credentials.
- [ ] **Step 2:** Push the migrations (`supabase link`, `supabase db push`). Run `supabase test db --linked`. Expected: pass.
- [ ] **Step 3:** The owner sets the env vars in Vercel, and the first deploy follows.
- [ ] **Step 4:** Run `node scripts/smoke.mjs` against the deployment. Expected: exit 0.
- [ ] **Step 5:** Commit: `docs(ops): deployment and smoke test`.

### Task 8: FUNDACION integration plan

- [ ] **Step 1:** Write the second plan, `docs/superpowers/plans/YYYY-MM-DD-help-desk-fundacion.md`, from spec §5.7 and §5.8, using the Task 3 contract and the signing test vector. It covers:
  - the new FUNDACION ADR;
  - the copied helper in each site;
  - the `soporte.enviar` permission with its migration and `migrate_todo` step;
  - the three forms behind `SUPPORT_API_URL`;
  - the erase calls with the pending-erasure tables;
  - the tests.
