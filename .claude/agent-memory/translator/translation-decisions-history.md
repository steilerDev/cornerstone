---
name: translation-decisions-history
description: Past per-issue translation judgment calls (report wizard, cover letter signature block, diary sourceType fixes, cost perspective, budget section names) kept as precedent
metadata:
  type: project
---

**Diary glossary fixes (#1812).** `detailPage.sourceType.budget_source`: "Budget Quellen" → "Budgetquellen". `subsidy_program`: "Zuschuss Programme" → "Förderprogramme". `subsidy_status` and `typeBadge.subsidyStatus`: "Zuschussstatus" → "Förderprogrammstatus" (matches the compound pattern `Rechnungsstatus`).

**Report wizard expand/deposit keys (#1891).** `itemColumnHeader` "Item" → "Position". `datesColumnHeader` "Dates" → "Termine". `linkedColumnHeader` → "Verknüpft mit". `budgetSourceNone` "None (pro-rated)" → "Keine (anteilig)". `confirmClaimExcludedItemsWarning` follows the sibling `confirmClaimBody` pattern and uses "eingereicht".

**Cover letter signature block (#1932).** `signatureLabel` → "Unterschrift". `coverLetter.closing` → "Mit freundlichen Grüßen," (rendered via `reportT()`, letter register). `editable.closingLabel` → "Grußformel" (UI chrome via `t()`, paired with "Anrede"). Rule of thumb: the call site decides chrome versus content (`t()` versus `reportT()`), not the JSON namespace.

**Cost perspective (`overview.costBreakdown.perspective.avg`).** "Avg" → "Ø", because it must fit a 3-way toggle.

**Section navigation (#1887).** See the aria-label pattern in [German conventions](german-conventions.md). `DashboardPage.tsx` and `VendorsPage.tsx` hard-code their labels, so there is no de counterpart for them.

**Budget "allocated" vocabulary (#1887).** zugeordnet / Zuordnung. `splitFootnote` uses "Der angezeigte Betrag umfasst nur den dieser Quelle zugeordneten Anteil."

**Planned cost and quick-create copy (#2254).** Glossary "Planned cost" = "Geplante Kosten" (supportingNoun, PO-approved, deSource approved; "Planned cost range" stays a formerly of "Expected cost" and glossary.test.ts passes). The cost-line failure message names the Cost tab as "Kosten" (`common` objectTabs.tab.cost). The purchase `depError` mirrors the task `depError` wording key for key. Duration error copy is "Dauer muss 0 oder mehr Tage betragen." (the form accepts 0). Remember: du register for the new hint text.

**User management quick-create (#2256).** Glossary "Sign-in method" = "Anmeldeart" (not "Anmeldemethode"); "Single sign-on" = "Single Sign-on"; "User" = "Benutzer", so "New user" = "Neuer Benutzer". The removed `createModal`/`editModal` keys were dropped from de in step with en; `userManagement.form.*` added.

## Backups upload and download (#2405, 2026-12-07)

- Canon "Sicherung" for backup (R16): "Sicherung hochladen", "Hochgeladen", "Herunterladen". Never "Backup" in de strings.
- Spec wording "Sicherung wird geprüft …" (space before the ellipsis) kept as written. Elsewhere the de files use "…" with no space, so a later sweep may want one form.
- Proposals "Upload backup" and "Uploaded" added as `general` terms with deSource `shipped` and a de.note "pending product-owner approval". "Backups" definition changed to "Copies of your data you can create, download, upload and restore." `_meta.approval` untouched.
- Sync used the order-preserving script pattern (see audit-and-verification-rules), so de diffs contain only the new keys.
