---
name: mcp-tool-registry
description: #2423 MCP tool registry layout in server/src/mcp, how to sanity-check route/tool counts, catalog verification facts
metadata:
  type: project
---

`server/src/mcp/`: `toolCatalog.ts` (207 entries), `toolExclusions.ts` (30), `toolRoutes.ts` (`isToolRouteKey`, used by `oauthPolicy.ts`), `toolNames.ts`, `toolSchema.ts` (`buildToolInput`, `splitToolArguments`), `toolRegistry.ts` (`attachToolRegistry(app)` first in `buildApp`, `app.mcpTools`). `requireRole()` records roles in a WeakMap (`requiredRolesOf` in `plugins/auth.ts`).

Sanity check: a throwaway jest file that imports `../app.js`, awaits `app.ready()`, asserts `app.mcpTools.list().length === 207` and `problems` is empty (delete it after; backend never leaves tests). Wrapping the `fastify` factory with `jest.unstable_mockModule` (see apiTokenPolicy.test.ts) also dumps `String(route.handler)` per key for hint checks.

Facts: `GET /api/attention`, `/api/home/week`, `/api/timeline` call `ensureDailyReschedule` (writes dates once a day) yet stay `readOnlyHint: true` (registry requires it for every GET). `GET /api/source-reports` calls Paperless (open world).
