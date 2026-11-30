# Threat model: mesa-de-ayuda

## 1. Scope

- **System:** the help desk for the foundation's recruitment and volunteering sites. Candidates, volunteers and recruitment managers send cases; the owner answers them in one place.
- **Version:** 0.6 (2026-11-30: staff accounts planned, ADR-0003 and TASK-016: two roles, required two-factor, Turnstile on login, invite and reset links, session limits; second factor and login CAPTCHA moved from deferred to planned; 0.5, 2026-11-30: branded HTML emails and Brevo's open tracking, with the opener's IP address seen by Brevo and Vercel; 0.4, 2026-11-30: email through Brevo, with the SMTP relay asset, the processor and the exposed-SMTP-key threat; 0.3, 2026-11-18: owner follow-up decisions on the login limits and HSTS; 0.2: ASVS level chosen by the owner; login limits, HSTS and case-link rules updated in the final fix wave).
- **Date:** 2026-11-30.
- **Authors:** Claude (agent), for the owner.
- **Reviewers:** to be named by the owner.
- **Status:** proposal. Until the data protection adviser approves, only test data goes in.

### ASVS level (SEC-TM-009)

- **ASVS 5.0.0 level: L2** for the Authentication (V6), Session Management (V7) and Authorization (V8) chapters; **L1** for every other chapter.
- **Reason:** tickets hold names, emails and free text from candidates and volunteers (Ley 1581 personal data), and a breach of the staff login, a staff session or access control would expose all of it, so those chapters are held to L2. The other chapters handle less sensitive functions, so L1 applies to them.
- **Known gap against L2:** no second factor for staff in version 1 (section 5, "Planned: second factor for staff"). Planned to close with the staff accounts work (ADR-0003, TASK-017 to TASK-023); the gap stays open until that release ships.
- **Chapters that do not apply (to be confirmed by the owner):** WebRTC, because the system uses none; no self-service OAuth/OIDC provider role, because the system is not one.
- **Chosen by:** Karina Vargas Rios (owner), approver of this level.
- **Date:** 2026-11-18 (owner decision recorded in the SDD ledger, `.superpowers/sdd/2026-11-18-help-desk-app/progress.md`).

## 2. System model

### Components

| Component | Notes |
|---|---|
| Next.js app on Vercel (functions in `gru1`) | Intake API, case page, staff interface, cron routes |
| Supabase (`sa-east-1`) | Postgres with row-level security, Auth for staff |
| SMTP relay (Brevo) | Brevo's SMTP relay (`smtp-relay.brevo.com`, free plan), sending as `no-responder@avisos.fundacionmujeresdeluz.org`, used to email senders and the owner. Chosen 2026-11-30 because the hosting's mailboxes are off while the domain's mail is with Google Workspace (docs/operations/deployment.md) |
| Cloudflare Turnstile | Bot check on the case page reply box |
| The two PHP sites (external) | `reclutamiento` and `voluntariado`; call the intake API server to server |

### Data map

| Data | Where | Who can read it |
|---|---|---|
| Sender name, email, `sender_ref` | `tickets` | Staff (RLS); the server with the service key |
| Case text | `messages` | Staff (RLS); the requester through a token-checked server route (non-internal messages only) |
| Internal notes | `messages` (`internal`) | Staff only |
| Case link token | Only the SHA-256 hash in `case_links`; the raw token is in the sender's email and URL fragment | The sender |
| Audit trail | `ticket_events` | Staff; holds ticket number, actor, action, time, never personal data or case text |
| Idempotency keys | `intake_requests` | Server only |
| Attachment metadata (ticket, link, message, storage path, size) | `attachments` | Staff (RLS select); the server with the service key |
| Attachment images | Storage buckets `attachments-incoming` (quarantine, raw upload) and `attachments` (re-encoded WebP); both private, no storage policies | Server only (service role); staff and senders see them through 60-second signed URLs. Not backed up (owner, 2026-11-18) |
| Staff accounts | Supabase Auth, `staff` | The owner. Planned (TASK-017): `staff` gains `role`, `display_name`, `invited_at`, `removed_at`, `mfa_setup_until`, `sessions_valid_after`; staff at `aal2` can read only `user_id`, `display_name` and `role` (column grant plus RLS), to show authors' names; writes stay service role only |
| Staff audit (planned, TASK-017) | `staff_audit`: time, actor id, action, target id; ids only, no names or emails | Server only (service role; RLS on with no policy) |
| Staff session-limit cookie (planned, TASK-020) | Browser cookie `staff_session_limit`: user id, login time, last activity, HMAC-SHA256 under `SESSION_LIMIT_SECRET` | httpOnly, so not readable by page scripts; checked by the server |
| Secrets | Vercel environment variables, local `.env.local` (git-ignored) | The owner |

Personal data is stored or processed by providers outside Colombia (Supabase; Vercel, which also sees the opener's IP address and the time of opening when an email loads its logo; and Brevo for outgoing email: recipient address, subject with the case number, the case link, and open events per recipient with the opener's IP address and time). The data protection adviser must approve this before real data goes in.

### Trust boundaries

1. **PHP sites to intake API.** The site is trusted, the browser is not. A per-source HMAC-SHA256 over `timestamp + "." + body`, a 300 s skew limit, and rate limits protect it.
2. **Requester to case page and routes.** The only credential is the case token. A wrong, revoked or swapped token gets the same 404 as an unknown number. Links stay valid (owner decision, 2026-11-18): each email that carries a link (case created, staff reply) issues a new one and the earlier ones keep working; only "Reenviar enlace" revokes every earlier link, and retention deletes them with the ticket.
3. **Browser to staff interface.** Supabase Auth session; only users listed in `staff` get in; RLS enforces it again in the database. Login attempts are rate-limited by the app before Supabase sees the password (section 4).
4. **App server to database.** Requester access uses the service key, which exists only in `src/server/**`. `check:keys` fails the build if a client bundle references it.
5. **App to SMTP.** Emails carry the ticket number and the link, never the answer text. Implicit TLS on port 465; on any other port STARTTLS is required (`requireTLS`), so the SMTP key never travels in clear. Brevo relays each email, so it can read the case link it carries; the link must never be rewritten through a Brevo redirect. Checked 2026-11-30 for both formats: the plain-text email (SOP-000004) and, after the branded HTML emails went live (TASK-014), the raw source of SOP-000006, whose `href` points straight to soporte with no Brevo redirect. Brevo's open tracking is on: Brevo's Transactional settings (observed 2026-11-30) offer no switch to turn it off. Its pixel lets Brevo record, per recipient address, when each email is opened and from which IP address ("First opening" events). Its only option, anonymous tracking, was left off by the owner (2026-11-30). Per the retention settings observed 2026-11-30, Brevo keeps transactional logs for 1 month and stores no preview of the email body. The HTML email also loads the logo from `${APP_URL}/email/logo-fundacion-320.png`, which shows Vercel the opener's IP address and the time of opening, unless the mail client proxies images. Brevo's IP allowlist for SMTP keys is off, because Vercel Hobby has no fixed outbound IP (owner decision, 2026-11-30); the SMTP key alone guards sending, so it is a Vercel secret and is rotated in Brevo if exposed.

### Entry points

- `POST /api/intake/v1/cases` and the signed erasure endpoint (server to server).
- The case page and its read and reply routes (token holders).
- The case page's attachment routes `POST /api/case/attachments` and `POST /api/case/attachments/confirm` (token holders; off unless `ATTACHMENTS_ENABLED` is `true`), and the one-time signed upload URLs they hand out, which let the sender's browser PUT one file straight into the private quarantine bucket `attachments-incoming`.
- The staff login and interface.
- Cron routes (`CRON_SECRET`).

## 3. Assumptions

- The sites verified the sender's identity before calling the help desk.
- Email delivery to the sender is the channel that carries the case link; a mailbox compromise gives access to that case only.
- Vercel and Supabase protect their platforms as documented.
- One staff user in version 1. Planned (ADR-0003): a second staff user, the foundation's director, with the `lector` role (read cases and add internal notes only), invited after the staff accounts release.

## 4. Threats and mitigations (summary)

| Threat | Mitigation |
|---|---|
| Forged intake request | Per-source HMAC, timestamp skew, rotatable secrets, rate limits |
| Replay or retry duplicating a ticket | Unique `source + request_id`; a repeat returns the same ticket |
| Token guessing or leakage | 32 random bytes, stored hashed, in the URL fragment, `Referrer-Policy: no-referrer`, `no-store`, `noindex`; per-link rate limits. Because links stay valid after a staff reply, a sender can hold several working links; when a link may have leaked, "Reenviar enlace" revokes all of them and mails one new link |
| Enumeration of ticket numbers | Same 404 body for unknown number and bad token |
| Stored XSS through case text | Text rendered only as text; no `dangerouslySetInnerHTML` |
| Over-long or malformed input | zod bounds plus database constraints; 422 with nothing created |
| Service key in a browser bundle | `server-only` modules, `check:keys` after build, CI |
| Cross-staff or anonymous database access | RLS on every table, probes as tests |
| Personal data in logs or URLs | Rule 7; logs name ticket number and source only. A 500 logs one allow-listed code (`src/server/log-codes.ts`: operation and database code, ZodError field paths, or a PostgREST code), never a value or token |
| Staff password guessing (brute force) | Before `signInWithPassword`, three limits are checked (owner decision, Karina Vargas Rios, 2026-11-18): 20 attempts per 15 minutes per client IP (`x-real-ip`, else the first `x-forwarded-for` entry, which Vercel sets; counts every attempt); 5 failed sign-ins per 15 minutes per email and IP together; and 60 failed sign-ins per hour per email from anywhere. A success never counts towards the email limits. The two failure buckets are reserved before `signInWithPassword` and refunded after a successful staff sign-in, so a failure (or a user outside `staff`) stays counted and parallel attempts cannot get past the limits. Keys are HMAC-SHA256 values under the server secret `LOGIN_LIMIT_SECRET`, never the raw email or IP and not an unsalted hash; without the secret, or if the counter fails, the attempt is refused. Over a limit, the same generic message as a wrong password. Supabase Auth's own per-IP limit sees only the server's IP when login goes through the app, so it acts as one global limit and is not relied on. Minimum password length 12 (local `supabase/config.toml`; the hosted project's Auth setting is set to 12 in Task 7) |
| Downgrade to HTTP, or framing | The project sets `Strict-Transport-Security: max-age=63072000; includeSubDomains` itself in `next.config.ts` (not left to the platform; no `preload`, and only for the dedicated help desk subdomain, never the foundation's apex domain: owner decision, Karina Vargas Rios, 2026-11-18), plus the CSP of ADR-0001 with `frame-ancestors 'none'` and `X-Frame-Options: DENY`; `poweredByHeader: false` |
| Disguised file (HTML, SVG or a script uploaded as `image/png`; a real image with a payload appended) | The bucket limits the declared type and 8 MiB, but the server trusts only the bytes: confirm checks the magic number (JPEG, PNG, WebP; HEIC only with `HEIC_ENABLED`), requires sharp's decoded format to match, and stores only a freshly encoded WebP in `attachments` (`image/webp` only). Anything else ends `rejected` with its quarantine object removed. Images are served only through 60-second signed URLs on the Supabase origin, never from the app's origin |
| Metadata in photos (GPS position, camera, ICC, XMP) | Every image is re-encoded with sharp; `keepMetadata`, `withMetadata` and `withExif` are never called, so EXIF, GPS, XMP and ICC are dropped (tested on the stored object, including HEIC). No original file name is stored or logged |
| Personal data of the sender or of other people visible in a screenshot or photo (addendum §5.6) | The data protection adviser's approval, which must name image attachments (addendum §3), and the retention period: images are deleted with their ticket (retention, erasure, "Eliminar caso"; row below) and are not backed up (§5). Only staff and the sender's own case link can view them, through 60-second signed URLs. `ATTACHMENTS_ENABLED` stays off until that approval exists (owner decision, addendum §9.2; open item in §5) |
| Attachment tampering (attaching or confirming another case's image, or one from a revoked link) | Every row carries `ticket_id` and `link_id`. Confirm touches only `pending` rows of the caller's link; `requester_reply` locks the rows and refuses (and stores nothing) unless every id is `ready`, unattached, of the same ticket and link, at most 3 and distinct. Ids are random UUIDs; the quarantine path is `<ticket id>/<attachment id>` and the clean path a separate random UUID |
| Upload cost (storage or CPU exhaustion) | 8 MiB per file (bucket and server), 3 images per message, 20 `pending` + `ready` per ticket (ticket row locked), 10 slot requests and 10 confirm calls per link per hour, Turnstile on the slot request, 50 MP cap and 2000 px output, one image at a time per confirm, pending uploads expire after 1 hour and the daily sweep (A4) removes quarantine leftovers. The whole feature is off unless `ATTACHMENTS_ENABLED` is `true` |
| Crafted HEIC exploits a decoder bug (libheif 1.23.5 and libde265 1.0.15 inside libheif-js 1.23.5 have known advisories, for example CVE-2026-54240, CVE-2026-54241, CVE-2026-49295, CVE-2026-49346) | HEIC is off unless `HEIC_ENABLED` is `true` (owner decision 2026-11-18: it stays off until libheif-js bundles libheif >= 1.23.7 and libde265 >= 1.1.3); with it off, a HEIC is refused as `type`. When on: the decoder runs as WebAssembly (memory corruption stays in its linear memory) in a worker thread killed after 10 s; the 50 MP cap (on the HEIF `ispe` size) is applied before pixels are allocated; only the primary image is decoded; the 8 MiB input cap; the only output is a pixel buffer that sharp re-encodes. HEIC bytes never reach sharp's native libheif. Memory is not bounded by the worker's 256 MB heap cap, which covers only the V8 heap: the decoder's WebAssembly memory and pixel buffers are outside it, so the bound is the pixel cap plus libheif's own limits, at most the bundle's 2 GB WebAssembly maximum. A crafted HEVC stream larger than its `ispe` size could grow that memory and get the function instance killed (denial of service of that instance). Before the flag is turned on: measure such a file or cap the decoder's memory (for example a separate process with a memory limit), and the owner accepts the residual risk (plan, Open questions 1; `DEP-libheif-js.json`) |
| Data kept too long | Auto-close timers and deletion 12 months after `closed_at` or `last_activity_at` |
| Image outlives its ticket (a file left in Storage after "Eliminar caso", erasure or retention; a quarantine upload that lands after its row was deleted, since a signed upload URL lives 2 hours; an image never attached to a message) | Deleting an `attachments` row, by any path, queues its clean and quarantine paths in `storage_deletions` in the same transaction (row trigger `attachments_queue_files`; it fires for the `on delete cascade` from `tickets`, so all three deletion paths are covered without changing them). "Eliminar caso" deletes the files before answering, erasure right after its response (`after()`), retention in the same cron run. A Storage failure leaves the rows queued with `attempts` + 1, and the daily cron retries, draining in 500-path batches until the queue is empty (within a 40 s budget), so a ticket's files are gone within a day once Storage answers. Rows with the fewest failed attempts go first, and after a failed group call each path is retried alone; only a path whose own call failed counts the attempt, so a path that keeps failing sinks behind the others and holds them back for a few runs at most. The cron also deletes `pending` and `rejected` rows after 1 hour and unattached `ready` rows after 24 hours (their files are queued the same way), and queues every quarantine object older than 1 hour by `storage.objects.created_at`, whether or not a row still names it. A confirm that stored a clean object and then finds its row no longer `pending` (another confirm, the sweep, or the ticket deleted while it ran, after the trigger's queue entry was already drained) removes that object, and if that removal fails it queues the path itself, so the drain retries it. Residual, not covered: when the `attachment_set_result` call itself errors, the clean object is removed once without queuing (the row may still be `pending`, and a later confirm may store and keep the same path), and a function instance that stops between storing and marking removes nothing; if in either case the ticket was also deleted meanwhile (and that removal failed, in the first), the private, never-signed object stays in the clean bucket, which has no object sweep (a clean-bucket sweep is the deferred backstop, final review Minor 1). Cleanup runs whether or not `ATTACHMENTS_ENABLED` is on. No backup copies the buckets (§5, SEC-SUPA-013). Tested in `tests/integration/attachment-deletion.test.ts` (TC-027, TC-028) and `supabase/tests/storage_deletions.test.sql` |
| Repudiation (an image added, refused or deleted with no trace) | Audit events with counts and ids only, never a file name, path or personal data: `attachment_added` `{ count, ids }` (written with the reply, in the same transaction), `attachment_rejected` `{ id, reason }`, the ticket's own `deleted` / `erase` event for the ticket deletion that removed its images, and the daily `housekeeping` summary `{ closed, deleted, pruned, files_deleted, files_pending }`. Cleanup failures are logged as a bucket, a count and a code (`cleanup: <n> files not removed from <bucket> [<code>]`); "Eliminar caso" logs only the ticket number (`staff: storage cleanup deferred for <number>`) |
| SMTP key exposed (Brevo's IP allowlist is off, because Vercel Hobby has no fixed outbound IP) | Whoever holds the key can send DKIM-signed mail as `avisos.fundacionmujeresdeluz.org` to anyone, for example phishing aimed at candidates and volunteers with fake case links, and can use up the 300-per-day quota so real notices fail ("correo no enviado"). Controls: the key is a Vercel secret, never in the repository or logs; Brevo's sending logs show every email; on suspicion, delete the key in Brevo, generate a new one and replace `SMTP_PASS`. Residual risk accepted by the owner on 2026-11-30 (docs/operations/deployment.md, "Email") |
| Role bypass: a `lector` calls a write action directly (reply, status change, link reissue, case deletion, Equipo actions), skipping the hidden buttons (planned, TASK-018) | The role is checked on the server at the top of every staff action through `staffCaller()` (`staff_role()`), never only by hiding controls; a `lector` gets `forbidden` and nothing is written, including `staffReply` with `internal: true` and a `newStatus`. RLS stays the third check. Equipo pages and actions check `admin` on the server. Tested by calling each action directly as a `lector` (TASK-018) |
| Stolen or guessed password used without the second factor (planned, TASK-017, TASK-019) | `is_staff()` is true only at `aal2` and for an active row, so a session with the password alone (`aal1`) reads nothing through RLS and every staff page and action treats it as not signed in. Failed codes are limited to 5 per 15 minutes per user (`hit_rate_limit`, keys HMAC under `LOGIN_LIMIT_SECRET`); the failed-login slots are refunded only after the code is accepted. Turnstile is checked first on the login form, before the limits; a failed check gets the same generic message |
| Invite or reset link opened by an email scanner, which would use up the one-time token (planned, TASK-021) | The link page does nothing on load (GET): it shows a "Continuar" button and only that button's POST calls `verifyOtp`. A scanner's fetch leaves the token usable |
| Invite or reset token leaked through logs, browser history or referrers (planned, TASK-021) | The link points to soporte, not Supabase, with the token in the URL fragment (`/cuenta/enlace#t=…&tipo=…`), so it is never sent to a server as part of a URL; the page drops the fragment with `history.replaceState` after use; logs never contain a token (rule 7). Links work once and expire after the Auth email OTP expiry (3600 s in `supabase/config.toml`; the hosted value is checked and recorded in TASK-023). A resend issues a new link and the old one stops working |
| Password reset used to take over an account, or to find out which emails belong to staff (planned, TASK-021) | "Forgot password" always gives the same answer and is limited per IP and per email. A recovery link is mailed only to an active member with a verified factor, so email access alone never leads to setting up an authenticator; after the link, the two-factor code is required before the new password is set |
| Setup-window residual risk: during an open 72-hour setup window, someone who knows the person's password sets up their own authenticator first (planned, TASK-017, TASK-019) | Residual, accepted in the design (spec §5.5): the window opens only on an admin action (invite, resend, factor reset) or, for the owner's existing row, on the migration, and lasts 72 hours; outside it no authenticator can be set up. The person sees an error at their own setup (a factor already exists) and tells the admin, who resets the factor, which also ends the attacker's sessions (`sessions_valid_after`) |
| Stolen, forged or long-lived staff session (planned, TASK-020) | The session-limit cookie is httpOnly, SameSite=Lax, Secure, and HMAC-SHA256-signed under `SESSION_LIMIT_SECRET` (32+ characters, server only), compared in constant time and bound to the user id. A missing, forged, idle (over 30 minutes) or old (over 12 hours) cookie, or a login before the person's `sessions_valid_after`, signs this browser's session out and redirects to `/login?motivo=sesion`, never a 500. Removal and factor reset end sessions on every device at once through `sessions_valid_after` and `is_staff()` |
| Equipo actions misused or untraced: removing or demoting the last admin, an admin locking themselves out, actions with no record (planned, TASK-022) | Equipo pages and actions are admin only, checked on the server; each action asks for confirmation. An admin cannot remove themselves, reset their own factor from the screen or change their own role, and the last active admin can never be removed or demoted. Every action writes one `staff_audit` row with ids only. Removing access sets `removed_at` and never deletes the row or the Supabase user, so earlier notes keep their author |
| A staff user deleted in the Supabase dashboard, erasing their staff row and the author of their notes | Planned (TASK-017): the foreign key `staff.user_id → auth.users` changes from `on delete cascade` to `on delete restrict`, so such a delete fails. Rule: never delete a staff user in the Supabase dashboard; use "Quitar acceso" on the Equipo screen (section 5) |
| SMTP down or slow at intake | Emails go out after the response (`after()`), so a site never waits on SMTP. The ticket is created with `notify_failed_at` set; only the sender's sent email clears it, and only while its link is still the newest. Each email is bounded by `MAIL_SEND_BUDGET_MS` (at most 15 000 ms). "Reissue link" resends |

## 5. Accepted risks and deferrals

### Accepted: the outage leak

On the sites' public forms, a data mismatch always shows the success message, so the form cannot be used to test candidate codes or emails. During a help desk outage, only a person whose data matched sees an error. That reveals, for as long as the outage lasts, whether the data matched. The leak is small and short-lived and is accepted. **Owner:** the foundation's owner. Revisit if outages become frequent.

### Planned: second factor for staff (was deferred)

Version 1 has staff login with email and password only, following ADR-014 section 11: with one administrator, nobody could recover a lost factor. This is a known gap against the chosen ASVS L2 level in the Authentication chapter (V6). Mitigations: a password of at least 12 characters, leaked-password protection turned on at the paid plan, and the app's login limits (section 4). TOTP is added when a second staff user exists. **Owner:** the foundation's owner.

**Status 2026-11-30: moved from deferred to planned.** A second staff user (the director) is coming, so ADR-0003 (PROPOSED) supersedes ADR-014 §11 for the help desk: TOTP is required for every staff session through `is_staff()` at `aal2` (TASK-017, TASK-019). A lost factor is reset by the admin on the Equipo screen; the owner's own lost factor is deleted by the owner in the Supabase dashboard (procedure written in TASK-023). It counts as implemented only when the staff accounts release (TASK-023) ships; until then this gap stays open.

### Accepted: targeted login lockout

The windows are fixed, not sliding: a counter resets at the next boundary (every 15 minutes for email+IP and IP, every hour for the email cap), so a lock lasts at most until the end of the current window.

- **Email+IP limit (5 failures per 15 minutes).** Someone who only knows a staff email locks that email for their own IP, not for the staff member's. They can lock out the staff member only by sharing the staff member's IP (for example the same office network), for at most 15 minutes, renewable.
- **Per-email cap (60 failures per hour, from any IP).** This one does lock the account for everyone. Three IPs, each making 20 failed attempts, are enough to reach 60, so the owner can be locked out until the end of the current hourly window, and an attacker can renew it every hour. Refused attempts never reach Supabase, so the password is not at risk, and a refused attempt returns faster than a password check, which tells the attacker the lock is on (the message itself is the generic one).
- **Concurrency.** Both failure buckets are reserved atomically before the password is tried and refunded after a successful staff sign-in, so parallel attempts cannot exceed the limits.
- **Recovery.** Wait for the window to end, or delete the owner's `login:email:` row (and any `login:emailip:` row) in `public.rate_limits` with the Supabase SQL editor. Keys are HMACs, so the row is found by recomputing the key with `LOGIN_LIMIT_SECRET`, or, with one staff user, by deleting every row whose key starts with `login:email:` and `login:emailip:`.

With one staff user and an unpublished address the risk is small and accepted. Revisit if it happens, or when a second staff user exists (CAPTCHA on login).

**CAPTCHA on login, status 2026-11-30: moved from deferred to planned.** Cloudflare Turnstile is checked on the login form before the limits, and on the "forgot password" form (ADR-0003, TASK-019, TASK-021). It counts as implemented only when the staff accounts release (TASK-023) ships.

### Accepted: attachment buckets are not backed up (SEC-SUPA-013)

`attachments` and `attachments-incoming`: no backup. Reason: short-lived support evidence deleted with its ticket; a backup would keep copies after erasure. The restore test (SEC-BASE-004) covers the database only and records that the buckets are excluded by this decision. **Decided by:** the owner, Karina Vargas Rios, 2026-11-18. A lost image does not lose the case text. There is no separate backup plan document yet; when one is written, it carries this same line.

### Accepted: SMTP key without an IP allowlist

Brevo's IP allowlist for SMTP keys is off, because Vercel Hobby has no fixed outbound IP; with it on, Brevo refused every send. The SMTP key alone guards sending. Impact and controls are in the section 4 row "SMTP key exposed". **Decided by:** the owner, Karina Vargas Rios, 2026-11-30. Revisit if the app moves to a host with a fixed outbound IP, or if Brevo's logs show sends the app did not make.

### Rule: never delete a staff user in the Supabase dashboard

To remove someone's access, use "Quitar acceso" on the Equipo screen, which sets `removed_at` and keeps the row, so their earlier notes keep their author. Planned (TASK-017): the foreign key `staff.user_id → auth.users` becomes `on delete restrict`, so a dashboard delete of a staff user fails. The deployment guide carries the same rule (TASK-023).

### Open items

- Adviser approval for storing and processing personal data with Supabase, Vercel and Brevo (outgoing email: recipient address, case number, case link, and open events per recipient with the opener's IP address and time; Vercel also sees the opener's IP address and time when the logo loads). It must name image attachments (screenshots and photos, which may show other people's data; addendum §3, §5.6). `ATTACHMENTS_ENABLED` stays off until then (owner decision, addendum §9.2).
- Privacy policy texts on both sites naming the new processing, including image attachments (photos and screenshots sent from the case page, kept with the ticket and deleted with it).
- The hosted Supabase project's Auth settings in Task 7: minimum password length 12, sign-up off, leaked-password protection at the paid plan. For staff accounts (TASK-023): TOTP enroll and verify on, and the email OTP expiry (3600 s), set and read back.
