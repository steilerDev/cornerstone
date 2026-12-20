---
name: story-2421-oauth-server-route-tests
description: Story #2421 OAuth server route/auth-hook tests - jest OOM recipe, oauthFlow helper (probe app, stub auth app, seedAccessToken), unique-IP rule, AJV leniency, dead branches
metadata:
  type: project
---

- **Jest worker OOMs here (default ~2 GB heap, even existing suites)**: run `node --experimental-vm-modules --max-old-space-size=6000 node_modules/.bin/jest -i <file>`; plain `npx jest` dies with "Jest worker ran out of memory".
- `server/src/test-helpers/oauthFlow.ts` is the shared harness: `startOAuthApp(env)` (full app, `undefined` env value unsets), `startProbeApp(env)` (config+auth+oauth routes only, probe `GET /api/users/me` reports authMethod/oauth, captures logs, fake-timer safe), `startStubAuthApp()` (consent/grants routes behind a stub auth hook, reaches defensive checks), `seedAccessToken`, `runOAuthFlow`/`obtainAuthorizationCode`.
- Rate limits key on IP: every helper call uses `nextIp()`; limit tests pin a fixed `remoteAddress`. The failed-credential limiter and per-route limits are then independent per test.
- Register default `grant_types` is `['authorization_code']` (RFC 7591), not both grants. App-wide AJV strips extra body props and coerces scalar to array, so consent-body "extra property" is 200, not 400.
- A validated token records `last_used_at` even when the policy refuses it, so DB snapshots for refusal loops must blank `last_used_at`.
- `countFailedCredential`: `isAllowed` is only true for an allow-list, so `exceeded:false` branch in auth.ts is dead; routes/oauth*.ts `routeOptions?.`/`!activation.active` arms are dead behind the onRequest hook / requireMcpActive.
- Existing `auth.test.ts` enumerates non-/api routes (`NON_API_ROUTE_ALLOWLIST`) and fails until `/oauth/*` and `/.well-known/oauth-*` are added there (not covered by C7).
