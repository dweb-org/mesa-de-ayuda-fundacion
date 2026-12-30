# Rule report: `wt-test`

**Status: partly enforced.** This report shows which mandatory rules apply. It reads no results, so every rule below is not proven here.

**Technologies without a profile: none known, but see the file types below.** Before design or building, each one needs the owner's recorded answer (K084, step 4).

Compared with commit `cf6f2c6cbb40` (where the work parted from `refs/remotes/origin/main`), uncommitted work included: 3 changed files.

## Technologies

| Technology | Profile | Found in |
|---|---|---|
| Next.js | yes | `next.config.ts`, `package.json` |
| Supabase | yes | `package.json`, `supabase/config.toml`, `supabase/migrations/20261118000001_init.sql` and 20 more |
| Vercel | yes | `.github/workflows/deploy-production.yml`:64, `vercel.json` |
| GitHub Actions | yes | `.github/workflows/ci.yml`, `.github/workflows/deploy-production.yml` |
| Claude Code | yes | `CLAUDE.md` |
| JavaScript outside Next.js | covered by `stack:nextjs`; confirm | `eslint.config.mjs`, `scripts/check-contrast.mjs`, `scripts/check-service-key.mjs` and 1 more |
| TypeScript or JSX outside Next.js | covered by `stack:nextjs`; confirm | `next.config.ts`, `src/app/(staff)/cuenta/contrasena/page.tsx`, `src/app/(staff)/cuenta/contrasena/password-form.tsx` and 138 more |
| SQL outside Supabase | covered by `stack:supabase`; confirm | `supabase/migrations/20261118000001_init.sql`, `supabase/migrations/20261118000002_intake_rpc.sql`, `supabase/migrations/20261118000003_intake_survives_erase.sql` and 33 more |
| React outside Next.js | covered by `stack:nextjs`; confirm | `package.json` |
| Unknown file type `.heic` | **not known** | `tests/fixtures/heic/gps-64x48.heic`, `tests/fixtures/heic/primary-second.heic` |

## Triggers

A trigger decides which rules apply.

**Declared:** `bug-fix`, `delegation`.

| Detected | Because of |
|---|---|
| `every-run` | every run |
| `every-change` | any changed file |
| `data` | `tests/integration/session-limit.test.ts`:20 |
| `auth` | `tests/integration/session-limit.test.ts` |
| `personal-data` | `tests/integration/session-limit.test.ts`:75 |
| `integration` | `tests/integration/session-limit.test.ts` |
| `backend` | `tests/integration/session-limit.test.ts`:8 |
| `stack:nextjs` | `next.config.ts`, `package.json` |
| `stack:supabase` | `package.json`, `supabase/config.toml`, `supabase/migrations/20261118000001_init.sql` and 20 more |
| `stack:vercel` | `.github/workflows/deploy-production.yml`:64, `vercel.json` |
| `stack:github-actions` | `.github/workflows/ci.yml`, `.github/workflows/deploy-production.yml` |
| `stack:claude-code` | `CLAUDE.md` |
| `removal` | `tests/integration/session-limit.test.ts` |
| `planning` | `docs/registers/tasks/TASK-028.json` |

**Not raised.** Confirm that each one really does not apply. If one does, run the report again with `--trigger`.

| Trigger | Applies when | Why not raised |
|---|---|---|
| `assessment` | The run is an audit or produces a report of findings | No file matched |
| `ui` | K084 facet | No file matched |
| `api` | K084 facet | No file matched |
| `legal` | K084 facet | No file matched |
| `performance` | K084 facet | No file matched |
| `ai` | K084 facet | No file matched |
| `delivery` | K084 facet | No file matched |
| `dependency` | K084 facet | No file matched |
| `stack:php` | The project uses it | No file matched |
| `stack:browser-js` | Pages load JavaScript of the project, with no framework and no build step | No file matched |
| `new-behaviour` | Users can do something they could not do before | Files cannot show what users can now do |
| `refactor` | Structure changes and behaviour does not | Task type REFACTOR |
| `new-system-or-module` | A new application or a new top-level module | Not seen in the change |
| `new-infrastructure` | A queue, cache, CDN, server or service is added | No file matched |
| `significant-decision` | ARC-ADR-001 lists the decision | No file matched |
| `substantial-ui` | UX-UI-010 defines it | Task field interface_change |
| `file-upload` | The app receives files | No file matched |
| `money` | The app stores or moves monetary value | No file matched |
| `paid-service` | Something with a price is added | Files do not show prices |
| `exception` | A waiver is created or used | No file matched |
| `dynamic-test` | A test sends requests or starts services | No file matched |
| `read-only-stage` | The run has no approval to change files | Whether the run has an approval is known only to the run |
| `project-setup` | The project is connected or created | Connecting or creating a project is an event, not a file |
| `release` | A version goes to production | No file matched |
| `milestone` | A milestone is closed | No file matched |
| `ci-outage` | A required check cannot run on the platform | Known only from the platform |
| `incident` | Production is failing | No file matched |
| `dead-code` | The run judges code as unused | A judgement of the run |
| `cost-analysis` | The run states costs | No file matched |
| `standards-assessment` | Playbook K085 runs | No file matched |
| `harness` | The harness itself changes | No file matched |

## Paths that no pattern explains

No pattern matches 1 file. A person must say which triggers they need, if any.

- `docs/registers/approvals/APR-012.json`

## Changed files and what each one raised

Check that nothing is missing in a row. A pattern list is never complete. Triggers that any change raises are not repeated here.

| File | Triggers |
|---|---|
| `docs/registers/approvals/APR-012.json` | **none** |
| `docs/registers/tasks/TASK-028.json` | planning |
| `tests/integration/session-limit.test.ts` | data, auth, personal-data, integration, backend, removal |

## Files not fully read

None.

## Marked rules

33 of 63 marked rules apply. When this work builds or changes an application, each one needs a result (GOV-DOD-007). Answer row by row: "does not apply, because ...", or a result for each rule in it. A rule that is in several rows is left out only when none of them applies.

"No" means that the words are only in text more than 3 lines away from any change. The change can still affect its behaviour or protection; then the row counts as touched.

| Trigger | In or near changed text | Found in | Marked rules |
|---|---|---|---|
| `every-change` | yes | any changed file | SEC-SECRETS-002 |
| `data` | no | `tests/integration/session-limit.test.ts`:20 | DB-ENG-001, DB-ENG-002, SEC-AUTHN-001, SEC-AUTHZ-001, SEC-AUTHZ-002, SEC-AUTHZ-004, SEC-AUTHZ-005, SEC-AUTHZ-006, SEC-INPUT-001, SEC-INPUT-002, SEC-ERR-001, SEC-CRYPTO-001, SEC-BASE-004, SEC-BASE-011 |
| `auth` | yes; only the owner can rule it out | `tests/integration/session-limit.test.ts` | SEC-AUTHN-001, SEC-AUTHN-002, SEC-AUTHN-003, SEC-AUTHN-004, SEC-SESS-001, SEC-SESS-002, SEC-AUTHZ-001, SEC-AUTHZ-002, SEC-AUTHZ-004, SEC-AUTHZ-005, SEC-AUTHZ-006, SEC-LOG-002, SEC-ABUSE-001, SEC-CRYPTO-001, SEC-BASE-005, SEC-BASE-011, SEC-BASE-016, SEC-TM-003 |
| `personal-data` | no | `tests/integration/session-limit.test.ts`:75 | LEGAL-DOC-001, PRIV-DATA-001, SEC-AUTHZ-006, SEC-LOG-002, SEC-CRYPTO-001, SEC-BASE-005, SEC-TM-003 |
| `integration` | yes | `tests/integration/session-limit.test.ts` | SEC-INPUT-001, SEC-INPUT-002, SEC-INPUT-003, SEC-ERR-001, SEC-ABUSE-001, SEC-INTEG-001, SEC-INTEG-002, SEC-CRYPTO-001, SEC-BASE-016, SEC-TM-003 |
| `backend` | no | `tests/integration/session-limit.test.ts`:8 | BE-ENG-001, SEC-AUTHN-001, SEC-AUTHZ-001, SEC-AUTHZ-002, SEC-AUTHZ-004, SEC-AUTHZ-005, SEC-INPUT-001, SEC-INPUT-002, SEC-INPUT-003, SEC-ERR-001, SEC-BIZ-001, SEC-BASE-005 |
| `planning` | yes | `docs/registers/tasks/TASK-028.json` | PLAN-007 |

**Trigger not raised.** These 30 do not apply, for that reason: REL-DEPLOY-003, REQ-ENG-003, UX-A11Y-001, AI-LLMSEC-011, ARC-DES-001, ARC-DES-008, CICD-PIPE-008, CICD-PIPE-009, CQ-QUAL-001, CQ-QUAL-003, FE-ENG-001, LEGAL-SALE-001, OBS-MON-001, OBS-MON-002, PERF-ENG-002, PERF-ENG-003, PERF-ENG-006, SEC-INPUT-004, SEC-CLIENT-001, SEC-ENV-002, SEC-BASE-002, SEC-BASE-003, SEC-BASE-013, SEC-BASE-014, SEC-BASE-015, SEC-SUPPLY-001, SEC-SUPPLY-003, UX-UI-002, UX-UI-003, UX-UI-004.

## Rules that apply, by area

253 of 456 mandatory rules apply.

| Area | Rules | No check | Reports only | Can block |
|---|---|---|---|---|
| authority and approval gates | 9 | 4 | 0 | 5 |
| classification vocabularies | 5 | 2 | 0 | 3 |
| definition of done | 7 | 6 | 1 | 0 |
| evidence and verification model | 13 | 7 | 0 | 6 |
| exceptions and waivers | 3 | 1 | 1 | 1 |
| operating principles | 17 | 10 | 4 | 3 |
| ssot registry | 4 | 3 | 0 | 1 |
| traceability model | 6 | 1 | 1 | 4 |
| architecture decision records | 1 | 1 | 0 | 0 |
| code review | 8 | 7 | 0 | 1 |
| independent verification | 2 | 1 | 0 | 1 |
| planning and work breakdown | 10 | 9 | 0 | 1 |
| release deployment and rollback | 1 | 0 | 1 | 0 |
| ai agent conduct and orchestration | 20 | 19 | 1 | 0 |
| ai llm and agent security | 10 | 10 | 0 | 0 |
| architecture and system design | 2 | 2 | 0 | 0 |
| backend engineering | 3 | 3 | 0 | 0 |
| code quality and maintainability | 4 | 3 | 1 | 0 |
| cost and provider management | 1 | 1 | 0 | 0 |
| database engineering | 3 | 3 | 0 | 0 |
| documentation | 4 | 2 | 0 | 2 |
| environments and infrastructure | 2 | 2 | 0 | 0 |
| legal and regulatory compliance | 4 | 3 | 1 | 0 |
| privacy and data protection | 7 | 7 | 0 | 0 |
| authentication and sessions | 6 | 6 | 0 | 0 |
| authorization and access control | 6 | 6 | 0 | 0 |
| input handling and injection | 3 | 2 | 1 | 0 |
| logging errors and abuse resistance | 7 | 6 | 1 | 0 |
| secrets cryptography and environments | 4 | 2 | 2 | 0 |
| security baseline | 4 | 4 | 0 | 0 |
| threat modeling | 8 | 6 | 1 | 1 |
| testing and quality assurance | 16 | 10 | 3 | 3 |
| claude code | 3 | 3 | 0 | 0 |
| github actions | 7 | 4 | 3 | 0 |
| nextjs | 13 | 4 | 8 | 1 |
| supabase postgresql | 17 | 6 | 11 | 0 |
| vercel | 13 | 9 | 4 | 0 |
| **All** | 253 | 175 | 45 | 33 |

"Can block" means that a linked check exists and can stop work. It may cover only part of its rule, and it was not run here.

## Every rule that applies

Result of every rule: not proven here.

### authority and approval gates

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| GOV-AUTH-004 | every-change | gateway control + validated record | before work starts | can block |
| GOV-AUTH-005 | removal | automatic check + owner approval | before done | no check |
| GOV-AUTH-007 | every-run | gateway control + owner approval | during the run | can block |
| GOV-AUTH-008 | data, auth | automatic check + owner approval | before done | no check |
| GOV-AUTH-010 | every-run | gateway control + validated record | before work starts | no check |
| GOV-AUTH-011 | every-change | gateway control + independent review | before done | can block |
| GOV-AUTH-012 | data, auth | owner approval + validated record | before design approval | can block |
| GOV-AUTH-013 | every-change | validated record | before work starts | can block |
| GOV-AUTH-014 | every-change | owner approval + gateway control | before work starts | no check |

### classification vocabularies

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| GOV-VOC-001 | every-change | validated record | before done | can block |
| GOV-VOC-002 | every-change | validated record | before done | can block |
| GOV-VOC-003 | every-change | independent review | before work starts | no check |
| GOV-VOC-004 | every-change | validated record | before done | can block |
| GOV-VOC-005 | every-change | gateway control + validated record | before done | no check |

### definition of done

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| GOV-DOD-001 | every-change | validated record + independent review | before done | no check |
| GOV-DOD-002 | every-change | validated record | before done | no check |
| GOV-DOD-003 | every-change | gateway control | before done | no check |
| GOV-DOD-004 | bug-fix | independent review | before done | no check |
| GOV-DOD-007 | every-change | independent review + executed test + owner approval | before done | no check |
| GOV-DOD-008 | every-change | validated record + independent review | before done | no check |
| GOV-DOD-009 | every-change | validated record + independent review | before done | reports only |

### evidence and verification model

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| GOV-EVID-001 | every-run | validated record + independent review | before done | can block |
| GOV-EVID-002 | every-run | validated record + independent review | before done | no check |
| GOV-EVID-003 | every-change | executed test + validated record | before done | can block |
| GOV-EVID-005 | every-run | validated record + independent review | before done | no check |
| GOV-EVID-006 | every-change | gateway control + validated record | before done | can block |
| GOV-EVID-007 | every-run | independent review + validated record | before done | no check |
| GOV-EVID-008 | every-run | validated record | before done | can block |
| GOV-EVID-010 | every-run | independent review | before done | no check |
| GOV-EVID-011 | every-run | independent review | before done | no check |
| GOV-EVID-013 | every-change | validated record | before done | can block |
| GOV-EVID-014 | every-change | validated record | before done | can block |
| GOV-EVID-015 | every-run | independent review | before done | no check |
| GOV-EVID-017 | every-run | independent review + validated record | during the run | no check |

### exceptions and waivers

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| GOV-EXC-001 | every-change | owner approval + validated record | before done | can block |
| GOV-EXC-002 | every-change | automatic check + validated record | before done | reports only |
| GOV-EXC-005 | every-change | automatic check | before done | no check |

### operating principles

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| GOV-PRIN-001 | every-run | independent review + validated record | before work starts | no check |
| GOV-PRIN-002 | every-run | automatic check + independent review | before done | can block |
| GOV-PRIN-003 | every-change | executed test + independent review | before done | reports only: the project's own CI |
| GOV-PRIN-004 | every-change | gateway control + validated record | during the run | can block |
| GOV-PRIN-007 | every-change | independent review + validated record | before done | no check |
| GOV-PRIN-008 | every-change | independent review | before done | no check |
| GOV-PRIN-009 | every-change | independent review + validated record | before design approval | no check |
| GOV-PRIN-010 | every-change | automatic check + independent review | before done | reports only |
| GOV-PRIN-011 | every-change | independent review + executed test | before done | reports only |
| GOV-PRIN-012 | auth, personal-data | independent review + executed test | before done | no check |
| GOV-PRIN-013 | every-run | gateway control | during the run | no check |
| GOV-PRIN-014 | every-run | automatic check + independent review | before done | reports only |
| GOV-PRIN-015 | every-run | independent review | before work starts | no check |
| GOV-PRIN-017 | every-run | gateway control + automatic check | during the run | can block |
| GOV-PRIN-018 | every-run | independent review | before done | no check |
| GOV-PRIN-019 | every-change | automatic check + independent review | before done | no check |
| GOV-PRIN-020 | every-run | validated record + independent review | before done | no check |

### ssot registry

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| GOV-SSOT-001 | every-change | independent review + validated record | before done | no check |
| GOV-SSOT-002 | every-change | independent review | before done | can block |
| GOV-SSOT-003 | every-change | independent review | before done | no check |
| GOV-SSOT-004 | every-change | independent review | before done | no check |

### traceability model

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| GOV-TRC-001 | every-change | validated record | before done | can block |
| GOV-TRC-002 | every-change | validated record | before done | can block |
| GOV-TRC-003 | every-change | validated record | before work starts | can block |
| GOV-TRC-004 | every-change | validated record | before done | no check |
| GOV-TRC-005 | every-change | validated record | before done | can block |
| GOV-TRC-007 | every-change | automatic check | before done | reports only |

### architecture decision records

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| ARC-ADR-004 | every-change | independent review | before done | no check |

### code review

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| CQ-REVIEW-001 | every-change | validated record | before done | no check |
| CQ-REVIEW-002 | every-change | gateway control | before done | no check |
| CQ-REVIEW-003 | every-change | independent review + validated record | before done | no check |
| CQ-REVIEW-004 | auth, personal-data | independent review + validated record + owner approval | before done | no check |
| CQ-REVIEW-006 | every-change | gateway control + validated record | before done | no check |
| CQ-REVIEW-007 | every-change | gateway control | before done | can block |
| CQ-REVIEW-008 | every-change | gateway control | before done | no check |
| CQ-REVIEW-009 | every-change | gateway control | before done | no check |

### independent verification

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| AI-VERIFY-001 | every-change | gateway control | before done | can block |
| AI-VERIFY-006 | every-run | validated record + independent review | before done | no check |

### planning and work breakdown

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| PLAN-001 | planning | validated record + independent review | before work starts | no check |
| PLAN-002 | planning | validated record + independent review | before work starts | no check |
| PLAN-003 | planning | validated record + independent review | before work starts | no check |
| PLAN-004 | every-change | validated record + independent review | before work starts | can block |
| PLAN-005 | planning | validated record | before work starts | no check |
| PLAN-006 | planning | validated record | before work starts | no check |
| PLAN-007 | planning | validated record + independent review (analysis complete, findings settled) | before work starts | no check |
| PLAN-008 | planning | validated record + independent review | before work starts | no check |
| PLAN-009 | planning | validated record | before work starts | no check |
| PLAN-011 | planning | validated record + independent review | before work starts | no check |

### release deployment and rollback

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| REL-DEPLOY-005 | data | executed test + independent review | before done | reports only |

### ai agent conduct and orchestration

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| AI-CONDUCT-001 | every-run | independent review + validated record | during the run | no check |
| AI-CONDUCT-002 | every-change | independent review + validated record | before done | no check |
| AI-CONDUCT-003 | every-change | validated record | before done | no check |
| AI-INSTR-003 | every-run | independent review + validated record | during the run | no check |
| AI-ORCH-001 | delegation | validated record | during the run | no check |
| AI-ORCH-002 | delegation | gateway control | during the run | no check |
| AI-ORCH-003 | every-change | gateway control + automatic check | during the run | reports only |
| AI-ORCH-004 | every-run | independent review + validated record | during the run | no check |
| AI-ORCH-005 | every-run | gateway control + validated record | during the run | no check |
| AI-ORCH-006 | every-run | independent review + validated record | during the run | no check |
| AI-ORCH-007 | delegation | validated record | during the run | no check |
| AI-ORCH-008 | every-run | gateway control + validated record | during the run | no check |
| AI-ORCH-009 | every-run | gateway control + validated record | before done | no check |
| AI-ORCH-010 | every-run | validated record | before done | no check |
| AI-ORCH-011 | every-run | gateway control + independent review | before work starts | no check |
| AI-ORCH-012 | every-run | gateway control | during the run | no check |
| AI-SPEND-001 | every-run | independent review + validated record | on a schedule | no check |
| AI-SPEND-002 | delegation | gateway control + validated record | during the run | no check |
| AI-SPEND-004 | every-run | gateway control | during the run | no check |
| AI-SPEND-005 | every-change | validated record + owner approval | on a schedule | no check |

### ai llm and agent security

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| AI-LLMSEC-001 | every-run | executed test + independent review | on a schedule | no check |
| AI-LLMSEC-002 | every-run | gateway control | during the run | no check |
| AI-LLMSEC-003 | every-run | gateway control + executed test | during the run | no check |
| AI-LLMSEC-004 | every-run | independent review + executed test | before done | no check |
| AI-LLMSEC-006 | every-run | independent review | during the run | no check |
| AI-LLMSEC-007 | delegation | validated record | during the run | no check |
| AI-LLMSEC-008 | every-run | gateway control | during the run | no check |
| AI-LLMSEC-009 | every-run | gateway control | during the run | no check |
| AI-LLMSEC-010 | every-change | owner approval + independent review | before work starts | no check |
| AI-LLMSEC-014 | every-run | gateway control | during the run | no check |

### architecture and system design

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| ARC-DES-011 | data, auth | validated record + independent review | before design approval | no check |
| ARC-DES-012 | data, integration, backend | independent review + validated record | before design approval | no check |

### backend engineering

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| BE-ENG-001 | backend | independent review (analysis complete, findings settled) | before done | no check |
| BE-ENG-003 | integration, backend | executed test + independent review | before done | no check |
| BE-ENG-004 | backend | executed test + independent review | before done | no check |

### code quality and maintainability

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| CQ-QUAL-002 | every-change | automatic check | before done | reports only: the project's own CI |
| CQ-QUAL-006 | every-change | independent review | before done | no check |
| CQ-DEBT-001 | every-change | validated record | before done | no check |
| CQ-DEBT-002 | every-change | independent review + validated record | before done | no check |

### cost and provider management

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| INF-COST-001 | integration | validated record + independent review | before done | no check |

### database engineering

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| DB-ENG-001 | data | independent review (analysis complete, findings settled) | before done | no check |
| DB-ENG-002 | data | independent review + automatic check (analysis complete, findings settled) | before done | no check |
| DB-ENG-005 | data | validated record + independent review | before design approval | no check |

### documentation

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| DOC-ENG-001 | every-change | automatic check | before done | no check |
| DOC-ENG-003 | every-change | validated record | before done | no check |
| DOC-ENG-004 | every-change | validated record | before done | can block |
| DOC-ENG-007 | every-change | validated record | before done | can block |

### environments and infrastructure

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| INF-ENV-002 | integration | independent review + validated record | before design approval | no check |
| INF-DR-001 | data | owner approval + validated record | before release | no check |

### legal and regulatory compliance

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| LEGAL-OBL-001 | personal-data | owner approval + validated record | before work starts | reports only |
| LEGAL-OBL-002 | personal-data | independent review | before done | no check |
| LEGAL-OBL-003 | personal-data | validated record + owner approval | before release | no check |
| LEGAL-DOC-001 | personal-data | independent review + owner approval (result must pass) | before release | no check |

### privacy and data protection

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| PRIV-DATA-001 | personal-data | independent review (result must pass) | before done | no check |
| PRIV-DATA-002 | personal-data | validated record + independent review | before done | no check |
| PRIV-DATA-003 | personal-data | validated record + executed test | before done | no check |
| PRIV-DATA-006 | personal-data | owner approval + validated record | before release | no check |
| PRIV-DATA-007 | personal-data | executed test + independent review | before done | no check |
| PRIV-DATA-008 | personal-data | executed test + independent review | before release | no check |
| PRIV-DATA-009 | personal-data | validated record + owner approval | before done | no check |

### authentication and sessions

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| SEC-AUTHN-001 | data, auth, backend | executed test + automatic check (result must pass) | before done | no check |
| SEC-AUTHN-002 | auth | executed test (result must pass) | before done | no check |
| SEC-AUTHN-003 | auth | executed test + independent review (result must pass) | before done | no check |
| SEC-AUTHN-004 | auth | executed test (result must pass) | before done | no check |
| SEC-SESS-001 | auth | executed test (result must pass) | before done | no check |
| SEC-SESS-002 | auth | executed test + independent review (result must pass) | before done | no check |

### authorization and access control

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| SEC-AUTHZ-001 | data, auth, backend | executed test + independent review (result must pass) | before done | no check |
| SEC-AUTHZ-002 | data, auth, backend | executed test (result must pass) | before done | no check |
| SEC-AUTHZ-003 | data, auth, integration | independent review + automatic check + owner approval | before done | no check |
| SEC-AUTHZ-004 | data, auth, backend | executed test (result must pass) | before done | no check |
| SEC-AUTHZ-005 | data, auth, backend | independent review + executed test + owner approval (result must pass) | before done | no check |
| SEC-AUTHZ-006 | data, auth, personal-data | automatic check + executed test (result must pass) | before done | no check |

### input handling and injection

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| SEC-INPUT-001 | data, integration, backend | executed test + independent review (result must pass) | before done | no check |
| SEC-INPUT-002 | data, integration, backend | automatic check + executed test (result must pass) | before done | reports only |
| SEC-INPUT-003 | integration, backend | executed test (result must pass) | before done | no check |

### logging errors and abuse resistance

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| SEC-LOG-001 | every-change | automatic check + executed test + independent review | before done | reports only |
| SEC-LOG-002 | auth, personal-data | independent review + executed test (result must pass) | before done | no check |
| SEC-ERR-001 | data, integration, backend | executed test + independent review (result must pass) | before done | no check |
| SEC-ABUSE-001 | auth, integration | executed test (result must pass) | before done | no check |
| SEC-BIZ-001 | backend | executed test + independent review (result must pass) | before done | no check |
| SEC-INTEG-001 | integration | executed test + independent review (result must pass) | before done | no check |
| SEC-INTEG-002 | integration | independent review + executed test (result must pass) | before done | no check |

### secrets cryptography and environments

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| SEC-SECRETS-001 | every-change | automatic check | before done | reports only |
| SEC-SECRETS-002 | every-change | automatic check (result must pass) | before done | reports only |
| SEC-ENV-001 | integration | validated record + automatic check + independent review | before done | no check |
| SEC-CRYPTO-001 | data, auth, personal-data, integration | independent review + automatic check (result must pass) | before done | no check |

### security baseline

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| SEC-BASE-004 | data | independent review + executed test (result must pass) | before release | no check |
| SEC-BASE-005 | auth, personal-data, backend | independent review + executed test (result must pass) | before done | no check |
| SEC-BASE-011 | data, auth | independent review + validated record (analysis complete, findings settled) | before done | no check |
| SEC-BASE-016 | auth, integration | independent review (analysis complete, findings settled) | before design approval | no check |

### threat modeling

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| SEC-TM-001 | auth, personal-data, integration | independent review + validated record | before design approval | no check |
| SEC-TM-002 | auth, personal-data, integration | validated record + independent review | before design approval | no check |
| SEC-TM-003 | auth, personal-data, integration | independent review (analysis complete, findings settled) | before design approval | no check |
| SEC-TM-004 | auth, personal-data, integration | validated record + owner approval | before design approval | no check |
| SEC-TM-005 | auth, personal-data, integration | executed test + validated record | before done | no check |
| SEC-TM-006 | auth, personal-data, integration | independent review + validated record | before design approval | no check |
| SEC-TM-009 | auth, personal-data, integration | owner approval + validated record | before design approval | reports only |
| SEC-TM-010 | auth, personal-data | validated record + independent review | before design approval | can block |

### testing and quality assurance

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| QA-STRAT-003 | every-change | executed test + validated record | before done | reports only: the project's own CI |
| QA-STRAT-004 | every-change | independent review + automatic check | before done | reports only |
| QA-STRAT-005 | every-change | independent review | before done | no check |
| QA-STRAT-006 | every-change | gateway control + automatic check | during the run | no check |
| QA-STRAT-007 | bug-fix | executed test + gateway control | before done | can block |
| QA-STRAT-009 | every-change | validated record | before done | can block |
| QA-STRAT-010 | every-change | automatic check + validated record | before done | reports only |
| QA-STRAT-012 | every-change | independent review | before done | no check |
| QA-CASE-001 | every-change | validated record | before done | can block |
| QA-CASE-002 | every-change | validated record + independent review | before done | no check |
| QA-PERM-001 | data, auth | executed test + validated record | before done | no check |
| QA-JRN-001 | auth | executed test + validated record | before done | no check |
| QA-SEC-001 | auth, personal-data | executed test + validated record | before done | no check |
| QA-DATA-001 | data | executed test | before done | no check |
| QA-API-001 | integration | executed test + validated record | before done | no check |
| QA-DEF-001 | every-change | validated record | before done | no check |

### claude code

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| AI-CLAUDE-001 | stack:claude-code | automatic check | on a schedule | no check |
| AI-CLAUDE-002 | stack:claude-code | automatic check | during the run | no check |
| AI-CLAUDE-004 | stack:claude-code | validated record | on a schedule | no check |

### github actions

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| CICD-GHA-001 | stack:github-actions | automatic check | before done | no check |
| CICD-GHA-002 | stack:github-actions | automatic check | before done | reports only |
| CICD-GHA-003 | stack:github-actions | automatic check | before done | no check |
| CICD-GHA-004 | stack:github-actions | automatic check | before done | no check |
| CICD-GHA-006 | stack:github-actions | automatic check | before done | no check |
| CICD-GHA-007 | stack:github-actions | automatic check | before done | reports only |
| CICD-GHA-008 | stack:github-actions | automatic check | before done | reports only: the project's own CI |

### nextjs

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| FE-NEXT-001 | stack:nextjs | automatic check + independent review | before done | reports only: the project's own CI |
| FE-NEXT-003 | stack:nextjs | automatic check | before done | reports only: the project's own CI |
| SEC-NEXT-001 | stack:nextjs | executed test + independent review | before done | reports only: the project's own CI |
| SEC-NEXT-002 | stack:nextjs | executed test + automatic check | before done | no check |
| SEC-NEXT-003 | stack:nextjs | automatic check | before done | reports only |
| SEC-NEXT-005 | stack:nextjs | independent review + executed test | before done | no check |
| SEC-NEXT-006 | stack:nextjs | executed test + independent review | before done | no check |
| SEC-NEXT-007 | stack:nextjs | automatic check + executed test | before done | reports only |
| SEC-NEXT-008 | stack:nextjs | automatic check | before done | reports only: the project's own CI |
| SEC-NEXT-009 | stack:nextjs | automatic check | before done | reports only |
| SEC-NEXT-010 | stack:nextjs | automatic check | before done | reports only |
| SEC-NEXT-011 | stack:nextjs | automatic check | before done | no check |
| QA-NEXT-001 | stack:nextjs | executed test | before done | can block |

### supabase postgresql

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| SEC-SUPA-001 | stack:supabase | automatic check | before done | reports only |
| SEC-SUPA-002 | stack:supabase | executed test + automatic check | before done | reports only |
| SEC-SUPA-003 | stack:supabase | automatic check + independent review | before done | reports only |
| SEC-SUPA-004 | stack:supabase | automatic check | before done | reports only |
| SEC-SUPA-005 | stack:supabase | automatic check + independent review | before done | reports only |
| SEC-SUPA-006 | stack:supabase | automatic check + executed test | before done | reports only |
| SEC-SUPA-007 | stack:supabase | automatic check | before done | reports only |
| SEC-SUPA-008 | stack:supabase | independent review + executed test | before done | no check |
| SEC-SUPA-009 | stack:supabase | independent review + executed test | before done | no check |
| SEC-SUPA-010 | stack:supabase | automatic check + independent review | before done | reports only |
| SEC-SUPA-011 | stack:supabase | automatic check | before done | reports only |
| SEC-SUPA-012 | stack:supabase | validated record + independent review | before done | no check |
| SEC-SUPA-013 | stack:supabase | executed test + validated record | before release | no check |
| DB-SUPA-001 | stack:supabase | independent review + executed test | before done | no check |
| DB-SUPA-002 | stack:supabase | independent review + automatic check | before done | reports only |
| QA-SUPA-001 | stack:supabase | executed test | before done | reports only: the project's own CI |
| INF-SUPA-001 | stack:supabase | automatic check | on a schedule | no check |

### vercel

| Rule | Raised by | Proof needed | Due | Linked check |
|---|---|---|---|---|
| REL-VERCEL-001 | stack:vercel | automatic check + owner approval | before release | reports only |
| REL-VERCEL-002 | stack:vercel | validated record | before release | no check |
| REL-VERCEL-003 | stack:vercel | validated record + owner approval | before release | no check |
| SEC-VERCEL-001 | stack:vercel | automatic check + independent review | before done | reports only |
| SEC-VERCEL-002 | stack:vercel | executed test + validated record | before done | no check |
| SEC-VERCEL-003 | stack:vercel | automatic check + validated record | before done | reports only |
| SEC-VERCEL-004 | stack:vercel | automatic check + executed test | before done | reports only |
| SEC-VERCEL-005 | stack:vercel | automatic check | before done | no check |
| OBS-VERCEL-001 | stack:vercel | validated record + independent review | before design approval | no check |
| OBS-VERCEL-002 | stack:vercel | executed test + independent review | before done | no check |
| INF-VERCEL-001 | stack:vercel | validated record + independent review | before done | no check |
| INF-VERCEL-002 | stack:vercel | validated record + automatic check | before done | no check |
| INF-VERCEL-003 | stack:vercel | validated record | before done | no check |
