---
name: picker-kind-mixups
description: Two same-sounding reference lists (cost vs purchase categories) behind one EntityPicker kind; stubbed-picker tests hid it (#2395)
metadata:
  type: feedback
---

When a spec names an `EntityPicker` kind, name the API list it loads and require one test with the real picker and mocked API modules.

**Why:** #2242 specced kind `category` for a grant's cost categories. That kind loads purchase categories, so every pick was a 400. All form tests stubbed the picker and asserted `data-kind="category"`, which pinned the bug.

**How to apply:** check the kind's loader before reusing it. For a delete that is blocked by references, the dry-run endpoint reports them in `blockers`, never as an effect kind (API Contract §19). Plural texts per union member need a literal key map, because `unionKeys.test.ts` does not resolve plural forms.

Related: [[server-search-picker-specs]], [[first-detail-page-adopter-specs]]
