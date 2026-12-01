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
| `SESSION_LIMIT_SECRET` | Secret | Set 2026-12-01 (staff accounts release): 64 hex characters generated in the browser and written straight into Vercel's form, never displayed. Signs the 30-minute idle / 12-hour session cookie |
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
- Staff: one user, `dweb@fundacionmujeresdeluz.org`, created in the dashboard by the owner and added to `public.staff`. After the staff accounts release, new staff are invited from the Equipo screen, never created in the dashboard.
- Auth read back on 2026-12-01 (no setting changed): TOTP enabled (max 10 factors); phone MFA disabled; sign-ups off; confirm email on; email provider and magic link / email OTP on; email OTP expiry 3600 s; OTP length 8; minimum password length 12; leaked-password protection off; custom SMTP **off** (Supabase's built-in sender); Site URL `http://localhost:3000`; no redirect URLs allowed. Rate limits: emails 2/h; token refreshes 150/5 min; token verifications 30/5 min; anonymous sign-ins 30/h; sign-ups and sign-ins 30/5 min; Web3 30/5 min; IP address forwarding on. Soporte builds its own links and does not use the Site URL; it matters only for emails Supabase sends itself.

## Schema

- The 16 migrations were applied on 2026-11-30 through the dashboard SQL editor, in one transaction, and recorded in `supabase_migrations.schema_migrations` (16 rows), so `supabase db push` sees them as applied. The CLI route needs the database password, which only the owner types.
- **Grants (owner approval in chat, 2026-11-30, GOV-AUTH-008):** the migrations rely on the platform default that grants new objects in `public` to `service_role`. The hosted project lacked it, so intake failed with `hit_rate_limit:42501`. The hosted grants were set to match the local stack exactly: SELECT, INSERT, UPDATE and DELETE on `tickets`, `messages`, `ticket_events`, `case_links`, `intake_requests`, `rate_limits` and `staff`; EXECUTE on `hit_rate_limit`, `next_ticket_number`, `is_staff` and `attachments_queue_files`; the `case_links_issued_seq_seq` and `ticket_seq` sequence grants; and the `postgres` default privileges in `public` for `service_role`. A catalog comparison then showed the same 38 grants for `anon`, `authenticated` and `service_role` on both. A follow-up migration should make these grants explicit.
- Not run against the hosted database: `supabase test db` (pgTAP). It needs the CLI with the database password.
- Migration `20261130000017_service_role_grants.sql` (on `main` since 2026-11-30) makes explicit the grants already applied by hand. It is not yet recorded in the hosted `supabase_migrations.schema_migrations`. It is idempotent, so the next `supabase db push` applies it without changing the grants.
- Migration `20261201000018_staff_accounts.sql` (staff accounts, TASK-017 and TASK-022, APR-007 and APR-008): applied to the hosted database on 2026-12-01 through the SQL editor, in one transaction, with the owner's display name in place of the placeholder, and recorded in `supabase_migrations.schema_migrations`. Pre-checks before it: 1 staff row; `postgres` can read `auth.mfa_factors` and `auth.sessions`; no factors yet; `md5(pg_get_functiondef(public.is_staff()))` = `019cd390ea2b14f83cb8886bbd929d7a` (the definition in `20261118000001_init.sql`); grants on `public.staff`: `postgres` and `service_role` only. Checked after it: the owner's row is `admin` with the 72-hour window open; the migration is recorded; the `staff.user_id` foreign key is `on delete restrict`; `staff_team_action` executable by `service_role` only; `authenticated` has no access to `staff_audit`. Migration 017 is still not recorded on the hosted database (see above).

## Staff accounts release (TASK-023)

Two roles (`admin`, `lector`), a required authenticator code (TOTP) for every staff sign-in, Turnstile on login and on "forgot password", 30-minute idle and 12-hour session limits, invite and reset emails sent by soporte, and the Equipo screen (ADR-0003, spec `docs/superpowers/specs/2026-11-30-staff-accounts-design.md`). APR-007 and APR-008 cover the code and the local migration only. **Each of these needs the owner's own go-ahead:** the production deploy (GOV-AUTH-006), applying migration 018 to the hosted database, changing the hosted Auth settings, and adding the Vercel variable.

The owner runs the steps in this order. Record the date and the result of each step under "Deploy history".

### Before release day

1. **New secret `SESSION_LIMIT_SECRET`** (Vercel, Production). The owner generates it (at least 32 characters, for example `openssl rand -hex 32`) and pipes it into Vercel without printing it, like `LOGIN_LIMIT_SECRET`. If it is missing or shorter than 32 characters, every staff sign-in ends straight away with "Tu sesión se cerró por inactividad o por tiempo. Vuelve a entrar." (the server refuses the session cookie). That message right after a correct code means: check this variable first.
2. **Hosted Auth settings** (Supabase dashboard, project `mesa-de-ayuda`). Set, then read back and write the values here:
   - Multi-factor TOTP: enroll **on** and verify **on**.
   - Sign-ups **off** (already off; read back).
   - Email OTP expiry **3600 s** (invite and reset links expire after one hour and the emails say so).
   - Read back the hosted Auth rate limits (token verification, sign-in, emails) and write them here. The app's own limits bind only requests that go through the app; these are the limits that apply to anyone calling Supabase Auth directly with the public key (threat model §4).
   - Multi-factor phone (SMS): **off** (read back). Only TOTP is used.
   - Read back how Supabase Auth sends its own emails and write it here: whether custom SMTP is configured in Supabase Auth (or Supabase's built-in sender is used); the recovery, magic-link and invite email templates; the Site URL and the allowed redirect URLs. Soporte sends invites and resets itself, but Supabase Auth's `/recover` and magic-link endpoints can still be called directly with the anon key, and the link Supabase emails lands where these templates and redirect URLs send it. Someone who controls a member's mailbox during an open setup window could use it to get an `aal1` session, set a password and reach the authenticator setup (threat model §4, setup-window row). Check that the allowed redirect URLs name only soporte (`https://soporte.fundacionmujeresdeluz.org`), so a Supabase-sent link cannot carry a member's session to another site; report anything else to the developer before release. A link that lands on soporte still gives that session, so this read-back records the exposure; it does not close the path.
3. **Pre-checks on the hosted database** (SQL editor, read-only queries):
   - `select count(*) from public.staff;` must return **1** (the owner's row). The migration fills the new columns with an `update` that has no `where`, so every existing row would become `admin` with the owner's name; the migration now refuses to run (raises an exception) when more than one row exists. If it returns anything else, stop and ask the developer.
   - `select has_table_privilege('postgres', 'auth.mfa_factors', 'select'), has_table_privilege('postgres', 'auth.sessions', 'select');` must return **true, true**. `is_staff()` reads both tables as its owner (`postgres` when the migration runs in the SQL editor). If either is false, `is_staff()` fails with an error, which refuses every staff read (it fails closed): nobody reaches cases. Stop and ask the developer.
   - Take a snapshot of the current grants on `public.staff` and the definition of `public.is_staff()` (for example `select grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name = 'staff';` and `select pg_get_functiondef('public.is_staff()'::regprocedure);`) and keep it with this record. The rollback below restores them from this snapshot.
4. **Prepare the migration text.** Copy `supabase/migrations/20261201000018_staff_accounts.sql` from the commit being deployed and replace `'__OWNER_NAME__'` with the owner's name as it should appear on notes (1 to 80 characters). Inside the SQL string literal an apostrophe is written twice (for example `'O''Neil'`). Do not commit the edited copy.

### Release day (steps 5 to 7 back to back)

- First, merge the staff accounts branch into `main` (after the final review): the deploy workflow deploys only `main`, and the merge itself deploys nothing.

5. **Apply migration 018 and deploy the code together.** Apply the edited migration in the SQL editor in one transaction (as on 2026-11-30) and record it in `supabase_migrations.schema_migrations`; then at once run the deploy workflow ("Approved workflow" below) on `main`, which now contains the staff accounts code. **Never apply the migration alone:** the code that is live now signs staff in with the password only, and after the migration `is_staff()` refuses every session without the second factor, so every staff member is locked out of cases until the new code is live. Between the two steps staff cannot reach cases either way; keep the gap short.
6. **The owner signs in and sets up the authenticator within 72 hours of applying the migration.** The migration opens a 72-hour setup window for the owner's row only. Sign in at `/login` (password, Turnstile), scan the QR code with an authenticator app, enter one code; the inbox opens. If the window closed before the authenticator was set up, the owner reopens it in the SQL editor:
   `update public.staff set mfa_setup_until = now() + interval '72 hours' where user_id = '<owner user id>';`
   An authenticator counts only if it was set up inside the 72 hours ending at `mfa_setup_until`; one set up outside the window must be deleted first (step "Owner lock-out" below).
7. **The owner invites the director from Equipo** (`/equipo`, "Invitar", role `lector`). The director gets an email from soporte, sets a password and an authenticator within 72 hours. If the link expires (one hour) or the window closes, use "Reenviar invitación".

### Checks after the release (read back once, record here)

- After the director's invite (and after a "Reenviar invitación" or a reset, if one is used), read that user's `invited_at` and `recovery_sent_at` in `auth.users` and confirm they moved to the time of the latest link. Soporte refuses a link issued before a factor reset or a removal by comparing these times with `staff.sessions_valid_after`; if the hosted project does not update them, stop using resends and resets and tell the developer.
- Confirm that a password change ends the other sessions: sign in on two browsers, change the password through "¿Olvidaste tu contraseña?" in one, and check the other is sent to `/login` on its next page. Locally this holds (TASK-021); it is not yet checked on the hosted project.
- Turnstile shows on `/login` and `/cuenta/olvide`; `/equipo` opens for the owner.

### Owner lock-out procedure

- **Owner lost their phone or authenticator.** The Equipo screen cannot reset one's own factor. In the Supabase dashboard (Authentication → Users → the owner's user) delete the owner's own factor. Then, in the SQL editor, reopen the owner's own setup window and end the owner's other sessions, as the Equipo reset does for other members:
  `update public.staff set mfa_setup_until = now() + interval '72 hours', sessions_valid_after = now() where user_id = '<owner user id>';`
  Then sign in and set up the authenticator again.
- **Owner's window closed before the first setup:** step 6 above.
- **Never delete a staff user in the Supabase dashboard.** To remove someone's access, use "Quitar acceso" on the Equipo screen: it keeps the row so their notes keep their author, and ends their sessions. After this release the foreign key is `on delete restrict`, so a dashboard delete of a staff user fails anyway.
- **An invite reports that an account may have been left behind** ("No se pudo completar la invitación y puede haber quedado una cuenta sin usar con ese correo…"): the invite created the Supabase user but could not finish, and the automatic clean-up failed. Confirm it has no staff row (`select count(*) from public.staff where user_id = '<id>';` returns 0), then delete **that unused user** in the dashboard (Authentication → Users) and invite again. This is the only case where a dashboard delete is right.
- Login lock-out from the password limits: threat model §5, "Accepted: targeted login lockout".

### Rollback

Only with the owner's go-ahead, and code and database together (the new code calls functions the rollback removes):

1. Before rolling back the database, delete every staff row except the owner's (`delete from public.staff where user_id <> '<owner user id>';`). The old `is_staff()` treats any row as full staff, so a `lector` or a removed member would otherwise get full access.
2. In one transaction: restore `public.is_staff()` from the snapshot of step 3; remove the column grant the migration added (`revoke select (user_id, display_name, role) on public.staff from authenticated;`, run before the columns are dropped; dropping `display_name` and `role` removes their part anyway, but the `user_id` part would stay) and re-grant on `public.staff` exactly what the snapshot shows; drop the policy `staff_staff_select`; drop the functions `staff_team_action(uuid, uuid, text, text, text)`, `staff_member_status()` and `staff_role()`; drop the table `staff_audit`; drop the columns `role`, `display_name`, `invited_at`, `removed_at`, `mfa_setup_until` and `sessions_valid_after`; drop the constraint `staff_user_id_fkey` and re-create it as `foreign key (user_id) references auth.users (id) on delete cascade`; delete the `20261201000018` row from `supabase_migrations.schema_migrations`.
3. Redeploy the code that was live before the release: the workflow deploys only `main`, so revert the release on `main` first, or use the manual fallback from the earlier commit.
4. The rollback brings back the password-only login (threat model §1, known gap). TOTP factors already set up stay in Supabase Auth and are ignored.

### Open decision for the owner: Supabase sessions that are never signed out

Status: **OPEN** (not decided). The 30-minute idle and 12-hour limits are enforced by soporte on every staff page and action, and soporte signs the session out at Supabase when they fail. A Supabase session that is never signed out (for example a browser closed without "Cerrar sesión" and never opened again) stays valid at Supabase indefinitely: Supabase refresh tokens do not expire, and by default a session stays active until it is signed out. Someone who holds that browser's tokens can still read cases by calling Supabase directly with the public key, until the session is signed out or the person's `sessions_valid_after` is moved (factor reset) or the person is removed ("Quitar acceso"). Source: Supabase docs, "User sessions" guide (supabase.com/docs/guides/auth/sessions, read 2026-11-30): "refresh tokens never expire but can only be used once"; "By default, all sessions are active until the user signs out"; limiting session lifetime "is only available on Pro Plans and up". Options:

- Turn on the hosted Auth session limits (time-boxed sessions and inactivity timeout) to match 12 hours and 30 minutes. These are Supabase **Pro plan** features (same source); this project is on the Free plan, so this option means upgrading: cost class **paid, recurring** (GOV-PRIN-021), recorded with the other paid items if chosen. The price is not recorded here; check it on Supabase's pricing page before deciding.
- Record an acceptance of the residual risk (threat model §5, open items).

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
- 2026-12-01: `5d5175a` (staff accounts, TASK-016…TASK-023, PR #11), owner's go-ahead in chat ("deploy to production"). Steps 1–5 of "Staff accounts release" done by the agent in the owner's browser: `SESSION_LIMIT_SECRET` added; Auth read back (Supabase settings above); pre-checks passed; migration 018 applied and recorded. Deploy workflow run 46556987244 on `main`: check passed, the owner approved the production environment, deploy succeeded; health checks `/login` 200, email logo 200, unsigned intake 401. Read-only probes afterwards: `/cuenta/olvide` 200; `/inbox` and `/equipo` redirect signed-out visitors to `/login`; `/login` loads Turnstile and links to "¿Olvidaste tu contraseña?". Step 6: the owner signed in and set up the authenticator the same day (1 verified TOTP factor inside the setup window). Not yet done: step 7 (invite the director) and the post-release checks below; the session-timeout decision stays open.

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
