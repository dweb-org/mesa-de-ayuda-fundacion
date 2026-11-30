# Deployment

- **Task:** TASK-007, under approval APR-003 (test data only; the sites stay disconnected; manual production deploys).
- **First deploy:** 2026-11-30, from `main` at `9d269b3`.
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
| Not set yet | — | `SUPPORT_SECRET_VOLUNTARIADO` (voluntariado cases are refused), `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `OWNER_NOTIFY_EMAIL`, `MAIL_SEND_BUDGET_MS`. Without mail settings every email fails safely: cases are stored and marked "correo no enviado". |

## Supabase settings

- Auth: sign-ups off; minimum password length 12; leaked-password protection needs the paid plan.
- Data API on. "Grant API access to new tables automatically" was **off** at project creation; see the grants below.
- Staff: one user, `dweb@fundacionmujeresdeluz.org`, created in the dashboard by the owner and added to `public.staff`.

## Schema

- The 16 migrations were applied on 2026-11-30 through the dashboard SQL editor, in one transaction, and recorded in `supabase_migrations.schema_migrations` (16 rows), so `supabase db push` sees them as applied. The CLI route needs the database password, which only the owner types.
- **Grants (owner approval in chat, 2026-11-30, GOV-AUTH-008):** the migrations rely on the platform default that grants new objects in `public` to `service_role`. The hosted project lacked it, so intake failed with `hit_rate_limit:42501`. The hosted grants were set to match the local stack exactly: SELECT, INSERT, UPDATE and DELETE on `tickets`, `messages`, `ticket_events`, `case_links`, `intake_requests`, `rate_limits` and `staff`; EXECUTE on `hit_rate_limit`, `next_ticket_number`, `is_staff` and `attachments_queue_files`; the `case_links_issued_seq_seq` and `ticket_seq` sequence grants; and the `postgres` default privileges in `public` for `service_role`. A catalog comparison then showed the same 38 grants for `anon`, `authenticated` and `service_role` on both. A follow-up migration should make these grants explicit.
- Not run against the hosted database: `supabase test db` (pgTAP). It needs the CLI with the database password.

## Deploying

Production deploys are manual (GOV-AUTH-006). From a clean export of `main`:

```bash
git archive origin/main | tar -x -C <empty dir>
cd <empty dir>
vercel link --yes --project mesa-de-ayuda --scope fundacion-mujeres-de-luz
vercel deploy --prod
```

`vercel link` and `vercel deploy` need a Vercel CLI login to the foundation account. On this machine it is kept apart from other accounts with `-Q ~/.vercel-fundacion`.

## Smoke test

```bash
SUPPORT_SECRET="$(cat ~/.config/mesa-de-ayuda/support-secret-reclutamiento)" node scripts/smoke.mjs https://soporte.fundacionmujeresdeluz.org reclutamiento
```

2026-11-30 result: exit 0. Intake 201 `SOP-000001` (synthetic); case read with a wrong token 404. Also checked: `/login` 200 with the ADR-0001 headers and HSTS; `http://` redirects (308) to `https://`; Let's Encrypt certificate until 2027-02-28; `/api/cron/daily` without the secret 401; unsigned intake 401; functions in `gru1`.

## Rotating secrets

Generate a new value, replace it in Vercel (`vercel env add <NAME> production --sensitive --force`, value from stdin), redeploy. `SUPPORT_SECRET_*` must change in the site's `config.php` at the same time. `TURNSTILE_SECRET` is rotated in the Cloudflare widget, then pasted into Vercel.

## Go-live gate (before real data; spec §6 step 8)

- [ ] The data protection adviser's approval
- [ ] ADR-0002 accepted, with paid plans or the free-plan risks accepted on record
- [ ] Privacy text updated in both sites
- [ ] Mail settings set and a test email received
- [ ] `supabase test db` run against the hosted database
- [ ] The sites' `SUPPORT_API_URL` and secrets set (FUNDACION integration plan)
