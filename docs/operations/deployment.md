# Deployment

- **Task:** TASK-007, under approval APR-003 (test data only; the sites stay disconnected; manual production deploys).
- **First deploy:** 2026-11-30, from `main` at `9d269b3`.
- **Later production deploys (2026-11-30):** Brevo mail settings (redeploys of the same code); then, at 11:22 Colombia time, a deploy made outside this record's session that serves the branded HTML emails of PR #5 (`52e70eb`). Its live `/email/logo-fundacion-320.png` answers 200. The exact commit of that CLI deploy is not recorded, because CLI deploys carry no Git metadata.
- **Address:** https://soporte.fundacionmujeresdeluz.org
- **Hosting decision:** ADR-0002 (still PROPOSED). Go-live gate for real data: design spec §6 step 8.

## Accounts and resources (foundation-owned, free plans)

| Service | Resource | Region |
|---|---|---|
| Supabase | Organization "Fundacion Mujeres De Luz", project `mesa-de-ayuda` (ref `rhfjinxamvzzscbexplm`), Free | `sa-east-1` (São Paulo) |
| Vercel | Team `fundacion-mujeres-de-luz`, project `mesa-de-ayuda`, Hobby, no Git connection | functions in `gru1` (`vercel.json`) |
| Cloudflare | Turnstile widget "Mesa de ayuda (soporte)", Managed, hostname `soporte.fundacionmujeresdeluz.org` only | — |
| SureServer | DNS zone of `fundacionmujeresdeluz.org`: one record `soporte CNAME e41f21e5ea2d1285.vercel-dns-017.com` (TTL 3600) | — |

All accounts are the foundation's `dweb@` account. Logins and passwords stay with the owner.

## Environment variables (Vercel, Production)

Names only; values live in Vercel.

| Name | Type | Notes |
|---|---|---|
| `APP_URL` | Config | `https://soporte.fundacionmujeresdeluz.org` |
| `NEXT_PUBLIC_SUPABASE_URL` | Config | Fixed at build time |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Config | Public by design; Vercel refuses `NEXT_PUBLIC_` names as Secret |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Config | Fixed at build time |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret | Pasted by the owner |
| `TURNSTILE_SECRET` | Secret | Pasted by the owner after a rotation |
| `LOGIN_LIMIT_SECRET`, `CRON_SECRET` | Secret | Generated (`openssl rand -hex 32`) and piped into Vercel, never printed |
| `SUPPORT_SECRET_RECLUTAMIENTO` | Secret | Generated; a copy is in the owner's `~/.config/mesa-de-ayuda/support-secret-reclutamiento` (mode 600) for the smoke test and, later, the recruitment site |
| `ATTACHMENTS_ENABLED`, `HEIC_ENABLED` | Config | `false` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` | Config | `smtp-relay.brevo.com`, `587` (STARTTLS required by the app), the Brevo SMTP login |
| `SMTP_PASS` | Secret | Brevo SMTP key "Soporte App", pasted by the owner |
| `MAIL_FROM` | Config | `Mesa de ayuda <no-responder@avisos.fundacionmujeresdeluz.org>` |
| `OWNER_NOTIFY_EMAIL` | Config | `dweb@fundacionmujeresdeluz.org` |
| Not set yet | — | `SUPPORT_SECRET_VOLUNTARIADO` (voluntariado cases are refused), `MAIL_SEND_BUDGET_MS` (default 15000). |

## Email (Brevo, set up 2026-11-30)

- **Why Brevo:** the domain's mail is in Google Workspace, so the SureServer hosting has its mailboxes off ("configurado para usar un servidor de mail externo"). SMTP login to `no-responder@` failed, and Webmail is disabled. Turning the hosting's mail back on would deliver the hosting's own mail for the domain (for example the recruitment alerts to `atalento@`) locally instead of to Google, so it was not done. The owner chose a free transactional service over Google Workspace SMTP.
- **Account:** Brevo, free plan (300 emails per day), owned by `dweb@fundacionmujeresdeluz.org`. Cost class: free, usage-limited (GOV-PRIN-021).
- **Sending domain:** `avisos.fundacionmujeresdeluz.org`, authenticated in Brevo with individual DNS records (not Brevo-managed NS), added in SureServer with the owner's approval:
  - `avisos` TXT (Brevo code);
  - `brevo1._domainkey.avisos` and `brevo2._domainkey.avisos` CNAME (DKIM);
  - `_dmarc.avisos` TXT `v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com`.
  - The domain's own MX, SPF and DMARC records are unchanged.
- **No branded tracking subdomain, and no link rewriting.** On 2026-11-30 the case link pointed straight to soporte in both a delivered plain-text email (SOP-000004) and, after the HTML emails went live, the raw source of the HTML email (SOP-000006). Re-check the raw source after any change to the email templates or to Brevo's settings.
- **Tracking and retention in Brevo** (Transactional, Settings):
  - the settings (observed 2026-11-30) offer no switch to turn open tracking off. "Anonymous email tracking" stays **No** (owner decision, 2026-11-30), so Brevo records per recipient when each email is opened and from which IP address;
  - retention: logs are deleted after 1 month, and "Never store previews" is selected.
- **IP allowlist for SMTP keys: off** (owner approval, 2026-11-30). Vercel Hobby has no fixed outbound IP, and with it on Brevo refused every send. The SMTP key alone guards sending; if it is exposed, delete it in Brevo, generate a new one and replace `SMTP_PASS`.
- **`no-responder@` mailbox on the hosting:** its password was reset on 2026-11-30 during this work. Recruitment does not use it (SMTP is off in its `config.php`; it sends with `mail()`). Whether voluntariado uses it was not checked.
- **Test:** SOP-000004 (synthetic), with both emails ("Recibimos tu caso" and "Nuevo caso … (Reclutamiento)") shown as Delivered in Brevo's logs. SOP-000002 and SOP-000003 have "correo no enviado" from the earlier attempts.

## Supabase settings

- Auth: sign-ups off; minimum password length 12; leaked-password protection needs the paid plan.
- Data API on. "Grant API access to new tables automatically" was **off** at project creation; see the grants below.
- Staff: one user, `dweb@fundacionmujeresdeluz.org`, created in the dashboard by the owner and added to `public.staff`.

## Schema

- The 16 migrations were applied on 2026-11-30 through the dashboard SQL editor, in one transaction, and recorded in `supabase_migrations.schema_migrations` (16 rows), so `supabase db push` sees them as applied. The CLI route needs the database password, which only the owner types.
- **Grants (owner approval in chat, 2026-11-30, GOV-AUTH-008):** the migrations rely on the platform default that grants new objects in `public` to `service_role`. The hosted project lacked it, so intake failed with `hit_rate_limit:42501`. The hosted grants were set to match the local stack exactly: SELECT, INSERT, UPDATE and DELETE on `tickets`, `messages`, `ticket_events`, `case_links`, `intake_requests`, `rate_limits` and `staff`; EXECUTE on `hit_rate_limit`, `next_ticket_number`, `is_staff` and `attachments_queue_files`; the `case_links_issued_seq_seq` and `ticket_seq` sequence grants; and the `postgres` default privileges in `public` for `service_role`. A catalog comparison then showed the same 38 grants for `anon`, `authenticated` and `service_role` on both. A follow-up migration should make these grants explicit.
- Not run against the hosted database: `supabase test db` (pgTAP). It needs the CLI with the database password.
- Migration `20261130000017_service_role_grants.sql` (on `main` since 2026-11-30) makes explicit the grants already applied by hand. It is not yet recorded in the hosted `supabase_migrations.schema_migrations`. It is idempotent, so the next `supabase db push` applies it without changing the grants.

## Deploying

Production deploys always need a person (GOV-AUTH-006). The Vercel project has no Git connection, so merging to `main` deploys nothing.

### Approved workflow (TASK-015)

GitHub → Actions → **Deploy to production** → Run workflow (branch `main`). A `check` job runs `npm ci` and `npm run check` with no secret. The `deploy` job then waits in the `production` environment until a required reviewer approves it, and on a fresh runner (no `npm ci`) deploys with `vercel@65.4.0 deploy --prod` (token read from the environment) and runs read-only health checks: `/login` 200, `/email/logo-fundacion-320.png` 200, unsigned intake 401, `/api/cron/daily` without the secret 401. It creates no ticket and sends no email; run the smoke test below by hand when needed. The job is skipped for any branch other than `main`.

One-time setup, in the repository settings (Environments → `production`):

- Required reviewer: `dweb-org`. Admin bypass: off. Deployment branches: `main` only.
- Variables: `VERCEL_ORG_ID` (`team_FNJN1ktsxryfVEXJYXEkLVBB`) and `VERCEL_PROJECT_ID` (`prj_CgaTzhftrxBc6w18T15Ue17VeTal`); identifiers, not secrets.
- Secret: `VERCEL_TOKEN`, a token the owner creates in the Vercel account (scope: team `fundacion-mujeres-de-luz`, with an expiry) and pastes into GitHub. Rotate it like the other secrets; if it is exposed, delete it in Vercel.

**Accepted risk (owner, 2026-11-30, APR-006):** `dweb-org` is both the only reviewer and the GitHub identity agent sessions use, so an agent could start a run and approve it through the API. The rule is procedural: agents never approve a pending deployment, and never start this workflow without the owner's go-ahead for that deploy. To close it technically, give agents a fine-grained token without Actions and Deployments write, or add a human-only reviewer account.

### Manual fallback

From a clean export of `main`:

```bash
git archive origin/main | tar -x -C <empty dir>
cd <empty dir>
vercel link --yes --project mesa-de-ayuda --scope fundacion-mujeres-de-luz
vercel deploy --prod
```

`vercel link` and `vercel deploy` need a Vercel CLI login to the foundation account. On this machine it is kept apart from other accounts with `-Q ~/.vercel-fundacion`.

`vercel link` writes a `.env.local` with the project's environment values into the export directory; delete it after the deploy.

### Deploy history

- 2026-11-30: `9d269b3` (first deploy). Vercel lists two more production deploys that day before `52e70eb`; their commits are not recorded here.
- 2026-11-30: `52e70eb` (branded HTML emails, TASK-014), manual CLI route, owner's go-ahead in chat. Smoke test exit 0: intake 201 `SOP-000005` (synthetic, `SMOKE_EMAIL` = the owner notice address), wrong token 404; email logo 200.

## Smoke test

```bash
SUPPORT_SECRET="$(cat ~/.config/mesa-de-ayuda/support-secret-reclutamiento)" node scripts/smoke.mjs https://soporte.fundacionmujeresdeluz.org reclutamiento
```

Add `SMOKE_EMAIL=<a mailbox you can read>` to receive the "Recibimos tu caso" email; the default is an `example.com` address.

2026-11-30 result: exit 0. Intake 201 `SOP-000001` (synthetic); case read with a wrong token 404. Also checked: `/login` 200 with the ADR-0001 headers and HSTS; `http://` redirects (308) to `https://`; Let's Encrypt certificate until 2027-02-28; `/api/cron/daily` without the secret 401; unsigned intake 401; functions in `gru1`.

## Rotating secrets

Generate a new value, replace it in Vercel (`vercel env add <NAME> production --sensitive --force`, value from stdin), redeploy. `SUPPORT_SECRET_*` must change in the site's `config.php` at the same time. `TURNSTILE_SECRET` is rotated in the Cloudflare widget, then pasted into Vercel.

## Go-live gate (before real data; spec §6 step 8)

- [ ] The data protection adviser's approval
- [ ] ADR-0002 accepted, with paid plans or the free-plan risks accepted on record
- [ ] Privacy text updated in both sites
- [x] Mail settings set and a test email received (2026-11-30, Brevo)
- [ ] The adviser's approval also names Brevo (outgoing email processor)
- [ ] `supabase test db` run against the hosted database
- [ ] The sites' `SUPPORT_API_URL` and secrets set (FUNDACION integration plan)
