# ADR-0002: Hosting providers and free tiers

| Field | Value |
|---|---|
| ID | ADR-0002 (never reused) |
| Status | PROPOSED |
| Date | 2026-11-30 |
| Deciders | Karina Vargas Rios (owner, approver); Claude (agent, author) |
| Supersedes / superseded by | — |
| Related | Design spec §6 steps 1 and 8 (`docs/superpowers/specs/2026-11-18-help-desk-design.md`), attachments addendum (`docs/superpowers/specs/2026-11-18-help-desk-attachments-addendum.md`), threat model (`docs/security/threat-model.md`), ADR-0001; K010 GOV-PRIN-006, GOV-PRIN-021 |

## Context

The owner asked which free providers can host the help desk, starting from the lists at itsfree.dev and freetier.co, with Cloudflare as a candidate. Spec §6 step 8 already says the free plans are for testing and that paid plans come before real data, with the cost recorded in an ADR. This is that ADR.

### What the app needs (observed in the repository, 2026-11-30)

- A Node.js server, not static hosting: server rendering with `cacheComponents` and partial prerendering (`next.config.ts`), API routes with `maxDuration = 60` (`src/app/api/cron/daily/route.ts`, `src/app/api/case/attachments/confirm/route.ts`), native `sharp` and `libheif-js` for photo checks (`src/server/image-check.ts`, `src/server/heic-decode.ts`), and `nodemailer` over SMTP (`src/server/mail.ts`).
- Supabase: Postgres 17 with RLS and RPCs (`supabase/migrations/`, 16 migrations), Supabase Auth for staff, and Supabase Storage with direct browser uploads and 60-second signed URLs (addendum; ADR-0001 consequences). Leaving Supabase would mean rewriting the data, auth and storage layers.
- One daily scheduled job: `GET /api/cron/daily` with `Authorization: Bearer ${CRON_SECRET}`, and it fails closed without the secret (`route.ts:20-27`). Any HTTP scheduler can call it; today `vercel.json` schedules it at `0 7 * * *`.
- Email: the foundation's existing SMTP mailbox (spec), so no new email provider is needed. *Superseded 2026-11-30: the hosting's mailboxes are off while the domain's mail is with Google Workspace; email goes through Brevo (see "In every option", Email).*
- Turnstile: Cloudflare, already free and in use (ADR-0001).
- Region: closest to Colombia. Today that is Vercel `gru1` and Supabase `sa-east-1` (spec).
- Constraints already on record: Vercel Hobby excludes this use, a free Supabase project pauses when inactive (spec §6 step 8), and the data protection adviser must approve storing data outside Colombia before real data goes in (threat model).

### The foundation's existing hosting (observed 2026-11-30 in the sibling repository `../FUNDACION`)

Sources: `FUNDACION/docs/INVENTARIO_HOSTING.md` (read-only panel walk-through, 2026-10-16), `FUNDACION/docs/decisions/ADR-001`, `ADR-003`, `ADR-011`, `ADR-012`.

- Provider: SureServer shared hosting, its own panel. Apache with PHP-FPM and MySQL 8; "the hosting is Apache + PHP" (ADR-011), deployed as a ZIP upload (ADR-001). The panel walk-through found no Node.js runtime, and `curl`, `wget` and build tools are off in the shell. The help desk's Next.js server cannot run there.
- Subdomains: 5 of 30 used, each at `/home/fundacion/www/<name>`; `reclutamiento` is one. A `soporte` subdomain is free to add.
- DNS: the domain's nameservers are SureServer's (`ns1/ns2.s438.sureserver.com`), not Cloudflare's. A wildcard `*` A record points every undefined subdomain at the hosting. Mail (MX) is Google Workspace.
- TLS: a Let's Encrypt wildcard certificate `*.fundacionmujeresdeluz.org` on the hosting. It only serves sites on the hosting.
- Scheduled jobs: the plan allows 3 cron slots, at most 4 runs per hour each. All 3 are taken (ADR-003, ADR-012): slot 1 the foundation's `socialbackup_cron.sh` every 15 minutes, slot 2 the recruitment backup, slot 3 a daily wrapper for the recruitment SLA digest and retention plus the voluntariado reminders, mail queue and backup. A new job joins a wrapper or needs a new ADR there.
- SMTP: the inventory names the hosting's authenticated SMTP, `mail.s438.sureserver.com` on 465 or 587, as the alternative to `mail()`.
- The hosting and domain are paid already; they renew on 2027-03-09 and 2027-03-12.

### Facts gathered (2026-11-30)

Sources: Cloudflare's official docs, read on 2026-11-30 (Workers limits page modified 2026-11-25, pricing page 2026-11-18); opennext.js.org/cloudflare; itsfree.dev ("Oct 2026 last review"); freetier.co. Comparison-site figures are what those sites state; they were not checked against each provider's own pricing page unless noted.

| Provider and plan | What the source states | Effect on this app |
|---|---|---|
| Cloudflare Workers Free (developers.cloudflare.com/workers/platform/limits, /pricing) | 100,000 requests/day; **10 ms of CPU per request**; "server-side rendering … typically use 10-20 ms"; 5 Cron Triggers per account; 128 MB memory | Server rendering would fail regularly. Not viable for the app server |
| Cloudflare Workers Paid (same pages) | Minimum $5 USD per month per account; CPU up to 5 min per request; 10M requests/month included | Viable for CPU, after the porting work below |
| OpenNext for Cloudflare (opennext.js.org/cloudflare) | Supports every Next.js 16 minor; `proxy.ts` is experimental; image optimisation needs a Cloudflare Images binding or a custom loader | `sharp` is not documented as supported (UNCONFIRMED). Photo processing likely needs rework |
| Cloudflare outbound TCP (workers/runtime-apis/tcp-sockets) | Port 25 is blocked; `connect()` supports STARTTLS | `nodemailer` on ports 465 and 587 is UNCONFIRMED |
| Cloudflare Email Service, free (email-routing) | Free plan sends "only to verified destination addresses" | Can't email the people who open cases |
| Cloudflare R2 (r2/pricing) | 10 GB-month, 1M Class A and 10M Class B operations per month, free egress | Not needed while Storage stays on Supabase |
| Vercel Hobby (itsfree.dev) | 1M function calls, "personal, non-commercial projects" | Testing only (spec) |
| Vercel Hobby cron (vercel.com/docs/cron-jobs/usage-and-pricing, read 2026-11-30) | 100 cron jobs per project; "Once per day" minimum interval; precision "Per-hour (±59 min)"; cron jobs invoke functions with "the same usage and pricing limits" | The single daily job fits. It runs any time between 07:00 and 07:59 UTC. A job more frequent than daily cannot be added on Hobby |
| Vercel Hobby duration (vercel.com/docs/functions/configuring-functions/duration, read 2026-11-30) | With Fluid compute (on by default for new projects): default 300 s, maximum 300 s. The figure without Fluid compute was not found | `maxDuration = 60` on the cron and attachment-confirm routes fits, provided Fluid compute is on for the project (check in the Vercel project settings) |
| Vercel function request body (vercel.com/docs/functions/limitations, read 2026-11-30) | "up to 4.5 MB by default"; 20 MiB is a beta needing a Pro or Enterprise memory setting | Unaffected: photos go from the browser straight to Supabase Storage (addendum) |
| Render free (itsfree.dev) | 750 instance hours/month; "Services sleep after 15 idle minutes" | A normal Node server, so `sharp` and `nodemailer` should run unchanged. Cold starts risk timeouts on case forwarding from the PHP sites |
| Supabase Free (itsfree.dev, freetier.co) | 2 projects, 500 MB database, 1 GB storage, 5 GB egress | Testing. Pauses when inactive (spec; not stated by either site) |
| Neon Free (itsfree.dev) | 0.5 GB per project; scales to zero after 5 idle minutes | Only matters if the app leaves Supabase |
| Mailjet Free (itsfree.dev) | 6,000 emails/month, 200/day, SMTP | Backup if the mailbox can't be reached from the host |
| Brevo Free (itsfree.dev) | 300 emails/day | Chosen on 2026-11-30 for all email; its SMTP relay was confirmed on Brevo's own docs (`smtp-relay.brevo.com`, ports 587 and 465) |
| cron-job.org, Cronhooks (5 schedules), GitHub Actions schedule | HTTP schedulers | Can call `/api/cron/daily` on any host |

## Options considered

1. **Vercel Hobby + Supabase Free (current setup).** No code change. Ruled out for real data by spec §6 step 8 (Hobby terms, Supabase pause).
2. **Render free + Supabase Free + an outside scheduler.** Cost class: free. No code change expected. Risks: a 15-minute idle sleep and a slow first request (the intake call from the PHP sites may time out); Supabase pause; outbound SMTP on Render free and a South American region are both UNVERIFIED.
3. **Cloudflare Workers Free + Supabase Free.** Ruled out: a 10 ms CPU limit per request is below normal server rendering cost (Cloudflare's own figure), and free email reaches only verified addresses.
4. **Cloudflare Workers Paid + Supabase.** Cost class: recurring, from $5 USD per month (Cloudflare pricing page). Needs porting: the OpenNext adapter, a replacement or verification for `sharp` and `libheif-js`, a test of `nodemailer` over 465/587, a Cron Trigger for the daily job, and `proxy.ts` being experimental. That porting work needs its own design and approval (GOV-AUTH-008, GOV-AUTH-012).
5. **Vercel and Supabase paid plans (spec §6 step 8 as written).** Cost class: recurring. No code change. Prices are not recorded here because they were not checked against the providers' pricing pages on 2026-11-30.

6. **Run the app on the foundation's SureServer hosting.** Cost class: none (already paid). Ruled out: Apache + PHP only, no Node.js runtime found (ADR-011, inventory).

In every option:

- **Address:** `soporte.fundacionmujeresdeluz.org`, added as one DNS record in the SureServer panel pointing at the app host (a CNAME for Vercel or Render; for Cloudflare Workers the zone would have to be on Cloudflare or use Cloudflare's custom hostnames, UNVERIFIED for this setup). An explicit record for `soporte` answers instead of the wildcard `*` record. The app host issues its own certificate; the hosting's wildcard certificate is not used. Cost: none.
- **DNS stays at SureServer.** Moving the domain's nameservers to Cloudflare is not needed: Turnstile works without it, and the move would put every subdomain and the Google Workspace MX records at stake.
- **Daily job:** not on the SureServer cron slots, which are all taken and run PHP scripts. It stays with the app host (Vercel Cron today), or an outside HTTP scheduler (GitHub Actions schedule, cron-job.org) on hosts without one. The route takes its secret in the `Authorization` header, not the URL, so the URL-token risk that made the sibling repository reject outside schedulers (ADR-012 option 4, finding SEC-06) does not apply.
- **Email:** Brevo's SMTP relay (free plan, 300 per day), sending as `no-responder@avisos.fundacionmujeresdeluz.org`, set up and tested on 2026-11-30 (`docs/operations/deployment.md`, "Email"). The hosting's mailboxes cannot be used: they are off while the domain's mail is with Google Workspace, and turning them on would deliver the hosting's own mail for the domain locally instead of to Google. Brevo is a new processor of senders' email addresses outside Colombia; the adviser's approval must name it.
- **Turnstile:** Cloudflare, free.

## Decision

PROPOSED, pending the owner's choice:

- Testing: keep option 1 (Vercel Hobby + Supabase Free) unchanged.
- Use Cloudflare for Turnstile only, not to run the app or the DNS.
- Serve the app at `soporte.fundacionmujeresdeluz.org` through one DNS record in the SureServer panel (steps in `docs/guides/soporte-subdomain.md`); keep the daily job off the SureServer cron slots.
- Before real data goes in, the owner chooses between paid hosting (option 4 or 5) and the risks of option 2. The paid options are recorded as recurring costs, separate from the free ones (GOV-PRIN-021).

## Consequences

- Easier: nothing changes for testing; free email and scheduler backups are known.
- Harder or risky: no free option is fit for real data without a trade-off. Option 2 trades money for cold starts and unverified SMTP; option 4 trades money for porting work.
- Before choosing option 2, verify: Render outbound SMTP on the free plan, Render regions, and whether the daily job's database queries stop the Supabase pause.
- Before choosing option 4, verify: `sharp` and `libheif-js` on Workers, `nodemailer` on ports 465 and 587, and the Worker size limit (OpenNext says 3 MiB on free; Cloudflare's limits page says 64 MiB uncompressed on both plans).
- Any host change also changes the threat model's trust boundaries and the adviser's approval, which names Vercel and Supabase (threat model).
- Rollback: none needed while the decision is PROPOSED; nothing is deployed or changed.
- Revisit when the owner chooses, when the adviser rules, or when a provider changes its free plan.

## Status history

| Date | Status | By |
|---|---|---|
| 2026-11-30 | PROPOSED | Claude (agent) |
| 2026-11-30 | PROPOSED, amended: the foundation's SureServer hosting (subdomain, DNS, cron slots, SMTP) added to the context and options; Cloudflare kept for Turnstile only, not DNS | Claude (agent) |
| 2026-11-30 | PROPOSED, amended: Vercel Hobby cron, duration and request body limits checked on Vercel's docs and added to the facts table | Claude (agent) |
| 2026-11-30 | PROPOSED, amended: email goes through Brevo (owner's choice) because the hosting's mailboxes are off while the domain's mail is with Google Workspace | Claude (agent) |
| 2026-11-30 | PROPOSED, amended: the earlier "no new email provider" line marked superseded and the Brevo row of the facts table updated (PR #4 review comments) | Claude (agent) |
