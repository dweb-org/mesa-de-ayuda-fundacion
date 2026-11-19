# ADR-0001: Content-Security-Policy without nonces, with 'unsafe-inline'

| Field | Value |
|---|---|
| ID | ADR-0001 (never reused) |
| Status | ACCEPTED |
| Date | 2026-11-18 |
| Deciders | Karina Vargas Rios (owner, approver); Claude (agent, author) |
| Supersedes / superseded by | — |
| Related | TASK-004, TASK-005, REQ-003; K065 SEC-NEXT-007, FE-ENG-002 |

## Context

- K065 SEC-NEXT-007 (MUST) asks for security headers in `next.config` `headers()` or `proxy.ts`, including a Content-Security-Policy, and for the strategy to be recorded: nonces from `proxy.ts` (dynamic rendering, no PPR), no nonces with `'unsafe-inline'` accepted on record, or SRI marked experimental. `'unsafe-eval'` only in development.
- Fact: `next.config.ts` enables `cacheComponents` and `partialPrefetching`. The staff pages are partially prerendered (`next build` route table: `◐ /inbox`, `◐ /tickets/[number]`; `○ /login`). A nonce is per request, so it cannot be in a prerendered static shell; nonces would mean turning off PPR and rendering every page dynamically.
- Fact: Next.js emits inline `<script>` tags for the RSC payload and hydration, and next-themes injects an inline script that sets the theme class before paint. React, Radix and Sonner set inline `style` attributes.
- Fact: Task 5 embeds Cloudflare Turnstile on the case page (`https://challenges.cloudflare.com`, script and iframe).
- Fact: all text from senders and staff is rendered as React text; `dangerouslySetInnerHTML` is banned by ESLint (`react/no-danger`). There is no markdown or HTML rendering. This is the main XSS control; the CSP is defence in depth.
- Assumption: one administrator, a small audience, no third-party scripts beyond Turnstile.

## Options considered

1. **Nonces from `proxy.ts`**: strongest script policy (`'strict-dynamic'` with a nonce). Costs: every page renders dynamically, PPR and the prerendered shells are lost, more work per request; Turnstile and next-themes must receive the nonce.
2. **No nonces, `'unsafe-inline'` for scripts and styles, accepted on record** (chosen): keeps PPR and static shells; still blocks scripts from other origins, `eval` in production, framing, `<base>` hijacking, plugins and cross-origin form posts. Inline script injection is not blocked by the CSP, so it relies on rendering everything as text.
3. **SRI (`experimental.sri`)**: hashes for Next's own chunks, but it is experimental, and inline scripts still need `'unsafe-inline'` or hashes.
4. **No CSP** (the state before this ADR): fails SEC-NEXT-007.

## Decision

Every route gets, from `next.config.ts` `headers()`:

- `Content-Security-Policy` (enforced): `default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: <NEXT_PUBLIC_SUPABASE_URL origin>; font-src 'self'; connect-src 'self' <NEXT_PUBLIC_SUPABASE_URL origin>; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`. In development only, `'unsafe-eval'` is added to `script-src` and `ws://localhost:* ws://127.0.0.1:*` to `connect-src`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` (the case page sets `no-referrer` in Task 5), `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`.

Rules for later work: no new script origin, inline handler or HTML rendering of user text without revisiting this ADR; values are fixed at build time, so each environment builds with its own `NEXT_PUBLIC_SUPABASE_URL`.

## Consequences

- Easier: PPR and static shells stay; no per-request nonce plumbing.
- Harder / risk: an HTML-injection bug would not be stopped by the CSP. Mitigated by text-only rendering and the `react/no-danger` lint rule.
- `style-src 'unsafe-inline'` is needed for inline style attributes; the risk is low (CSS injection only).
- Cost class: none (configuration).
- Revisit when any of these happens: a second third-party script; rendering rich text or HTML; Next.js offering nonces compatible with PPR, or SRI leaving experimental; before the help desk handles more than one administrator; or at the next security review.
- Rollback: remove or relax the header in `next.config.ts`; covered by `tests/unit/security-headers.test.ts`.
- Photo attachments (attachments A3, TASK-011, 2026-11-18): `img-src` gains exactly one source, the Supabase Storage origin, which is the origin of `NEXT_PUBLIC_SUPABASE_URL` read at build time (the same value `connect-src` already has; nothing else in the policy changes). Thumbnails and the full-size view load 60-second signed URLs from the private `attachments` bucket with `<img>`; `blob:` (already present) covers the picker's local previews. With the URL unset at build time, `img-src` stays `'self' data: blob:`. HEIC needs no change: it is decoded on the server. Risk: any object on that Storage origin could be shown as an image, but the buckets are private and only server-signed URLs reach the page; images are never rendered as HTML. Covered by `tests/unit/security-headers.test.ts` (TC-026).
- HSTS: the project sets `Strict-Transport-Security: max-age=63072000; includeSubDomains` itself in the same `headers()` rule, rather than relying on the platform, and turns off `X-Powered-By` (`poweredByHeader: false`). `includeSubDomains` commits every subdomain of the help desk's host to HTTPS for two years. Owner decision (Karina Vargas Rios, 2026-11-18): no `preload`, and the header is for the dedicated help desk subdomain only, never for the foundation's apex domain. Whether production deploys need a separate gate is decided in Task 7, not here.

## Status history

| Date | Status | By |
|---|---|---|
| 2026-11-18 | PROPOSED | Claude (agent) |
| 2026-11-18 | ACCEPTED | Karina Vargas Rios (owner) |
| 2026-11-18 | ACCEPTED, amended: `img-src` gains the Supabase Storage origin for photo attachments (Consequences, "Photo attachments"; attachments A3, TASK-011). Made under addendum §5.3 ("the CSP `img-src` gains the Supabase Storage origin") and approval APR-002. The owner's acknowledgement of this amendment is **pending**; until it is recorded here, she may acknowledge it or have the line reverted | Claude (agent) |
