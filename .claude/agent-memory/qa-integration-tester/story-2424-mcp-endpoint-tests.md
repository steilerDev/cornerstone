---
name: story-2424-mcp-endpoint-tests
description: Story #2424 /mcp endpoint tests - mcpPost/modernRequest helpers, bare-app dispatch tests, trigger-based 500, mutation script, dead branches
metadata:
  type: project
---

- `oauthFlow.ts` gained `mcpPost` (legacy 2025-06-18 defaults, fresh IP), `modernRequest(id, method, params)` (2026-07-28 headers + `_meta`), `modernMeta`. Needs a backend trailer on commit.
- Jest from repo root only (`node_modules/.bin/jest` is not under server/); `console.log` is swallowed, write to a file for exploration.
- Dispatch/bridge tests use a bare Fastify with `mcpDispatchMarker`/`mcpTools` decorated by hand: no registry needed.
- Force a real 500 or a failing `touchOAuthUse` with a temporary SQLite trigger (`RAISE(ABORT, ...)` via `app.db.$client.exec`), dropped in `finally`.
- Log capture: mock `fastify` factory (spread `realFastify`, keeps `LogController`), then dynamic-import oauthFlow.
- Duplicate JSON-RPC ids in a legacy batch collapse the response to one object (test bug, not a defect).
- SDK rejects non-object `arguments` at protocol level (-32602), so `not-an-object` is reachable only via `dispatchToolCall` unit tests.
- Dead branches: `mcpBridge` `context.authInfo?.` null arm and the SDK `logger.debug` stub (SDK never calls debug); `mcpEndpoint` non-POST route `handler` (onRequest always throws). No zero-arg GET tool returns a top-level array (C5 covered in unit test only); only wrapped-body tool is `patch_vendors_invoices_by_id`.
- Mutation script pattern: cp backup, `perl -0pi`, run one file, restore, `cmp` against backup (new files are untracked, so no git diff).
