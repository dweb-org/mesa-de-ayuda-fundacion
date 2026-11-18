# Help Desk Integration in FUNDACION: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the recruitment site and the voluntariado platform to the help desk. Each site gets a support form that files a signed case, and each site sends a signed erase call whenever it deletes a person.

**Architecture:**
- **Client:** a small class per site signs and sends server-to-server calls to the help desk intake API (`POST /api/intake/v1/cases`, `POST /api/intake/v1/erase`). It is copied between the sites, not shared (ADR-011).
- **Forms:** each form checks who the sender is against the site's own records before anything is sent. The public forms give the same answer whether or not the data matched.
- **Erasure:** an erase is first written to a small pending table in the same transaction as the deletion, then sent. Rows left unsent are retried by a cron job that already runs (ADR-003: no new slot).
- **Off switch:** everything stays hidden and inert while `SUPPORT_API_URL` is empty, so both sites can deploy before the help desk exists.

**Tech Stack:** PHP 8.3, no framework; MySQL 8.4 (Percona 8.4.7) through PDO prepared statements; vanilla JS with no build step; PHPUnit (unit suite in `./dev`, integration suites on throwaway Docker stacks); Playwright for browser journeys; curl, falling back to `file_get_contents`, for outbound HTTPS.

**Spec:** `~/code/fundacion/mesa-de-ayuda/docs/superpowers/specs/2026-11-18-help-desk-design.md` (approved 2026-11-18): §3 constraints, §5.2 intake, §5.7 forms, §5.8 erasure, §6 step 7. A copy is on the FUNDACION branch `docs/help-desk-design`.
- **Contract:** the intake contract as built in `~/code/fundacion/mesa-de-ayuda/src/server/{signing,intake-schema,intake-http}.ts` and `src/app/api/intake/v1/{cases,erase}/route.ts`. Where it differs from the first plan, the code wins.
- **Copy:** Spanish copy for screens 5–7 is in `~/code/fundacion/mesa-de-ayuda/docs/design/interface-spec.md`.

## Global Constraints

- **Repository:** `~/code/fundacion/FUNDACION`. Work on branch `feature/help-desk-integration`, branched from `main`. Commit locally only: nothing is pushed and no PR is opened until the owner says so.
- **Harness (K082):** every task below is a K082 task.
  - Before Task 1, write one task record per task (K091 sidecars whose `owner_ref` points at a new row in the project's `docs/quality/backlog.md`).
  - The owner then grants one approval record (K088) whose scope lists those task IDs. Implementation starts only after that.
  - Each task is verified by a session other than its author.
  - The register location in FUNDACION is open question 6.
- **FUNDACION rules** (root `AGENTS.md`, `projects/reclutamiento/AGENTS.md`, `projects/voluntariado/AGENTS.md`):
  - **Guards:** every admin endpoint starts `cors_and_headers(); require_team(); require_perm('…'); require_post(); require_csrf();`.
  - **Permissions:** every permission change gets a test.
  - **Database:** every database change goes in `schema.sql` plus an idempotent `migrate_todo.php` step. Recruitment also needs a `app/sql/migration_*.sql` file; voluntariado has no migration files, so the same SQL goes in `deploy/migrate_todo.php`.
  - **Config constants:** read with `defined()` and a safe default. Add each to `config.example.php`, and to `tools/phpstan/optional-constants.php` (recruitment) or `dynamicConstantNames` in `phpstan-voluntariado.neon.dist` (voluntariado).
  - **Language:** comments and user-facing text in Spanish; documents in `docs/` in plain English.
  - **Test data:** tests use invented data. Test secrets follow `clave-<words>-<3 digits>`.
- **Checks before a task is done:** `gitleaks git --pre-commit --staged`, `./dev composer check`, and the suites named in the task. Real results go in the task record.
  - **Recruitment suites:** `sh tools/integration.sh`, `sh tools/upgrade-test.sh`, `sh tools/e2e.sh`, `sh tools/dashboard.sh --check`.
  - **Voluntariado suites:** `sh projects/voluntariado/tools/integration.sh`, `upgrade-check.sh`, `e2e.sh`.
  - Run `sh tools/doc-links.sh` after any document change.
- **Personal data (rule 7):** no name, email or phone in a log, the audit log, a cron detail, a team email or a URL. Logs name only the endpoint path, the HTTP status and, where needed, a candidate code `MDL-…`, a volunteer code `VOL-…` or a ticket number `SOP-…`.
- **Sources:** `reclutamiento` and `voluntariado`. Each is a class constant in that site's copy (`SupportClient::SOURCE`), never config.
- **Sender kinds and `sender_ref`:**
  - `candidate` → `candidates.code`;
  - `manager` → `(string) team_members.id`;
  - `volunteer` → `volunteers.code` (open question 4).
  - An erase must send the same `sender_kind` the site used at intake: the help desk deletes by `sender_kind` AND `sender_ref`.
- **Categories (key → label):** `postulacion` → Mi postulación, `cuenta` → Mi cuenta, `documentos` → Documentos, `eventos_horas` → Eventos y horas, `otro` → Otro.
- **Field bounds** (the help desk's zod schema; lengths are UTF-16 code units, as JavaScript and zod count them):
  - `name` 1–120;
  - `email` ≤ 254, and a valid address;
  - `subject` 1–150;
  - `message` 1–5000;
  - `sender_ref` 1–64;
  - `context` ≤ 500 (optional);
  - `request_id` a UUID.
  - The site truncates `name` to 120 units and rejects the other fields when they are over their bound.
- **Signing:**
  - **Headers:** `X-Source`, `X-Timestamp` (Unix seconds), `X-Signature`, which is the lowercase hex of `hash_hmac('sha256', $timestamp . '.' . $rawBody, $secret)`. Also `Content-Type: application/json`.
  - **Body:** `json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR)`. The exact bytes signed are the bytes sent.
  - **Clock:** the help desk allows 300 s of skew.
- **Signing test vector** (shared with the help desk's `tests/unit/signing.test.ts`):
  - secret `test-secret-reclutamiento`;
  - timestamp `1763481600`;
  - body `{"sender_kind":"candidate","sender_ref":"MDL-ABC123"}`;
  - signature `cd4b1ea11ae9b0a43371424e27d8f30ea3aa22d9db1c190aa8b676fddfb030c9`.
- **Transport:**
  - **URL:** HTTPS only, unless `SUPPORT_ALLOW_HTTP` is true (test stacks only).
  - **Timeouts:** `CURLOPT_TIMEOUT` 6 and `CURLOPT_CONNECTTIMEOUT` 4; the same 6 s with `file_get_contents`.
  - **Retry:** one retry, only on no response (status 0) or 5xx. The retry has a fresh timestamp and signature over the same body, so the same `request_id` goes again.
  - **No retry** on 401, 410, 422 or 429.
- **Intake contract (as built):**
  - **Cases:** `cases` → 201 `{number}` when new, and 200 `{number}` on a repeated `request_id` (no second email). 410 `{"error":"erased"}` means that request's ticket was erased since.
  - **Erase:** `erase` → 200 `{deleted}`. A repeat returns the same count.
  - **Errors:** 401 `{error: 'unknown_source'|'bad_signature'|'stale'}`; 422 `{error:'invalid', fields}` (also `fields: ['request_id']` when a `request_id` is reused for a different call); 429 `{error:'rate_limited'}`; 500 `{error:'internal'}`.
  - **Limits:** cases 60/min per source and 5/hour per `source + sender_ref`; erase 60/min per source.
- **Client outcomes:** `ok` (201/200), `unavailable` (0 or 5xx after the retry, or a body that is not the expected JSON), `rejected` (401), `invalid` (422), `erased` (410), `rate_limited` (429).
- **Config** (both `config.example.php`, commented out like `TURNSTILE_SECRET`; the real values go only in the server's `config.php`):
  - `SUPPORT_API_URL`: base URL, for example `https://soporte.fundacionmujeresdeluz.org`;
  - `SUPPORT_SECRET`: equals the help desk's `SUPPORT_SECRET_RECLUTAMIENTO` or `SUPPORT_SECRET_VOLUNTARIADO`;
  - `SUPPORT_ALLOW_HTTP`: tests only.
  - Support counts as on only when the URL and the secret are both non-empty. Otherwise forms, tabs and nav items are hidden, the endpoints answer 404, and no erase is recorded.
- **Pending erasure table** (`support_pending_erasures`, one per site; the source is implied by the site's database):
  - columns: `id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY`, `sender_kind VARCHAR(10) NOT NULL`, `sender_ref VARCHAR(64) NOT NULL`, `request_id CHAR(36) NOT NULL UNIQUE`, `attempts INT UNSIGNED NOT NULL DEFAULT 0`, `last_status SMALLINT NULL`, `created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP`, `last_try_at DATETIME NULL`, `INDEX (created_at)`;
  - same engine and charset line as the other tables.
- **Retry run (plan's call):**
  - at most 50 rows per run, oldest first;
  - stop at the first `unavailable`, `rejected` or `rate_limited`;
  - an `invalid` row is kept and skipped;
  - a row older than 7 days makes the run report failure, so `cron_finish()` alerts the team with a count and no codes.
- **Spanish copy** (screens 5–7; lines marked "plan's call" are not fixed by the interface spec):
  - **Public confirmation (exact, spec):** "Si los datos coinciden, recibirás un correo con el enlace a tu caso."
  - **Manager confirmation:** "Enviamos tu caso SOP-000123. Te llegará un correo con el enlace para seguirlo." (plan's call)
  - **Service down** (every form keeps the text written): "No pudimos enviar tu caso. Lo que escribiste sigue aquí: intenta de nuevo en unos minutos." (plan's call)
  - **Help desk 429:** "Ya enviaste varios casos en la última hora. Espera un rato antes de enviar otro." (plan's call)
  - **Field errors:** "Elige un tema de la lista.", "Escribe el asunto (máximo 150 caracteres).", "Escribe tu mensaje (máximo 5000 caracteres).", "Escribe tu código y el correo con el que te postulaste." (the last is the existing text in `request_erasure.php`), and "Escribe el correo que registraste en la fundación.".
  - **Labels:** "Código de postulación", "Correo con el que te postulaste", "Tu correo", "Tema", "Asunto", "Mensaje" (with a `0/5000` counter), and the button "Enviar caso". The nav item and tab are "Soporte".
- **Public response time (plan's call, open question 1):** both public endpoints answer no sooner than 1.5 s after the request started, on a match and on a mismatch. A match therefore takes as long as a mismatch unless the help desk is slow or down, which is the accepted outage leak.

## Review Focus

1. **The help desk is down or slow when a candidate submits.** A matching person waits at most about 13 s, then sees the service-down message with her text still in the form. A mismatching person sees the confirmation. Nothing is logged except the path and the status. Test added in Task 4 (`testOutageShowsTheErrorOnlyToAMatchAndKeepsNoPersonalData`).
2. **Retention deletes many people in one run** (for example 120 candidates). Every deletion gets its pending row in the same transaction. One run sends at most 50 and stops at the first 429 or outage, the rest go on later runs, none are lost, and the cron does not hang. Test added in Task 5 (`testABigRetentionRunSendsInBatchesAndLosesNothing`).
3. **A retry after a timeout.** Both attempts carry an identical body (same `request_id`), so the help desk answers 200 with the same number and files one ticket. Test added in Task 2 (`testRetryAfterNoResponseResendsTheSameBodyWithAFreshSignature`).
4. **Emoji or other astral characters near a limit.** A 5000-character message made of emoji is 10000 UTF-16 units, which the help desk rejects. The site counts the same way and answers with the field error instead of a "not sent" that can never succeed. Test added in Task 2 (`testLengthsAreCountedInUtf16UnitsLikeTheHelpDesk`).
5. **A code typed in lower case, or an email with capitals or spaces.** The match follows `request_erasure.php` (`mb_strtoupper(trim(code))`, `mb_strtolower(trim(email))`), so a real candidate is not silently treated as a mismatch. Test added in Task 4 (`testCodeAndEmailAreNormalisedBeforeMatching`).

---

### Task 1: ADR-017 and the data map

**Files:**
- Create: `docs/decisions/ADR-017-help-desk-integration.md`, from `docs/templates/adr.md`. ADR-017 is the next free number: ADR-006 is reserved, ADR-016 is the last, and no branch holds an ADR-017.
- Modify: `projects/reclutamiento/docs/requirements/personal-data-inventory.md`, adding a new section "Help desk (mesa de ayuda)" and a line in §7 "Backups and erasure requests".
- Modify: `projects/reclutamiento/docs/quality/security-findings.md`, adding the accepted outage leak and the 1.5 s response floor as a new PRIV- or SEC- entry under the next free number.
- Modify: `projects/voluntariado/docs/requirements/personal-data-inventory.md`, with the same section.
- Test: `sh tools/doc-links.sh`, `sh tools/standards-check.sh`

**Interfaces:**
- Produces: ADR-017, which Tasks 2–7 cite in code comments as `(ADR-017)`.

- [ ] **Step 1:** Write ADR-017. Status `proposed`, date 2026-11-18. Its Decision section records:
  - **The system:** a separate help desk (Next.js on Vercel `gru1`, Supabase `sa-east-1`) owned by the foundation. The sites stay PHP (ADR-001, ADR-011).
  - **Data sent:**
    - for a case: the §5.2 fields (sender kind and reference, name, email, category, subject, message, optional context);
    - for an erase: only `sender_kind`, `sender_ref` and `request_id`.
    - Nothing else leaves the site.
  - **Secrets:**
    - one secret per site, in that site's `config.php` only, never committed;
    - each rotates alone (change the help desk variable and that `config.php` together).
  - **When the help desk is down:**
    - cases are not queued (ADR-003: no slot), and the form says so and keeps the text;
    - erasures are recorded first and retried by an existing job: `cron_sla_digest.php` for recruitment, `cron_mail_queue.php` for voluntariado;
    - the public forms' outage leak and the 1.5 s response floor.
  - **Retention:** the help desk deletes tickets 12 months after closing (ADR-014 §1), and immediately on the sites' erase calls.
  - **Go-live gate:**
    - no real data until the data protection adviser approves the transfer;
    - both privacy policies name the help desk;
    - Supabase and Vercel are on paid plans, with the cost recorded here;
    - the secrets are set;
    - a staging smoke test passes.
  - **Consequences:**
    - team accounts are only deactivated, never deleted, so managers' tickets are not erased by the site (open question 5);
    - voluntariado's erase call is wired when BL-V-016 builds volunteer erasure;
    - Turnstile needs `https://challenges.cloudflare.com` in voluntariado's CSP (Task 6).
- [ ] **Step 2:** Update both data inventories: what goes to the help desk, who processes it (Supabase, Vercel), where (outside Colombia), for how long, and how it is erased. Add the security-findings entry.
- [ ] **Step 3:** Run `sh tools/doc-links.sh && sh tools/standards-check.sh`. Expected: both exit 0.
- [ ] **Step 4:** Commit: `docs(decisions): ADR-017 help desk integration (proposed)`.

### Task 2: Recruitment support client, config and test stub

**Files:**
- Create: `projects/reclutamiento/app/src/Support/SupportClient.php` (namespace `App\Support`, shaped like `App\Support\PasswordCheck`: an injected `Closure` transport and a `fromGlobals()` factory)
- Create: `projects/reclutamiento/app/api/support.php`, holding the site functions below. Require it from `projects/reclutamiento/app/api/helpers.php` next to `permissions.php`. It does `require_once` of the two `src/Support/Support*.php` files, because cron scripts load `helpers.php` without the autoloader.
- Create: `tools/support-stub/stub.php`, a fake help desk for `php -S`, test-only and outside both ZIPs. It verifies the signature with the test secret, records each request, and answers by mode.
- Modify: `projects/reclutamiento/local-test/docker-compose.yml`, adding a service `support-stub` (`php:8.3-cli`, `php -S 0.0.0.0:8099 /stub/stub.php`, volume `../../../tools/support-stub:/stub:ro`, no host port).
- Modify: `projects/reclutamiento/local-test/config.local.php` and `config.cli.php`, adding `SUPPORT_API_URL` `http://support-stub:8099`, `SUPPORT_SECRET` `clave-soporte-local-123` and `SUPPORT_ALLOW_HTTP` true. Edit only these test files; never open `api/config.php`.
- Modify: `projects/reclutamiento/app/api/config.example.php`, adding the commented constants with a Spanish note: empty means the forms are hidden; ADR-017.
- Modify: `tools/phpstan/optional-constants.php`, adding `'SUPPORT_API_URL' => ''`, `'SUPPORT_SECRET' => ''` and `'SUPPORT_ALLOW_HTTP' => false`.
- Test: `projects/reclutamiento/tests/Unit/Support/SupportClientTest.php`

**Interfaces:**
- Produces, in `App\Support\SupportClient`:
  - **Constants:** `SOURCE = 'reclutamiento'`; `CATEGORIES` (key → label, as in Global Constraints); `RESPONSE_FLOOR_SECONDS = 1.5`.
  - **Construction:**
    - `__construct(Closure $post, string $baseUrl, string $secret, ?Closure $now = null, ?Closure $uuid = null)`. `$post` has the type `Closure(string $url, list<string> $headers, string $body): array{0: int, 1: string}` and returns `[status, body]`, with status 0 for no response.
    - `static fromGlobals(): ?self` returns null when support is off, or when the URL is not `https://` and `SUPPORT_ALLOW_HTTP` is not true.
    - `static enabled(): bool` is `fromGlobals() !== null`.
  - **Helpers:**
    - `static sign(string $secret, string $timestamp, string $rawBody): string`;
    - `static uuid4(): string`;
    - `static utf16Length(string $s): int`;
    - `static truncateUtf16(string $s, int $max): string`, which never splits a character;
    - `static fieldErrors(string $category, string $subject, string $message): array<string, string>`, mapping a field name to its Spanish message (`category`, `subject`, `message`), with an empty array when valid.
  - **Calls:**
    - `sendCase(array{sender_kind: string, sender_ref: string, name: string, email: string, category: string, subject: string, message: string, context?: string} $case): array{outcome: string, status: int, number: ?string}`, which adds a fresh `request_id`;
    - `erase(string $senderKind, string $senderRef, string $requestId): array{outcome: string, status: int, deleted: ?int}`.
  - **Timing:** `static padResponse(float $startedAt, ?Closure $sleep = null): void` sleeps until `RESPONSE_FLOOR_SECONDS` have passed since `$startedAt` (`microtime(true)`).
- Produces, in `api/support.php`:
  - `support_client(): ?App\Support\SupportClient`;
  - `support_enabled(): bool`.
- Produces, in `tools/support-stub/stub.php`:
  - **Intake routes:** `POST /api/intake/v1/cases` and `/erase` answer by the current mode:
    - `ok`: 201 with `SOP-` and 6 digits; a repeated `request_id` gets 200 and the same number; erase answers `{deleted: 0}`;
    - `down`: 503;
    - `slow`: sleep 8 s;
    - `rate_limited`: 429;
    - `rate_limited_after:N`: like `ok` for the first N requests, then 429;
    - `invalid`: 422 `{error:'invalid', fields:['email']}`;
    - a bad signature: 401 `{error:'bad_signature'}`.
  - **Control routes:** `POST /__mode` with `{mode}`, `GET /__requests` (a JSON list of `{path, headers, body}`), `POST /__reset`.
  - **Secrets:** it accepts `clave-soporte-local-123` for `reclutamiento` and `clave-soporte-vol-456` for `voluntariado`.

- [ ] **Step 1: Write the failing tests** in `SupportClientTest.php`. The transport is a closure recording its calls; `$now` returns `1763481600`.

```php
public function testSignatureMatchesTheVectorSharedWithTheHelpDesk(): void {
  self::assertSame('cd4b1ea11ae9b0a43371424e27d8f30ea3aa22d9db1c190aa8b676fddfb030c9',
    SupportClient::sign('test-secret-reclutamiento', '1763481600', '{"sender_kind":"candidate","sender_ref":"MDL-ABC123"}'));
}
```

- `testSendCaseSignsTheExactBytesItSends`: the single call goes to `https://soporte.test/api/intake/v1/cases`. The headers contain `X-Source: reclutamiento` and `X-Timestamp: 1763481600`, and `X-Signature` equals `sign($secret, '1763481600', $body)`. The body decodes to the case plus a `request_id` matching the UUID v4 regex. A 201 `{"number":"SOP-000123"}` gives `outcome 'ok'` and `number 'SOP-000123'`.
- `testRetryAfterNoResponseResendsTheSameBodyWithAFreshSignature` (**Review Focus 3**): the transport returns `[0, '']`, then `[201, …]`. There are exactly 2 calls with an identical body; the second signature is computed for the second timestamp; the result is `ok`.
- `testA5xxIsRetriedOnceThenUnavailable`: `[503, '']` twice gives 2 calls and `unavailable`.
- `testNoRetryOn4xx`: 401, 410, 422 and 429 give 1 call each, with outcomes `rejected`, `erased`, `invalid` and `rate_limited`.
- `testA200WithAnUnexpectedBodyIsUnavailable`: the body `<html>` gives `unavailable`.
- `testEraseSendsOnlyKindRefAndRequestId`: the decoded body keys are exactly `['request_id','sender_kind','sender_ref']`. A 200 `{"deleted":2}` gives `deleted 2`.
- `testLengthsAreCountedInUtf16UnitsLikeTheHelpDesk` (**Review Focus 4**):
  - `utf16Length('😀') === 2`;
  - `fieldErrors('otro', 's', str_repeat('😀', 2501))` has the key `message`;
  - `str_repeat('😀', 2500)` passes;
  - `truncateUtf16(str_repeat('😀', 61), 120)` is 60 emoji.
- `testFieldErrors`: an unknown category, an empty subject, a 151-character subject and an empty message are each reported under their key. `<script>` text passes unchanged.
- `testOffWithoutUrlOrSecretAndHttpsOnly`: tests the constructor-level guard with a static helper `SupportClient::configProblem(string $url, string $secret, bool $allowHttp): ?string`, which returns null when usable. Cases: `''` → `'off'`; `'http://x'` without allowHttp → `'https'`; with allowHttp → null.
- `testNothingPersonalIsLogged`: during an `unavailable` call, `error_log` is redirected with `ini_set('error_log', $tmp)`. The file contains `/api/intake/v1/cases` and `503`, and contains neither the email nor the name.
- `testPadResponseSleepsOnlyTheRemainder`: with an injected sleep closure, started 0.4 s ago it sleeps about 1.1 s (±0.05); started 2 s ago it does not sleep.

- [ ] **Step 2:** Run `./dev vendor/bin/phpunit --testsuite unit --filter SupportClientTest`. Expected: FAIL, class not found.
- [ ] **Step 3:** Implement `SupportClient` with the signatures above.
  - The default transport in `fromGlobals()` copies `turnstile_check()`: curl with the timeouts, else a `stream_context_create` POST with `ignore_errors` and the status read from `$http_response_header`.
  - The class reads the constants through a private `setting()`, as `PasswordCheck` does.
  - It logs `'[soporte] ' . $path . ' respondió ' . $status` only.
  - A `json_encode` failure (invalid UTF-8) is returned as `invalid`, never thrown.
- [ ] **Step 4:** Write `api/support.php`, the stub, and the compose and config changes.
- [ ] **Step 5:** Run `./dev vendor/bin/phpunit --testsuite unit --filter SupportClientTest`, then `./dev composer check`. Expected: PASS, and check green with no baseline growth.
- [ ] **Step 6:** Commit: `feat(soporte): signed help desk client and local stub (ADR-017)`.

### Task 3: The `soporte.enviar` permission and the manager form

**Files:**
- Modify: `projects/reclutamiento/app/api/permissions.php`:
  - add a module to `perm_catalog()` after `equipo`: `['key' => 'soporte', 'label' => 'Soporte', 'perms' => [['key' => 'soporte.enviar', 'label' => 'Enviar casos a la mesa de ayuda', 'hint' => 'El caso sale con el nombre y el correo de la cuenta.']]]`, with no implications;
  - add `'soporte.enviar'` to the `Equipo` and `Reclutamiento` presets in `perm_preset_roles()`. Administración already has `*`.
- Modify: `projects/reclutamiento/app/sql/schema.sql:101-102`, so the `Equipo` and `Reclutamiento` seed JSON includes `"soporte.enviar"`.
- Create: `projects/reclutamiento/app/sql/migration_soporte.sql`. Paso 1:

```sql
UPDATE roles SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'soporte.enviar')
WHERE name IN ('Equipo','Reclutamiento') AND NOT JSON_CONTAINS(permissions, '"soporte.enviar"');
```

  Its rollback is written as a comment, in the file's comment style.
- Modify: `projects/reclutamiento/deploy/migrate_todo.php`, adding a grant step after the `perm_seed_roles($pdo)` block. It follows voluntariado's one-time-grant pattern (`projects/voluntariado/deploy/migrate_todo.php:262-277`):
  - the label is `"roles: Equipo y Reclutamiento + soporte.enviar"`;
  - it prints "ya estaba" when the label is in `schema_migrations`, or when neither role lacks the key;
  - otherwise it runs the Paso 1 SQL, echoes `CREADO`, and logs the label;
  - a missing role is simply skipped.
- Create: `projects/reclutamiento/app/api/admin/support_send.php`
- Modify: `projects/reclutamiento/app/api/admin/data.php` and `api/public_data.php`, adding `'support_enabled' => support_enabled()` to the payload.
- Modify: `projects/reclutamiento/app/assets/js/admin/panel.js`:
  - add the tab `['soporte', 'Soporte', 'soporte.enviar']`, filtered by `can()` and by `S.supportEnabled`;
  - add `soporte: 'Soporte'` to `ADMIN_TITLES` in `assets/js/router.js`;
  - add `viewSupportAdmin()`.
- Modify: `projects/reclutamiento/app/assets/js/core.js`, setting `S.supportEnabled` in both loaders.
- Modify: `projects/reclutamiento/app/assets/js/events.js`, adding the action `support-send`.
- Test:
  - `projects/reclutamiento/tests/Unit/PermissionsTest.php` (new methods);
  - `projects/reclutamiento/tests/Integration/PermissionMatrixTest.php`, a new row in `endpoints()`;
  - `projects/reclutamiento/tests/Integration/SupportFormsTest.php` (new, extends `IntegrationTestCase`);
  - `projects/reclutamiento/tests/Integration/OperationsTest.php` (new method);
  - `projects/reclutamiento/tests/e2e/specs/admin.spec.ts` (one journey).
- Docs:
  - a feature-inventory row `ADM-32` (the next free ADM- number at implementation time);
  - a `CHANGELOG.md` Unreleased line;
  - a `traceability.md` row.

**Interfaces:**
- Consumes: `SupportClient::sendCase`, `fieldErrors`, `truncateUtf16` and `CATEGORIES`; `support_client()` (Task 2).
- Produces:
  - **Endpoint:** `POST api/admin/support_send.php` takes the JSON `{category, subject, message}`.
    - 200 `{ok: true, number}`;
    - 400 with a `field` on validation;
    - 404 when support is off (checked after the guards);
    - 503 with the service-down copy for `unavailable`, `rejected`, `invalid` or `erased`;
    - 429 with the 429 copy for `rate_limited`.
  - **Audit:** `audit('soporte_enviar', $number)` on success.
  - **Payload:** the `support_enabled` boolean in `data.php` and `public_data.php`.

- [ ] **Step 1: Write the failing tests.**
  - `PermissionsTest::testSupportKeyIsInTheCatalogAndInTheRightPresets`:
    - `'soporte.enviar'` is in `perm_all_keys()`;
    - the normalised `Equipo` and `Reclutamiento` presets contain it;
    - `Comunicación` and `Solo lectura` do not;
    - `perm_implies()` has no `soporte.enviar` key.
  - `PermissionMatrixTest::endpoints()` gets the row `'support_send' => ['POST', 'api/admin/support_send.php', ['soporte.enviar'], ['subject' => '']]`. Allowed roles fail validation with 400 before any call, so nothing reaches the stub. The no-session and CSRF tests cover it through `allEndpoints()`.
  - `SupportFormsTest::testManagerCaseCarriesTheAccountAndAuditsOnlyTheNumber`:
    - log in as `Reclutamiento` and post a valid case;
    - expect 200 with `number` matching `/^SOP-\d{6}$/`;
    - the stub's last request has `sender_kind 'manager'`, `sender_ref` the member id as a string, and `name` and `email` from `team_members`;
    - `audit_log` has `action 'soporte_enviar'` with `target` = number and no email.
  - `SupportFormsTest::testManagerSeesTheErrorAndNothingIsAuditedWhenTheHelpDeskIsDown`: stub mode `down` gives 503 with the service-down copy, 2 stub requests, and 0 `soporte_enviar` audit rows.
  - `SupportFormsTest::testManagerFormIsGoneWhenSupportIsOff`: covered at unit level through `configProblem('', …)`. The integration stack always has support on; this is recorded in the test docblock.
  - `OperationsTest::testSupportGrantIsAppliedOnceAndAnAdminsRemovalSticks`:
    - remove the key from `Equipo` and `Reclutamiento` in the database, run `migrate_todo.php` (as `testMigrateTodoRecordsWhatItAppliedAndEachRun` does), and expect both roles to have it and the label logged once;
    - remove it from `Equipo` again, run again, and expect `Equipo` still without it.
    - `testMigrateTodoRecordsWhatItAppliedAndEachRun` must still pass unchanged: on a fresh schema the step is "ya estaba" and logs nothing.
  - `admin.spec.ts`: a `Reclutamiento` user sees the "Soporte" tab, sends a case, and sees "Enviamos tu caso SOP-".
- [ ] **Step 2:** Run `sh tools/integration.sh --filter 'PermissionMatrix|SupportForms|Operations'` and `./dev vendor/bin/phpunit --testsuite unit --filter PermissionsTest`. Expected: FAIL.
- [ ] **Step 3:** Implement the catalog, the presets, the schema seeds, the migration file and the `migrate_todo` step.
- [ ] **Step 4:** Implement `support_send.php`. It copies the shape of `admin/move_candidate.php`:
  - the guard sequence;
  - then `if (!support_enabled()) fail('El formulario de soporte no está disponible.', 404)`;
  - `input(body_json(), …)`;
  - `fieldErrors()`, failing with the first field;
  - read `full_name` and `email` with a prepared statement;
  - `sendCase()` with `name` passed through `truncateUtf16($fullName, 120)`.
- [ ] **Step 5:** Build the panel view: Tema, Asunto and Mensaje with a counter, and "Enviar caso" disabled while sending. On success, show the manager confirmation and clear the form; on failure, keep the text and show the error with `role="alert"`.
- [ ] **Step 6:** Run `sh tools/integration.sh`, `sh tools/upgrade-test.sh`, `sh tools/e2e.sh`, `sh tools/dashboard.sh --check` and `./dev composer check`. Expected: all pass.
- [ ] **Step 7:** Commit: `feat(soporte): soporte.enviar permission and the manager form`.

### Task 4: The public candidate form

**Files:**
- Create: `projects/reclutamiento/app/api/support_request.php`
- Modify: `projects/reclutamiento/app/assets/js/router.js`, adding the route `soporte` and the nav item `['soporte', 'Soporte']` only when `S.supportEnabled`.
- Modify: `projects/reclutamiento/app/assets/js/public/pages.js`, adding `viewSupport()`.
- Modify: `projects/reclutamiento/app/assets/js/events.js`, adding the action `support-request`.
- Modify: `projects/reclutamiento/tests/Unit/AuditCoverageTest.php`, adding `EXEMPT['support_request.php']` with the reason: "public; auditing only matches would differ by match, and the help desk keeps the case".
- Test:
  - `projects/reclutamiento/tests/Integration/SupportFormsTest.php` (more methods);
  - `projects/reclutamiento/tests/e2e/specs/public.spec.ts` (one journey);
  - `ux-a11y.spec.ts` (axe on `#/soporte`).
- Docs:
  - a feature-inventory row `REC-10`;
  - a `CHANGELOG.md` line;
  - a `traceability.md` row.

**Interfaces:**
- Consumes: Task 2 (`sendCase`, `fieldErrors`, `padResponse`, `truncateUtf16`); `turnstile_check()`, `rate_limit()` and `input()` from `api/helpers.php`.
- Produces: `POST api/support_request.php`, multipart (`FormData`, so Turnstile's hidden `cf-turnstile-response` travels), with the fields `code`, `email`, `category`, `subject`, `message` and `website` (the honeypot).
  - 200 `{ok: true}` on a match that was sent, on any mismatch, and for the honeypot;
  - 400 with a `field`;
  - 429;
  - 503 or 429 with the copy only for a match the help desk did not take;
  - 404 when support is off.

- [ ] **Step 1: Write the failing tests** in `SupportFormsTest`. Use `createCandidate()` from `IntegrationTestCase`. The stub is reset in `setUp`.
  - `testAMatchFilesACaseWithTheCandidateCodeAndTheVacancyAsContext`: 200 `{ok:true}`. The stub got `sender_kind 'candidate'`, `sender_ref` the code, `name` the candidate's name, and `context` `'Convocatoria: <vacancy title>'`.
  - `testAMismatchAnswersTheSameAndSendsNothing`: a wrong email for a real code, and an unknown code, each give the byte-identical body to a match and 0 stub requests.
  - `testOutageShowsTheErrorOnlyToAMatchAndKeepsNoPersonalData` (**Review Focus 1**):
    - stub `down`: a match gives 503 with the service-down copy, and a mismatch gives 200;
    - the web container's Apache error log, read the way the voluntariado suite scans it, contains `[soporte] /api/intake/v1/cases respondió 503` and neither the email nor the name.
  - `testCodeAndEmailAreNormalisedBeforeMatching` (**Review Focus 5**): `' mdl-abc123 '` and `'ANA@Persona.TEST '` for code `MDL-ABC123` and email `ana@persona.test` give a stub request.
  - `testValidationRunsBeforeTheLookupAndNamesTheField`: an empty subject gives 400 `field 'subject'`; an unknown category gives `field 'category'`.
  - `testHoneypotPretendsSuccessAndSendsNothing`.
  - `testCodeGuessesShareTheCodeEmailBucket`: 8 mismatches then a `withdraw_application.php` call gives 429 (same `code_email` bucket, 8/15).
  - `testBothAnswersTakeAtLeastTheResponseFloor`: a match and a mismatch each take ≥ 1.5 s, measured with `microtime`.
  - `testHelpDeskRateLimitIsShownOnlyToAMatch`: stub `rate_limited` gives the 429 copy for a match and 200 for a mismatch.
- [ ] **Step 2:** Run `sh tools/integration.sh --filter SupportForms`. Expected: the new methods FAIL.
- [ ] **Step 3:** Implement `support_request.php`, in this order:
  1. `$started = microtime(true)`; `cors_and_headers()`; `require_post()`; return 404 if support is off.
  2. The honeypot: if `website` is not empty, `padResponse` and answer `{ok:true}`.
  3. `rate_limit('support_try', 30, 60)`, then `turnstile_check(...)`.
  4. Validate the code and email (both required) and `fieldErrors()`.
  5. `rate_limit('code_email', 8, 15)`.
  6. Select `c.id, c.code, c.name, c.email, v.title` where `code = ? AND email = ?`, with the normalised values.
  7. On a match, `sendCase()`. If the outcome is not `ok`, `padResponse` then `fail()` with the copy (503, or 429 for `rate_limited`).
  8. `padResponse($started)`, then `json_out(['ok' => true])`.
- [ ] **Step 4:** Build `viewSupport()`:
  - the intro, the fields, a `.ts-box` when `S.turnstileKey` is set, and the counter;
  - on 200, the public confirmation replaces the form, which is reset;
  - on an error, the form and its text stay, with `role="alert"` on the message;
  - the button is disabled while sending.
- [ ] **Step 5:** Run `sh tools/integration.sh`, `sh tools/e2e.sh`, `sh tools/dashboard.sh --check` and `./dev composer check`. Expected: all pass.
- [ ] **Step 6:** Commit: `feat(soporte): public candidate support form`.

### Task 5: Recruitment erase calls and the pending table

**Files:**
- Create: `projects/reclutamiento/app/src/Support/SupportErasures.php` (namespace `App\Support`)
- Modify: `projects/reclutamiento/app/sql/migration_soporte.sql` (Paso 2: `CREATE TABLE IF NOT EXISTS support_pending_erasures`, with the Global Constraints columns and a rollback comment), `app/sql/schema.sql`, and `deploy/migrate_todo.php` (a `$do('support_pending_erasures', $tbl('support_pending_erasures'), "CREATE TABLE …")` under "Tablas", with a `// Rollback:` line).
- Modify: `projects/reclutamiento/app/api/support.php`, adding `support_run_pending_erasures()`.
- Modify: `projects/reclutamiento/app/api/admin/candidate_delete.php`. This is where erasure requests are acted on: `request_erasure.php` only records the request, and the team deletes from the panel.
- Modify: `projects/reclutamiento/app/api/admin/cron_retencion.php:76-91`
- Modify: `projects/reclutamiento/app/api/admin/cron_sla_digest.php`, so that after its own `cron_finish()`, and in its own `try`, it calls `support_run_pending_erasures()`. This is the job that runs daily from slot 3; retention is not scheduled yet (ADR-003; open question 2).
- Modify: `projects/reclutamiento/app/assets/js/admin/applications.js`, adding a toast when `support === 'pending'`.
- Test:
  - `projects/reclutamiento/tests/Unit/Support/SupportErasuresTest.php` (SQLite in memory, like `tests/Unit/Team/TeamTestCase.php`);
  - `projects/reclutamiento/tests/Integration/SupportErasureTest.php`.
- Docs:
  - a feature-inventory row `SYS-17`, with the SYS-03 and SYS-04 rows updated;
  - `CHANGELOG.md`, with a Deploy note that `migrate_todo.php` must run;
  - `personal-data-inventory.md` §7.

**Interfaces:**
- Consumes: `SupportClient::erase`, `uuid4` and `fromGlobals` (Task 2); `cron_start()` and `cron_finish()` (`api/cron.php`); `db_schema_missing()` (`api/permissions.php`).
- Produces:
  - **`App\Support\SupportErasures`:**
    - `__construct(PDO $pdo, ?Closure $now = null)`;
    - `available(): bool`, which is false when the table is missing (any `PDOException` from a probe `SELECT`);
    - `record(string $senderKind, string $senderRef): string`, which inserts a row and returns its new `request_id`. The caller holds the transaction.
    - `static shouldRecord(?SupportClient $client, self $erasures): bool`, which is true only when support is on and the table exists;
    - `flush(SupportClient $client, ?string $onlyRequestId = null): array{sent: int, left: int, stale: int}`, applying the Global Constraints retry rules (`BATCH = 50`, `STALE_DAYS = 7`). Times are passed from PHP, so SQLite and MySQL behave alike.
  - **`support_run_pending_erasures(): void`:**
    - a no-op when support is off or the table is missing;
    - otherwise `cron_start('soporte_borrados')` → `flush` → `cron_finish($run, $stale === 0, "Borrados enviados a la mesa de ayuda: $sent; pendientes: $left")`;
    - on a failure, the alert text is "Hay $stale borrado(s) pendientes en la mesa de ayuda desde hace más de 7 días. Revisa que la mesa de ayuda esté en línea y que SUPPORT_SECRET sea el correcto.";
    - it never throws.
  - **`candidate_delete.php` response:** adds `'support' => 'sent' | 'pending' | null`, where null means support is off.

- [ ] **Step 1: Write the failing unit tests** (`SupportErasuresTest`, with a fake transport):
  - `testRecordStoresKindRefAndAUniqueRequestId`;
  - `testFlushDeletesSentRowsAndKeepsTheRequestIdOnRetry`: first `[503]`×2, so the row is kept with `attempts 1` and `last_status 503`; then `[200, {"deleted":1}]`, and the body's `request_id` equals the stored one and the row is gone;
  - `testFlushStopsAtTheFirstOutageOrRateLimit`: 3 rows, and a 429 on the first gives 1 call and `left 3`;
  - `testInvalidRowIsKeptAndSkipped`: 422 on row 1 and 200 on row 2 gives 2 calls and `left 1`;
  - `testAtMostFiftyPerRun`: 120 rows, all 200, gives 50 calls and `left 70`;
  - `testStaleCountsRowsOlderThanSevenDays`;
  - `testUnavailableWithoutTheTable`.
- [ ] **Step 2: Write the failing integration tests** (`SupportErasureTest`, with the stub):
  - `testDeletingACandidateErasesTheirTicketsWithTheCandidateKind`: `candidate_delete.php` gives `support 'sent'`. The stub got `/erase` with `{sender_kind:'candidate', sender_ref: code}`, and the pending table is empty.
  - `testHelpDeskDownLeavesTheErasurePendingAndTheDeletionStands`: stub `down` gives `support 'pending'`, 0 candidates and 1 pending row. Then stub `ok` and `runCli('admin/cron_sla_digest.php')` give 0 pending rows and a `cron_runs` row `soporte_borrados ok`.
  - `testABigRetentionRunSendsInBatchesAndLosesNothing` (**Review Focus 2**):
    - seed 120 closed candidates past retention, set stub `rate_limited` after 30 calls (a stub mode `rate_limited_after:30`), and run `cron_retencion.php --apply`;
    - 120 candidates are deleted and 120 pending rows recorded, then 30 are sent and 90 left;
    - with stub `ok`, the next 2 digest runs leave 0;
    - no `cron_runs.detail` contains a code.
  - `testRetentionKeepsTheCandidateWhenThePendingRowCannotBeWritten`: `ALTER TABLE support_pending_erasures MODIFY sender_ref VARCHAR(2) NOT NULL`, so the insert fails in strict mode. The candidate stays and the job fails, like `CronTest::testRetentionStopsAndKeepsTheApplicationsWhenTheAuditRowCannotBeWritten`.
  - `testStalePendingErasureAlertsTheTeamWithoutCodes`: backdate a row 8 days, set stub `down`, and run the digest. The `cron_runs` row is failed, and the Mailpit message says "borrado(s) pendientes" with no `MDL-`.
  - The unit suite gets `testNothingIsRecordedWhenSupportIsOff`: `SupportErasures::shouldRecord(null, $e) === false`; `shouldRecord($client, $e)` is false without the table and true with it.
  - `PrivacyComplianceTest::testErasureRequestEndsWithNoPersonalDataLeftAnywhere` must still pass: the pending table holds a code, never a name, email or phone.
- [ ] **Step 3:** Run `./dev vendor/bin/phpunit --testsuite unit --filter SupportErasuresTest` and `sh tools/integration.sh --filter SupportErasure`. Expected: FAIL.
- [ ] **Step 4:** Implement the table (schema, migration file, `migrate_todo` step) and `SupportErasures`.
- [ ] **Step 5:** Wire the deletions.
  - **`candidate_delete.php`:** wrap the existing `DELETE` with `beginTransaction()` / `commit()` and `record('candidate', $row['code'])` when `SupportErasures::shouldRecord()` is true. After the commit, `flush($client, $requestId)`.
  - **`cron_retencion.php`:** add `record()` inside the existing per-row transaction, next to the audit insert, and call `support_run_pending_erasures()` once after the loop when `$apply`.
  - **Missing table:** if support is on but the table is missing (`migrate_todo` not run yet), call `erase()` directly after the commit, and log `[soporte] borrado sin registro pendiente` with the status only.
- [ ] **Step 6:** Run `sh tools/integration.sh`, `sh tools/upgrade-test.sh`, `sh tools/restore-drill.sh`, `sh tools/dashboard.sh --check` and `./dev composer check`. Expected: all pass, and `migrate_todo.php` run twice prints `CREADO` then `ya estaba`.
- [ ] **Step 7:** Commit: `feat(soporte): erase help desk cases when a candidate is deleted`.

### Task 6: Voluntariado client and the public volunteer form

**Files:**
- Create: `projects/voluntariado/app/src/Support/SupportClient.php`, a copy of Task 2's class with namespace `Voluntariado\Support`, `SOURCE = 'voluntariado'`, and PHPStan level 9 types. The unit suite loads both projects in one process, so it must be a class, not global functions.
- Create: `projects/voluntariado/app/api/support_request.php`, public and outside `admin/`, like `set_password.php`.
- Modify: `projects/voluntariado/app/api/helpers.php`:
  - copy `turnstile_required()` and `turnstile_check()` from `projects/reclutamiento/app/api/helpers.php:206-228` (ADR-011);
  - add `support_client(): ?Voluntariado\Support\SupportClient` and `support_enabled(): bool`.
- Modify: `projects/voluntariado/app/api/admin/session.php`, adding `'support' => support_enabled()` and `'turnstile_site_key'` to both answers.
- Modify: `projects/voluntariado/app/assets/js/router.js`, adding `ROUTES.soporte = viewSupport`, not `needsLogin`, and a link on the login view only when support is on. Add a `viewSupport()` view in the portal or public JS file the router already loads.
- Modify: `projects/voluntariado/app/.htaccess:31`, adding `https://challenges.cloudflare.com` to `script-src` and `frame-src` (open question 7).
- Modify: `projects/voluntariado/app/api/config.example.php`, adding the `SUPPORT_*` and `TURNSTILE_SITE_KEY`/`TURNSTILE_SECRET` constants, commented out; `phpstan-voluntariado.neon.dist` `dynamicConstantNames`.
- Modify: `projects/voluntariado/local-test/docker-compose.yml`, adding a `support-stub` service mounting `../../../tools/support-stub`; and `config.local.php`/`config.cli.php`, with `SUPPORT_SECRET` `clave-soporte-vol-456`.
- Modify: `projects/voluntariado/tests/Unit/SchemaAndEndpointsTest.php`, adding `NO_AUDIT['support_request.php']` with the same reason as Task 4.
- Test:
  - `projects/voluntariado/tests/Unit/Support/SupportClientTest.php`;
  - `projects/voluntariado/tests/Integration/SupportFormTest.php`;
  - an e2e spec under `projects/voluntariado/tests/e2e`, with axe on `#/soporte`.

**Interfaces:**
- Consumes: the same contract as Task 2, with the same method names and signatures.
- Produces:
  - **Client:** `Voluntariado\Support\SupportClient`, identical in API to `App\Support\SupportClient`.
  - **Endpoint:** `POST api/support_request.php` with the multipart fields `email`, `category`, `subject`, `message` and `website`. Its responses are as in Task 4.
  - **Match rule (open question 4):** `email` or `institutional_email`, after `mb_strtolower(trim())`, and `status <> 'archived'`. It sends `sender_kind 'volunteer'`, `sender_ref` = `volunteers.code`, and `name` = `first_name . ' ' . last_name` passed through `truncateUtf16`.
  - **Rate limits:** `rate_limit('support_try', 30, 60)` and `rate_limit('support_email', 8, 15)`.

- [ ] **Step 1: Write the failing tests.**
  - The unit `SupportClientTest`:
    - the same vector test (`testSignatureMatchesTheVectorSharedWithTheHelpDesk`);
    - `testSendsVoluntariadoAsTheSource`;
    - the retry, 4xx, UTF-16 and logging tests mirrored from Task 2;
    - `testCopyMatchesTheRecruitmentClient`: both files are equal after replacing the namespace line and the `SOURCE` value, so drift fails the build (ADR-011).
  - The integration `SupportFormTest`:
    - a match by `email`, and another by `institutional_email`, gives a stub request with `sender_kind 'volunteer'` and `sender_ref` matching `/^VOL-/`;
    - a mismatch, and an `archived` volunteer, give the identical 200 and no request;
    - the outage error shows only on a match;
    - the 1.5 s floor holds;
    - the honeypot works;
    - the web server log scan that `tools/integration.sh` already runs finds no test email or name.
- [ ] **Step 2:** Run `./dev vendor/bin/phpunit --testsuite unit --filter 'Voluntariado\\Tests\\Unit\\Support'` and `sh projects/voluntariado/tools/integration.sh --filter SupportForm`. Expected: FAIL.
- [ ] **Step 3:** Copy the client, the Turnstile helpers and the config constants.
- [ ] **Step 4:** Implement `support_request.php`. It follows Task 4's steps 1–8, with the email-only lookup above and `api_ok()`/`fail()` from this project's `bootstrap.php`. Then build `viewSupport()` with the Task 4 behaviour.
- [ ] **Step 5:** Run `./dev composer check` (including `stan:vol` at level 9), `sh projects/voluntariado/tools/integration.sh` and `sh projects/voluntariado/tools/e2e.sh`. Expected: all pass, with no PHPStan baseline.
- [ ] **Step 6:** Commit: `feat(voluntariado): public volunteer support form behind SUPPORT_API_URL`.

### Task 7: Voluntariado pending erasures

**Files:**
- Create: `projects/voluntariado/app/src/Support/SupportErasures.php`, a copy of Task 5's class (namespace `Voluntariado\Support`, level 9).
- Modify: `projects/voluntariado/app/sql/schema.sql` and `projects/voluntariado/deploy/migrate_todo.php`, adding the same `support_pending_erasures` table with its `$do(...)` step and a rollback comment.
- Modify: `projects/voluntariado/app/api/admin/cron_mail_queue.php`, adding a step 4 to its header and body: "con SUPPORT_API_URL: envía los borrados pendientes de la mesa de ayuda". It runs in its own `try`, and the job's exit code reports failure only for stale rows.
- Modify: `projects/voluntariado/docs/quality/backlog.md` BL-V-016: "the erasure path must call `SupportErasures::record('volunteer', $code)` in its transaction (ADR-017)".
- Test:
  - `projects/voluntariado/tests/Unit/Support/SupportErasuresTest.php`;
  - `projects/voluntariado/tests/Integration/MailQueueTest.php` (new method).
  - `SchemaAndEndpointsTest::testMigrationCreatesEveryTableOfTheSchema` covers the new table.

**Interfaces:**
- Consumes: `Voluntariado\Support\SupportClient` (Task 6).
- Produces: `Voluntariado\Support\SupportErasures`, with the API of Task 5. There is no caller of `record()` yet: volunteer erasure does not exist in voluntariado (BL-V-016, open question 3).

- [ ] **Step 1: Write the failing tests.**
  - The unit tests mirror Task 5's unit tests, plus `testCopyMatchesTheRecruitmentErasures` (equal after the namespace replacement).
  - `MailQueueTest::testPendingHelpDeskErasuresAreSentByTheQueueJob`: insert a row (`volunteer`, `VOL-ABC123`) and run `cron_mail_queue.php` by command line. The stub got `/erase` from `voluntariado` with that kind and reference, the row is gone, and the `cron_runs` detail has no `VOL-` code.
- [ ] **Step 2:** Run the unit filter and `sh projects/voluntariado/tools/integration.sh --filter MailQueue`. Expected: FAIL.
- [ ] **Step 3:** Implement the table, the class and the cron step.
- [ ] **Step 4:** Run `./dev composer check`, `sh projects/voluntariado/tools/integration.sh`, `sh projects/voluntariado/tools/upgrade-check.sh` and `sh projects/voluntariado/tools/restore-drill.sh`. Expected: all pass, and `migrate_todo` is idempotent.
- [ ] **Step 5:** Commit: `feat(voluntariado): pending help desk erasures retried by the queue job`.

## Open questions for the owner

1. **Response floor:** should the public forms answer no sooner than 1.5 s, which hides from response timing whether the data matched? The alternative is to accept that timing leak, which is wider than the outage leak in the threat model. `request_erasure.php` already avoids the same leak (PR #87). If you accept the floor, add one line to the help desk threat model.
2. **Recruitment retry job:** the plan retries pending erasures from `cron_sla_digest.php`, the only recruitment job that runs daily. `cron_retencion.php` is not scheduled yet (ADR-003). Is that acceptable, or should it be a separate step in the slot 3 wrapper instead?
3. **Voluntariado erasure:** voluntariado has no erasure path yet (BL-V-016, anonymisation not built). This plan builds the table and the retry, and the call is wired when BL-V-016 is built. Confirm.
4. **Volunteer identity:** should `sender_ref` be `volunteers.code` (`VOL-…`, the reference the team and the audit log use) rather than the numeric id? Should a volunteer match on `email` or `institutional_email`, and should `archived` records be excluded?
5. **Managers:** team accounts are deactivated, never deleted, so the site never erases managers' tickets. Confirm.
6. **Harness records:** FUNDACION `main` has no `docs/registers/`, and the harness adapters are on the unmerged branch `chore/engineering-harness`. Where should this plan's task and approval records live?
7. **Voluntariado CSP:** the voluntariado CSP has to allow `https://challenges.cloudflare.com` for Turnstile on the volunteer form. Approve that change, or should the form run without Turnstile (rate limit and honeypot only)?

## Owner decisions on the open questions (2026-11-18)

Karina Vargas Rios answered "approve all recommended":

| # | Question | Decision |
|---|---|---|
| 1 | Minimum 1.5 s response on the public forms | Keep it (same as `request_erasure.php`) |
| 2 | Erase retries from `cron_sla_digest.php` | Yes; no new cron slot |
| 3 | Voluntariado has no volunteer erasure yet (BL-V-016) | Confirmed: build only the pending table and retry now; the erase call lands with erasure |
| 4 | Volunteer identity | `sender_ref` is the `VOL-` code; match on `email` or `institutional_email`; archived records excluded |
| 5 | Team accounts are never deleted | Confirmed: managers' tickets are removed only by the help desk's 12-month retention |
| 6 | Where FUNDACION's task and approval records go | Base the FUNDACION work on `chore/engineering-harness`, so the harness adapters and `docs/registers/` arrive together; merging it is the owner's call by pull request |
| 7 | Turnstile on the volunteer form | Approved: add `https://challenges.cloudflare.com` to voluntariado's CSP (script-src and frame-src) |
