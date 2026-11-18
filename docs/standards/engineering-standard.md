# Engineering standard: mesa-de-ayuda (DOC-ENG-001)

The knowledge base has no Next.js profile yet, so the TypeScript and Next.js conventions for this repository are recorded here. The Supabase / PostgreSQL profile (K060) and the Vercel profile (K064) apply as written. The generated `AGENTS.md` and `CLAUDE.md` carry the global rules.

## 1. TypeScript

- `strict: true` stays on in `tsconfig.json`. Turning it off, `@ts-ignore` and `@ts-expect-error` without a written reason are not allowed.
- `any` is not used. Use `unknown` and narrow it with zod.
- Exported functions have explicit return types when the type is not obvious from a single return.

## 2. Server-only code

- Everything that touches secrets, the database with the service key, SMTP, signing or token hashing lives under `src/server/**`.
- ESLint forbids importing `src/server` from `src/components` and `src/lib`.
- `SUPABASE_SERVICE_ROLE_KEY` and every other secret is read only in `src/server/**`. Client components never import from `src/server`.
- `npm run check:keys` runs after `next build` and fails when a client bundle contains the service key's name or value (K060 CHK-SERVICE-KEY-CLIENT).
- Only `NEXT_PUBLIC_*` names may reach the browser, and only public values (URL, anon key, Turnstile site key).

## 3. Validation at every boundary

- Every route handler, server action, cron entry and form parses its input with a zod schema before using it. Unparsed `request.json()` is never passed on.
- The field bounds in the design are enforced in the schema, and again by database constraints.
- Environment variables are parsed once, with zod, in one module under `src/server`.
- Over-limit or malformed input gets a 422 and creates nothing.

## 4. Rendering

- `dangerouslySetInnerHTML` is not used anywhere. ESLint reports it as an error (`react/no-danger`).
- User text (subject, message, name) is always rendered as a React text child.
- Links built from user data are not rendered as `href` unless the scheme is `https:` or `mailto:`.

## 5. Personal data (rule 7)

- No name, email, phone or case text in URLs, logs, notifications to the owner, or the audit trail.
- Logs and notifications name the ticket number and the source only.
- The case token travels only in the URL fragment and in request bodies, never in a path or query string.
- Case pages send `Referrer-Policy: no-referrer`, `Cache-Control: no-store` and `X-Robots-Tag: noindex`.

## 6. Language and naming

- All interface text and all email text are in Spanish. Code, identifiers, comments, commit messages and these documents are in English.
- Files and folders: `kebab-case`. React components: `PascalCase` exports, one per file. Functions and variables: `camelCase`. Constants: `UPPER_SNAKE_CASE`. Types and zod schemas: `PascalCase` type, `camelCaseSchema` schema.
- Database objects: `snake_case`, plural tables, migration files `YYYYMMDDHHMMSS_name.sql`. An applied migration is never edited; a new file corrects it.
- Test files: `*.test.ts` under `tests/unit` (pure logic) and `tests/integration` (database and routes).

## 7. Structure

```
src/app/            routes and pages (App Router)
src/components/     UI components (shadcn components in components/ui)
src/lib/            code safe for both server and client
src/server/         server-only modules
supabase/           config, migrations, database tests
tests/              unit and integration tests
scripts/            repository checks
docs/               design, standards, security, registers
```

## 8. Gate

`npm run check` runs lint, typecheck, tests, build and `check:keys`. It must pass before every commit that changes code, and in CI on every pull request. gitleaks runs on staged files before each commit. Test results are never claimed without running them.
