---
name: bounded-route-specs
description: Routes with a process lock and a time budget (server-side report, #2426) — every upstream call inside the guarded section must take the budget signal, including calls inside reused services
metadata:
  type: feedback
---

A route that holds a one-at-a-time lock and promises "steps 4–8 within 45 s" is only bounded if
**every** network call between lock and last render takes the budget signal. In #2426 PR B the new
fetchers and the metadata checks took it, but the reused `getSourceReport` called
`paperlessService.getDocuments` (Paperless titles) with no signal. A slow Paperless then held the lock
for undici's default timeouts (minutes), so every other call got 429, and the budget check that ran
after the call came too late.

**Why:** reviews check the new code for the budget and miss the calls inside existing services that the
new code reuses.

**How to apply:**

- In the spec, list every function that the guarded section calls and that does I/O, including the
  calls inside reused services. Add `signal` to each one (`fetchPaperless` already takes `init.signal`).
- In review, trace each call from lock to render for `fetch(` and check that it has a signal.
- Ask QA for one test per reused call: hold that call's fetch, use a small budget, and expect the
  budget error, with the lock released afterwards.
- Related: jest heap. CI sets `NODE_OPTIONS=--max-old-space-size=6144`, and the Jest workers inherit it.
  `--workerIdleMemoryLimit=2048MB` only restarts a worker between files. A file that needs 3 GB when run
  alone locally is therefore no CI risk.

See [[review-round-discipline]].
