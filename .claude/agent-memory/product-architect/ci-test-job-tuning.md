---
name: ci-test-job-tuning
description: How the CI Jest test job is sized and balanced — duration-packed shards, 2 workers on 2-core runners, no testTimeout override, how to diagnose a slow shard, and what hardcodes the shard count (nothing)
metadata:
  type: project
---

# CI Jest shard tuning (settled on PR #2114, #2078)

**Current shape (since #2431 / PR #2435):** 6 shards x `--maxWorkers=2`, Node heap 4096 MB (was 6144),
ts-jest transpile-only. Test jobs 204-334 s ("Run tests" 156-277 s, so a shard's test budget is ~4.5 min),
no `--testTimeout` override (Jest's default 5 s). Before #2431 (run 48505991009) Test jobs took 589-890 s. Shards are packed by recorded per-file runtime
(`scripts/jest-shard-sequencer.mjs` + `scripts/jest-timings.json`, refreshed with
`node scripts/update-jest-timings.mjs <run-id>`), not Jest's default path hash.

**Why:**

- The path-hash split ignored runtime; with runtime packing, **shard count is a real lever** again
  — total worker-time / (2 x shards) predicts per-shard test time well. A single file still can't
  be split across shards, so keep every file well under a shard's budget.
- `ubuntu-latest` has 4 vCPUs but only 2 physical cores — stay at 2 workers. #2431 A/B:
  E1 run 50671570166 (2 workers / 6144 MB): green, Test jobs 204-334 s, steps 1204 s total; Quality Gates
  done 6 min 5 s after run start, tied between the slowest shard and Docker -> E2E smoke.
  E2 run 50672269731 (3 workers / 4096 MB): Test jobs 175-284 s (steps 1078 s, ~10% less), no OOM, but a
  timing-sensitive test failed under the load, and Quality Gates gained nothing (Static Analysis and
  Docker -> E2E smoke bound it at ~6 min). Shards are no longer the critical path, so more Jest
  parallelism buys nothing until those jobs get faster. (Older run 36722807521 had 3 workers ~2x slower
  per file — that was before the nwsapi fix and transpile-only.)
- `scripts/jest-timings.json` total weight fell from ~7833 to ~2370 worker-seconds with #2431.
- `--coverage` costs ~0.3% (A/B on WorkItemPicker) — not worth optimising.
- The earlier "CI runner is ~1.8x slower than the dev box", "contention", and 60-240 s timeout
  stopgaps were all built on a misdiagnosis: the picker-family suites were slow because of an
  nwsapi 2.2.27 bug (`:modal` recursion, ~281 ms per floating-ui positioning check), fixed in
  2.2.28. See the qa-integration-tester note `pr2070-searchpicker-dropdown-timeout.md`.

**How to apply:**

- **Profile a slow test file before touching CI knobs:** `node --cpu-prof --cpu-prof-dir=<dir>
--experimental-vm-modules node_modules/.bin/jest <file> -i` and tally self-time by package.
- **Diagnose a shard by its timeline**: `gh api repos/<r>/actions/jobs/<id>/logs`, compare the last
  `PASS` timestamp against the slow suite's to see whether one file is the critical path.
- A test needing more than the 5 s default is a performance bug to find, not a timeout to raise.
  If a raise is ever justified, `testTimeout` must be top-level in `jest.config.ts` (or the
  `--testTimeout` CLI flag) — `projects[].testTimeout` is silently ignored by jest-circus.

**Nothing hardcodes the shard count**, verified: rulesets require only `Quality Gates`,
`E2E Gates`, `Require head branch == beta` (never per-shard names); `merge-coverage.mjs` globs
`*.json`; `download-artifact` uses `coverage-shard-*`; `quality-gates` reads `needs.test.result`,
which aggregates a matrix. `coverage-report` is **not** in the `quality-gates` needs list, so
coverage is informational and non-gating.

See also [[recurring-patterns]].

## Playwright E2E shards (2026-10-19, run 39268986051)

- `--shard=n/N` splits the **project-ordered** list by test **count**: desktop (Chromium, ~1.2s/test)
  filled the early shards, WebKit tablet/mobile (~3.2s/test) the late ones -> 3.5m vs 10m. Fix:
  matrix `include` of `{project, shardIndex, shardTotal}` with `--project` (desktop 4, tablet 6,
  mobile 6), proportional to per-project wall time. Per-test durations parse from the `list`
  reporter lines in job logs (`[project] › file:line … (1.4s)`).
- A "timed-out shard with passing tests" was **not** the tests: setup-node's npm cache restore hit
  "Egress is over the account limit" and @actions/cache then held the step until its 10-min segment
  timer fired. Check step timestamps before rebalancing. Mitigation: workflow `env`
  `SEGMENT_DOWNLOAD_TIMEOUT_MINS: 2`, and no `cache: npm` on the 16-way e2e matrix (it saved ~5s
  per job for 270 MB of egress each).
- Blob reporter file name embeds the `--project` filter (`report-<project>-<n>.zip`), so
  `merge-multiple` downloads don't collide; artifact names must include the project too.

## Jest is transpile-only since #2431 (PR #2435)

All three ts-jest transforms run `isolatedModules: true` + `diagnostics: false`, so a green local
`npx jest <file>` proves nothing about types. CLAUDE.md Local Validation Policy now requires a
per-workspace `npx tsc --noEmit -p <ws>/tsconfig.json` (plus `-p tsconfig.mocks.json` for root
`__mocks__/`; `npm run build -w shared` first after a shared change, since server/client read
`shared/dist`) — the full `npm run typecheck` stays CI-owned. The same PR added the test-only
migrated-template db hook, the per-file better-sqlite3 rebind (`rebindSqliteAddonForTestFile()`: the
native addon binds `SqliteError` to the worker's first test file, so `instanceof Error` failed by file
order) and `withDisplayName` route registration (wiki Architecture). **Review trap:**
a PR whose only proof is a passing Jest run can still break CI "Type check"; and a test that asserts
migration behaviour on a new db must switch the template off.

**Review trap (PR #2435 round 2):** weights refreshed from a run _before_ a rebase onto a test-moving PR go stale
(14 dead keys, 31 unweighted after #2426). Diff `scripts/jest-timings.json` keys against `git ls-files` test files on the head.
