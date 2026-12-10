---
name: clean-repo-sweep-specs
description: How to spec an epic-ending clean-repo sweep (EPIC-21 #2263) — scan recipe for repo/issues/PRs, what counts as a real hit, stale baseline allowances
metadata:
  type: feedback
---

An epic-end "clean repo" story is mostly measurement; most ACs end up "already satisfied", and the real work is a short list of hits.

**Why:** at #2263 lint was already 0 warnings (#2118 closed, `--max-warnings=0` in CI). The only real personal data was in an agent-memory file (a hardcoded git name/email). Invented LLM invoice fixtures used real towns and postcodes. `baseline.json` still held an `allowedAdditions` name (`UndoToast`) that shipped inside `Toast/` and would never be consumed.

**How to apply:**

- Directory scans skip `*.test.*`; the e2e specs only get scanned when you pass `e2e/tests` etc. explicitly. Scan issue/PR text with `gh issue/pr list --state all --search "created:>=<epic date>" --json number,title,body,comments`, then pipe each item through `--stdin` (exclude Dependabot changelogs: commit hashes read as phone numbers).
- Check `.claude/agent-memory/**` for hardcoded git identities. Fix them to read `git -C .. config user.email`.
- Also grep `.claude/`, `CLAUDE.md`, `scripts/`, `docs/`, `plan/` for absolute home-directory paths (`/Users/<name>`, `/home/<name>`; `/home/agent` is the sandbox user and fine). They carry the owner's name and go stale; replace with `<repo-root>/…`. The generic scanner does not flag them; the architect review caught 4 at #2263.
- Invented addresses that pass the scanner: `Am Musterhof N`, `D-12345 Musterstadt`, `(030) 555-0100`.
- `allowedAdditions.sharedComponents` must become `[]`, not deleted: a missing key falls back to the 31-name seed list.
- The denylist pass needs a local backup; the sandbox has none. Say so in the spec instead of claiming a full scan.
- Scan your own spec with `--stdin --profile full`. Quoting the synthetic hits in a findings table re-triggers the scanner.
