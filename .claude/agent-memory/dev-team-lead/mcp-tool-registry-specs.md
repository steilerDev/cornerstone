---
name: mcp-tool-registry-specs
description: Hazards and a route-measuring recipe from the MCP tool registry spec (#2423) — measure route schemas without a DB, schema-less ambiguity, body combinators, role source, policy vs per-app registry, binary-route test
metadata:
  type: project
---

Found while specifying #2423 (ADR-043 §11). Reusable for any story that derives something from
the registered route table (tool lists, OpenAPI, inventories).

1. **Measure, don't read, the route table.** Recipe without a native sqlite binding: compile the
   server with a throwaway tsconfig (`outDir` = gitignored `server/dist`, `noEmitOnError: false`),
   copy the `.sql` migrations, patch the compiled `app.js` to replace `register(dbPlugin)` with a
   `fastify-plugin` stub decorating `db`, drop the backup/draft scheduler calls, add an `onRoute`
   collector, `LOG_LEVEL=fatal` (not `silent`: config rejects it), end the script with
   `process.exit(0)` (timers keep it alive). Delete `server/dist` afterwards.
2. **"Schema-less" is ambiguous**: no schema at all (27 tools) vs no querystring/body schema (109).
   Pick one in the spec and count it.
3. **Body-level `anyOf`/`minProperties`** exist on real routes; flattening must say what happens to them
   (model APIs reject top-level combinators). One body field is literally named `body` (diary).
4. **A plugin mounted under two prefixes** has a params schema missing one prefix param (deposits).
5. **Role requirements are invisible to `onRoute`** unless `requireRole` records them (WeakMap).
   Project-scope routes can still be admin-role-only (backups list, integrations).
6. **Pure policy vs per-instance registry**: a pure `isXAllowed()` cannot read state frozen at `onReady`;
   use the static catalog in the policy and make the registry check the policy (registry ⊆ policy).
7. **"No tool route is binary" is testable** by scanning `String(route.handler)` for multipart/stream
   markers, with a positive control on the known file routes.

8. **`app.inject` normalises dot segments**: a path argument `..` (also `%2E%2E`) makes
   `/api/a/../b/z` match `/api/b/z` — a tool call can land on a different route than its name.
   `encodeURIComponent` leaves `.` alone; reject `.`/`..` path values explicitly (found in review).
9. **Group-then-check beats lookup-with-fallback**: `map.get(k) ?? []` on keys you just inserted and the
   `=== 0` arm of a comparator over unique names are dead branches that cost the 95% branch target.

**Why:** none of these were stated by the ADR; each would have surfaced as a review or CI finding.
**How to apply:** check them when a spec consumes the route table. Related: [[oauth-server-specs]],
[[api-token-specs]], [[sandbox-environment]].
