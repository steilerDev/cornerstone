---
name: sandbox-visual-check-recipe
description: How to build, seed and screenshot the app in the sandbox with /usr/bin/chromium (copy tree, node_modules symlink farm, seed script, login rate limit)
metadata:
  type: reference
---

Recipe that worked (2026-12-06, #2391/#2392 visual check):

- Copy the worktree to /tmp (tar, exclude node_modules/.git/wiki/docs/e2e). Do NOT symlink `node_modules` whole: `@cornerstone/*` would resolve into the deps copy. Build a real `node_modules` dir of symlinks to each entry of the deps `node_modules`, except `@cornerstone`, which links to the copy's own client/server/shared. Also link `client/node_modules/nanoid`. `npm run build` then takes about 3 minutes.
- Server env: `PORT`, `DATABASE_URL`, `SECURE_COOKIES=false`, `BACKUP_DIR` outside the data dir (config validation fails otherwise), `AUTH_RATE_LIMIT_MAX=1000` (default 20 per 15 min; one login per screenshot context hits 429).
- Seed via `/api/auth/setup`, then API calls with a cookie. Photo upload multipart: put `entityType`/`entityId`/`areaId` fields BEFORE the file. Delivery `materials` is a string array; issue severity is low|medium|high|critical.
- Home shows the set-up checklist on a fresh DB: click "Skip setup" once per user.
- Playwright: `chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--no-proxy-server'] })`; use `waitUntil: 'load'` (networkidle aborts). Task diary tab: `/project/work-items/:id?tab=diary`; entries sit behind a collapsed "Other entries" disclosure unless the task has the vendor.
- No PIL/`file` in the sandbox; compare PNGs with `cmp` and header sizes.

Running specs locally without testcontainers (worked 2026-12-06):

- Temporary `e2e/playwright.local.config.ts` (delete afterwards): no globalSetup, `launchOptions.executablePath: '/usr/bin/chromium'` with `--no-sandbox --no-proxy-server`, `baseURL` of the local server, desktop project with `storageState: 'test-results/.auth/admin.json'`. Run `auth.setup.ts` once against a fresh DB (the setup page only exists once), then drop the dependency. Tablet and phone can be emulated as chromium projects with 810 and 390 px viewports (not webkit).
- Specs using `isolatedUser` also need `APP_BASE_URL=<server>` in the environment (the fixture reads it directly).
- `expect.poll(...)`: never compute the expected value eagerly in the call arguments after a `setViewportSize`; pass a function, or it reads the pre-resize layout.
- Mutation check: run the new specs against an `origin/beta` build; they must fail there.

Docs screenshot spec (`e2e/tests/screenshots/capture-docs-screenshots.spec.ts`, 2026-12-07):

- `release.yml` has no `continue-on-error` on the `docs-screenshots` step and `docs-deploy` needs that job, so one failing shot blocks the docs deployment. Every shot goes through `shot()` (try/catch + deadline, annotation `screenshot-not-captured`); keep new shots on it. On the release-docs branch `docs/static/img/screenshots` holds NO committed images, so a skipped shot is a missing image on the published docs, not a kept one: check the warnings after a run. A `test.skip` inside a shot must be rethrown (message starts "Test is skipped").
- The describe is serial: `beforeAll` seeds once, and it uses the FIRST test's storage state. Keep the unauthenticated Login test last, or the seeds run without a session (all POSTs 401).
- `DOCS_SCREENSHOTS_DIR` redirects the output for local runs; default is `docs/static/img/screenshots`.
- Seed dates relative to today (`isoOffset`), or the pages show "Late 269 d" badges. Paperless library mock titles end in a random token: strip it, and answer the thumbnail route with a neutral PNG (the mock's own thumbnail is neon green).
- Seeds drifted from the API before (ids are UUID strings and answers are wrapped: `{ budgetCategory }`, `{ budgetSource }`, `{ vendor }`, `{ invoice }`, `{ subsidyProgram }`; grants take `reductionType`/`reductionValue`/`categoryIds`/`items`). When a shot skips with "No ... available", check the seed's response shape first.
