# Assignment: recruitment help desk integration (plan Tasks 1–5)

Assignment record (AI-ORCH-001) for a separate session in `~/code/fundacion/FUNDACION`. It is self-contained: the receiving session does not need this conversation (AI-ORCH-005).

## Assignee and context

- **Assignee:** an implementation session started in `~/code/fundacion/FUNDACION`.
- **Load first:** the Global Engineering Harness (K010–K013, playbook K082 with its `depends_on` closure) and FUNDACION's `AGENTS.md` files (root, `projects/reclutamiento`, `projects/voluntariado`).
- **Plan:** `~/code/fundacion/mesa-de-ayuda/docs/superpowers/plans/2026-11-18-help-desk-fundacion.md`. Read its Global Constraints, Review Focus and "Owner decisions on the open questions (2026-11-18)". All seven decisions are made; follow them.

## Scope

- **In scope:** plan Tasks 1, 2, 3, 4 and 5:
  - ADR-017 and the data map;
  - the recruitment support client, config and test stub;
  - the `soporte.enviar` permission and the manager form;
  - the public candidate form;
  - the recruitment erase calls and the pending table.
- **Out of scope:** Tasks 6–7 (voluntariado), any change on the SureServer hosting, any `config.php` on the server, and any call to the live help desk.

## Owner approval (to record as a K088 record)

Given in chat on 2026-11-30 by Karina Vargas Rios (owner), answering "Approve Tasks 1–5". Build the recruitment integration, plan Tasks 1–5, on these terms:

- **Branch:** `feature/help-desk-integration`, based on `chore/engineering-harness` (owner decision 6), in its own git worktree.
  - The main checkout is on `chore/docker-host-user` with other work and an untracked `.env`. Do not touch that checkout, and do not read `.env` files.
- **Local commits only:** no push, no PR, no upload to the hosting.
- **Tests:** on local Docker stacks with synthetic data only.
  - No calls to `https://soporte.fundacionmujeresdeluz.org`. It runs with test data only.
  - Connecting the sites is a separate owner decision, after the data protection adviser approves.
- **Named changes (GOV-AUTH-008):**
  - a new permission `soporte.enviar`, with its permission test;
  - a new table `support_pending_erasures`: `schema.sql`, an idempotent `migrate_todo.php` step and an `app/sql/migration_*.sql` file;
  - erase retries inside `cron_sla_digest.php`, with no new cron slot (ADR-003).
- **Off switch:** everything stays hidden and inert while `SUPPORT_API_URL` is empty.

## First steps (before any code)

1. Create the worktree and branch as above.
2. Write one K091 task record per plan task (1–5) in `docs/registers/`, as it exists on `chore/engineering-harness`. Give each an `owner_ref` row in the project backlog, as the plan's Global Constraints describe.
3. Write one K088 approval record, with:
   - the next free `APR-` id;
   - approver Karina Vargas Rios;
   - granted 2026-11-30, expires 2026-12-31;
   - a scope listing those task IDs;
   - the terms above quoted as its conditions.
4. Validate all records against the KB schemas (`06-schemas`).

## How to build

- Use superpowers:subagent-driven-development: a fresh implementer per task and a different reviewer per task (AI-VERIFY-001, CQ-REVIEW-007).
- Write the tests first, as the plan's steps describe. The Review Focus tests are named in the plan:
  - `testRetryAfterNoResponseResendsTheSameBodyWithAFreshSignature`
  - `testLengthsAreCountedInUtf16UnitsLikeTheHelpDesk`
  - `testOutageShowsTheErrorOnlyToAMatchAndKeepsNoPersonalData`
  - `testCodeAndEmailAreNormalisedBeforeMatching`
  - `testABigRetentionRunSendsInBatchesAndLosesNothing`
- **Contract (source of truth):**
  - `~/code/fundacion/mesa-de-ayuda/src/server/{signing,intake-schema,intake-http}.ts`;
  - `src/app/api/intake/v1/{cases,erase}/route.ts`;
  - `docs/design/api-contract.md`, with the signing test vector in §2.1.
- **Spanish copy:** `~/code/fundacion/mesa-de-ayuda/docs/design/interface-spec.md`, screens 5–7.
- **Facts about the help desk, for ADR-017 only:**
  - live at https://soporte.fundacionmujeresdeluz.org since 2026-11-30;
  - Vercel `gru1` and Supabase `sa-east-1`, on the free plans, with test data only;
  - the hosting decision, ADR-0002 in mesa-de-ayuda, is PROPOSED;
  - the deployment record is `mesa-de-ayuda/docs/operations/deployment.md`.

## Deliverables and acceptance

- The plan's acceptance for each task:
  - the tests pass;
  - `sh tools/doc-links.sh` and `sh tools/standards-check.sh` exit 0;
  - the project's quality checks pass for touched code.
- One commit per task, with the plan's commit messages.
- Task records updated to their verified state, with evidence.
- A K099 T3 implementation report per task (AI-CONDUCT-003).

## Escalation and report-back

- **Escalate to the owner (AI-ORCH-004)** when any of these happens:
  - something needs a file or action outside this scope;
  - something needs a second approval;
  - a step still fails after its retries.
- **Report back with:** the branch name, the commits, the test evidence, the reviewer outcomes, and anything left BLOCKED.
