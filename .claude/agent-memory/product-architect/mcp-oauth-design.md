---
name: mcp-oauth-design
description: ADR-043 MCP server + own OAuth AS — spec revision, SDK package facts, key design choices to keep consistent in story reviews
metadata:
  type: project
---

ADR-043 (2026-12-19, Accepted 2026-12-20) designs `/mcp` + Cornerstone as its own OAuth 2.1 AS. Primary client: sbx MCP gateway (needs DCR + `token_endpoint_auth_methods_supported: ["none"]`).

**Why:** owner-confirmed epic "MCP server with OAuth"; decisions in the ADR Context are not to be re-opened.

**How to apply (review checklist for its stories):**

- Spec revision designed against: **2026-07-28** (stateless, no `initialize`, `server/discover`, DCR deprecated in favour of CIMD, `iss` SHOULD). Check `gh api repos/modelcontextprotocol/modelcontextprotocol/contents/docs/specification` for newer revisions before trusting this.
- SDK: v2 is split packages; use `@modelcontextprotocol/server` (`createMcpHandler`, legacy `'stateless'`, `responseMode: 'json'`) with an own Fastify↔web Request bridge. v1 `@modelcontextprotocol/sdk` OAuth helpers are Express routers; `@modelcontextprotocol/node` pulls Hono. Neither may enter the runtime tree.
- `csat_` tokens work on `/api/*` only with the per-boot dispatch marker (audience binding); a PR that accepts them without it is a finding.
- Tool names are derived (method + literal segments + `_by_id`), ≤48 chars; never hand-written. Every new `/api` route needs a catalog entry or exclusion (parity test).
- `PATCH /api/users/:id` on oneself is refused under OAuth; demotion strips `admin` from grants.
- Owner decisions 2026-12-20 (ADR-043 §15, status Accepted): CIMD out (DCR only); `MCP_ENABLED` default **true**, active only with a usable `EXTERNAL_URL`, app never fails to start over it (explicit `true` without it = one `error` log line); no `cst_` at `/mcp`; grants and refresh tokens have **no time limit** (only Revoke, user deactivation/deletion or reuse detection end them; `oauth_grants` has no `expires_at`, refresh rows have NULL `expires_at`); 20-grants-per-user limit kept. Open-DCR and indefinite-grant risks are owner-accepted — do not re-flag them as findings, but do flag a PR that drops the DCR hardening or the reuse detection.
- #2421 amendments (wiki `780e934`): non-grantable `admin` is dropped silently (no `OAUTH_SCOPE_NOT_GRANTABLE`); `/oauth/token` uses `invalid_grant` for another client's code/refresh token, while `/oauth/revoke` keeps `invalid_client`; the token request is fully validated before anything is consumed; while MCP is inactive, `/oauth/*`, `/.well-known/oauth-*` and `/mcp` return 404 first, `/api/oauth/*` runs the auth hook before its 404, and the grants API keeps working. Body limits: 16 KiB for forms, 64 KiB for registration.
- PR #2427 review: stored DCR metadata (`grant_types` subset) was echoed but never enforced at `/oauth/token` — a client without `refresh_token` still got indefinite refresh tokens. For any stored client metadata, grep its readers. Now enforced (wiki `4db47c4`): no refresh token, `unauthorized_client` on refresh. Such a client's active grant goes dead after 1 h but stays listed until Revoke or user deletion; I proposed a cleanup rule for activated grants with no live token — check whether it was accepted.
- Backup interaction (wiki `394158d`, accepted): uploads delete all OAuth data including `oauth_clients`, and the count check covers it. Stored redirect URIs are re-classified before use: at `/oauth/authorize` without `redirect_uri`, and on the consent view and decision, where a failure deletes the request and answers 404. Rule: client rows are trusted only when they came through DCR or a local restore.
- #2423 registry rules (wiki `56e2adc`, ADR-043 §11 + its new Deviation Log): "schema-less" = no querystring and no body schema (`params` does not count); `input` on a route with either is a defect. Object bodies always flattened; body-level combinators/`minProperties` dropped from the tool schema (route still enforces). `body` is the wrapper only for a non-flattened body (diary routes have a real `body` field). Unknown top-level args rejected by `splitToolArguments` because AJV `removeAdditional: true` would drop them silently. All four hints always emitted. Policy checks the **static** catalog (`isToolRouteKey`); registry requires policy `allowed`, so registry ⊆ policy. Role filter = `requireRole()` WeakMap (`requiredRolesOf`). Fail closed in every env (no `NODE_ENV` branch), one `error` per defect, startup never fails. Review check: a PR adding an `/api` route without a catalog entry or exclusion is a finding even if CI is green only because the parity test was edited.
- I had recommended `MCP_ENABLED` default false; the owner overrode it. Present such defaults as trade-offs, not settled choices.
  Related: [[recurring-patterns]]
