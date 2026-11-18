# Threat model: mesa-de-ayuda

## 1. Scope

- **System:** the help desk for the foundation's recruitment and volunteering sites. Candidates, volunteers and recruitment managers send cases; the owner answers them in one place.
- **Version:** 0.1 (draft, written with the scaffold).
- **Date:** 2026-11-18.
- **Authors:** Claude (agent), for the owner.
- **Reviewers:** to be named by the owner.
- **Status:** proposal. Until the data protection adviser approves, only test data goes in.

### ASVS level (SEC-TM-009)

- **Proposed level (not yet chosen):** OWASP ASVS 5.0.0 **L2** for the authentication, session management and authorization chapters; **L1** for the other chapters.
- **Reason:** tickets hold names, emails and free text from candidates and volunteers (Ley 1581 personal data), and a breach of the staff login or of access control would expose all of it. Other chapters handle less sensitive functions, so L1 is the proposal.
- **Chapters that do not apply (to be confirmed by the owner):** WebRTC, because the system uses none; no self-service OAuth/OIDC provider role, because the system is not one.
- **Chosen by:** ____________________ (left blank for the owner)
- **Date:** ____________________ (left blank for the owner)

## 2. System model

### Components

| Component | Notes |
|---|---|
| Next.js app on Vercel (functions in `gru1`) | Intake API, case page, staff interface, cron routes |
| Supabase (`sa-east-1`) | Postgres with row-level security, Auth for staff |
| SMTP mailbox | The foundation's mailbox, used to email senders and the owner |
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
| Staff accounts | Supabase Auth, `staff` | The owner |
| Secrets | Vercel environment variables, local `.env.local` (git-ignored) | The owner |

Personal data is stored with providers outside Colombia (Supabase, Vercel). The data protection adviser must approve this before real data goes in.

### Trust boundaries

1. **PHP sites to intake API.** The site is trusted, the browser is not. A per-source HMAC-SHA256 over `timestamp + "." + body`, a 300 s skew limit, and rate limits protect it.
2. **Requester to case page and routes.** The only credential is the case token. A wrong, revoked or swapped token gets the same 404 as an unknown number.
3. **Browser to staff interface.** Supabase Auth session; only users listed in `staff` get in; RLS enforces it again in the database.
4. **App server to database.** Requester access uses the service key, which exists only in `src/server/**`. `check:keys` fails the build if a client bundle references it.
5. **App to SMTP.** Emails carry the ticket number and the link, never the answer text.

### Entry points

- `POST /api/intake/v1/cases` and the signed erasure endpoint (server to server).
- The case page and its read and reply routes (token holders).
- The staff login and interface.
- Cron routes (`CRON_SECRET`).

## 3. Assumptions

- The sites verified the sender's identity before calling the help desk.
- Email delivery to the sender is the channel that carries the case link; a mailbox compromise gives access to that case only.
- Vercel and Supabase protect their platforms as documented.
- One staff user in version 1.

## 4. Threats and mitigations (summary)

| Threat | Mitigation |
|---|---|
| Forged intake request | Per-source HMAC, timestamp skew, rotatable secrets, rate limits |
| Replay or retry duplicating a ticket | Unique `source + request_id`; a repeat returns the same ticket |
| Token guessing or leakage | 32 random bytes, stored hashed, in the URL fragment, `Referrer-Policy: no-referrer`, `no-store`, `noindex`; per-link rate limits |
| Enumeration of ticket numbers | Same 404 body for unknown number and bad token |
| Stored XSS through case text | Text rendered only as text; no `dangerouslySetInnerHTML` |
| Over-long or malformed input | zod bounds plus database constraints; 422 with nothing created |
| Service key in a browser bundle | `server-only` modules, `check:keys` after build, CI |
| Cross-staff or anonymous database access | RLS on every table, probes as tests |
| Personal data in logs or URLs | Rule 7; logs name ticket number and source only |
| Data kept too long | Auto-close timers and deletion 12 months after `closed_at` or `last_activity_at` |
| SMTP down at intake | Ticket still created, `notify_failed_at` set, "reissue link" resends |

## 5. Accepted risks and deferrals

### Accepted: the outage leak

On the sites' public forms, a data mismatch always shows the success message, so the form cannot be used to test candidate codes or emails. During a help desk outage, only a person whose data matched sees an error. That reveals, for as long as the outage lasts, whether the data matched. The leak is small and short-lived and is accepted. **Owner:** the foundation's owner. Revisit if outages become frequent.

### Deferred: second factor for staff

Version 1 has staff login with email and password only, following ADR-014 section 11: with one administrator, nobody could recover a lost factor. This is a known gap against ASVS L2 in the authentication chapter. Mitigations: a long password, leaked-password protection turned on at the paid plan, rate limits on login. TOTP is added when a second staff user exists. **Owner:** the foundation's owner.

### Open items

- Adviser approval for storing personal data with Supabase and Vercel.
- Privacy policy texts on both sites naming the new processing.
- The owner chooses and records the ASVS level in section 1.
