---
name: release-history
description: Condensed per-release docs changes (EPIC-15 through the EPIC-21 UX restructure release) with the facts that are still true. Superseded card-flow details are removed on purpose.
metadata:
  type: project
---

Use this for "what did the last release change in the docs". For current behaviour, read the code and [cost-lines-grid](cost-lines-grid.md).

- **EPIC-15 invoice-budget-line rework**: `vendors-and-invoices.md` rewritten for the many-to-many model, two-step picker, invoice groups and bidirectional linking. Subsidy page got a cost basis section. No new pages.
- **v2.7.0 (auto-itemize, photo annotator, inline budget editing)**: photo annotator has 9 tools (Select, Rectangle, Highlight, Arrow, Line, Ellipse, Text, Measurement, Freehand), no callout, saves WebP at quality 0.92. The "Auto-itemized" Budget Overview badge was removed (#1655/#1615); do not document it. The document hide-linked toggle is system-wide (#1559) and lives in the linking picker, not the Documents page. Invoice-linked budget lines became editable and movable (#1607/#1554); that flow is now the cost line edit form.
- **v2.11.0 (Paperless metadata forwarding, perf)**: auto-itemize forwards six Paperless fields to the LLM (title, correspondent, documentType, tags, created, originalFileName); rule 13 of the extraction prompt treats them as authoritative. The queued create-line on the review page (#1764) is retired with the card flow. Perf work (#1763) is internal, release summary only.
- **Cost Basis filter (#1786)**: Budget Overview Cost Breakdown has All / Paid / Outstanding, separate from the min/avg/max perspective, URL `?paymentStatus=paid|outstanding`. Deposit-aware. Documented in `budget-overview.md`.
- **Merge lines (#1797)**: documented in `auto-itemize.md` as a subsection before step 6. Still true.
- **Diary default filter (#1782)**: default is Manual, not All (`diary/index.md`).
- **PR #2041**: new `guides/budget/bank-reports.md` closed a total gap for the Bank Report Wizard. Subsidies page got multi-category, "No Category" and the five-status enum. `.env.example` gained AUTH_RATE_LIMIT_MAX, AUTH_RATE_LIMIT_WINDOW and VAT_RATE (all commented out).
- **v2.18.1 (patch, PR #2183)**: security fix GHSA-xjh9-v7x6-24jw (@fastify/busboy) in RELEASE_SUMMARY.md; `quality-gates.md` clarifies that the trailer check applies only to Claude-trailered commits and skips human-authored and merge commits.
- **#2235 (P4.3 cost lines)**: move rule, grid columns and invoice status words corrected to the rendered English. See [invoice-status-words](invoice-status-words.md).
- **EPIC-21 UX restructure release (after v2.18.1, branch docs/2190-release, step 5 of /release)**: terminology pass across the guides against the shipped UI, not just the glossary.
  - New pages: `guides/glossary.md` (generated from `client/src/i18n/glossary.json`, English groups only; sidebar after Home) and the "Old addresses" table in `guides/home/what-moved-where.md` (generated from `plan/restructure/routemap.json`, 46 rows).
  - Renamed in the guides: Budget to Money (sidebar and navbar), Diary to Site diary, Work items to Tasks, Household items to Purchases, Vendor to Company, Budget line to Cost line, Subsidy to Grant (prose kept where it explains the concept), Quotation to Offer, Gantt to Schedule, Auto-itemize UI actions to "Split with AI" (page, Documents panel action, invoice Create button "Create invoice and split"); env var and slug names kept.
  - Migrations 0047 (system event backfill), 0048 (Home hidden sections), 0049 (Own funds rename) run automatically; all data-only and non-destructive.
  - Engine floor is `>=24.15.0` in root `package.json` (main was 24.11.0). Docker image is unaffected.
  - Grant rules documented in the release summary: Left to spend counts only Approved and Received grants; a "No category"-only grant counts only uncategorised costs; a fixed grant pays nothing for items with no eligible lines.
  - Companies always grouped by trade (no trade filter, no Group by); Documents have a Linked filter and no Paperless tag filter (the `PAPERLESS_FILTER_TAG` env var still pre-filters on the server).
  - Screenshot boxes: all embedded after e2e-test-engineer added the missing shots; no "Screenshot needed" box is left. See [screenshot-coverage](screenshot-coverage.md).

Lessons:

- Task briefs can mislabel features (the photo annotator was once called EPIC-16; EPIC-16 is floor plans and is still planned). Check the issue state before writing "shipped".
- The docs build is the only check on anchors for docs-only PRs. Run `npm run docs:build` yourself.
- The glossary `doNotUse` list and `formerly` names are a good audit checklist, but check the shipped `client/src/i18n/en/*.json` before renaming a guide term. Example: the Area page section is "Rooms" in the UI even though `doNotUse` bans "Room" for Area; the guide follows the UI.
- The command search finds former names and shows "formerly ..." (`client/src/components/CommandSearch/SearchResultRow.tsx`, `viaFormerName`), so the glossary `formerly` names are live search aliases. Earlier in this pass I wrongly said no UI used them; I had grepped only the alias helper functions. Check the component, not just the helpers.
- Owner upgrade notes should be verified against code before they go into RELEASE_SUMMARY; this round all grant and engine notes checked out.
