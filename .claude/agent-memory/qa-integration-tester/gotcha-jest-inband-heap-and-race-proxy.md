---
name: gotcha-jest-inband-heap-and-race-proxy
description: Sandbox jest OOMs in workers (run -i with a big heap); Proxy technique to cover "lost race" branches in sync better-sqlite3 transactions
metadata:
  type: feedback
---

Run server jest files as `NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=6144" npx jest <file> -i --coverage --coverageReporters=text`.

**Why:** jest workers (even `--maxWorkers=1`) hit the 2 GB default heap and die with "Jest worker ran out of memory"; overriding NODE_OPTIONS without `--experimental-vm-modules` breaks ESM. Seen on story #2421.
**How to apply:** always `-i` plus the heap flag; `npx tsc --noEmit -p server/tsconfig.json` also needs `--max-old-space-size=6144` and does include `*.test.ts`.

**Race-branch technique:** a "consume failed because another request won" branch (`UPDATE ... WHERE used_at IS NULL` changes === 0) is unreachable in single-threaded sync sqlite. Wrap `db` in a Proxy whose `transaction` passes the callback a Proxy of `tx`; on the first `tx.update` access, run a raw `sqlite.prepare("UPDATE ... SET used_at=...").run()` on the same connection, then let the real update proceed (matches 0 rows). See `oauthTokenService.test.ts` "a concurrent use between the check and the consume". Re-check such tests target a real branch after production refactors. Also: service tests with a default `now = new Date()` need fixtures created at real time, not a fixed past date, or codes/tokens look expired.
