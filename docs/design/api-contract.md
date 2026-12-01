# API and integration contract: Mesa de ayuda

**Design set:** DESIGN-help-desk (spec `docs/superpowers/specs/2026-11-18-help-desk-design.md`, interface spec `docs/design/interface-spec.md`) · **Requirements:** REQ-001, REQ-003, REQ-004, REQ-005, REQ-007, REQ-008 · **Template:** K099 T8 · **Status:** written from the code at branch `feat/help-desk-app` on 2026-11-18; authoritative for the two PHP sites (FUNDACION plan Task 7).

This contract is the source of truth for every operation the help desk exposes. When it and the code disagree, the code is wrong or this file is stale: fix one of them in the same change. Each route file links back here.

## 1. Conventions

- **Format:** JSON in and out (`Content-Type: application/json`), UTF-8. Every JSON response carries `Cache-Control: no-store`.
- **Error shape:** `{ "error": "<code>" }`, plus `"fields": [<field names>]` on 422 `invalid`. A response never echoes a submitted value: `fields` holds names only.
- **Status codes:** 200 OK, 201 created, 401 unauthenticated, 404 not found (case routes: every invalid link), 409 conflict (closed case), 410 gone (erased), 422 invalid input, 429 rate limited, 500 internal.
- **Logs (rule 7):** a 500 logs one line with a safe code from `src/server/log-codes.ts` (the operation and database code, ZodError field paths, or a PostgREST code; otherwise `unexpected`). No value, token, name, email or case text is logged.
- **Versioning:** the intake API is versioned in the path (`/api/intake/v1/…`). A breaking change gets `/v2/` alongside `/v1/`, and `/v1/` stays until both sites have moved. The case routes and staff actions are used only by this app's own pages and are not versioned.
- **Types:** the zod schemas in `src/server/intake-schema.ts` (intake), `src/server/case-access.ts` and `src/server/staff.ts` are the machine-readable source; TypeScript types are inferred from them. There is no OpenAPI file (API-ENG-004: decided, section 7).

## 2. Signed intake API (server to server)

Called only by the servers of the two sites, never by a browser.

### 2.1 Signing (every endpoint)

| Header | Value |
|---|---|
| `X-Source` | `reclutamiento` or `voluntariado` |
| `X-Timestamp` | Unix time in seconds, as decimal digits (at most 12) |
| `X-Signature` | Lowercase hex HMAC-SHA256 of `X-Timestamp + "." + rawBody` under the source's secret (64 characters) |
| `Content-Type` | `application/json` |

- **Secrets:** `SUPPORT_SECRET_RECLUTAMIENTO`, `SUPPORT_SECRET_VOLUNTARIADO` (Vercel environment; each site's git-ignored `config.php`). Each can be rotated alone. A source whose secret is not set is treated as unknown.
- **Skew:** a timestamp more than 300 s from the server clock is refused.
- **Raw body:** sign the exact bytes sent. The server verifies the signature over the raw body before parsing it.
- **Check order and answers** (all 401):
  1. unknown or unconfigured `X-Source` → `{ "error": "unknown_source" }`;
  2. missing, malformed or skewed `X-Timestamp` → `{ "error": "stale" }`;
  3. missing, malformed or wrong `X-Signature` → `{ "error": "bad_signature" }` (compared in constant time).
- **Shared test vector** (also in `tests/unit/signing.test.ts` and the FUNDACION plan):
  - secret `test-secret-reclutamiento`;
  - timestamp `1763481600`;
  - body `{"sender_kind":"candidate","sender_ref":"MDL-ABC123"}`;
  - signature `cd4b1ea11ae9b0a43371424e27d8f30ea3aa22d9db1c190aa8b676fddfb030c9`.

### 2.2 `POST /api/intake/v1/cases`

Creates a ticket from a case the site has already checked (spec §5.7).

**Request body**

| Field | Type and bounds |
|---|---|
| `request_id` | UUID, unique per source; the idempotency key |
| `sender_kind` | `candidate`, `volunteer`, `manager` or `visitor` (`visitor` added 2026-12-01: additive, v1) |
| `sender_ref` | string, 1–64: candidate code `MDL-…`, volunteer ID or team user ID; visitor: the site's SHA-256 (lowercase hex) of the sender's normalized email |
| `name` | string, 1–120 |
| `email` | valid address, ≤ 254 |
| `category` | `postulacion`, `cuenta`, `documentos`, `eventos_horas`, `otro`, `sitio`, `acceso` or `sugerencia` (`sitio`, `acceso`, `sugerencia` added 2026-12-01: additive, v1) |
| `subject` | string, 1–150 |
| `message` | string, 1–5000 |
| `context` | optional string, ≤ 500 (page, vacancy title) |
| `attachments` | optional integer, 0–3: images the sender will upload to the new case (added 2026-12-01: additive, v1) |

Text is stored exactly as sent (no trimming or escaping) and always rendered as text. Unknown fields are ignored.

**Processing order:** signature → per-source limit → repeat lookup by `(source, request_id)` → per-sender limit → validation → one transaction (ticket, first message, case link, audit event, idempotency row) → upload slots (when asked, see **Upload slots** below). The response is sent once that transaction commits and the slots step has finished. The emails (the sender's case link and the owner's notice) are sent **after** the response, with Next.js `after()`.

**Responses**

| Status | Body | When |
|---|---|---|
| 201 | `{ "number": "SOP-000123", "uploads": [{ "id": "<uuid>", "uploadUrl": "<signed URL>" }] }` | A new ticket was created; `uploads` as below |
| 200 | `{ "number": "SOP-000123", "uploads": [] }` | A repeat of a `request_id` already used by a case from this source: the stored result, whatever the body says. **Bodies are not compared**; a repeat never creates a ticket or sends an email |
| 401 | `{ "error": "unknown_source" \| "stale" \| "bad_signature" }` | §2.1 |
| 410 | `{ "error": "erased" }` | A repeat of a case whose ticket has since been erased (§2.3 or by staff). Nothing is created: erasure is not undone by a retry |
| 422 | `{ "error": "invalid", "fields": [...] }` | Field names that failed validation, for example `["message"]`; `[]` when the body is not JSON; `["request_id"]` when this `request_id` was already used by an **erase** request from this source |
| 429 | `{ "error": "rate_limited" }` | Over a limit below |
| 500 | `{ "error": "internal" }` | Anything else; the site shows "not sent, try again" and keeps the text (spec §5.7) |

**Upload slots** (`uploads`, added 2026-12-01: additive, v1). A new case with `attachments` > 0 while `ATTACHMENTS_ENABLED` is on gets one slot per image on the ticket's oldest non-revoked link: a pending `attachments` row and a signed upload URL into the quarantine bucket, exactly as the case page's slot request (addendum §5.2: same 3-per-request and 20-per-ticket limits, same per-link limit `case:attach:<link id>`). The site PUTs each file to its URL; confirming them is a separate step (§2.4), until which the rows stay pending and the daily sweep removes unconfirmed ones. In every other case `uploads` is `[]`: no `attachments`, the flag off, a repeat (200), or a failure making the slots. A slot failure never fails or undoes the case: the answer stays 201 and one line is logged, `intake: upload slots not created (<source>) [<code>]`, with a code only.

**Limits:** 60 requests per minute per source (`intake:source:<source>`); 5 new cases per hour per `source + sender_ref` (the key holds a SHA-256 of `sender_ref`). A repeat is answered before the per-sender limit, so a retry always gets its ticket.

**Emails after the response:** the sender gets `Recibimos tu caso SOP-…` with the link `${APP_URL}/c/SOP-…#k=<token>`; the owner gets `Nuevo caso SOP-… (Reclutamiento|Voluntariado)` with the number and source only. Every email has a plain-text part and a branded HTML part (TASK-014). The HTML loads the logo from `${APP_URL}`, so owner notices also need `APP_URL`; without it the notice is logged as not sent. The ticket is created marked "correo no enviado" (`notify_failed_at`); the mark is cleared only after the sender's email is sent and only while its link is the ticket's newest. Each email may take at most `MAIL_SEND_BUDGET_MS` (default and upper bound 15 000 ms). A failed or late email never changes the response.

**Equipo actions** (TASK-022, spec 2026-11-30-staff-accounts §5.3, APR-007 and APR-008). Server actions in `team-actions.ts` (each calls `team.ts` with the request's own session and `refresh()`es on success). Every one first requires an active **admin** within the session limits (`staffCaller()`; a lector, a removed member or no session gets `forbidden` before the input is read): the page guard `requireAdminSession()` is not the control (SEC-NEXT-001). The database part is one transaction in `public.staff_team_action(p_actor, p_target, p_action, p_role, p_display_name)` (security definer, `search_path` empty, executable by `service_role` only): it locks the active admin rows (in `user_id` order), refuses the caller's own row (`self`), removing the last active admin (`last_admin`; two admins removing each other at once run one after the other, so one is refused) and an actor who is not an active admin (`forbidden`), sets times from the database clock, and writes exactly one `staff_audit` row (ids only) on success, none on a refusal. Auth-side steps run in the app around it: a factor reset or removal sets `sessions_valid_after` **before** any factor is deleted or notice sent; a new link is generated before the database step and mailed only after it succeeded (`sendAccountLink`'s `beforeMail` hook). Nothing is logged with a name, email or id.

| Action (`team-actions.ts`) | Input | Result |
|---|---|---|
| `inviteMember` | `{ name (1–80, trimmed), email (valid, ≤ 254, lowercased), role ("admin" or "lector") }` | `{ ok: true, mailed }`. `exists` when any Auth user has the email (a staff member, or an account with no staff row: staff rights are never attached to an existing account); then the `invite` link creates the Auth user, the database step inserts the row (`invited_at` and `mfa_setup_until` = now + 72 h) and the invitation is mailed. `mailed` false: invited, email not sent (resend it). `invalid` for bad input. When the database step does not succeed, the Auth user this call created is deleted again (ruling R35: only if created by this call, never confirmed or signed in, and without a staff row, re-checked; the `on delete restrict` key also stops it for a member), so the email can be invited later; `orphan` when that delete failed (the admin is told an unused account may remain and can be removed in the Supabase dashboard) |
| `resendInvite` | `userId` (uuid) | `{ ok: true, mailed }`. Only for an invited person (active row, no factor that counts), else `invalid`; `not_found` for an unknown id. A new link (`invite` while the Auth user is unconfirmed, else `recovery`; the old one stops working), then `mfa_setup_until` = now + 72 h, then the invitation email (wording "resend", ruling R31) |
| `resetFactor` | `userId` | `{ ok: true, mailed, factorsRemoved }`. Database step first: `sessions_valid_after` = now (the person's sessions are refused at once by `is_staff()` and `staffCaller()`) and `mfa_setup_until` = now + 72 h (so the old factor stops counting even if its deletion fails); then every factor is deleted (`auth.admin.mfa.deleteFactor`) and `factorResetNoticeEmail()` is mailed. `factorsRemoved` or `mailed` false is shown to the admin. Active rows only (`invalid` for a removed member) |
| `removeMember` | `userId` | `{ ok: true }`. `removed_at` and `sessions_valid_after` = now; the row, the Auth user and the person's messages (with their author name) are kept. `invalid` when already removed |
| `restoreMember` | `userId` | `{ ok: true }`. Clears `removed_at` only: no new setup window, `sessions_valid_after` unchanged (old sessions stay cut off; the person signs in again; without a factor that counts the admin resends or resets). `invalid` when not removed |

`listTeam(session)` (`team.ts`, read by the page after the admin check; null for anyone else): every staff row (removed included) with `userId`, `name`, `email` (Auth), `role`, `state` (`removed` when `removed_at` is set, `active` with a verified factor inside the setup window, else `invited`), `hasFactor` and `lastSignInAt` (Auth), sorted by name.

**Forgot password, second check** (ruling R33): `sendResetIfMember` checks `resetTarget()` again after the link is generated and before it is mailed; a member removed or reset in between gets no email.

**Expected latency:** the response waits for the signature check and up to five database calls (two rate-limit hits, the repeat lookup in one or two reads, and the creating transaction), not for SMTP. In the local integration suite (Docker Supabase, 2026-11-18) five created cases took about 240 ms in all (about 50 ms each, assertions included) and a repeat about 30 ms. Production latency (Vercel `gru1` to Supabase `sa-east-1`) is not measured yet; the sites' 6 s timeout with one retry (spec §5.7) leaves a wide margin. Retrying after a timeout is safe: the repeat answers 200 with the same number. With `attachments` > 0 (and the flag on) the 201 also waits for the slots step: the link lookup, one rate-limit hit (`case:attach:<link id>`), the slots RPC and up to 3 signed upload URLs from Storage. The sites' 6 s timeout with one retry still applies; a retry is a repeat, so it answers 200 with `uploads: []` (the slots of a timed-out first try cannot be recovered, and the case goes on without its images).

**Body size:** the platform's request limit applies (Vercel: 4.5 MB); the app does not cap the body before the signature check (deferred minor in the ledger).

### 2.3 `POST /api/intake/v1/erase`

Deletes every ticket of one sender from the calling source, with its messages, links and events (spec §5.8).

**Request body**

| Field | Type and bounds |
|---|---|
| `request_id` | UUID, unique per source; the idempotency key |
| `sender_kind` | the **same** `sender_kind` the site used at intake for this person: `candidate`, `volunteer`, `manager` or `visitor` (`visitor` added 2026-12-01: additive, v1) |
| `sender_ref` | string, 1–64, the same `sender_ref` used at intake |

Tickets are matched on `source + sender_kind + sender_ref`. A request with a different `sender_kind` than the one used at intake matches nothing and answers 200 `{ "deleted": 0 }`.

**Responses**

| Status | Body | When |
|---|---|---|
| 200 | `{ "deleted": <n> }` | Done; `n` may be 0. A repeat of the same `request_id` returns the stored count (bodies are not compared) and deletes nothing else, even if the sender has sent new cases since |
| 401 | as §2.1 | |
| 422 | `{ "error": "invalid", "fields": [...] }` | Bad fields; `[]` when not JSON; `["request_id"]` when this `request_id` was already used by a **case** from this source |
| 429 | `{ "error": "rate_limited" }` | Over 60 requests per minute per source (`erase:source:<source>`) |
| 500 | `{ "error": "internal" }` | Anything else |

**Failure handling at the site:** on 429, 500, a timeout or a network error, the site keeps the pending erasure (source, kind, `sender_ref`) in its own table and **retries it on its next existing cron run**, with the same `request_id` (spec §5.8). A large retention backlog may hit the 429; the next run continues.

**Audit:** one `ticket_events` row with actor = source, kind `erase` and `{ "deleted": n }`; no personal data.

**Attachment files (addendum §5.4):** deleting a ticket's `attachments` rows queues each row's clean path and quarantine path in `storage_deletions`, in the same transaction (trigger `attachments_queue_files`). When `deleted > 0`, the route deletes the queued files after the response, with `after()` (`drainStorageDeletions`); the response does not wait for Storage and does not change if Storage fails. What fails stays queued and the daily cron (§4) deletes it, so the files are gone within a day. A failure is logged as `erase: storage cleanup deferred (<source>) [<code>]`.

**Expected latency:** one transaction; tens of milliseconds locally, plus the cascade for senders with many tickets.

### 2.4 `POST /api/intake/v1/attachments/confirm`

Checks the images a site uploaded with a new case (§2.2 `uploads`) and attaches the ready ones to the case's first message (added 2026-12-01: additive, v1). Signed as §2.1. Behind `ATTACHMENTS_ENABLED`.

**Request body**

| Field | Type and bounds |
|---|---|
| `number` | the case number from the §2.2 response, for example `SOP-000123` |
| `ids` | 1–3 distinct UUIDs, from that response's `uploads` |

**Processing order:** signature → per-source limit → the flag (404) → `ids` (422) → the case: a ticket with this number **from the calling source**, and its oldest non-revoked link (404 otherwise; another source's number is not found) → per-link limit (10 per hour, key `case:confirm:<link id>`, shared with §3.4) → the checks of §3.4, per id, one after another → the ids that end `ready` are attached to the case's first non-internal message (`attach_to_first_message`, one statement; a row already attached is left as it is), and the event `attachment_added` `{ count, ids }` (actor: the source) is written when any was attached. A message holds at most 3 images, as a reply (§3.2): the first message is locked, and when the images already on it plus these would be more than 3, none is attached (all are `rejected`, and stay unattached); on a **closed** ticket nothing is attached either.

**Per id:** checked as §3.4, on that link. The lists are then read from the rows after the attach: an id is in `ready` exactly when it is a `ready` image of this link attached to the first message, including one attached by an earlier confirm, so a retry after a timeout gets the same answer and attaches nothing twice. Every other id is in `rejected`: refused files, ids not of this link, and an image attached to any other message (for example one the sender attached to a reply on the case page, which shares the link, between the check and the attach).

**Responses**

| Status | Body | When |
|---|---|---|
| 200 | `{ "ready": ["<uuid>"], "rejected": ["<uuid>"] }` | Every id is in one of the two lists, in request order. `ready` images are attached to the first message |
| 401 | as §2.1 | |
| 404 | `{ "error": "not_found" }` | `ATTACHMENTS_ENABLED` off; or no case with this number from this source, or it has no active link |
| 422 | `{ "error": "invalid", "fields": ["ids"] }` | Not an array of 1–3 distinct UUIDs. `number` is never a 422: one that is not `SOP-` and six digits is 404 without a database lookup |
| 429 | `{ "error": "rate_limited" }` | Over 60 requests per minute per source (`confirm:source:<source>`), or over 10 confirm calls per hour per link |
| 500 | `{ "error": "internal" }` | A database or Storage failure; one line is logged, `intake: confirm failed (<source>) [<code>]`, with a code only |

- **Retry:** safe. A repeat answers the same lists and changes nothing.
- **Expected latency:** as §3.4 (the route's `maxDuration` is 60 s); a site should allow more than its 6 s case timeout for this call.

## 3. Case routes (the sender's case page)

Called by the page's own script at `/c/SOP-…#k=<token>`. The token travels only in the POST body, never in a URL. Responses carry `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`. A link is valid while it is not revoked and its ticket exists; links stay valid when staff reply (owner decision, 2026-11-18), and "Reenviar enlace" revokes all earlier links.

### 3.1 `POST /api/case`

- **Caller and authorization:** anyone holding the case token; the token's SHA-256 is matched with the ticket number.
- **Request:** `{ "number": "SOP-000123", "token": "<43 base64url characters>" }`. Bodies over 64 KiB, non-JSON or non-object bodies, and over-long values are looked up as a miss.
- **Responses:**

| Status | Body | When |
|---|---|---|
| 200 | `{ "subject", "status", "firstName", "attachmentsEnabled", "heicEnabled", "messages": [{ "author": "staff" \| "requester", "body", "created_at", "attachments": [{ "id", "url", "width", "height" }] }] }` | Active link. Internal notes, the email and the full name are never sent |
| 404 | `{ "error": "not_found" }` | Every invalid case alike: unknown number, revoked or wrong token, another ticket's token, malformed input |
| 429 | `{ "error": "rate_limited" }` | Over 60 reads per hour per link (keyed by link id, never the token) |
| 500 | `{ "error": "internal" }` | |

- **Photo attachments (attachments A3):** `attachmentsEnabled` is `ATTACHMENTS_ENABLED`; the page shows the picker and the thumbnails only when it is `true`. `heicEnabled` is `HEIC_ENABLED` (and `false` whenever attachments are off); it decides whether the picker offers and names HEIC. Each message lists its `ready` images attached to it, oldest first (within one reply, by id: the pick order is not stored). Only images of this ticket's non-internal messages are listed: never a `pending`, `rejected` or unattached one, or another ticket's. `attachments` is `[]` for every message while the flag is off. `url` is a Supabase Storage signed URL (`<NEXT_PUBLIC_SUPABASE_URL>/storage/v1/object/sign/attachments/…?token=…`) valid for **60 seconds**, made for this request after the token check and the read limit, all paths in one `createSignedUrls` call; it is never cached or shared between callers (SEC-NEXT-006). The object is served as `image/webp`. A message with images may have an empty `body` (an image-only reply). No storage path, status or size is sent. An image whose URL cannot be signed is left out; when Storage cannot sign at all, the case is still returned (200) with every `attachments` list empty, and the server logs `case: attachment URLs not signed [attachment_storage:unknown]` (a safe code only: no id, path or token).

### 3.2 `POST /api/case/reply`

- **Caller and authorization:** the token holder, after a Cloudflare Turnstile check.
- **Request:** `{ "number", "token", "body": "<at most 5000 characters>", "turnstileToken", "attachmentIds"?: ["<uuid>", …] }`. The body is stored verbatim. A body that is empty or all whitespace is allowed only with a non-empty `attachmentIds` (an image-only reply, owner 2026-11-18); it is then stored as `""`. `attachmentIds` is optional: up to 3 distinct UUIDs of `ready` images of this case and this link (§3.4), not yet attached to a message.
- **Order:** Turnstile → body → `attachmentIds` → link → per-link limit → status rule → (in the same transaction) the attachment check.
- **Responses:**

| Status | Body | When |
|---|---|---|
| 200 | `{ "ok": true }` | Stored; `resolved` reopens as `waiting_on_staff`, other open statuses become `waiting_on_staff` |
| 404 | `{ "error": "not_found" }` | As §3.1 |
| 409 | `{ "error": "closed" }` | The case is closed; nothing stored. The page offers to open a new case from the site |
| 422 | `{ "error": "turnstile" }` | Turnstile missing, failed, timed out (5 s) or `TURNSTILE_SECRET` unset |
| 422 | `{ "error": "invalid", "fields": ["body"] }` | Missing or over 5000 characters; empty or whitespace-only with no `attachmentIds` |
| 422 | `{ "error": "invalid", "fields": ["attachmentIds"] }` | Not an array of up to 3 distinct UUIDs; a non-empty list while `ATTACHMENTS_ENABLED` is off; or an id that is not a `ready`, unattached image of this case and link (another case's, another link's, `pending`, already attached). Nothing is stored |
| 429 | `{ "error": "rate_limited" }` | Over 10 replies per hour per link |
| 500 | `{ "error": "internal" }` | |

- **Attachments:** the images get the new message's id, and the event `attachment_added` `{ count, ids }` is written in the same transaction (`requester_reply`).
- **After storing:** the owner is emailed `Nueva respuesta en SOP-… (Reclutamiento|Voluntariado)` with the number and source only, within `MAIL_SEND_BUDGET_MS`; a failed notice never undoes the reply. **Expected latency:** the Turnstile call plus two database calls plus that email, so up to about 15 s when SMTP is slow.

### 3.3 `POST /api/case/attachments`

Upload slots for up to 3 photos of one reply (addendum §5.2 steps 1–2). Behind `ATTACHMENTS_ENABLED` (off by default).

- **Caller and authorization:** the token holder, after a Cloudflare Turnstile check.
- **Request:** `{ "number", "token", "count": <integer 1–3>, "turnstileToken" }`. No file name or type is sent.
- **Order:** the flag (404 before anything else, Turnstile is not called) → Turnstile → `count` → link → per-link limit (10 per hour, key `case:attach:<link id>`) → closed → 20 per ticket.
- **Responses:**

| Status | Body | When |
|---|---|---|
| 200 | `{ "slots": [{ "id": "<uuid>", "uploadUrl": "<signed upload URL>" }] }` | One `pending` attachment row and one signed upload URL per image |
| 404 | `{ "error": "not_found" }` | `ATTACHMENTS_ENABLED` off; or as §3.1 |
| 409 | `{ "error": "closed" }` | The case is closed; no row created |
| 409 | `{ "error": "limit" }` | The ticket would have more than 20 `pending` + `ready` images |
| 422 | `{ "error": "turnstile" }` | As §3.2 |
| 422 | `{ "error": "invalid", "fields": ["count"] }` | `count` is not an integer from 1 to 3 |
| 429 | `{ "error": "rate_limited" }` | Over 10 slot requests per hour per link |
| 500 | `{ "error": "internal" }` | |

- **Upload:** the case page sends each file with an `XMLHttpRequest` (for its upload progress events): `PUT uploadUrl` with the file as the body and the headers `content-type: uploadType(file)` and `x-upsert: false`, with no Supabase client and no `apikey` header (`putFile` in `src/app/c/[number]/CaseView.tsx`). `uploadType` (`src/lib/attachment-picker.ts`) is the browser's `file.type`, or `image/heic` for a `.heic` or `.heif` file the browser gave no type. The same PUT without `apikey` is pinned on the local stack by `tests/integration/attachments.test.ts` (which sends it with `fetch`); the hosted gateway is re-checked by the deploy task. The URL points at the private quarantine bucket `attachments-incoming`, object `<ticket id>/<attachment id>`. The bucket refuses more than 8 MiB (8 388 608 bytes) and any declared type other than `image/jpeg`, `image/png`, `image/webp`, `image/heic` or `image/heif`; the declared type is not trusted (§3.4). A URL is valid for 2 hours (storage-js 2.119.1 has no shorter option) and cannot overwrite an uploaded object.

### 3.4 `POST /api/case/attachments/confirm`

Checks the uploaded files (addendum §5.2 step 3). Behind `ATTACHMENTS_ENABLED`.

- **Caller and authorization:** the token holder. No Turnstile: confirm acts only on this link's own `pending` uploads.
- **Request:** `{ "number", "token", "ids": ["<uuid>", …] }`, 1–3 distinct UUIDs from §3.3.
- **Order:** the flag (404) → `ids` → link → per-link limit (10 per hour, key `case:confirm:<link id>`).
- **Per id, one after another:** an id that is not a `pending` row of this link (another case's or link's, unknown, already rejected, already attached to a message) is listed in `rejected` and left untouched. An id that is already `ready` and not yet attached, on this link (a repeated confirm, or one that lost a race with a concurrent confirm of the same upload), is listed in `ready`: the page never calls a usable image refused (A2 review carry-over, fixed in A3). A confirm that finds the clean object already written by a concurrent confirm waits (at most 10 s) for that one to finish and reports the row's final state; it never removes the other confirm's object. A `pending` row older than 1 hour is rejected as `expired`. Otherwise the server downloads the quarantine object (none: `missing`), checks the size (over 8 MiB: `size`) and the magic number (JPEG, PNG, WebP; HEIC only while `HEIC_ENABLED` is on; anything else, or a mismatch with the decoded format: `type`), and re-encodes it to WebP, at most 2000 px on the long side, quality 80, with no EXIF, GPS, XMP or ICC data (cannot be decoded, or over 50 megapixels: `decode`). A HEIC is decoded to pixels by libheif-js in a worker thread killed after 10 s. The WebP goes to the private bucket `attachments` at the row's `storage_path` (`<ticket id>/<random uuid>.webp`), the row becomes `ready` with its width, height and bytes, and the quarantine object is removed. A refused file becomes `rejected`, the event `attachment_rejected` `{ id, reason }` is written, and its quarantine object is removed.
- **Responses:**

| Status | Body | When |
|---|---|---|
| 200 | `{ "ready": ["<uuid>"], "rejected": ["<uuid>"] }` | Every id is in one of the two lists, in request order |
| 404 | `{ "error": "not_found" }` | `ATTACHMENTS_ENABLED` off; or as §3.1 |
| 422 | `{ "error": "invalid", "fields": ["ids"] }` | Not an array of 1–3 distinct UUIDs |
| 429 | `{ "error": "rate_limited" }` | Over 10 confirm calls per hour per link |
| 500 | `{ "error": "internal" }` | A database or Storage failure; the log names `attachment_storage:unknown`, `attachment_set_result:<code>` or `attachment_lookup:<code>` |

- **Expected latency:** under a second per JPEG, PNG or WebP; a 12 MP HEIC about 1.5–2 s on a laptop (slower on 1 vCPU). The route's `maxDuration` is 60 s.

## 4. `GET /api/cron/daily`

- **Caller and authorization:** Vercel Cron (`vercel.json`, daily at 07:00 UTC), with `Authorization: Bearer ${CRON_SECRET}`, compared in constant time. With no `CRON_SECRET`, every call gets 401.
- **Work:** retention deletion (12 months after `closed_at` or after `last_activity_at`), then auto-close (14 days after `resolved_at`; 30 days in `waiting_on_requester`), then rate-limit pruning, then the attachment sweep, then the file deletions, then one summary event. Idempotent; safe beside another run. Sends no email.
  - **Attachment sweep** (addendum §5.4; runs whether or not `ATTACHMENTS_ENABLED` is on): `attachments_expire` deletes `pending` and `rejected` rows older than 1 hour and `ready` rows never attached to a message older than 24 hours (their files are queued by the delete trigger); then `attachments_queue_stale_incoming` queues every `attachments-incoming` object older than 1 hour by `storage.objects.created_at`, including uploads that landed after their row was deleted (a signed upload URL lives 2 hours).
  - **File deletions:** the run drains the queue in batches of 500 (`drainStorageDeletions`) until it is empty, a batch deletes nothing (Storage failing; the next run retries), or 40 s of the run have passed (the route's `maxDuration` is 60 s). Each batch takes the rows with the fewest failed `attempts` first, then the oldest, so fresh paths never wait behind paths that keep failing. Per bucket, fresh rows are removed in one Storage call and previously failed rows in another; if that second call fails and the fresh call did not, its paths are tried alone, fewest attempts first, stopping at the first single-path failure or after 10 s (per bucket, per batch), so a Storage outage costs at most two calls per bucket per batch. Only a path whose own call failed gets one more `attempts`; paths the fallback did not reach keep theirs, so a path that keeps failing sinks behind the others and stops blocking them after a few runs (as many as its attempts were below theirs, plus one). The queue rows that succeeded are deleted; a path that failed gets one more `attempts` and stays queued. A path whose object no longer exists counts as deleted.
  - The summary event (`ticket_events` kind `housekeeping`, actor `system`) holds the same five counts as the response and nothing else.
- **Responses:** 200 `{ "closed": n, "deleted": n, "pruned": n, "files_deleted": n, "files_pending": n }` (`files_deleted`: summed over the run's batches; `files_pending`: rows still queued after this run; it should be 0 on a healthy day); 401 `{ "error": "unauthorized" }`; 500 `{ "error": "internal" }` (the next day's run continues).

## 5. Staff server actions

Next.js Server Actions are public endpoints (SEC-NEXT-001). Each of the ticket actions checks the caller and its role with `staffCaller()` (`staff.ts`: one `getUser`, one `staff_role()` call; `staff_role()` is null unless `is_staff()`, so an active member at `aal2`; then the session limits below) through the request's own Supabase session before any service-role write, then the role rule of the "Who may call" column (spec 2026-11-30-staff-accounts §5.2, APR-007), and validates its input with zod. Results are plain objects; an action never throws to the page for an expected failure.

**Session limits** (TASK-020, spec 2026-11-30-staff-accounts §5.5, APR-007): 30 minutes without activity and 12 hours after login. When the session reaches `aal2` (`onAal2`, after `confirmFactor` or `verifyCode`), the server sets the cookie `staff_session_limit` (httpOnly, SameSite=Lax, Secure in production, path `/`, max-age 43200 s): the user id, the login time and the time of last activity (Unix seconds), signed with HMAC-SHA256 under `SESSION_LIMIT_SECRET` (32+ characters; MAC input `session-limit:` + payload). `staffCaller()` refuses (null, so `forbidden`) when the cookie is missing, altered, signed for another user, idle for over 1800 s, older than 43200 s, or holds a login time before the member's `sessions_valid_after` (read with the service role; `is_staff()` enforces the same cutoff in the database). A missing or short secret refuses every session. When the limits refuse an active member (in an action or a page), this browser's Supabase session is signed out (`scope: "local"`) and the cookie cleared, best effort (ruling R25); the action still answers `forbidden`. On success an action re-signs the cookie with a new last-activity time; the proxy does the same on each request to a staff path (`/`, `/inbox`, `/tickets`, `/equipo`, `/cuenta`) when the cookie reads valid, and leaves it otherwise. A staff page whose caller is active staff but refused by these limits redirects to `/login?motivo=sesion` (the session already signed out).

**Code-step proof** (ruling R24): `startFactorSetup`, `confirmFactor`, `verifyCode` and the `/cuenta/segundo-factor` page require a valid `login_pending` cookie naming the caller (`codeStep()` in `mfa-limit.ts`). `signIn` sets it after a correct password, and `redeemAccountLink` (TASK-021) after redeeming an email link (with `keys: null`), both through `setCodeStepProof()`. Without it (missing, expired, altered or for another user) the session is signed out: the actions answer as for any refusal at the step, the page redirects to `/login`. So a code alone never opens a new staff session or a new session-limit cookie. `onAal2` consumes the cookie (refund when it carries login keys, then delete). If `signIn` cannot set it, the sign-in is refused with the generic message and no session stays.

`ActionResult` errors: `forbidden` (no session, not active staff at `aal2`, outside the session limits, or a role the action does not allow; checked before the input), `invalid` (input failed validation), `not_found` (no such ticket), `failed` (database error, logged with its code); for the Equipo actions also `exists` (the email already has an account), `last_admin` (would remove the last active admin), `self` (the caller's own row) and `orphan` (a failed invite whose Auth user could not be removed again).

| Action (`src/server/…`) | Who may call | Input | Result |
|---|---|---|---|
| `staffReply` (`staff-actions.ts`) | Admin: all. Lector: only `internal: true` with no `newStatus`; anything else `forbidden` | `number` (`SOP-` + 6 digits), `body` (1–5000, not all whitespace; stored verbatim), `internal` (boolean), optional `newStatus` | `{ ok: true, mailed }` or `{ ok: false, error }`. A reply (internal false) stores the message, sets `newStatus` or `waiting_on_requester`, issues a new link and emails `Tienes una respuesta en tu caso SOP-…` with it (never the answer text); earlier links stay valid. `mailed` is false when the email failed, outlasted the budget or could not be built; "correo no enviado" then stays set. A note (internal true) sends nothing, changes no link and changes the status only when `newStatus` is given |
| `setStatus` (`staff-actions.ts`) | Admin only (a lector gets `forbidden`) | `number`, `status` (one of the five statuses) | `{ ok: true }` or `{ ok: false, error }`. `resolved` stamps `resolved_at`; `closed` stamps `closed_at`; an open status clears both |
| `reissueLink` (`staff-actions.ts`) | Admin only (a lector gets `forbidden`) | `number` | `{ ok: true, mailed }` or `{ ok: false, error }`. Revokes **every** earlier link, issues one and emails it as `Recibimos tu caso SOP-…`. The only action that revokes links |
| `deleteTicket` (`staff-actions.ts`) | Admin only (a lector gets `forbidden`) | `number` | `{ ok: true }` or `{ ok: false, error }`. Deletes the ticket with its messages, links, events and attachment rows; the audit keeps only the number and the actor. After the delete it awaits one `drainStorageDeletions()` batch (500 paths, fewest failed attempts first, so the ticket's fresh paths come before older failures) to delete the ticket's image files (addendum §5.4). A Storage failure leaves the paths queued for the daily cron (§4) and the result stays `{ ok: true }`; a failure of the drain itself is logged as `staff: storage cleanup deferred for <number>` and the result also stays `{ ok: true }` |
| `attachmentUrls` (`staff-actions.ts`) | Admin and lector | `number` | `{ ok: true, urls: { "<attachment id>": "<signed URL>" } }` or `{ ok: false, error }`. One 60-second Supabase Storage signed URL per `ready` image attached to a message of the ticket (internal notes included), made for this call only and never cached (SEC-NEXT-006). The rows are read through the caller's session (RLS: the staff `select` policy on `attachments`); only the signing uses the service role, because the bucket has no policies. `forbidden` without staff (checked first); `not_found` while `ATTACHMENTS_ENABLED` is off, or for an unknown or malformed number; `failed` on a database or Storage error. Read-only: no `refresh()`. The ticket view calls it when a message's thumbnails mount and again whenever an image is opened, because the URLs expire. The page itself reads `messages[n].attachments: [{ id, width, height }]` (`ready` only, `[]` while the flag is off) with `getTicket` (`staff-queries.ts`), through RLS. `getTicket` also returns `messages[n].author_name`: the staff author's `staff.display_name` (removed members included), read through the caller's session (RLS: the staff `select` policy on `staff`), or null for requester messages and staff messages without `staff_user_id` |
| `signIn` (`auth-actions.ts`) | Anyone (the login form) | `FormData` with `cf-turnstile-response` (Turnstile token), `email` (valid, ≤ 254, surrounding spaces ignored) and `password` (1–1024) | Turnstile is checked first (`verifyTurnstile`); a missing or failed token touches no limit and never reaches Supabase. A right password of an active staff member with a two-factor step open (`staff_member_status()`: a factor inside the setup window, or none and the window open) redirects to `/cuenta/segundo-factor` (TASK-019, spec 2026-11-30-staff-accounts §5.5) and sets the httpOnly cookie `login_pending` (SameSite=Lax, Secure in production, path `/cuenta`, 10 minutes): the user id and the two reserved failure keys, signed with HMAC-SHA256 under `LOGIN_LIMIT_SECRET`. Otherwise `{ error: "Correo o contraseña incorrectos.", email }` for every failure alike: failed Turnstile, bad input, wrong password, user not an active member, no step open (setup window closed without a factor, or only a factor set up outside the window), or over a limit; a user who signed in but is refused keeps no session. Limits are checked before Supabase sees the password: 20 attempts per 15 minutes per client IP (`x-real-ip`, else the first `x-forwarded-for` entry), and, counting only failed sign-ins, 5 per 15 minutes per email and IP together and 60 per hour per email (reserved before the password is tried and refunded **only when the two-factor code is accepted** (`onAal2`), so a right password with a wrong or missing code still counts). Keys are HMAC-SHA256 under `LOGIN_LIMIT_SECRET` (never raw values); a missing secret or a counter failure refuses the attempt |
| `startFactorSetup` (`mfa-actions.ts`) | The signed-in user, through their cookie session (never the service role) | none | `{ ok: true, qrSvg, secret, factorId }` (QR code as SVG markup, the base32 secret for manual entry, the new TOTP factor's id; issuer "Mesa de ayuda") only for an active member with no factor that counts and an open setup window; unfinished (unverified) factors are removed first. `{ ok: false, error: "forbidden" }` otherwise (a caller with no step open is also signed out); `failed` when Supabase refuses the enrolment |
| `confirmFactor` (`mfa-actions.ts`) | As `startFactorSetup` | `FormData` with `factorId` (the caller's own unverified TOTP factor) and `code` (6 digits) | On success the session is at `aal2` and passes the membership check of `staffCaller()` (`staffMember()`: the session-limit cookie does not exist yet), the `login_pending` slots are refunded (only when the cookie names this user) and the cookie cleared, the `staff_session_limit` cookie is set (session limits above), and it redirects to `/inbox`. Otherwise `{ error: "El código no es válido. Intenta de nuevo." }` for every failure alike (wrong code, already used, over the limit, bad input, not the caller's factor, not an active member or no step open; such a caller is also signed out). This uniform code-step message replaces the password step's text at this step (spec §5.5, ruling R22) |
| `verifyCode` (`mfa-actions.ts`) | The signed-in user with an authenticator that counts (inside the setup window) | `FormData` with `code` (6 digits) and optional `siguiente` | As `confirmFactor`, against the newest verified TOTP factor; with `siguiente=contrasena` and a code-step proof from a redeemed link (`keys: null`), sets the password-reset marker (R32) and redirects to `/cuenta/contrasena`; otherwise `/inbox` (any other value is ignored). Code limit for both actions: 5 failed codes per 15 minutes per user (`hit_rate_limit`, key `login:mfa:` + HMAC-SHA256 of the user id under `LOGIN_LIMIT_SECRET`); the slot is reserved before Supabase sees the code (parallel codes cannot get past it) and refunded when the code is accepted; over the limit even a right code gets the same message until the window ends; a counter failure refuses the code. A malformed code is refused without counting. **Single use** (ruling R23): before the failure slot, the key `login:mfa-used:` + HMAC-SHA256 of `mfa-used:<user id>|<code>` is reserved (limit 1, 90-second window, never refunded; a row for the same key in another recent window also refuses), so a code is accepted at most once; a code already tried is refused without reaching Supabase and without spending a failure slot. A member whose only verified factor was set up outside the setup window gets the same message and is signed out (the admin resets the factor) |
| `redeemAccountLink` (`account-actions.ts`, TASK-021) | Anyone (the "Continuar" button of `/cuenta/enlace`; the page itself does nothing on the server, so an email scanner that opens the link does not use it) | `FormData` with `t` (the link's hashed token, hex, 20–128) and `tipo` (`invite` or `recovery`) | `verifyOtp({ token_hash, type })` on the request's cookie session (aal1). Then, through `signInStep()`: a member with no factor that counts and the setup window open redirects to `/cuenta/contrasena`; a member with a factor that counts redirects to `/cuenta/segundo-factor?siguiente=contrasena`; the code-step proof (`login_pending`, `keys: null`) is set first. The next step follows the member's state, not `tipo`, so a resent invite sent as `recovery` (spec §5.3) still asks for the password first. Also refused and signed out (ruling R30): a link issued (Auth `invited_at` / `recovery_sent_at`, read with the service role) before the member's `sessions_valid_after`, so a link from before a factor reset or a removal never opens the new setup window; and an `invite` link for a member who already has a factor (only a recovery link leads to the code step). Every failure answers `{ error: "El enlace ya se usó o venció." }`: malformed input (Supabase not called), a used, replaced or expired link, a person who is not an active member or has no step open (signed out) |
| `setPassword` (`account-actions.ts`) | An invited member right after their link, or a member right after the two-factor code (`passwordAccess()` in `account-links.ts`, ruling R27) | `FormData` with `password` (12–1024) | Allowed: (a) **invite**: aal1, active member with no factor that counts, setup window open, and this browser's code-step proof comes from an email link (`keys: null`; a password sign-in's proof does not count) → redirects to `/cuenta/segundo-factor` (the proof is kept for the authenticator set-up); (b) **recovery**: `staffCaller()` passes (aal2, session limits), this browser holds the password-reset marker for the caller (ruling R32: cookie `password_reset`, httpOnly, path `/cuenta`, 10 minutes, user id + expiry signed with HMAC-SHA256 under `LOGIN_LIMIT_SECRET`, domain `password-reset:`; set only by `verifyCode` with `siguiente=contrasena` when the code step was reached through a redeemed link; a normal password+code sign-in never gets it) and the TOTP verification is under 10 minutes old → the marker is consumed and it redirects to `/inbox`. A member at aal1 with a proof but a factor to enter, or staff whose code is older, gets `{ error: "No puedes cambiar la contraseña ahora. Abre de nuevo el enlace del correo o vuelve a entrar." }` and keeps the session; anyone else gets the same message and is signed out. Then `{ error: "La contraseña debe tener entre 12 y 1024 caracteres." }` for a bad length (also Supabase's `weak_password`), "La contraseña nueva debe ser distinta de la anterior." for `same_password`, "No pudimos guardar la contraseña. Intenta de nuevo." for other errors (logged with the Auth error code only). After `updateUser`, `signOut({ scope: "others" })` ends the person's other sessions (their session rows go, so `is_staff()` refuses them at once); this browser keeps its session |
| `requestPasswordReset` (`account-actions.ts`) | Anyone (`/cuenta/olvide`) | `FormData` with `email` (valid, ≤ 254, surrounding spaces ignored) and `cf-turnstile-response` | Always `{ message: "Si el correo corresponde a una cuenta, te enviamos un enlace." }`. Turnstile first (a failed check counts nothing); then every request counts: 20 per 15 minutes per client IP, 5 per 15 minutes per email and IP, and 3 per hour per email from any IP (ruling R28) (keys `login:reset-ip:`, `login:reset-emailip:` and `login:reset-email:` + HMAC-SHA256 under `LOGIN_LIMIT_SECRET`, the email lowercased; a counter failure sends nothing). Within the limits, the lookup and the email run with `after()`, once the response is out, so neither the answer nor its timing depends on the email: every active member's user is read (service role) and a `recovery` link is generated and mailed **only** to an active member with a verified factor inside the setup window (the `staff_member_status()` predicate), at the address stored in Auth. Unknown, removed, or invited without a factor: no email. Nothing is logged with the email |
| `signOut` (`auth-actions.ts`) | Anyone | none | Ends the session, clears the `staff_session_limit` cookie and redirects to `/login` |

**Account links** (TASK-021, spec §5.4): `sendAccountLink(type, email, name, purpose)` (`purpose`: `invite` with type `invite`; `resend` with `invite` or `recovery`; `reset` with `recovery`; any other pairing throws `AccountLinkError("failed")` before generating; the wording follows `purpose`: the invitation for `invite` and `resend`, the reset for `reset`, ruling R31) in `account-links.ts` (server only, not an action; Task 7 calls it) generates the link with the service role (`auth.admin.generateLink`, which sends no email; `invite` creates the Auth user, or replaces the pending invite of a user who never confirmed; an email with a confirmed account throws `AccountLinkError("email_exists")`, any other failure `AccountLinkError("failed")`) and emails `${APP_URL}/cuenta/enlace#t=<hashed_token>&tipo=invite|recovery` (the invitation or the password reset template) within `MAIL_SEND_BUDGET_MS`; it returns `{ userId, mailed }`. The token is only in the fragment. A link works once, a newer link of the same kind replaces it, and it expires with Supabase's email OTP expiry (`otp_expiry = 3600` locally; to be checked on the hosted project). `factorResetNoticeEmail()` is the notice for "Restablecer segundo factor" (no link).

**Expected latency:** `staffReply` (a reply) and `reissueLink` wait for their email, so up to `MAIL_SEND_BUDGET_MS` (15 s) when SMTP is slow; the others are one or two database calls.

## 6. Integrations

| Integration | Direction | Authentication | Retries and failure handling |
|---|---|---|---|
| The two PHP sites → intake and erase | Inbound | Per-source HMAC (§2.1) | Intake: the site's 6 s timeout and one retry; a repeat answers with the same ticket. Erase: pending-erasure table, retried on the next cron run |
| SMTP relay (Brevo, `smtp-relay.brevo.com`; docs/operations/deployment.md) | Outbound | `SMTP_USER` / `SMTP_PASS` (a Brevo SMTP key); implicit TLS on port 465, STARTTLS required on any other port | No retry. A failure leaves "correo no enviado"; "Reenviar enlace" sends again |
| Cloudflare Turnstile siteverify | Outbound | `TURNSTILE_SECRET` | 5 s timeout; any failure refuses the reply (422) |
| Supabase (Postgres, Auth) | Outbound | Service-role key in `src/server/**` only; staff sessions for `is_staff()` | No retry; errors answer 500 or `failed` with a logged code |
| Supabase Storage (buckets `attachments-incoming`, `attachments`) | Outbound from the server; inbound PUT from the sender's browser | Service-role key in `src/server/attachment-storage.ts`; the browser holds only a one-time signed upload URL into the quarantine bucket | No retry. A failed upload URL, download or clean write answers 500; a failed quarantine delete is only logged, and the daily sweep (A4) removes the object |
| Vercel Cron → `/api/cron/daily` | Inbound | `CRON_SECRET` bearer | The next daily run |

## 7. Decisions of the owner

Both open decisions were decided by Karina Vargas Rios on 2026-11-18:

1. **Machine-readable contract (API-ENG-004): decided.** No OpenAPI file; this markdown contract is authoritative (the zod schemas are the machine-readable source of the types). Add one if a third caller appears.
2. **Body comparison on repeats: decided.** A repeated `request_id` returns the stored result without comparing bodies. A site that reuses a `request_id` for a different case gets the first case's number.

## 8. Limitations

- Latency figures are local measurements, not production ones.
- The intake routes read the whole body before the signature check (the platform's limit bounds it).
- The case routes do not rate-limit misses (unknown tokens); accepted risk in the ledger (32-byte tokens).
