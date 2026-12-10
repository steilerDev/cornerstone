---
name: story-2395-grants-fixes
description: #2395 grants E2E (categories on real backend, No category alone, D3 delete block, rejected chip, count note); traps found while writing/running
metadata:
  type: project
---

- Specs: `F6c`/`F7c` in `financing-forms.spec.ts`, `F11`/`F12` + rewritten F9b delete in `grant-page.spec.ts`, capped lead in `budget-overview.spec.ts`. All pass on desktop and a 390px chromium project; the new ones fail on the old (beta) build.
- Cost-category rows show TRANSLATED names ("Household Items" reads "Purchases"), so never compare the picker list to `GET /api/budget-categories` names; count rows and check purchase-only names are absent.
- The "No category" special row stays in the dropdown while a search narrows the rest, so `pick(text, rowText, ignore)` needs `ignore = /^No category/` (third param added to `SearchPickerControl.pick`).
- Money text trap: `toContainText(/20\.00/)` also matches "€120.00" and passed on the old engine; anchor with `(?<![\d.,])20\.00`. Check every new money assertion fails on the pre-fix build.
- Mutation run: an older `/tmp/cs-beta` build works as the "before" server (own port, own DB, own auth file).
- Never `pkill -f "/tmp/..."` in the sandbox shell: it kills the tool's own shell (exit 144). Kill servers by `readlink /proc/<pid>/cwd`.
- A local server can be SIGTERMed by a sibling session's cleanup; re-check `/api/health` before blaming a test.
