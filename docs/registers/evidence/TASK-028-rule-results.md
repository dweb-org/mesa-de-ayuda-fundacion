# TASK-028: open points and results of the marked rules (GOV-DOD-007 to GOV-DOD-009)

This is the results file of the task: every result other than PASSED is here, with its reason. The change makes the forged cookie of one test always different from the signed one. The answers are the author's proposal. A reviewer who is not the author confirms or rejects each one.

## Report of applicable rules

[The report](TASK-028-rule-report.md) was made at commit `3dbcf85756a4ec53225c5b2763baed01b4a3a0d8`, when the records of this task were not committed yet, with the harness at D-130 and this command. It finished with exit code 0.

    python3 -I ~/code/personal/GLOBAL_ENGINEERING_HARNESS/kb/tools/rule_report.py . --base origin/main --trigger bug-fix --trigger delegation

| Open point | Answer |
|---|---|
| Technologies "covered by" another profile | Confirmed: scripts and tests of a Next.js and Supabase project |
| Unknown file type `.heic` | Picture files for tests. They need no profile |
| Path that no pattern explains | An approval record. It needs no other trigger |
| Triggers that files cannot show | Declared: `bug-fix`, `delegation` (the reviewer is a separate agent) |

## Passed

| Rule | Evidence |
|---|---|
| SEC-SECRETS-002 | Gitleaks on the branch: no leaks |

## Does not apply

62 rules, by the row of the report that raised them. A rule in several rows is left out for every one of them.

| Row | Reason | Rules left out |
|---|---|---|
| `data` | No database, query or stored data changes. The test uses the same helpers as before | DB-ENG-001, DB-ENG-002, SEC-AUTHN-001, SEC-AUTHZ-001, SEC-AUTHZ-002, SEC-AUTHZ-004, SEC-AUTHZ-005, SEC-AUTHZ-006, SEC-INPUT-001, SEC-INPUT-002, SEC-ERR-001, SEC-CRYPTO-001, SEC-BASE-004, SEC-BASE-011 |
| `auth` | The test checks the sign-in session, but the sign-in code, the session limits, the permissions and every assertion stay the same. Only the value of one forged cookie in the test changes. **Only the owner can rule it out** | SEC-AUTHN-001, SEC-AUTHN-002, SEC-AUTHN-003, SEC-AUTHN-004, SEC-SESS-001, SEC-SESS-002, SEC-AUTHZ-001, SEC-AUTHZ-002, SEC-AUTHZ-004, SEC-AUTHZ-005, SEC-AUTHZ-006, SEC-LOG-002, SEC-ABUSE-001, SEC-CRYPTO-001, SEC-BASE-005, SEC-BASE-011, SEC-BASE-016, SEC-TM-003 |
| `personal-data` | No personal data. The test uses made-up accounts, as before | LEGAL-DOC-001, PRIV-DATA-001, SEC-AUTHZ-006, SEC-LOG-002, SEC-CRYPTO-001, SEC-BASE-005, SEC-TM-003 |
| `integration` | No connected service changes. The path contains the word | SEC-INPUT-001, SEC-INPUT-002, SEC-INPUT-003, SEC-ERR-001, SEC-ABUSE-001, SEC-INTEG-001, SEC-INTEG-002, SEC-CRYPTO-001, SEC-BASE-016, SEC-TM-003 |
| `backend` | No server code changes | BE-ENG-001, SEC-AUTHN-001, SEC-AUTHZ-001, SEC-AUTHZ-002, SEC-AUTHZ-004, SEC-AUTHZ-005, SEC-INPUT-001, SEC-INPUT-002, SEC-INPUT-003, SEC-ERR-001, SEC-BIZ-001, SEC-BASE-005 |
| `planning` | PLAN-007: one task record. No new plan | PLAN-007 |
| Trigger not raised | That is the reason | REL-DEPLOY-003, REQ-ENG-003, UX-A11Y-001, AI-LLMSEC-011, ARC-DES-001, ARC-DES-008, CICD-PIPE-008, CICD-PIPE-009, CQ-QUAL-001, CQ-QUAL-003, FE-ENG-001, LEGAL-SALE-001, OBS-MON-001, OBS-MON-002, PERF-ENG-002, PERF-ENG-003, PERF-ENG-006, SEC-INPUT-004, SEC-CLIENT-001, SEC-ENV-002, SEC-BASE-002, SEC-BASE-003, SEC-BASE-013, SEC-BASE-014, SEC-BASE-015, SEC-SUPPLY-001, SEC-SUPPLY-003, UX-UI-002, UX-UI-003, UX-UI-004 |

## Open

No rule is FAILED, NOT_RUN, BLOCKED, INCONCLUSIVE or PROOF_NOT_AVAILABLE, and none is due later.
