---
name: upstream-and-ajv-traps
description: Verified traps - Paperless-ngx omits `all` for API v10; AJV coerces "" to null on nullable integers; createRateLimit isAllowed
metadata:
  type: project
---

- Paperless-ngx sends the list field `all` only for API versions below 10 (checked in 3.5.1 source). Cornerstone requests v10, so never design on `all` (ADR-015 §8).
- Fastify/AJV: `type: ['integer','null']` coerces `""` to `null`. Where null is the permissive value (no expiry), use an `enum` without `type` (ADR-041, probed).
- `@fastify/rate-limit` `createRateLimit()`: `isAllowed` means "on the allow list" and is false for normal requests; check `isExceeded`.

**Why:** each one contradicts what the docs, mocks or field name suggest, and two fail open.
**How to apply:** check upstream source and probe with inject before writing such a contract.
