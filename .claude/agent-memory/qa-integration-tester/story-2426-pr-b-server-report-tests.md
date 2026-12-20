---
name: story-2426-pr-b-server-report-tests
description: PR B of #2426 (server-built bank report filed in Paperless) test patterns - fake Paperless fixture, budget/lock/cap techniques, parity harness, mutation results
metadata:
  type: project
---

Files: `server/src/test/reportFixtures.ts` (makePdf/makeEncryptedPdf/seedReport/dbSnapshot/makeSourceReport/createFakePaperless), `services/reportPdf/*.test.ts` (engine, locales, fetcher, parity, copy-script), `services/reportPaperlessUploadService{,.totalCap,.warnings}.test.ts`, `routes/sourceReports.paperlessUpload.test.ts`, `mcp/mcpPaperlessUpload.test.ts`, `services/paperlessService.reportUpload.test.ts`.

- Fake Paperless = `global.fetch` router that records every request (origin check), `hangOn` + `release()` for lock/budget scenarios, `failUploadAt`, `onRequest` hook. Jest `AbortSignal.timeout` spy returning a controllable signal for the 45 s prepare budget (never wait for real time).
- 75 MB cap: mock the fetcher module (`unstable_mockModule`, separate file) returning lazily allocated zero-filled Uint8Arrays; the cap is exclusive (exactly 75 MB passes).
- pdfmake 0.3 does NOT fetch a URL given as `image: 'http://..'`; only `images: { name: url }` dictionary entries are resolved - an SSRF test must use the dictionary or the policy mutant survives. Use a real local http server + hit counter.
- Noise padding for PDF size: a seeded generator whose state persists across calls (a per-call restart repeats and deflates to nothing); LCG with `* 1103515245` loses precision in JS doubles - use xorshift.
- Parity: server engine vs browser-build pdfmake in Node (`require('pdfmake/build/pdfmake')` + vfs_fonts works in jest) with an i18next instance like the client; content has function-valued `partTexts` - compare by calling them. unpdf `extractText(mergePages:false)` for per-page text.
- Report line-up: config `paperlessFilterTag` check happens inside the fetcher per document; `uploadDocument` re-checks the tag, so only details/ordering distinguish the prepare-step check (mutation killed by 3 tests).
- The `renderReport.ts` AbortError rethrow is protected only by the shared `renderReport.test.ts`; server tests pass without it (the server paths go through `acquireAttachments`, which has its own rethrow).
- `.test.mjs` is not matched by jest testMatch; script test lives as `*.script.test.ts` and spawns node on a copy of the script in a tmp tree.
- Mutations verified (revert via `cmp` against a backup, files are untracked): URL policy, local policy, filter-tag check, budget mapping, lock release, 75 MB cap (>= and removed), 503-before-lock, prepare filter-tag call, byte cap, redirect:'error', fetcher abort-vs-null.
