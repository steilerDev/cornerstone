---
name: screenshot-coverage
description: How docs screenshots are captured on release and which "Screenshot needed" boxes the capture spec covers (as of the EPIC-21 release). Read before embedding or adding a screenshot.
metadata:
  type: reference
---

- Nothing is committed under `docs/static/img/screenshots/`. The `docs-screenshots` job in `.github/workflows/release.yml` runs `npm run docs:screenshots` (the spec `e2e/tests/screenshots/capture-docs-screenshots.spec.ts`) against the released image, uploads the artifact, and the `docs-deploy` job downloads it before the build. So embedding a captured image is safe on stable releases. Until then `onBrokenMarkdownImages: 'warn'` only warns.
- The spec saves `<name>-light.png` and `<name>-dark.png`. Docs embed the `-light` file only (existing convention).
- Embedded in this release (covered by the spec): `household-items-list` (Purchases list), `household-item-detail` (purchase page), `budget-sources` (Financing), `budget-subsidies` (Grant page), `budget-vendor-detail` (Company page, captured through the `/settings/vendors/:id` redirect; the spec should go to `/companies/:id` directly), `work-item-detail` (task page).
- Previously open boxes, now embedded because e2e-test-engineer added the shots (`milestones-list`, `milestone-page`, `documents-page`, `documents-panel`, `invoice-convert`, `area-page`, `companies-list`, `areas-index`, `history`, `integrations`). `profile-api-access` is embedded in `guides/users/api-tokens.md`. The `timeline-milestones` shot is removed; do not reference it.
- The spec's `manage-light.png` (Project setup) and `timeline-*` names are still referenced by older pages; keep names stable so links survive.
