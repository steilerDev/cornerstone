---
name: story-2394-api-tokens
description: #2394 API access (personal tokens) E2E - POM API, lock/cleanup rule, cookie-less request pattern, no-Docker local run recipe
metadata:
  type: project
---

Spec `e2e/tests/profile/api-tokens.spec.ts`; POM additions in `ProfilePage` (`apiSection`, `newTokenButton`, `createToken`, `revokeApiToken` (the DAV one is `revokeToken`), `apiTokenRow(name)`, `deleteApiTokensStartingWith`, `mockApiTokenList`, `mockApiToken`).

- Real-token tests sit in `{ lock: 'admin-api-tokens' }`; afterEach deletes only tokens named with the test's `testPrefix`. Mocked/layout tests stay outside the lock.
- Secret use: `playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders })`. Never log the secret.
- The empty-state "New token" button has no test id; `newTokenButton` is a role locator in `account-api`.
- Mobile/tablet projects only run `@responsive`-tagged tests: a bracket in the title is not enough.

**Local run without Docker/Playwright image (worked 2026-12-06)**: copy the worktree to /tmp (no node_modules/.git/wiki/.claude/docs), build `node_modules` as a real dir of symlinks to the worktree's entries but with `@cornerstone/*` pointing at the copy (else the server compiles against the worktree's stale `shared/dist`), `npm run build`, start `node server/dist/server.js` (PORT, SECURE_COOKIES=false, AUTH_RATE_LIMIT_MAX=1000, fresh DATABASE_URL), and use a scratch config in `e2e/` that extends the base with `globalSetup: undefined`, `video: 'off'` (no ffmpeg), `defaultBrowserType: 'chromium'` and `launchOptions { executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] }` on every project. Auth-setup needs a fresh DB each run. `pkill -f` patterns must not match your own command line (use `[n]ode`, and a separate Bash call).
