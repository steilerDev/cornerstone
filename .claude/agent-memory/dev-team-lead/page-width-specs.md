---
name: page-width-specs
description: Hazards when speccing page-width or container-query layouts (#2391/#2392) - tablet has no sidebar, Sheet is not portaled, dead sticky, self-querying containers, hidden :has host rule
metadata:
  type: feedback
---

Check these before accepting a UX layout spec that uses container queries or removes a width cap.

- **Tablet wrapper is wider than small desktop.** Below 1024px there is no sidebar: wrapper = viewport - 128 (up to 895px); at 1024px it is 656px. "Removing the cap changes nothing on tablets" was false.
- **`Sheet` is not portaled** (`Modal` and `AnchoredPanel` are). A `container-type` ancestor can become the containing block of its fixed panel. Declare page containers from 1024px only; scope list containers with `:has(> .row)`.
- **A container cannot query itself**: every page needs an outer container plus an inner grid element.
- **Viewport media rules inside a half column** (Pulse tiles, form fields) keep firing; list each inner grid.
- **Full-width form card stretches its fields**: give the form its own columns.

**Why:** the UX comments had all of these wrong or open, and each would have broken an AC or a tablet dialog.

**How to apply:** compute the wrapper width per viewport first, then grep the subtree for `<Sheet` and `@media`. See [[nav-shell-specs]] for dead sticky, [[ux-visual-spec-verification]].
