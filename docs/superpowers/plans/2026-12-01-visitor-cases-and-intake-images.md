# Visitor cases and images at intake: implementation plan (help desk)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the recruitment site send cases from visitors (people without a matching application) and attach up to 3 images to a new case's first message.

**Architecture:** Additive changes to intake v1: a new `visitor` sender kind and three categories (Postgres enum values plus zod). The case route optionally creates upload slots on the new ticket's intake link, reusing the existing slot code. A new signed route confirms them with the existing check-and-re-encode code and attaches the ready images to the first message.

**Tech Stack:** Next.js route handlers, zod, Supabase (Postgres RPCs, Storage), vitest (unit + integration on the local Supabase stack).

**Spec:** `FUNDACION/projects/reclutamiento/docs/plans/generic-support-form/design.md` (approved by the owner on 2026-12-01), §5.3. Contract: `docs/design/api-contract.md`. Attachments: `docs/superpowers/specs/2026-11-18-help-desk-attachments-addendum.md`.

## Global Constraints

- Intake stays `/api/intake/v1/`; every change is additive (contract §1). Voluntariado's requests must keep working unchanged.
- New values: `sender_kind` `visitor`; `category` `sitio`, `acceso`, `sugerencia`. Staff labels: "Visitante", "Problema con el sitio", "No puedo entrar al panel", "Sugerencia".
- `attachments` is an optional integer 0–3 (`ATTACHMENT_RULES.perMessage`). Images: the existing rules (8 MiB, JPEG/PNG/WebP, HEIC only with `HEIC_ENABLED`).
- Everything about images stays behind `ATTACHMENTS_ENABLED` (off until the data protection adviser approves).
- Logs carry codes only: never a number, id, path, token, email or file content (rule 7).
- A failure to create slots never undoes or fails a created case.

## Review Focus

- A retried case (same `request_id`) must answer its stored number with `uploads: []` and create no new slots. Test in Task 2.
- `attachments` sent while `ATTACHMENTS_ENABLED` is off: the case is still created, `uploads: []`. Test in Task 2.
- Confirm called with another source's case number: 404, nothing touched. Test in Task 3.
- Confirm called twice with the same ids: the second answer lists them `ready` and attaches nothing twice. Test in Task 3.
- An erase for `visitor` + a ref removes the visitor's tickets and their image files. Test in Task 1.

---

### Task 1: `visitor` sender kind and three categories

**Files:**
- Create: `supabase/migrations/20261201000019_visitor_and_categories.sql`
- Modify: `src/server/intake-schema.ts` (`SENDER_KINDS`, `CATEGORIES`), `src/lib/ticket-labels.ts` (values and labels), `docs/design/api-contract.md` §2.2 and §2.3
- Test: `tests/unit/intake-schema.test.ts`, `tests/integration/intake.test.ts`

**Interfaces:**
- Produces: `SENDER_KINDS = ["candidate", "volunteer", "manager", "visitor"]`; `CATEGORIES = ["postulacion", "cuenta", "documentos", "eventos_horas", "otro", "sitio", "acceso", "sugerencia"]`.

- [ ] **Step 1: Write the failing tests**
  - unit: `IntakeCase` accepts `sender_kind: "visitor"` with a 64-character lowercase hex `sender_ref`, and accepts each of `sitio`, `acceso`, `sugerencia`.
  - integration `creates a visitor case and erases it by sender`: post a signed `visitor` case with `category: "sugerencia"` → 201 `{ number }`. Then `erase` `{ sender_kind: "visitor", sender_ref }` → 200 `{ deleted: 1 }`.
- [ ] **Step 2: Run** `npm test -- intake-schema` and `npm run test:integration -- intake`. Expected: FAIL (enum value rejected).
- [ ] **Step 3: Implement.** The migration runs `alter type public.sender_kind add value 'visitor';` and `alter type public.ticket_category add value` for each of the three categories. Then update the zod enums and `ticket-labels.ts`. In the contract, add the new values to the tables and note "additive, v1".
- [ ] **Step 4: Run** both commands again. Expected: PASS. Then run `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(intake): visitor sender and sitio/acceso/sugerencia categories`.

### Task 2: upload slots in the case response

**Files:**
- Modify: `src/server/attachments.ts`, `src/server/case-access.ts`, `src/server/intake-schema.ts`, `src/app/api/intake/v1/cases/route.ts`, `docs/design/api-contract.md` §2.2
- Test: `tests/integration/intake.test.ts`, `tests/integration/attachments.test.ts` (unchanged, must stay green)

**Interfaces:**
- Consumes: Task 1 enums.
- Produces:
  - `findIntakeLink(source: Source, number: string): Promise<ActiveLink | null>` (case-access.ts): the ticket's oldest non-revoked link, for a ticket with that number **and that source**.
  - `createSlotsForLink(link: ActiveLink, count: number): Promise<SlotResult>` (attachments.ts). It holds today's body of `requestUploadSlots` after the link lookup, per-link limit included. `requestUploadSlots` becomes lookup + `createSlotsForLink`.
  - `IntakeCase.attachments: z.number().int().min(0).max(3).optional()`.
  - Case response: `{ number, uploads: { id: string; uploadUrl: string }[] }` on 201 and 200.

- [ ] **Step 1: Write the failing tests** (integration, `ATTACHMENTS_ENABLED` on unless stated)
  - `a new case with attachments: 2 answers two upload slots on its intake link`: 201, `uploads.length === 2`, two `pending` rows whose `link_id` is the ticket's link.
  - `a repeat of the same request_id answers uploads: [] and creates no row`.
  - `attachments with the flag off creates the case and answers uploads: []`.
  - `a case without attachments answers uploads: []`.
- [ ] **Step 2: Run** `npm run test:integration -- intake`. Expected: FAIL (`uploads` undefined).
- [ ] **Step 3: Implement** the refactor and `findIntakeLink`. In the route: when `created && (input.data.attachments ?? 0) > 0 && attachmentsEnabled()`, call `findIntakeLink` and then `createSlotsForLink`. If either returns anything but ok, or throws, log `intake: upload slots not created (<source>) [<code>]` and answer `uploads: []`. The status stays 201.
- [ ] **Step 4: Run** `npm run test:integration` (whole suite, so the case-page attachment tests prove the refactor) and `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(intake): upload slots for a new case's images`.

### Task 3: signed confirm that attaches to the first message

**Files:**
- Create: `src/app/api/intake/v1/attachments/confirm/route.ts`, `supabase/migrations/20261201000020_attach_to_first_message.sql`
- Modify: `src/server/attachments.ts`, `docs/design/api-contract.md` (new §2.4), `docs/security/threat-model.md` (visitor intake and images at intake)
- Test: `tests/integration/intake-attachments.test.ts` (new)

**Interfaces:**
- Consumes: `findIntakeLink`, the Task 2 slots.
- Produces:
  - `confirmForLink(link: ActiveLink, ids: string[]): Promise<{ ready: string[]; rejected: string[] }>`: today's `confirmUploads` body after the link lookup and limit. `confirmUploads` becomes lookup + limit + `confirmForLink`.
  - RPC `attach_to_first_message(p_ticket_id uuid, p_link_id uuid, p_ids uuid[]) returns int`. It sets `message_id` to the ticket's first non-internal message for rows that are `ready`, have that `link_id` and have `message_id is null`. It writes the event `attachment_added` `{ count, ids }` when count > 0, and returns the count.
  - `POST /api/intake/v1/attachments/confirm` `{ number, ids }`. Order: signature → per-source limit → flag (404 `not_found`) → `ids` 1–3 distinct UUIDs (422 `invalid ["ids"]`) → `findIntakeLink(source, number)` (404) → per-link confirm limit (429) → `confirmForLink` → `attach_to_first_message(ready)`. 200 `{ ready, rejected }`.

- [ ] **Step 1: Write the failing tests**
  - `confirmed images are ready and attached to the first message`: upload a real PNG fixture to each slot, confirm → `ready` holds both ids, and both rows have `message_id` = the first message.
  - `a non-image upload is rejected and attached to nothing`.
  - `another source's number answers 404 and changes nothing`.
  - `a second confirm of the same ids lists them ready and the count of attached rows is unchanged`.
  - `the flag off answers 404`.
  - `a bad signature answers 401`.
- [ ] **Step 2: Run** `npm run test:integration -- intake-attachments`. Expected: FAIL (404 route).
- [ ] **Step 3: Implement** the migration, the refactor and the route. Model the route on `cases/route.ts` for signing and errors. Log `intake: confirm failed (<source>) [<code>]`.
- [ ] **Step 4: Run** `npm run test:integration` and `npm run check`. Expected: PASS.
- [ ] **Step 5: Update** contract §2.4 and the threat model (new entry point; visitor email is unverified, so the help desk emails whatever address is typed, limited to 5 per hour per sender).
- [ ] **Step 6: Commit** `feat(intake): signed confirm for images sent with a new case`.
