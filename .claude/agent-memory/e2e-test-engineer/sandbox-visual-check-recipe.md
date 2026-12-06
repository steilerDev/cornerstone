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
