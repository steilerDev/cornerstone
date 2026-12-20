---
name: shared-move-refactor-specs
description: Moving client modules into shared/ (a subpath export with an injected engine) — what a purity review must check and which docs go stale
metadata:
  type: feedback
---

When client code moves to `shared/` behind an injection seam (#2426 PR A: report builders to
`@cornerstone/shared/reportPdf`), the code diff is usually clean. The misses are in the text around it.

- **Purity diff recipe**: `diff <(git show HEAD:client/src/lib/<old>.ts) shared/src/<new>.ts` per module,
  then list every non-import line. Expected: type import paths, injected params, `ArrayBuffer`/`Blob` →
  `Uint8Array`, renamed `Generated*` → `Rendered*`. Check error-path equivalence where `fetch` became an
  injected fetcher (null vs throw, abort rethrow).
- **Stale text is the finding**: code comments naming the old paths (e.g. `ReportContentEditor.tsx`),
  registry doc comments edited by search/replace onto the wrong entry (a "client-local tuple" comment
  rewritten as "shared" on an unrelated set), the CLAUDE.md/Architecture example that named the moved
  tuple as client-local, and ADR module tables plus grep-guard commands that still point at the old
  directory (the guard then silently covers nothing). Grep wiki, CLAUDE.md and code comments for every
  old path before approving.
- **Main-barrel check**: confirm every value importer of the new subpath sits in a lazy chunk
  (`grep` importers, then `lazy(() => import(...))` in `App.tsx`), and that `shared/dist/index.d.ts` has
  no reference to the engine's types. Then no bundle baseline is needed.
- Historical story notes in other agents' memory keep old paths; do not block on them.

**Why:** PR A passed tsc, lint, 1,400+ tests and the dep checks, and still needed a fix round for 3
code comments, CLAUDE.md, Architecture.md, ADR-034 and ADR-036.

**How to apply:** in a move spec, add a "stale references" step owned by the frontend (comments) and the
architect (wiki, CLAUDE.md) with the grep that finds them. See [[review-round-discipline]].
