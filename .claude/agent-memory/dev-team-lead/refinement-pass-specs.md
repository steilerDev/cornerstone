---
name: refinement-pass-specs
description: /epic-close refinement items (old reviewer observations) are often already fixed or their code is gone; verify with git log -S before specifying work
metadata:
  type: feedback
---

Before specifying an `/epic-close` refinement item taken from an old merged-PR review, check that it is still open.

**Why:** In the EPIC-21 refinement (2026-11-30), 2 of 3 items (#2362 trade picker test id, funding source 0.01 minimum) had already been fixed by a later fix PR (#2367/#2368, commit 0fee4a67). The third item named a helper (`useInitialLoading` in ManagePage) that had been deleted. Its tabs had moved to three new homes: ReferenceList, AreasPage/TreeTable and TradesManager.

**How to apply:**

- Run `git log --oneline -S"<symbol or literal>"` on the cited fix to find later fixes.
- Run `git grep <helper> <review-merge-sha>` to map an old helper's call sites to their current successors, then specify the fix against those successors.
- Report already-fixed items as "no work" and name the commit, so the orchestrator does not launch an implementer.
- Related: [[review-round-discipline]].
