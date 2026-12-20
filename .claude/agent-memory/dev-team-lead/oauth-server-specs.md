---
name: oauth-server-specs
description: Hazards found when specifying the OAuth authorization server (#2421) — SPA fallback vs inactive 404, pinned session-only inventory, ErrorCode→errors.json, config toEqual tests, AC vs contract conflicts
metadata:
  type: project
---

Hazards found at spec time for #2421 (ADR-043), reusable for any story that adds non-/api routes,
new ErrorCodes or a new env var:

1. **"Answers 404 when off" needs the route registered.** In production the not-found handler serves
   `index.html` (200) for any non-/api path without a file extension (`/.well-known/oauth-*`,
   `/oauth/authorize`). Register the routes always and answer 404 from a context `onRequest` hook.
2. **Under /api, the auth hook runs first.** `auth.apiToken.test.ts` loops every SESSION_ONLY route
   expecting 401 without credentials and 403 with a `cst_` token. A 404-when-off check on an /api route
   must be a `preHandler` (after auth), or that untouched test fails.
3. **`apiTokenPolicy.test.ts` pins the session-only inventory** ("holds exactly the expected
   session-only routes") and `test-helpers/apiTokenRoutes.ts` must list every /api route. Any new
   session-only /api route edits both — an "existing auth tests unmodified" AC cannot hold literally.
4. **A new `ErrorCode` forces client locale edits.** `client/src/i18n/errorCodes.coverage.test.ts`
   needs every code in en and de `errors.json` — a "backend-only" story still needs
   frontend-developer (en) and translator (de). Copy must not name env vars (`envNames.test.ts`).
5. **New `AppConfig` field:** `config.test.ts` asserts `loadConfig()` with exact `toEqual` 4×, and
   ~7 service tests build typed `AppConfig` fixtures. An optional field that is `undefined` when the
   env var is unset passes both untouched (`toEqual` ignores undefined props).
6. **AC vs wiki contract conflicts were many (9).** List each with a default resolution (prefer the
   one that matches the RFC) and route to PO/architect before implementation.

7. **Second pinned inventory: `server/src/plugins/auth.test.ts` `NON_API_ROUTE_ALLOWLIST`.**
   Every route outside `/api/` must be listed there (exact paths, not a prefix, so a later
   route is not auto-allowed). I missed it at spec time; QA hit it as a failure.
8. **Activation fixed per boot → capture it once at plugin registration.** Per-handler
   `if (!activation.active)` checks behind an onRequest/preHandler 404 are dead branches that
   pull new files under 95% branch coverage. Also: a fixed-description error class makes
   `description !== undefined` spreads dead (JSON drops undefined keys anyway).

9. **A new migration / new credential table touches the backup code (CI-only failures).**
   Backup tests assume "the last migration creates `api_tokens`" (drop table + delete last
   `_migrations` row, SQLITE_FULL patch regex), `AppError.test.ts` pins the subclass count, and
   the "wipe the middle 16 KiB" damage fixture moves onto `sqlite_master` when the schema grows
   (SQLITE_CORRUPT on every read → classified `invalid`, not `damaged`). And a new token table
   must join `removeCredentials` in `backupDatabase.ts` (uploads drop all tokens, ADR-042 §6).
   Grep `backupDatabase.ts`, `backupArchives.ts`, `at(-1)`, `MAX(name)` at spec time.

**Why:** all were invisible from the ADR and found only by reading the tests and app.ts.
**How to apply:** check them on any story that adds protocol routes, ErrorCodes or config.
Related: [[unmodified-tests-constraint]], [[api-token-specs]], [[account-provisioning-hazards]].
