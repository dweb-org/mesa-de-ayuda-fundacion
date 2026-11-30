# Guide: serve the help desk at soporte.fundacionmujeresdeluz.org

- **Date:** 2026-11-30
- **Decision:** ADR-0002 (`docs/architecture/decisions/ADR-0002-hosting-providers.md`), still PROPOSED. Do these steps only after the owner accepts it, and only when the help desk is ready for its real address.
- **Assumes:** the app runs on Vercel. For another host, step 1 changes: use the record that host gives for a custom domain.
- **Who:** a person with the Vercel project, the Supabase project, the Cloudflare Turnstile widget and the SureServer panel. The SureServer panel is one shared account whose password also opens FTP and SSH (`FUNDACION/docs/INVENTARIO_HOSTING.md` §1.5), so the owner does that part or is present.
- **Time:** about 30 minutes, plus DNS propagation (minutes to a few hours).

## What changes and what does not

- One new DNS record, `soporte`, in the domain's zone at SureServer. The domain's nameservers stay at SureServer.
- Not touched: the MX records (Google Workspace mail), SPF, DKIM, DMARC, the wildcard `*` record, the other subdomains and their certificate.
- Nothing is created in the hosting itself: no subdomain site, no folder, no cron job.

## Step 1. Add the domain in Vercel

1. Vercel → the help desk project → **Settings → Domains → Add**.
2. Enter `soporte.fundacionmujeresdeluz.org` and attach it to the production environment.
3. Vercel shows the DNS record it needs, normally a **CNAME** for a subdomain. **Copy the exact name and value it shows.** Do not use a value from another guide: Vercel decides the target per project.
4. If Vercel also asks for a **TXT** record named `_vercel` (this happens when the domain is already linked to another Vercel account), copy that too.

The CLI shows the same records: `vercel domains verify soporte.fundacionmujeresdeluz.org`.

## Step 2. Add the record in the SureServer panel

The panel is at `https://panel.s438.sureserver.com`. This repository does not document the panel's menus, so the names below may differ: look for the DNS zone of `fundacionmujeresdeluz.org`.

1. Open the **DNS** zone of `fundacionmujeresdeluz.org`. Do **not** use the "create subdomain" feature: it creates a site under `/home/fundacion/www/soporte` that points at the hosting, which is the opposite of what is wanted.
2. Check that no record named `soporte` exists yet. If one does, stop and find out who made it and why.
3. Add the record from step 1:
   - Type: `CNAME`
   - Name: `soporte` (some panels want the full name, `soporte.fundacionmujeresdeluz.org.` with a trailing dot)
   - Value: the value Vercel showed
   - TTL: the panel's default, or 3600
4. Add the `_vercel` TXT record too, if Vercel asked for it.
5. Save. Look for any **CAA** records in the zone. If there are some, the certificate in step 3 can fail; Vercel's Domains page then names the issuer to allow.

The specific `soporte` record answers instead of the wildcard `*` record, so the other subdomains keep working.

## Step 3. Check that it works

Run from any computer:

```bash
dig +short soporte.fundacionmujeresdeluz.org CNAME @ns1.s438.sureserver.com
```

```bash
dig +short soporte.fundacionmujeresdeluz.org CNAME
```

The first asks SureServer directly and should print the Vercel value at once. The second asks your normal resolver and prints it once propagation is done.

Then:

1. Vercel's Domains page shows the domain as valid and issues a certificate by itself. The hosting's wildcard certificate is not used.
2. Check the headers:

   ```bash
   curl -sI https://soporte.fundacionmujeresdeluz.org/login
   ```

   Expect `HTTP/2 200`, `strict-transport-security: max-age=63072000; includeSubDomains` and the `content-security-policy` header from `next.config.ts`.

## Step 4. Point the app and its services at the new address

Each of these is needed, or something stops working on the new address:

| Where | Change | Why |
|---|---|---|
| Vercel → Settings → Environment Variables (Production) | `APP_URL=https://soporte.fundacionmujeresdeluz.org`, then redeploy | Case links in emails are built from `APP_URL` (`src/server/env.ts`, `src/server/tickets.ts`, `src/server/staff.ts`) |
| Cloudflare dashboard → Turnstile → the widget → Hostnames | Add `soporte.fundacionmujeresdeluz.org` | Turnstile refuses widgets on hostnames it does not list, so every reply on the case page would fail |
| Supabase dashboard → Authentication → URL Configuration | Site URL `https://soporte.fundacionmujeresdeluz.org` | Supabase builds auth links from it; locally it is `http://127.0.0.1:3000` (`supabase/config.toml`) |
| Each PHP site's `config.php` (recruitment, voluntariado) | `SUPPORT_API_URL=https://soporte.fundacionmujeresdeluz.org` | The sites forward cases there. This is a step of the FUNDACION integration plan (`docs/superpowers/plans/2026-11-18-help-desk-fundacion.md`); support stays off while it is empty |

Then file one test case from a site and open its emailed link, to check the whole path.

## Rollback

Delete the `soporte` record (and `_vercel`, if added) in the SureServer panel, and remove the domain in Vercel. The wildcard record then sends `soporte` back to the hosting.

Browsers that already opened the site remember its HSTS header for two years and will use HTTPS only for `soporte` and its subdomains. The hosting's wildcard certificate covers `soporte` itself, so that address still opens over HTTPS after a rollback.

## Record it

After the change, add a dated line to ADR-0002's status history with who made the change and the record's value, and note the change in the hosting inventory (`FUNDACION/docs/INVENTARIO_HOSTING.md` §7).
