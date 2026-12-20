---
name: oauth-consent-specs
description: Hazards found speccing the OAuth consent page and Connected apps card (#2422) — E2E MCP inactive, grants listed only after code exchange, banned en words in UX copy, RelatedList string-only empty/userText title, Auth-section sweeps
metadata:
  type: project
---

Found at spec time for #2422; reusable for any shell-less page, OAuth/MCP UI or new copy:

1. **The shared E2E app container has no `EXTERNAL_URL`, so MCP is inactive**: `/oauth/*` and
   `/api/oauth/*` answer 404. Real OAuth flows need a dedicated container with `MCP_ENABLED=true` +
   `EXTERNAL_URL` (backup round-trip spec is the precedent). Never set `EXTERNAL_URL` on the shared
   container: it moves the OIDC callback URL.
2. **Connected apps lists a grant only after its code was exchanged** (`activated_at`). Any real-backend
   list/Revoke E2E needs `POST /oauth/token` as a fixture step.
3. **Loopback redirects in E2E**: `page.route('http://127.0.0.1:<port>/**', fulfill)` intercepts the
   `window.location.assign` navigation; `abort()` keeps the page for fallback tests.
4. **UX copy hit zero-tolerance bans**: en "Project" and "Manage" are `doNotUse` without a canon twin,
   so `bannedSynonyms.test.ts` fails on "All project data" / "Manage users". A proposed `doNotUse` word
   already used in a locale value (here "integration" in errors.json) also fails. Scan proposed copy
   with the canon-strip rule before putting it in a spec.
5. **RelatedList**: `emptyMessage` is a string (no mono span/link inside), and `title` always gets
   `userText` (wrong for translated fallbacks like "Unnamed app").
6. **Section `Auth` excludes a route from the page-identity, env-names, phase1-exit and navActive
   sweeps** — the right choice for a page behind `AuthGuard` but outside `AppShell`. The a11y table
   still needs a row (completeness check); add a `prepare` hook for mocked pages.
7. Adding a route prefix makes any server literal of that path fail `routeSource.test.ts`; pinned
   counts in `routeMap.test.ts` (entries, ids) move.
8. `window.location.assign` is non-configurable in jsdom: wrap it in a one-function lib module.
9. "Ignores a response after unmount" tests cannot fail under React 19 (unmount empties the document; late setState is a silent no-op). Spec stale-response guards with failable tests instead: StrictMode double load (older load settles late) or a URL-param switch A→B with A answering/failing late. Sweep the whole file for the pattern in the first fix spec, not one test per round.
10. A new card on Account breaks the E2E section-order specs (`account-layout.spec.ts`, `member-access.spec.ts` E5b, `main h2` lists, geometry tuples); grep `'API access',` in e2e/ when adding a Settings card.
11. WebKit (tablet/mobile projects): `page.goto` from a page whose main document was `route.fulfill`ed on another origin (the loopback callback) fails with Playwright's internal "Error: Assertion error". One loopback landing per test, as its last step; never navigate back.
12. A second cancel inside a loader (beside the effect cleanup) is dead when Retry only appears after a settled load; check reachability before accepting "defence in depth".

**Why:** none of these were visible from the ADR, the AC or the UX spec.
**How to apply:** check them on any story that adds a shell-less route, OAuth UI or new en copy.
Related: [[oauth-server-specs]], [[api-token-specs]], [[auth-gate-specs]], [[vocabulary-pass-specs]].
