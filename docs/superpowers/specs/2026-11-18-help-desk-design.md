# Help Desk (Mesa de ayuda): Design

**Date:** 2026-11-18 · **Status:** approved by the owner on 2026-11-18 · **Owner:** the repository owner (the one person answering cases)

## 1. Intent

Today, support cases from the foundation's two sites reach the owner through different channels. The goal is **one place to answer them all**.

- **Who sends cases:**
  - candidates, from the recruitment site (`projects/reclutamiento/`);
  - volunteers, from the voluntariado platform (`projects/voluntariado/`). That platform is not in production yet, so the volunteer form goes live when it does;
  - recruitment managers, the team members who log in to the recruitment site's team panel.
- **Where cases arrive:** each site has a support form that turns a case into a ticket in a separate help desk app.
- **What the owner does:** reads, replies and changes the status there.
- **What the sender gets:** an email with a private link to their case page, where they read the answer and reply.

## 2. Goals, non-goals, anti-goals

**Goals**
- One inbox for every case from both sites, showing which site and which kind of sender each case came from.
- The owner replies, adds internal notes and changes the status from one small interface.
- A sender never needs an account. A candidate has none today; the private link is enough.
- Neither site has to change much: one form and one server-side call each.

**Non-goals (version 1)**
- Assigning tickets to people, teams or queues. One support role is enough; the data model leaves room for this later.
- SLA timers, escalations, macros, a knowledge base, chat, or AI replies.
- Receiving replies by email: the sender replies on the case page (decision B).
- Attachments (see §9, question for the owner).
- Showing cases inside the two sites' own panels (option C, rejected).

**Anti-goals (failure even if it works)**
- A link, URL, log or email that exposes another person's case, or puts a name, email or phone where rule 7 of `AGENTS.md` forbids it.
- A form that loses a case without telling the sender.
- Any change that puts the production recruitment site at risk or slows it down.
- A browser able to file a case in someone else's name.

## 3. Constraints

- **Personal data (Ley 1581):** tickets hold names, emails and free text from candidates and volunteers.
  - Storing them with Supabase and Vercel is processing by providers outside Colombia, so the foundation's data protection adviser must approve it before real data goes in. This is the same adviser who ratifies ADR-014.
  - Both sites' privacy policy texts name the new processing.
  - Until the adviser approves, only test data goes in.
- **Stack decisions in FUNDACION:** ADR-001 and ADR-011 keep the sites on PHP with no Node. The help desk is a separate system, so neither site changes stack, but the integration needs a new FUNDACION ADR. It records the new external system, the data that flows to it, the per-site secrets, and what happens when the help desk is down.
- **Hosting facts:**
  - Outbound HTTPS from PHP works in production: the sites already call Cloudflare Turnstile with `curl_init`, falling back to `file_get_contents`.
  - All 3 cron slots are used (ADR-003), so the PHP side gets no retry queue.
  - The sites send email over SMTP with the foundation's mailbox (`api/mailer.php`). *(Note 2026-11-30: the recruitment site's SMTP settings have been off since 2026-11-11; it sends with the hosting's `mail()`. See `docs/operations/deployment.md`, "Email".)*
- **FUNDACION's rules for its own changes:**
  - Every admin endpoint uses the guard sequence.
  - Every permission change gets a test.
  - A database change needs a migration plus a `migrate_todo` step (none is planned).
  - `./dev composer check` and gitleaks must pass.
- **Engineering harness:**
  - The new repository gets the harness adapters and follows the Supabase / PostgreSQL profile (K060) and the Vercel profile (K064).
  - The KB has no Next.js profile yet, so TypeScript and Next.js conventions are recorded in the repository's own engineering standard (DOC-ENG-*).
  - Work goes through K082 tasks with approvals.
  - Security level: SEC-TM-009 requires an ASVS 5.0.0 level. The proposal is L2 for authentication, session and access-control chapters, because the data is personal; L1 elsewhere. The owner records the level in the threat model.

## 4. Approaches

| # | Approach | Trade-off | Outcome |
|---|---|---|---|
| 1 | **Separate repository: Next.js + Supabase + shadcn on Vercel.** The PHP sites forward cases server to server, signed with a per-site secret | The stack the owner asked for, fully separate from production. Costs new hosting, a new email sender and a data transfer the adviser must approve | **Chosen by the owner** |
| 2 | PHP support module inside voluntariado | Reuses accounts, mail queue and comments; no new hosting and no data transfer. Not the owner's stack, and tied to voluntariado's releases | Fallback if the adviser requires the data to stay on the foundation's hosting |
| 3 | Browser forms posting straight to the Next.js API | Anyone could file a case in another person's name; senders would retype who they are | Rejected |

How replies reach senders was decided separately:
- **B, chosen:** a case page with a private link.
- **A, rejected:** email only, which needs inbound email.
- **C, rejected:** inside each site, which needs work in both PHP apps.

## 5. What gets built

### 5.1 The help desk repository (new)

- **Stack:**
  - Next.js with the App Router and TypeScript, shadcn/ui and Tailwind.
  - Supabase: Postgres, Auth for staff, row-level security.
  - Hosted on Vercel.
  - Region: Supabase São Paulo (`sa-east-1`), Vercel functions in `gru1`, the closest regions to Colombia. *(builder's call within these)*
- **Language:** the interface and all emails are in Spanish.
- **Address:** a subdomain of the foundation's domain pointed at Vercel, for example `soporte.fundacionmujeresdeluz.org`. The DNS record is set in the hosting panel.

### 5.2 Intake API (server to server only)

`POST /api/intake/v1/cases`, called only by the two PHP sites' servers.

- **Authentication:** one secret per source (`reclutamiento`, `voluntariado`).
  - The site sends `X-Source`, `X-Timestamp` and `X-Signature`. The signature is HMAC-SHA256 of `timestamp + "." + raw body` under that source's secret.
  - Rejected: an unknown source, a bad signature, or a timestamp more than 5 minutes off.
  - Secrets live in Vercel environment variables and in each site's git-ignored `config.php`; they are never committed.
  - Each secret can be rotated alone.
- **Idempotency:** the site sends a `request_id` (random UUID), unique per source. A repeated request returns the same ticket, so a retry after a timeout never creates two tickets.
- **Body fields:**

  | Field | Meaning |
  |---|---|
  | `sender_kind` | `candidate`, `volunteer` or `manager` |
  | `sender_ref` | Candidate code `MDL-…`, volunteer ID, or team user ID |
  | `name` | Sender's name |
  | `email` | Sender's email |
  | `category` | From a short fixed list |
  | `subject` | Case subject |
  | `message` | Case text |
  | `context` | Optional: page, vacancy title |

  - Lengths are bounded.
  - The source site has already established the sender's identity (§5.6); the help desk trusts the signed source, not the browser.
- **Response:** the ticket number (`SOP-000123`). The help desk sends the sender's email itself.
- **Limits:** a rate limit per source and per `sender_ref`.

### 5.3 Data model (Supabase Postgres)

| Table | Holds |
|---|---|
| `tickets` | `id`, `number` (`SOP-` + sequence), `source`, `sender_kind`, `sender_ref`, `contact_name`, `contact_email`, `category`, `subject`, `status`, `created_at`, `updated_at`, `last_activity_at`, `resolved_at`, `closed_at` |
| `messages` | `ticket_id`, `author` (`staff` or `requester`), `staff_user_id`, `body`, `internal` (staff-only note), `created_at` |
| `case_links` | `ticket_id`, `token_hash` (SHA-256), `created_at`, `revoked_at`; the raw token is never stored |
| `ticket_events` | Audit trail: status changes, replies, link issued or revoked, with actor and time |
| `intake_requests` | `source` + `request_id` unique, and the ticket created (idempotency) |
| `staff` | Supabase Auth users allowed into the interface |

- **Row-level security** is on every table:
  - Staff policies are keyed on membership in `staff`.
  - Requesters never use Supabase directly. Their access goes through server routes that check the token and use the service key server-side only (K060: the service key never reaches a client bundle).
- **Migrations** live in `supabase/migrations`, with RLS probes as tests (K060).

### 5.4 Statuses

| Status | Set when |
|---|---|
| `new` | A case arrives |
| `waiting_on_staff` | The sender replies |
| `waiting_on_requester` | The owner replies, unless the owner picks another status |
| `resolved` | The owner marks it resolved |
| `closed` | Automatically 14 days after `resolved` with no reply, 30 days in `waiting_on_requester` with no reply, or by hand |

- A sender's reply to a `resolved` ticket reopens it as `waiting_on_staff`.
- A `closed` ticket takes no replies: the case page offers to open a new case, which needs the site's form.
- Auto-closing runs on a daily Vercel cron. A `new` or `waiting_on_staff` ticket never closes by itself, because it waits on the owner; the inbox shows its age. *(builder's call; the owner can change the 14 and 30 days)*

### 5.5 The owner's interface (shadcn)

- **Login:** Supabase Auth, email and a long password. Only users in `staff` get in. **No second factor in version 1**, following ADR-014 §11: with one administrator, nobody could recover a lost factor. Supabase's leaked-password protection is turned on at the upgrade to the paid plan. TOTP is added when a second staff user exists. The threat model records this deferral against the ASVS L2 level. *(builder's call, following ADR-014)*
- **Inbox:**
  - a table of tickets, filtered by status, source and sender kind, with search by number or subject;
  - newest activity first;
  - counts per status.
- **Ticket view:**
  - the thread, with internal notes shaded;
  - a reply box with a "send and set status" choice;
  - status change and the sender's details (name, email, `sender_ref`, source);
  - "reissue link", which revokes the old link and emails a new one, for a sender who lost theirs.
- **Notifications to the owner:** an email on every new case and every sender reply. It names the ticket number and source only: no name, email or case text (rule 7).

### 5.6 The sender's case page

- **Link:** `https://soporte…/c/SOP-000123#k=<token>`.
  - The token is 32 random bytes, base64url-encoded, and is only stored hashed.
  - It sits in the URL fragment, so browsers never send it to the server and it never appears in Vercel's request logs.
  - The page's script posts it in the request body to a server route that returns the thread.
- **Page headers:** `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`.
- **What the page shows:** the subject, the non-internal messages and the status, greeting the sender by first name only.
- **Reply box:** rate-limited per link, with Cloudflare Turnstile as on the sites.
- **Email to the sender:** sent when a case is created and on every staff reply. It holds the ticket number, a line saying there is an answer, and the link; never the answer text.
- **Sending:** emails go from the help desk over SMTP with the foundation's mailbox, the same one the sites use, so no new email provider is needed. *(builder confirms Vercel can reach the SMTP port; if not, a transactional email provider needs a new decision)* *Superseded 2026-11-30: the hosting's mailboxes are off while the domain's mail is with Google Workspace, so the help desk sends through Brevo (ADR-0002; `docs/operations/deployment.md`, "Email").*
- **Lifetime:** a link stops working when its ticket is deleted by retention or the link is revoked.

### 5.7 Forms in the two sites (FUNDACION repository)

A small shared helper in each site's `api/` signs and sends the case, as ADR-011 has small helpers copied rather than shared. It sets `request_id`, a 6 s timeout and one retry.

- **On failure:** the form keeps what the person wrote and says the case was not sent and to try again. Nothing is lost silently.
- **Public forms and outages:** on the candidate and volunteer forms, a mismatch always shows the success message. So during a help desk outage, only a matching person sees the error, and that leaks whether the data matched for as long as the outage lasts. This small leak is accepted and noted in the threat model. *(builder's call)*
- **No queue:** there is no cron slot for one.

| Site | Who | Where | How identity is established |
|---|---|---|---|
| Recruitment | Candidate | A public "Soporte" page (no login) | Candidate code + email; the server forwards only when they match the candidate record. Turnstile and rate limit as on the application form. A mismatch gets the same answer as a match ("if the data matches, you'll get an email") so the form cannot be used to test codes |
| Recruitment | Manager | A form in the team panel | The team session and a new permission key `soporte.enviar` (guard sequence: `require_team(); require_perm('soporte.enviar'); require_post(); require_csrf();`). A migration plus a `migrate_todo` step grant it to the Administración, Equipo and Reclutamiento roles *(builder's call)*. `sender_ref` is the team user ID |
| Voluntariado | Volunteer | A public "Soporte" page (no login; the portal is off) | Email; the server forwards only when it matches a volunteer record, with Turnstile and a rate limit as on the candidate form, and the same answer on a match and a mismatch. `sender_ref` is the volunteer ID. Goes live when voluntariado is deployed *(owner's choice)* |

- **New endpoints** follow the guard sequence and get tests:
  - the permission matrix for the manager form;
  - a match, a mismatch and the rate limit for the candidate form;
  - signing, checked against a fixed test vector shared with the help desk's tests.
- **Configuration:** new constants `SUPPORT_API_URL` and `SUPPORT_SECRET` go in each site's `config.example.php`. The real values go only in the server's `config.php`.
- **When the form shows:** while `SUPPORT_API_URL` is empty, the form is hidden, so each site can deploy before the help desk exists.

### 5.8 Retention and deletion

- **Retention:** tickets and their messages, links and events are deleted 12 months after `closed`, matching ADR-014's 12-month default. A daily Vercel cron does this. *(the adviser may change the period)*
- **Backstop:** whatever its status, a ticket is deleted 12 months after `last_activity_at`, so no ticket is kept forever. *(builder's call)*
- **Erasure:** the owner can delete a ticket by hand.
- **Erasure follows the sites** *(owner's choice: a signed delete call)*:
  - `POST /api/intake/v1/erase`, signed like intake, with `sender_kind`, `sender_ref` and `request_id`, deletes every ticket of that sender from that source, with its messages, links and events.
  - The audit keeps only the source, the time and the count deleted, with no personal data.
  - Each site calls it wherever it deletes a person: the recruitment site in its erasure-request handling and its retention job (`cron_retencion.php`); voluntariado where a volunteer record is erased.
  - If the call fails, the site records the pending erasure (source, kind, `sender_ref`) in a small table, with a migration and a `migrate_todo` step, and retries it on its next existing cron run. A deletion is never lost because the help desk was down.

## 6. Order of work

Each step is a K082 task with its own approval.

1. **New repository:** foundation-owned Vercel and Supabase accounts on the free plans *(owner's choice)*, harness adapters, engineering standard (Next.js / TypeScript conventions), threat model with the ASVS level, CI (lint, type check, tests, the K060 and K064 checks).
2. **Supabase schema:** migrations, RLS policies and RLS probe tests.
3. **Intake API:** signing, idempotency, limits, the erase endpoint, and the signing test vector.
4. **Owner's interface:** login with MFA, inbox, ticket view, replies, statuses, notifications.
5. **Case page and sender emails.**
6. **Crons:** auto-close and retention.
7. **FUNDACION:** the ADR, the helper, the `soporte.enviar` permission, the three forms behind `SUPPORT_API_URL`, and the erase calls with their pending-erasure tables, all with tests. Recruitment first (manager form, then candidate form, then erasure), then voluntariado.
8. **Go-live gate, before real data:**
   - the adviser's approval;
   - Supabase and Vercel upgraded to paid plans, because a free Supabase project pauses when inactive and Vercel Hobby excludes this use; the ADR records the cost;
   - privacy text updated in both sites;
   - secrets set;
   - a smoke test from staging.

## 7. Decided by the owner

- Senders: candidates, volunteers, recruitment managers. The owner answers all of them in one place.
- Replies: by a case page with a private link (B).
- Build: approach 1, a separate repository with Next.js, Supabase and shadcn.
- Volunteers: a public form checked by email, live when voluntariado is deployed.
- Erasure: the sites call a signed delete endpoint whenever they erase a person.
- Accounts: owned by the foundation; free plans while testing, paid plans before real data.

## 8. Proposed and left to the builder

These are proposals in this document, marked as such; the owner may change any of them while reviewing.

- **Proposals:**
  - status names and the 14-day auto-close;
  - token in the URL fragment;
  - no second factor in version 1 (ADR-014 §11);
  - auto-close after 30 days waiting on the sender, and a 12-month backstop;
  - the `soporte.enviar` key and which roles get it;
  - showing success on a mismatch;
  - ASVS L2 for auth and access control;
  - SMTP with the existing mailbox;
  - regions;
  - the `SOP-` number format;
  - a 12-month retention.
- **Left to the builder:** component layout, table columns, empty states, the category list seed (proposed: *Mi postulación*, *Mi cuenta*, *Documentos*, *Eventos y horas*, *Otro*), and naming inside the code.

## 9. Open questions for the owner

None left. The builder check's three questions are answered in §7.
