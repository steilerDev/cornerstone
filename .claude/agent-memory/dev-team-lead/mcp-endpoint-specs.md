---
name: mcp-endpoint-specs
description: Hazards from speccing and reviewing the MCP endpoint (#2424) — SDK legacy leg answers SSE, maxSubscriptions 0, batch cap 100, SDK logger guard, http token endpoints refused by the official client, dead route handlers
metadata:
  type: project
---

Found with probe scripts against `@modelcontextprotocol/server` 2.6.0 (spec) and in review round 1:

1. **`createMcpHandler(..., { legacy: 'stateless', responseMode: 'json' })` answers 2025-era requests
   as SSE** — `responseMode` covers only the modern leg. JSON for both eras = `legacy: 'reject'` +
   `isLegacyRequest` + per-request `WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })`.
   Probe the SDK with a throwaway `/tmp` install before trusting an ADR's option list.
2. `subscriptions/listen` streams SSE regardless of `responseMode`; `maxSubscriptions: 0` refuses in-band.
3. The legacy transport caps JSON-RPC batches at 100 (`MAX_BATCH_SIZE`, applies to `parsedBody` too);
   a "package limit" in the contract still needs a test.
4. SDK `guardLogger` calls `target.debug?.()` — omit methods instead of writing `() => undefined`
   stubs that stay uncovered.
5. The official MCP client refuses a plain-http, non-loopback token endpoint (`InsecureTokenEndpointError`):
   an `http:` EXTERNAL_URL that activates MCP is still unusable for real clients — docs must say https.
6. A Fastify route whose refusal runs in `onRequest` leaves a dead `handler`; reuse the refusal
   function as the handler so function coverage stays 100%.
7. Scope step-up for low-level `Server` is ours: SDK scope challenges work only with `McpServer`.

**Why:** each would have reached CI, a reviewer or a user unseen.
**How to apply:** any story on MCP transport, SDK bridges or Fastify protocol routes.
Related: [[oauth-server-specs]], [[mcp-tool-registry-specs]], [[oauth-consent-specs]].
