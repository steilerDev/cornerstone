---
name: jest-speed-specs
description: Hazards when speeding up the Jest suite — ts-jest transpile-only form, files only ts-jest type-checked, setupTests import graph vs unstable_mockModule, fastify getPluginName scan, test-mode DB template
metadata:
  type: project
---

Learned speccing #2431 (Jest shards 12-18 min).

- **ts-jest transpile-only, non-deprecated form**: put `isolatedModules: true` inside each transform's inline
  `tsconfig` object (ts-jest 29.4 reads `parsedTsConfig.options.isolatedModules`); the ts-jest-level option warns.
  With an inline object ts-jest does `findConfigFile(rootDir)` and the repo root has no `tsconfig.json`, so base
  options are not inherited. `tsconfig.base.json` already has `isolatedModules: true`, so `tsc` guarantees the code
  is transpile-safe.
- **Files only ts-jest type-checked**: root `__mocks__/*.ts` (konva stubs) are in no workspace tsconfig; turning
  diagnostics off loses their only type check. Shared tests are checked by `npm run build -w shared` (plain `tsc`),
  server/client by `tsc --noEmit` (both include `src/**`). Don't add a `tsconfig.json` inside `__mocks__/` — Jest's
  haste map treats any file there as a manual mock.
- **setupTests import graph**: anything `server/src/test/setupTests.ts` imports is linked before a test's
  `jest.unstable_mockModule` runs, so it keeps the real module (e.g. `backupDatabase.failureModes.test.ts` mocks
  `better-sqlite3`). Keep test hooks wired from setup in import-free modules; pass builders in from the caller.
- **fastify `getPluginName`**: an unnamed plugin (no `Symbol.for('fastify.display-name')`) makes fastify scan
  `require.cache` twice per register — cheap in production, slow under Jest's registry proxy. All route files export
  `export default async function xRoutes`, so display name = `fn.name` reproduces the production name exactly.
- **Count call sites by matching the pattern, not by subtraction**: I specced 63 wrapped `register` calls as
  69 minus 6 fp plugins and forgot dbPlugin and 4 `@fastify/*` registrations; the real number was 58. Grep the
  exact pattern (`app.register\(\w+Routes`) before stating a number a guard test will pin.
- Module-level test hooks reset on `jest.resetModules()` (new module instance) — the fallback must be the normal path.
