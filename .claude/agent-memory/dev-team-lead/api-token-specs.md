---
name: api-token-specs
description: Hazards when specifying one-time secrets, provider-hosted forms and tests over all routes (#2394)
metadata:
  type: project
---

- `buildApp()` takes no options. To collect all routes or capture logs in a test, wrap `fastify` with `jest.unstable_mockModule` (add an `onRoute` hook, swap the logger stream), then import the app.
- `RelatedList` renders `disabledReason` for screen readers only and moves the action into its empty state; a sighted user needs a visible line.
- `ObjectForm` in a page closure raises its primaries: use an App-root provider (see [[object-home-move-specs]]).
- Compare CSS values before naming files for a new token: three "same" mono fonts were two different stacks.

**Why:** the UX spec and my own spec assumed otherwise.
**How to apply:** check the shared component's real behaviour before copying a UX claim into a spec.
