# Cornerstone - Project Guide

## Project Overview

Cornerstone is a web-based home building project management application designed to help homeowners manage their construction project. It tracks work items, budgets (with multiple financing sources and subsidies), timelines (Gantt chart), and household item purchases.

- **Target Users**: 1-5 homeowners per instance (self-hosted)
- **Deployment**: Single Docker container with SQLite
- **Requirements**: GitHub Issues (epics and stories) are the source of truth for current requirements. `plan/REQUIREMENTS.md` is the historical founding requirements document — consult it for original intent only.

## Agent Team

This project uses a team of 11 specialized Claude Code agents defined in `.claude/agents/`. Models are the `haiku`/`sonnet`/`opus` aliases (they resolve to the latest model of that tier); spend follows judgment density — opus for spec/verdict/design reasoning, haiku for mechanical roles:

| Agent                   | Model  | Role                                                                                                                           |
| ----------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `product-owner`         | sonnet | Defines epics, user stories, and acceptance criteria; manages the backlog                                                      |
| `product-architect`     | opus   | Tech stack, schema, API contract, project structure, ADRs, Dockerfile                                                          |
| `ux-designer`           | sonnet | Design tokens, brand identity, component styling specs, dark mode, accessibility                                               |
| `dev-team-lead`         | opus   | Spec-writer, reviewer, and committer: decomposes work into implementation specs, reviews agent output, commits and creates PRs |
| `backend-developer`     | sonnet | API endpoints, business logic, auth, database operations (launched by orchestrator with dev-team-lead specs)                   |
| `frontend-developer`    | sonnet | UI components, pages, interactions, API client (launched by orchestrator with dev-team-lead specs)                             |
| `translator`            | haiku  | Non-English translations, glossary enforcement (launched by orchestrator with dev-team-lead Translator Specs)                  |
| `qa-integration-tester` | sonnet | Unit test coverage (95%+ target), integration tests, performance testing, bug reports                                          |
| `e2e-test-engineer`     | sonnet | Playwright E2E browser tests, page objects, smoke tests, responsive testing, dependent system integration testing              |
| `security-engineer`     | sonnet | Security audits, vulnerability reports, remediation guidance                                                                   |
| `docs-writer`           | haiku  | Documentation site (`docs/`), lean README.md, user-facing guides after UAT approval                                            |

### Agent Context Discipline

Agent context is the dominant cost of a development cycle — scale it to the task, never to a ritual:

- **The orchestrator syncs the wiki once per skill run** (`git submodule update --init wiki && git -C wiki pull origin master`). Agents never run the sync themselves.
- **Read sections, not documents.** `wiki/API-Contract.md` and `wiki/Schema.md` are thousands of lines — grep/search for the endpoints, tables, or components your task touches and read those sections only. Never read either file whole.
- **Scale reading to task size.** S-sized items need the issue, the spec, and the affected files — nothing else. Reserve broad context reads (architecture pages, style guide, existing test suites) for M/L work that genuinely spans layers.
- **Specs carry the context.** When launched with a dev-team-lead spec, the spec plus its listed reference files is your context — do not re-derive it from the wiki.

## GitHub Tools Strategy

| Concern                                                  | Tool                                             |
| -------------------------------------------------------- | ------------------------------------------------ |
| Backlog, epics, stories, bugs                            | **GitHub Projects** board + **GitHub Issues**    |
| Architecture, API contract, schema, ADRs, security audit | **GitHub Wiki**                                  |
| Code review                                              | **GitHub Pull Requests**                         |
| Source tree                                              | Code, configs, `Dockerfile`, `CLAUDE.md` only    |
| User-facing docs site                                    | **`docs/` workspace** (Docusaurus, GitHub Pages) |

The GitHub Wiki is checked out as a git submodule at `wiki/` in the project root. All architecture documentation lives as markdown files in this submodule. The GitHub Projects board is the single source of truth for backlog management.

### GitHub Wiki Pages (owned by product-architect, except Security Audit and Style Guide)

- **Architecture** — system design, tech stack, conventions
- **API Contract** — REST API endpoint specifications
- **Schema** — database schema documentation
- **ADR Index** — links to all architectural decision records
- **ADR-NNN-Title** — individual ADR pages
- **Security Audit** — security findings and remediation status (owned by `security-engineer`)
- **Style Guide** — design system, tokens, color palette, typography, component patterns, dark mode (owned by `ux-designer`)

### Wiki Submodule

Wiki pages are markdown files in `wiki/`. The orchestrator syncs once per skill run (`git submodule update --init wiki && git -C wiki pull origin master`); agents read the checked-out files directly without re-syncing. See skill files for writing workflows and page naming conventions.

**Wiki Accuracy** (applies to every agent): when reading wiki content, verify it matches the actual implementation. On a deviation: flag it explicitly (PR description or GitHub comment), determine the source of truth (wiki outdated vs code wrong), fix the wiki with a "Deviation Log" entry at the bottom of the affected page, and log it on the relevant GitHub Issue. Never silently diverge from wiki documentation.

### GitHub Repo

- **Repository**: `steilerDev/cornerstone`
- **Default branch**: `main`
- **Integration branch**: `beta` (feature PRs land here; promoted to `main` after epic completion)

### Board & Issue Relationships

The GitHub Projects board uses 5 statuses: Backlog, Todo, In Progress, Done, Wont-Do. All stories must be linked as sub-issues of their parent epic, and dependency relationships must be maintained. **Board status changes go through `bash scripts/board.sh <issue-number> <backlog|todo|in-progress|done|wont-do>`** — the script owns the opaque project/field/option IDs (the only place they live) and adds the issue to the board if it isn't on it yet. GraphQL mutations are still needed for `addSubIssue` and `addBlockedBy` (see `/epic-start`).

## Agile Workflow

**Important: Planning agents run first.** Always launch the `product-owner` and `product-architect` agents BEFORE implementing any code. Planning only needs to run for the first story of an epic — subsequent stories reuse the established plan.

**One user story per development cycle.** Each cycle completes a single story end-to-end (architecture → implementation → tests → PR → review → merge) before starting the next.

**Compact context between stories.** After completing each story (merged and moved to Done), compact context before starting the next. Only agent memory persists between stories.

**Mark stories in-progress before starting work.** When beginning a story, immediately move its GitHub Issue to "In Progress" on the Projects board.

**The orchestrator delegates, never implements.** Must NEVER write production code, tests, or architectural artifacts. Route all work per the Agent Team table above.

### Orchestration Skills

The orchestrator uses the following skills to drive work. Each skill contains the full operational checklist with exact commands and agent coordination.

| Skill            | Purpose                                                                                                                                                                 | Input                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `/epic-start`    | Planning: PO creates stories, architect designs schema/API/ADRs                                                                                                         | Epic description or issue number                                |
| `/develop`       | Full dev cycle for one or more stories/bug fixes, bundled into a single PR                                                                                              | Issue number, description, semicolon-separated list, or `@file` |
| `/epic-close`    | Refinement, E2E validation, UAT, then delegates to `/release`                                                                                                           | Epic issue number                                               |
| `/release`       | Promote `beta` to `main`: sync, PR, CI, approval loop, docs, merge                                                                                                      | Optional epic issue number (standalone if omitted)              |
| `/epic-run`      | Autonomous end-to-end epic: plan, develop all stories, close                                                                                                            | Epic description or issue number                                |
| `/batch-develop` | Sequential development from a list/file: **each item gets its own branch and PR** (not bundled — contrast with `/develop`'s multi-item mode, which bundles into one PR) | Issue number list, or falls back to `/tmp/batch-queue.md`       |
| `/mini-epic`     | Analyze a spec, decompose into 2–6 work items, challenge assumptions with the user, hand off to `/batch-develop`                                                        | Inline spec, `@file`, or issue number                           |
| `/dependabot`    | Process every open Dependabot PR and security alert: changelog review, merge, fix, remediate orphans, implement or report adoptions                                     | None (always processes the full queue)                          |
| `/fix-e2e`       | Iteratively analyze and fix failing E2E tests from a CI run until all shards pass                                                                                       | GitHub Actions run URL or ID                                    |
| `/review-pr`     | Comprehensive full-team review of a PR not created by `/develop` (external contributions, Dependabot, re-reviews)                                                       | PR number                                                       |

See the skill files (`.claude/skills/`) for the full operational checklists. The typical lifecycle is: `/epic-start` (once per epic) → `/develop` (once per story, or batched for multiple small items) → `/epic-close` (once per epic after all stories merged). Alternatively, `/epic-run` chains all three phases in a single session (only pauses for promotion approval). Use `/release` standalone to promote `beta` to `main` without a prior epic definition. `/mini-epic` and `/batch-develop` are the mid-size workflow for cohesive multi-item work that doesn't warrant full epic planning. `/dependabot`, `/fix-e2e`, and `/review-pr` are maintenance/support workflows invoked on demand.

### Skill Task Tracking

Execution skills track their steps with the harness task tools. The standard rules (referenced by each skill as "Standard task-tracking rules"):

- **Create the task list up front** (one task per skill step) before executing step 1, and keep it 1:1 with the skill's step numbering.
- **Mark progress live**: set a task `in_progress` before starting its step and `completed` immediately after finishing it — never batch updates.
- **Recovery**: after context compaction or session resume, call `TaskList` first and continue from the earliest non-completed task instead of restarting the skill.
- **Dynamic tasks**: work discovered mid-skill (fix loops, in-session fix PRs) gets its own task appended at the point of discovery, so the list stays a faithful record.

### Shared Mechanics Scripts

Deterministic git/GitHub mechanics live in `scripts/` — skills and agents call these instead of inlining bash:

| Script                                                 | Purpose                                                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `scripts/ci-wait.sh <pr> [beta\|main]`                 | Canonical CI-gate wait: mergeability precheck, check-runs polling, timeouts, rate-limit backoff |
| `scripts/board.sh <issue> <status>`                    | GitHub Projects board mutations (owns the board IDs)                                            |
| `scripts/squash-merge.sh <pr> "<subject>" [body-file]` | Squash merge with trailer preservation and skip-ci guard                                        |
| `scripts/worktree-done.sh <path> [branch]`             | End-of-session worktree + branch cleanup (run from the base repo)                               |
| `scripts/check-trailers.sh <base> <head>`              | Trailer verification for a commit range                                                         |
| `scripts/update-jest-timings.mjs <run-id>`             | Refresh `scripts/jest-timings.json` (Jest shard balancing weights) from a CI run's artifacts    |

### Acceptance & Validation

Every epic has two phases: **Development** (`/develop`) where QA and E2E write and run tests for each story and the applicable PR reviewers approve per the **PR Review Gate** below; and **Epic validation** (`/epic-close`) where E2E coverage is confirmed and UAT runs before promotion. The only human gate is `beta` → `main` — the user approves after reviewing the change inventory. Feedback goes to `/tmp/notes.md`; fixes loop autonomously until approved. This is the release/promotion feedback channel specifically — the `/batch-develop` work queue uses a separate file, `/tmp/batch-queue.md`, to avoid the two protocols colliding on one path.

### Key Rules

- **User approval required for promotion** — the user is the final authority on `beta` → `main` promotion
- **Automated before manual** — all automated tests must be green before the user validates
- **Iterate until right** — failed validation triggers a fix-and-revalidate loop (user writes feedback to `/tmp/notes.md`, system fixes autonomously and re-presents)
- **Acceptance criteria live on GitHub Issues** — stored on story issues, summarized on promotion PRs
- **Security review conditional** — the `security-engineer` reviews PRs touching security-relevant files per the **PR Review Gate**; not every story PR requires it (see Security Review Trigger Rules)
- **Test agents own all tests** — `qa-integration-tester` owns unit and integration tests; `e2e-test-engineer` owns Playwright E2E browser tests. Developer agents do not write tests.
- **Flat delegation model** — the orchestrator launches all agents directly. The `dev-team-lead` produces implementation specs, reviews agent output, and handles commits/PR creation. The orchestrator routes specs to `backend-developer`, `frontend-developer`, `translator`, `qa-integration-tester`, and `e2e-test-engineer`.
- **Story sizing (Spec-Lite)** — `dev-team-lead [MODE: spec]` classifies each work item S/M/L. S-sized items (single-file or trivially scoped) get a 5–10 line Spec-Lite and a single implementer plus QA instead of the full multi-agent fan-out; M/L get the full spec pipeline.
- **Continue agents through fix loops** — fix iterations continue the previously launched agent via SendMessage (it keeps the context it built) instead of launching a fresh agent each round.
- **dev-team-lead is launched once per story** — the `[MODE: spec]` launch is the only cold start; all subsequent `[MODE: review]` and `[MODE: commit]` invocations for that story continue the same agent via SendMessage, so it never re-reads the spec, the checklist, or the changed files it already holds.
- **CI is gated once, at merge time** — `[MODE: commit]` ends when the PR exists; reviews run in parallel with CI, and the single `scripts/ci-wait.sh` call happens right before merge.
- **EPIC-21 restructure stories follow extra rules** — capability map, IA placement, single route source, pattern baseline, glossary canon, full E2E gating and no real data; see **UX Restructure Rules (EPIC-21)** below.

### PR Review Gate

Every story/bug PR is reviewed by the applicable subset of:

- `product-architect` — always (architecture compliance, test coverage, code quality). Skipped only when product-architect is the PR's own author.
- `security-engineer` — conditional: only when the PR touches security-relevant files (auth, API routes with data access, Dockerfile, dependency manifests). See Security Review Trigger Rules in `.claude/skills/develop/SKILL.md`. Skipped for frontend-only, test-only, or CSS-only PRs.
- `product-owner` — user-story PRs only (requirements coverage, acceptance criteria). Skipped for bug-only PRs.
- `ux-designer` — only for PRs touching `client/src/` (token adherence, visual consistency, dark mode, accessibility).

All requested reviewers must approve per the Reviewer Verdict Policy below before merge. Reviews start as soon as the PR exists — they run in parallel with CI, not after it.

### Reviewer Verdict Policy

One verdict matrix for all reviewer agents (product-architect, security-engineer, product-owner, ux-designer) — **fix-or-block, no deferrals**: every finding is fixed in the session that found it, and the session ends with no new open issues or PRs.

- **`gh pr review --approve`** — **only with zero findings.** An approval that lists findings is a policy violation.
- **`gh pr review --request-changes`** — **any finding, of any severity** (Critical through Low, nits included), including out-of-scope findings in touched or adjacent code. Label each finding `fix-in-session`. It is fixed in-session: in this PR when it touches this PR's files or their immediate neighbours, otherwise as a **separate fix PR in the same session** that the orchestrator schedules immediately (before the next story or batch item) and drives to merge. A finding that needs a schema change or a new dependency is still fixed in-session — it just goes through the architect first.
- **Never file follow-up, deferral, or "tech-debt later" issues** — this applies to every agent, not just reviewers. There is no "approve and track it in an issue" path. Creating issues remains allowed only for **new work the user asks for** and **bugs the user reports** (e.g. `/develop` description entries, `/release` feedback grouping, `/mini-epic` work items).
- **Findings that need a product decision** (ambiguous requirement, conflicting AC, a trade-off only the user can make) are escalated to the user **in-session** with the options laid out — never filed as an issue for later.
- **Never use `--comment` as a verdict** — with one mechanical exception: GitHub rejects `--approve`/`--request-changes` from the token that authored the PR. When that happens, post the review as a comment whose **first line** is `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`; the orchestrator treats it identically.
- **The external review loop is capped at 2 rounds.** If findings remain after round 2, stop and escalate them to the user in-session instead of looping further — never convert them into issues.

### UX Restructure Rules (EPIC-21)

A **restructure story** is any sub-issue of EPIC-21 (#2190) — list them with `gh api repos/steilerDev/cornerstone/issues/2190/sub_issues --paginate --jq '.[].number'`. Its PR is a **restructure PR**. These rules add to, and where they conflict override, the rest of this file:

- **NavConfig is the only route source.** Navigation (sidebar, phone shell, title menus, command-search destinations) comes from NavConfig (`client/src/navigation/navConfig.ts`), which references route ids (property `route`, never paths) of the shared route map (`shared/src/routes/`, exported from `@cornerstone/shared`). App URLs — client and server (vCard, iCal, OIDC redirects) — are built only with `routeUrl(id, params?, query?)`: no hand-written tab arrays and no `SubNav` (deleted in #2233; `ObjectTabs` is the one tab component; `client/src/navigation/noTabRows.test.ts` fails on both), no string-literal app paths (`client/src/navigation/routeSource.test.ts` fails on them; `/api/…` paths are exempt). The sidebar highlights exactly one entry, resolved from the route map (`resolveNavActive`), never by `NavLink` prefix matching. A NavConfig view whose final home is not built yet carries `interimUntil: <route id>` and is shown only while that route is unserved; the story that serves the route deletes it (wiki Architecture › Sidebar from NavConfig). A route is added or changed in `shared/src/routes/routeMap.ts` **and** `plan/restructure/routemap.json` in the same PR — `npm run plan:check` fails when they disagree; `client/src/App.tsx` declares pages with `routePattern(id)` and generates redirects from `LIVE_REDIRECT_ROUTES`, never hand-written `<Navigate>` routes. The story that builds a target page flips its route-map `stage` to `done` and deletes `interim` (ADR-038 §2, wiki Route Map › Rollout stage).
- **Capability-map rule.** Each story names the capability ids it touches (in the issue and the PR body) and updates `plan/restructure/capmap.json` (plus `routemap.json` on any route change) in the same PR. Capabilities may be moved, merged or tucked away, never removed; demoted ones stay at most 2 clicks from their object's page (ADR-038 §4–§5). Only the owner may decide an exception, recorded in the capability's note with date and source while its id stays: #2393 removed the Companies trade chips and Group by control and the Documents tag filter (owner decision 2026-12-06, promotion PR #2388 review). `npm run plan:check` runs on every PR and enforces placement and the click bound for every capability, capmap ↔ inventory consistency, route coverage and drift against `client/src/App.tsx`, the pattern baseline, the Phase-0 defect registry (`plan/restructure/defects.json`: every listed test file exists and names its defect id) and privacy. It cannot see a removal (a capability deleted from both files, or a permanent route-map entry deleted together with its route), so reviewers check the diffs of `plan/restructure/capabilities.json`, `capmap.json`, `routemap.json` and `defects.json` for removed entries.
- **IA placement named per story.** Every touched capability states its placement as `Section › view › surface`, consistent with NavConfig and the route map.
- **Glossary English canon.** English terms in `client/src/i18n/glossary.json` are the canonical UI words: `en` labels use them verbatim, other locales use the approved translation. Retired words survive only as search aliases ("formerly …"). Plain words over jargon — "Gantt" is an alias, never a label.
- **Full E2E gating.** Restructure PRs wait on `bash scripts/ci-wait.sh <pr> main` (Quality Gates + E2E Gates) even though they target `beta`.
- **Pattern baseline.** No count in `plan/restructure/baseline.json` may rise. The dev-team-lead checks it in every `[MODE: review]`; lowered counts, new screens and consumed planned components are re-baselined in the same PR. Glossary exemption (#2192): a new money label equal to an English form of a term in `client/src/i18n/glossary.json` is not a rise — it is reported as "baseline is behind" and recorded by `npm run plan:build` in the same PR. First-search-field exemption (#2234): an existing screen's `searchFields` going 0 → 1 (its one own search field) is likewise "baseline is behind", not a rise; the counter cannot see `data-page-search`, so it relies on its existing picker and command-search exclusions, and 0 → 2 or 1 → 2 still fails. `primaryButtons` counts a primary class only on a primary-capable element (#2252): a component tag (always), a built-in `button`, `a`, `input`, `label` or `summary`, or another built-in tag with a literal `role` of `button`/`link`/`menuitem`/`tab` or an `onClick`; a primary class on a decorative `span`/`div` (a count bubble, a step dot) is not counted.
- **Figure consistency registry (#2232).** Every Left to spend, Still to pay, Paid, Ready to submit or holds-up figure in the UI marks its figure element with `data-figure="<kind>"` (closed list `client/src/types/figureKind.ts`; the element's text is the formatted figure only). Every EPIC-21 surface is registered in `e2e/fixtures/figureSurfaces.ts` (`PROJECT_SURFACES`, `SUBJECT_SURFACES`; `PENDING_SURFACES` is empty). A change that adds or rebuilds such a surface adds its entry to `e2e/fixtures/figureSurfaces.ts` in the same PR. It adds its file to the guard list in `client/src/types/figureKind.test.ts` and keeps `e2e/tests/consistency/figure-consistency.spec.ts` green. A screen shows at most one `left-to-spend` figure and none of its former labels. Breakdown rows (the Money breakdown's area, item, line, type, category and source rows) are parts of a figure, not figures, so they carry no `data-figure`; the server test checks that they add up to the facts. A new endpoint returning such a figure adds an assertion to the consistency block of `server/src/services/moneyService.fixture.test.ts` (money) or `server/src/routes/figures.consistency.test.ts` (holds up) (wiki Architecture › Figure consistency).
- **Synthetic fixtures only** — tests, E2E fixtures, seeds, docs screenshots and examples use invented data.
- **No real data in the repo, wiki, issues or PRs.** No real names, phone numbers, e-mail addresses, street addresses, real money figures or real record titles — in code, fixtures, `plan/restructure/`, wiki/ADRs, issue and PR titles/bodies/comments, or commit messages. Quote results and aggregates, never rows. Backups, restore folders and `.mockups/` stay git-ignored. Check text with `node plan/restructure/scripts/scan-privacy.mjs` (`--stdin` for issue/PR text); CI runs the generic profile, and locally `--denylist-db <local backup>` additionally catches real names and amounts.
- **No follow-up issues.** Every finding is fixed in the story that raised it — by reviewers and implementers alike.

### Delegation Enforcement

The orchestrator launches all implementation agents directly using specs produced by the `dev-team-lead`. The dev-team-lead never launches sub-agents — it operates in three modes (spec, review, commit) and never modifies production files.

The orchestrator runs a **trailer verification** after every commit:

1. Commit trailers must include appropriate co-authors for production file changes
2. Files under `server/` or `shared/`, excluding `*.test.ts`/`*.test.tsx` → must have `backend-developer` trailer
3. Files under `client/` (except `client/src/i18n/de/`, `client/src/i18n/glossary.json`, and `*.test.ts`/`*.test.tsx`) → must have `frontend-developer` trailer
4. Files under `client/src/i18n/de/` or `client/src/i18n/glossary.json` → must have `translator` trailer
5. Files under `e2e/` → must have `e2e-test-engineer` trailer
6. Files matching `*.test.ts` or `*.test.tsx` outside `e2e/` (co-located unit/integration tests) → must have `qa-integration-tester` trailer

Commits that change production files without the appropriate co-author trailers (see the Canonical Agent Trailers table below) are rejected and re-committed with corrected trailers.

Production files: any file under `server/`, `client/`, or `shared/`.

### Agent Attribution

All agents must clearly identify themselves:

- **Commits**: `Co-Authored-By: Claude <agent-name> <noreply@anthropic.com>` — the agent name only; trailers carry **no model version** (models are selected via aliases in agent frontmatter and change over time).
- **GitHub comments**: prefix with `**[agent-name]**` (e.g., `**[backend-developer]** This endpoint...`)
- **Orchestrator**: when committing work produced by an agent, use that agent's name in the trailer.

### Canonical Agent Trailers

The canonical trailer is the agent name with **no model version**:

```
Co-Authored-By: Claude <agent-name> <noreply@anthropic.com>
```

e.g. `Co-Authored-By: Claude backend-developer <noreply@anthropic.com>`. Valid `<agent-name>` values are exactly the 11 agents in the Agent Team table. Models are selected via aliases (`haiku`/`sonnet`/`opus`) in each agent's frontmatter and resolve to the latest model of that tier — embedding a version in the trailer only creates drift, so don't. Legacy trailers with a parenthesized model (`Claude backend-developer (Haiku 4.5)`) exist throughout history and remain valid for verification purposes; never write new ones.

## Git & Branching

### Commit Conventions

All commits follow [Conventional Commits](https://www.conventionalcommits.org/):

- **Types**: `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`, `build:`, `ci:`
- **Scope** optional but encouraged: `feat(work-items):`, `fix(budget):`, `docs(adr):`
- **Breaking changes**: Use `!` suffix or `BREAKING CHANGE:` footer
- Every completed task gets its own commit with a meaningful description
- **Link commits to issues**: When a commit resolves work tracked in a GitHub Issue, include `Fixes #<issue-number>` in the commit message body (one per line for multiple issues). Note: `Fixes #N` only auto-closes issues when the commit reaches `main` (not `beta`).
- **Always commit, push to a feature branch, and create a PR after work is complete.** Do not leave work uncommitted or unpushed. Never push directly to `main` or `beta`.

### Branching Strategy

**Never commit directly to `main` or `beta`.** All changes go through feature branches and pull requests.

- **Branch naming**: `<type>/<issue-number>-<short-description>` (e.g., `feat/42-work-item-crud`, `fix/55-budget-calc`)
- **Never push a `worktree-<anything>` branch.** Sessions run in git worktrees with auto-generated branch names. Before pushing, always rename the branch to match the naming convention above: `git branch -m <type>/<issue-number>-<short-description>`. If the scope of work is not yet clear, determine it before pushing — do not publish placeholder branch names.

### Session Isolation (Worktrees)

**Sessions run in git worktrees.** The user starts each session in a worktree manually.

**Rebase onto `beta` at session start.** Worktrees are created from `main`. Before doing any work in a fresh session, rebase to `beta`: `git rebase origin/beta`. Skip only if the branch is already based on `beta`.

**NEVER `cd` to the base project directory to modify files.** All file edits, git operations, and commands must be performed from within the git worktree assigned at session start. The base project directory may have other sessions' uncommitted changes. This applies to subagents too — all file reads, writes, and exploration must use the worktree path.

**Agent-memory updates must be committed from session worktrees.** Never leave `.claude/agent-memory/` edits uncommitted in the base checkout — commit them as part of the session's own PR (riding along with the production-code changes), matching current practice.

**Clean up worktrees when work is complete.** Once a session's work is finished — its PR is merged (or the work is deliberately abandoned) and the worktree has no uncommitted changes — run `bash scripts/worktree-done.sh <path> [branch]` from the base repository. It refuses dirty worktrees, handles the wiki-submodule removal quirk, and deletes the local branch only when a merged PR exists (squash merges make `-d` refuse, so it uses `-D` behind that check). Never remove a worktree another active session may be using — when in doubt, leave it and note it for manual cleanup.

### Release Model

Cornerstone uses a two-tier release model:

| Branch | Purpose                                                 | Release Type                            | Docker Tags              |
| ------ | ------------------------------------------------------- | --------------------------------------- | ------------------------ |
| `beta` | Integration branch — feature PRs land here              | Beta pre-release (e.g., `1.7.0-beta.1`) | `1.7.0-beta.1`, `beta`   |
| `main` | Stable releases — `beta` promoted after epic completion | Full release (e.g., `1.7.0`)            | `1.7.0`, `1.7`, `latest` |

**Merge strategies:**

- **Feature PR -> `beta`**: Squash merge (clean history)
- **`beta` -> `main`** (epic promotion): Merge commit (preserves individual commits so semantic-release can analyze them)

- **Hotfixes:** Cherry-pick any `main` hotfix back to `beta` immediately. See `/release` for merge-back, release summary, and DockerHub sync details.

### Branch Protection

Both `main` and `beta` require PRs with passing `Quality Gates`. `main` additionally requires `E2E Gates`. Force pushes and deletions are blocked on both branches.

Full E2E tests (16 jobs, sharded per viewport: desktop ×4, tablet ×6, mobile ×6 — see the `e2e` matrix in `ci.yml`) run on all PRs for visibility. `Quality Gates` covers ESLint (zero warnings), the Prettier format check, typecheck, Stylelint, build, unit tests, Docker build, and E2E smoke tests — ESLint and the format check run on every PR regardless of path filter — it does **not** wait for full E2E shards, so beta PRs can merge quickly. `E2E Gates` is a separate required check on `main` only — it waits for all E2E shards and blocks promotion if any fail. On `main`-targeted PRs, E2E shards also use fail-fast: the first non-recoverable failure stops the shard (`maxFailures: 1`) and cancels remaining shards.

### Local Validation Policy

**Before handing back to the dev-team-lead, implementing agents MUST run lint and format and verify they are clean:**

```bash
npm run lint:fix    # auto-fix all fixable issues
npm run format      # apply Prettier formatting
npm run lint        # must report zero warnings or errors (CI-enforced)
```

If `npm run lint` still reports warnings or errors after auto-fix, they must be resolved before handback. Repo-wide `npm run format` is drift-free (`wiki/` is Prettier-ignored). The dev-team-lead validates lint cleanliness as part of `[MODE: review]` — work with outstanding lint issues is returned for fixes.

**Agents that change `.ts`/`.tsx` files (tests included) MUST also type-check each workspace they touched before handback**, because Jest is transpile-only and does not report type errors (see Testing › Testing Approach):

```bash
npx tsc --noEmit -p server/tsconfig.json   # likewise client/, shared/ or e2e/
npx tsc --noEmit -p tsconfig.mocks.json    # when root __mocks__/ changed
```

Server and client read `@cornerstone/shared` from `shared/dist`, so after a `shared/` change run `npm run build -w shared` before checking them. It must report zero errors.

**Do NOT run `npm test`, the full `npm run typecheck`, or `npm run build` manually.** CI Quality Gates (typecheck + test + build) run on every PR and own full validation; the per-workspace `tsc --noEmit` above is the only local type check.

To validate your work: **commit and push**. After pushing, **always wait for the required CI gates to pass** before proceeding to the next step. When running tests locally: only run specific files (`npx jest path/to/specific.test.ts --maxWorkers=1`), never the full suite — the sandbox is resource-constrained and CI owns full validation.

The only exception is the QA agent running a specific test file it just wrote (e.g., `npx jest path/to/new.test.ts`) to verify correctness before committing — but never `npm test` (the full suite).

### CI Gate Polling (canonical pattern)

**Use `bash scripts/ci-wait.sh <pr-number> [beta|main]`** — the single canonical CI wait. It performs the mergeability precheck (CI may not run, or silently hang, on a conflicted PR), then polls the required gate checks (`Quality Gates` on beta PRs, plus `E2E Gates` on main PRs) with timeouts (600s / 900s, override via `CI_WAIT_TIMEOUT=<seconds>`) and rate-limit backoff.

**CI is gated once per PR, at merge time.** Reviews and CI run in parallel after the PR is created; the single `ci-wait.sh` call happens right before merging. Do not wait for CI before starting reviews, and do not re-wait on a SHA that already passed.

Do **not** hand-roll polling loops, and do **not** use `gh pr checks --watch` or `gh pr checks --json` — neither works with this repo's GitHub Rulesets setup (`--json` silently returns nothing). The script polls the commit check-runs API (`gh api repos/<repo>/commits/<sha>/check-runs`) instead, which is the reliable source.

If the script reports `CONFLICTING`, rebase onto the target branch, force-push, and re-run it. If it times out with **no check-runs at all**, suspect a `[skip ci]` directive on the head commit (see CI Skip-Directive Quirks below).

### CI Skip-Directive Quirks (two failure modes when CI stops firing)

A GitHub Actions quirk can leave a PR `MERGEABLE` but `BLOCKED` because the required `Quality Gates` / `E2E Gates` checks did not run on the current HEAD. Diagnose with `gh pr view <PR> --json mergeable,mergeStateStatus,headRefOid` (state `BLOCKED`/`MERGEABLE`) and `gh api repos/steilerDev/cornerstone/commits/<sha>/check-runs` (empty or missing the required check names).

**Squash title containing a `[skip ci]` directive**

GitHub Actions parses **any commit's first line** for `[skip ci]` (and equivalents: `[ci skip]`, `[skip actions]`, `[actions skip]`, `[skip-checks: true]`). When a PR's title or body intentionally references `[skip ci]` (e.g., a docs PR explaining the directive), the squash-merge to `beta` picks up that title as the merged commit's first line. The directive then suppresses **all** workflows that would otherwise fire on that push, including `pull_request:synchronize` runs on any open `beta -> main` PR — the promotion PR is blocked.

Detect: head commit's first line literally contains `[skip ci]`; `gh run list --commit <sha>` is empty.

**Prevention:** `scripts/squash-merge.sh` refuses subjects containing a skip directive — always merge through it with a clean subject. Likewise, do not include `[skip ci]` (or equivalents) verbatim in PR titles — reference them with code spans (`` `[skip ci]` ``) or rewrite as "the CI-skip directive".

**Recovery if it already happened:** push another commit to `beta` via a fresh tiny PR with a clean title (e.g., `chore: retrigger promotion CI`). That advances HEAD with a clean message, fires `pull_request:synchronize` on the promotion PR, and CI runs normally.

### Squash-Merge Trailer Preservation (canonical pattern)

GitHub's default `--squash` merge body varies with commit count and shape and cannot be relied on
to preserve agent trailers. **Every squash merge goes through
`bash scripts/squash-merge.sh <pr-number> "<subject>" [body-file]`**, which rebuilds the squash
commit's subject and body explicitly: it collects `Co-Authored-By:` trailers from all of the PR's
commits, normalizes label casing, deduplicates, appends them under the body, and refuses subjects
containing a CI-skip directive.

Write the body (1–3 summary bullets plus `Fixes #<issue-number>` lines) to a temp file and pass it
as the third argument.

**Note**: this only applies to squash merges carrying agent trailers. It does not apply to the
`beta` → `main` promotion merge (`gh pr merge --merge`), which preserves individual commits (and
their trailers) natively by design — see the Release Model table above.

### Trailer Verification Script

`scripts/check-trailers.sh <base-ref> <head-ref>` is the single source of truth for "does this
commit range carry the trailers CLAUDE.md's Delegation Enforcement rules require." It is used in
two places:

1. **`/develop` step 6h / step 9** (orchestrator, before merging) — run it directly instead of
   hand-checking with grep.
2. **CI's `trailer-check` job** (automated, on every PR touching production paths, including `e2e/`) — see
   `.github/workflows/ci.yml`.

Detection inside the script is case-insensitive and accepts both the current de-versioned trailer
form (`Claude <agent> <noreply@anthropic.com>`) and the legacy parenthesized-model form
(`Claude <agent> (Model X.Y) <noreply@anthropic.com>`) so history-spanning ranges still verify.
Writing trailers is always the canonical de-versioned form. The rules apply only to files changed
by non-merge commits that themselves carry a Claude agent trailer — files changed solely by commits
without one (human edits, or Dependabot bumps aggregated into a `beta` → `main` promotion PR) are not
subject to them, while a required trailer on any commit in the range still satisfies a rule.

### Enforcement Hooks

`.claude/settings.json` registers a `PreToolUse` hook on the Bash tool
(`scripts/hooks/bash-guard.mjs`) that enforces two rules at the harness level:

1. **Protected pushes are blocked** — `git push` targeting `main`/`beta`, and any push of a
   `worktree-*` branch, is rejected before it runs.
2. **Trailer pre-check on commit** — when staged files require agent trailers per Delegation
   Enforcement rules 2–6, a `git commit` whose message misses a required trailer is rejected at
   commit time (mirrors `scripts/check-trailers.sh`; commits with no Claude trailer at all are
   treated as human-authored and skipped, matching CI).

### GitHub Rate-Limit Retry Policy

When `gh` or `git push` commands fail with a GitHub rate-limit error (primary API limit, secondary abuse limit, or `HTTP 403`/`HTTP 429` with a rate-limit message), retry with **exponential backoff** instead of aborting:

- Detect: stderr contains `rate limit`, `secondary rate limit`, `abuse detection`, `was blocked`, `HTTP 403`, or `HTTP 429`
- Backoff schedule: 30s → 60s → 120s → 240s → 480s (cap 480s, max 6 attempts)
- Honor `Retry-After` / `X-RateLimit-Reset` headers when present (use the larger of the header value and the current backoff step)
- Only retry transient rate-limit failures. Permission errors, merge conflicts, and other non-transient failures must not be retried
- Log each retry attempt with its wait duration so the user can see progress

`scripts/ci-wait.sh` implements this backoff for CI-gate polling; apply the same policy manually for other `gh` operations.

## Tech Stack

| Layer                      | Technology                     | Version           | ADR     |
| -------------------------- | ------------------------------ | ----------------- | ------- |
| Server                     | Fastify                        | 5.x               | ADR-001 |
| Client                     | React                          | 19.x              | ADR-002 |
| Client Routing             | React Router                   | 7.x               | ADR-002 |
| Database                   | SQLite (better-sqlite3)        | --                | ADR-003 |
| ORM                        | Drizzle ORM                    | 0.45.x            | ADR-003 |
| MCP protocol               | `@modelcontextprotocol/server` | 2.6.x             | ADR-043 |
| Bundler (client)           | Webpack                        | 5.x               | ADR-004 |
| Styling                    | CSS Modules                    | --                | ADR-006 |
| Testing (unit/integration) | Jest (ts-jest)                 | 30.x              | ADR-005 |
| Testing (E2E)              | Playwright                     | 1.63.x            | ADR-005 |
| Language                   | TypeScript                     | ~6.0              | --      |
| Runtime                    | Node.js                        | 24 LTS (>= 24.15) | --      |
| Container                  | Docker (DHI Alpine)            | --                | --      |
| Monorepo                   | npm workspaces                 | --                | ADR-007 |

Full rationale for each decision is in the corresponding ADR on the GitHub Wiki.

## Project Structure

```
cornerstone/
  package.json              # Root workspace config, shared dev dependencies
  CLAUDE.md                 # This file
  Dockerfile                # Multi-stage Docker build
  plan/                     # Requirements document
    restructure/            # EPIC-21 capability map, route map, pattern baseline + plan:check scripts
  wiki/                     # GitHub Wiki (git submodule) — architecture, ADRs, API contract
  shared/                   # @cornerstone/shared — TypeScript types
    src/types/              # API types, entity types
    src/lib/                # shared helpers (report math, report key sets, formatting)
    src/reportPdf/          # report PDF builders, subpath @cornerstone/shared/reportPdf (ADR-034)
  server/                   # @cornerstone/server — Fastify REST API
    src/
      routes/               # Route handlers by domain
      plugins/              # Fastify plugins (auth, db, etc.)
      services/             # Business logic
      db/schema.ts          # Drizzle schema definitions
      db/migrations/        # SQL migration files
  client/                   # @cornerstone/client — React SPA
    src/
      components/           # Reusable UI components
      pages/                # Route-level pages
      hooks/                # Custom React hooks
      lib/                  # Utilities, API client
  e2e/                      # @cornerstone/e2e — Playwright E2E tests
    containers/             # Testcontainers setup
    fixtures/               # Test fixtures and helpers
    pages/                  # Page Object Models
    tests/                  # Test files by feature/epic
  docs/                     # @cornerstone/docs — Docusaurus site
    src/                    # Markdown content (guides, getting-started, development)
```

## Dependency Policy

- **Always use the latest stable (LTS if applicable) version** of a package when adding or upgrading dependencies
- **Pin dependency versions to a specific release** — use exact versions rather than caret ranges (`^`) to prevent unexpected upgrades
- **Avoid native binary dependencies for frontend tooling.** Tools like esbuild, SWC, Lightning CSS, and Tailwind CSS v4 (oxide engine) ship platform-specific native binaries that crash on ARM64 emulation environments. Prefer pure JavaScript alternatives (Webpack, Babel, PostCSS, CSS Modules). Native addons for the server (e.g., better-sqlite3) are acceptable since the Docker builder can install build tools. esbuild has been fully eliminated from the dependency tree.
- **Zero known fixable vulnerabilities in the runtime image.** Run `npm audit --omit=dev` before committing dependency changes. It covers the npm packages that ship: the Dockerfile installs with `npm ci --omit=dev`, `client` `dependencies` are both bundled into `client/dist` and installed in the image, and `docs/` and `e2e/` declare only devDependencies. This holds only while every package imported by shipped code (`server/src`, `shared/src`, non-test `client/src`) is declared in that workspace's `dependencies` — webpack bundles whatever client code imports regardless of dependency type, so an undeclared or devDependency import ships unaudited. Base-image OS packages are outside `npm audit` and covered by the Docker Scout scan in `release.yml`. It must report 0, and any fixable runtime vulnerability is resolved in-session (bump, or a range-scoped `overrides` entry).
- **Non-runtime vulnerabilities may be accepted.** Dev tooling, test, release and docs packages (anything excluded by `--omit=dev`) may carry known vulnerabilities when the only fix would cost capability or stability: a downgrade (e.g. `npm audit fix --force` proposing an older major), or complex, brittle override/pinning chains. Fix them when a clean path exists: a normal in-range or latest-version bump, or a single simple override. Otherwise record the residual in the PR or report, and the matching Dependabot alert may be dismissed as `tolerable_risk` with user approval. Never weaken a runtime package to fix a dev-only finding.
- **Always regenerate the lockfile with `npm install`, not `npm install --package-lock-only`** — `--package-lock-only` can silently nest a dependency under a workspace directory instead of hoisting it to the root `node_modules/`, breaking TypeScript type resolution for other workspace consumers. After any `package.json` edit, run a full `npm install` to produce a correct lockfile.
- **Root hoisting anchors for CLI-loaded tools.** `webpack-cli` resolves `webpack` and `webpack-dev-server`, and `babel-loader` resolves its `@babel/core` peer, from their own root-hoisted location. So whenever the root slot holds a different version than the workspace pins (a different major forced by `docs/` (Docusaurus), or just a different minor), the workspace's nested copy is never used. Declare the workspace's exact version as a **root devDependency** too (currently `webpack`, `webpack-dev-server`, `@babel/core`), keep it identical to the workspace pin, and range-scope any root override (`pkg@>=X <Y`) so it never matches the anchored major. CI's `check-single-dep-version.sh konva webpack pdfmake pdf-lib i18next` step enforces the `webpack` anchor. `webpack-dev-server` and `@babel/core` intentionally keep a second, nested copy (Docusaurus and Jest stay on the old major).
- **Node engine floor `>=24.15.0`** (stylelint 18 and stylelint-config-standard 41 declare `^24.15`; Babel 8 still needs `^22.18.0 || >=24.11.0`; the project is 24-only). Root `engines` declares it and the Dockerfile's `npm ci --engine-strict` enforces it. `.nvmrc` and the Docker base tags stay at the bare major `24`, which floats to the latest 24.x; pinning a minor would freeze or downgrade it.
- **One version of the report PDF libraries (#2426).** `pdfmake`, `pdf-lib` and `i18next` are `dependencies` of both `client` and `server` (the server renders the same bank report, ADR-043 §13), pinned to the same exact version in both; CI's `check-single-dep-version.sh` step fails on a second copy, because the parity test needs one pdfmake on both sides. Bump them together. `unpdf` (root devDependency, the parity test's PDF text extractor) declares `pdfjs-dist` and the native `@napi-rs/canvas` as optional peers: neither may be installed (`npm ls @napi-rs/canvas pdfjs-dist` stays empty).
- **Accepted `npm ls` residual (Babel 8, #1823).** Jest's `babel-preset-current-node-syntax` depends on 15 `@babel/plugin-syntax-*@7` packages with peer `@babel/core ^7`, and no 8.x of them will ever exist. With the root `@babel/core@8` anchor, every `npm install`/`npm ci` prints 15 `ERESOLVE overriding peer dependency` warnings, and any `npm ls` that reaches `@babel/core` (including `npm ls --all`) exits 1 with exactly one problem, `invalid: @babel/core@8.x …/node_modules/@babel/core`. This is runtime-harmless: Jest transforms with ts-jest, and its Babel internals keep a nested core 7. Never treat that exit code alone as a failure. To sweep for _new_ invalid edges, run `npm ls --all 2>&1 | grep -oE '"[^"]+" from [^ ,]+' | sort -u | grep -v 'from node_modules/babel-preset-current-node-syntax/node_modules/@babel/plugin-syntax-'`. It must print nothing. Remove this bullet once Jest drops those 7.x syntax plugins.
- **Accepted `npm audit` residual (glob/minimatch, major-only fix).** GHSA-3g3m-2fjr-6pw4 (glob `<13.0.7`) and GHSA-g3hv-75wg-m249 (minimatch `<11.0.1`) account for every remaining `npm audit` row (42 moderate as of 2026-11-30). They enter through testcontainers → archiver-utils (`glob ^10`), jest/test-exclude (`minimatch ^10`) and npm's bundled tree. All are dev/release tooling (`npm audit --omit=dev` is 0). Re-check on each `/dependabot` run; when archiver-utils, jest or npm move to a patched major, take it and delete this bullet.

## Coding Standards

### Naming Conventions

| Context                        | Convention                   | Example                                     |
| ------------------------------ | ---------------------------- | ------------------------------------------- |
| Database columns               | snake_case                   | `created_at`, `budget_category_id`          |
| TypeScript variables/functions | camelCase                    | `createdAt`, `getBudgetCategory`            |
| TypeScript types/interfaces    | PascalCase                   | `WorkItem`, `BudgetCategory`                |
| File names (TS modules)        | camelCase                    | `workItem.ts`, `budgetService.ts`           |
| File names (React components)  | PascalCase                   | `WorkItemCard.tsx`, `GanttChart.tsx`        |
| API endpoints                  | kebab-case with /api/ prefix | `/api/work-items`, `/api/budget-categories` |
| Environment variables          | UPPER_SNAKE_CASE             | `DATABASE_URL`, `LOG_LEVEL`                 |

### TypeScript

- Strict mode enabled (`"strict": true` in tsconfig)
- Use `type` imports: `import type { Foo } from './foo.js'` (enforced by ESLint `consistent-type-imports`)
- ESM throughout (`"type": "module"` in all package.json files)
- Include `.js` extension in import paths (required for ESM Node.js)
- No `any` types without justification (ESLint `@typescript-eslint/no-explicit-any` warns, and CI fails on any warning)
- Prefer `interface` for object shapes, `type` for unions/intersections

### Linting & Formatting

- **ESLint**: Flat config (`eslint.config.js`), TypeScript-ESLint rules, React plugin for client code
- **Prettier**: 100 char line width, single quotes, trailing commas, 2-space indent
- Run `npm run lint` to check, `npm run lint:fix` to auto-fix
- Run `npm run format` to format, `npm run format:check` to verify

### API Conventions

- All endpoints under `/api/` prefix, except the protocol endpoints `/.well-known/oauth-*`, `/oauth/*` and `/mcp` (ADR-043), which use RFC/MCP shapes and authenticate themselves
- **OAuth access tokens (`csat_`)** work on `/api/*` only together with the per-boot MCP dispatch marker (inside an MCP tool call). Their reach is `server/src/plugins/oauthPolicy.ts`: `project` = the personal-token policy minus the 7 file-transfer routes, plus `GET /api/config`; `admin` = the 7 user and backup administration routes; both only for MCP tool routes (catalogued and not excluded, `isToolRouteKey` in `server/src/mcp/toolRoutes.ts`); the never list and every non-tool route answer `403 SESSION_REQUIRED`. A new route that manages credentials or the own account goes on its never list. Every new `/api` route is added to `server/src/test-helpers/apiTokenRoutes.ts` **and** gets exactly one of: an MCP tool entry in `server/src/mcp/toolCatalog.ts` (one-line English summary, hints that differ from the method default, `input` when the route has no querystring and no body schema) or an exclusion with a reason (`file-transfer`, `session-only`, `auth-flow`, `infrastructure`) and a note in `server/src/mcp/toolExclusions.ts`. The parity test `server/src/mcp/toolRegistry.test.ts` fails until it has one; a route with neither is never exposed to MCP or reachable with an OAuth token (an error is logged at startup).
- `server/src/app.ts` registers every route plugin as `withDisplayName(xRoutes)`; a new route plugin also raises the count pinned in `server/src/app.pluginNames.test.ts` (wiki Architecture › Plugin Registration Order (Updated))
- Standard error response shape:
  ```json
  { "error": { "code": "MACHINE_READABLE_CODE", "message": "Human-readable", "details": {} } }
  ```
- A new `/api` route family needs a decision in `server/src/plugins/apiTokenPolicy.ts`: allowed for personal API tokens, or session-only (the default, `403 SESSION_REQUIRED`). A test over all registered routes fails until it is listed. No token checks in route handlers (ADR-041)
- HTTP status codes: 200 (OK), 201 (Created), 204 (Deleted), 400 (Validation), 401 (Unauthed), 403 (Forbidden), 404 (Not Found), 409 (Conflict), 500 (Server Error)

### Component Reuse Policy

Before creating a new UI component, check if an existing shared component can be used or extended. The shared component library lives in `client/src/components/` and shared styles in `client/src/styles/shared.module.css`.

**Shared components** (must be used instead of creating alternatives):

- `Badge` — status indicators, severity badges, outcome badges (parameterized by variant map). Status chips get their colour only from the shared `useStatusBadgeVariants` hook (`client/src/hooks/`), built on `client/src/components/Badge/statusBadgeVariants.tsx` (one variant map per status vocabulary, plus the diary type, outcome, severity and draft-status maps: `useStatusBadgeVariants().diaryType/diaryOutcome/diarySeverity/diaryStatus`, the last one colouring the Draft chip, and `backupOrigin` for the Uploaded badge on Settings › Backups) — no local status colour maps and no per-page status CSS classes.
- `SearchPicker` — the search-as-you-type primitive: filters and non-entity choices use it directly (`EntityFilter`, `DiaryFilters`, `HistoryObjectFilter`, `MassMoveModal`, `LinkInvoiceForm`, `InvoicePaperlessPickerModal`); **entity selection goes through `EntityPicker`**. Roving focus on `role="option"` buttons (no combobox role); input, selection chip and clear-button hit area are 44px (`--touch-target-min`). Optional `groupBy` (option groups with a heading, in order of first appearance), `renderOptionLabel` (replaces the visible title, e.g. an area path), `getOptionAriaLabel`, `getSelectedSuffix` (muted text after the selected title) — no per-option inline colours. Inline create goes through its `createAction` prop (`getLabel`, `onCreate`, `show: 'always' | 'noExactMatch'`, `showWhenEmpty`), never a separate picker. Company create rows come from `useCompanyCreateAction()`, which opens the company `ObjectForm` through `CompanyCreateProvider` (rendered once by `App.tsx`; wiki Architecture › Dialog routes)
- `EntityPicker` / `EntityPickerDialog` (`components/EntityPicker/`) — the one picker for entities, a configurable layer on `SearchPicker`: `kind` `company` · `who` (companies, then household members; value `company:<id>` / `member:<id>` via `encodeWho`/`decodeWho`) · `area` (path rows) · `orientation` · `trade` · `category` (purchase categories) · `costCategory` (cost categories; never a create row, they are created only in Project setup) · `task` · `taskOrPurchase` (`ENTITY_PICKER_KINDS`). Companies, orientations and tasks search on the server; tasks-or-purchases and areas use the app search (`GET /api/search`) from 2 characters (shorter area queries filter the host's loaded areas); trades and categories load once and filter on the client, because their built-in names are translated (a server `LIKE` cannot match a translated name). `create="auto"` (default) offers "New ‹kind› ‹text›" through `CompanyCreateProvider` (company, who) or `TagCreateProvider` (area, orientation, trade, category), none for `costCategory` and the task kinds; `create="off"`, a host function (e.g. an ObjectForm child step) or a host row object replaces it. `EntityPickerDialog` puts one in a `Modal` from 768px, a bottom `Sheet` below (capture company, TagChips "Other…"). No other entity picker: the retired `AreaPicker`, `AssignmentPicker`, `OrientationPicker`, `TradePicker`, `WorkItemPicker`, `CostLineCompanyPicker`, `CostLineTargetPicker`, `CompanyPickerDialog` and `TagPickerDialog` must not return (wiki Architecture › Entity picker and related lists)
- `RelatedList` (`components/RelatedList/`) — the one list of simple one-line relations (dependencies, milestones, offers and invoices, payments, contact persons, covered items): `RelatedListHeader` ("‹Title› (n)" plus the action slot), one secondary Add/Link (`action` `button`, or `picker` rendered inline under the header), one stretched title link per row (`NavAnchor` with origin; user text unless the row sets `titleIsUserText: false` for a translated fallback title, #2422), badges, facts and an amount, an Edit icon only when the relation has attributes (`onEdit`), and a row ⋯ whose Remove applies at once with an Undo toast (`onRemove` returns the server's `UndoToken`; `onRestored` reloads; the copy props `removeLabel` and `removedMessage(row)` replace the Remove label and the toast text, e.g. Documents' "Unlink", #2252); more than 10 rows collapse behind "Show all (n)"; no `role="status"` of its own (the toast announces). Focus after Remove and Undo comes from `useRelatedListFocus` (next row's ⋯, else previous, else the action or heading; never the body). The page stories adopt it (P4.7, P4.10, P4.12, P5.4, P5.5, P5.6); until then those pages keep their current relation UI. `CostLinesSection` is the money-table exception: it uses `RelatedListHeader` and `useRelatedListFocus`, not `RelatedList`
- `CommandSearch` — the one app-wide search (palette `Modal` from 1024px, full-screen `Sheet` below), mounted by `AppShell` only while open. Open it with `useCommandSearch().open({ query?, returnFocusRef? })`, never with a second search dialog; ⌘K / Ctrl K and the shell `/` are already wired. Under a list's search field use `SearchEverywhereRow` (`components/CommandSearch/`; `DataTable` renders it via `searchEverywhere`, default on). **`data-page-search`**: a page marks at most one field, its own list search, with `data-page-search`; the shell's `/` focuses that field (else opens `CommandSearch`), so pages never register `/` themselves (wiki Architecture › Command search).
- `Modal` — dialog overlays with backdrop, escape key, focus management
- `Sheet` (`components/Modal/`) — the sheet dialog: `variant="bottom"` (default; More sheet, New sheet), `variant="fullScreen"` (ObjectForm below 768px) or `variant="side"` (right-edge panel, `--side-sheet-width`; the Documents panel from 768px), with optional `footer`, `headerStart`, `initialFocusRef`, `focusTitleOnOpen` (focus the h2 on open; `initialFocusRef` wins), `dismissible` and `restoreFocusOnUnmount`. `Modal` and `Sheet` share the focus-restore chain `useFocusRestore`. Dialogs may stack: they layer in open order (`dialogLayer`); only the topmost dialog handles Escape and Tab, and it marks that Escape handled (`preventDefault`), so outer key handlers skip it; the toast region's buttons (Undo) join the topmost dialog's Tab cycle (`useFocusTrap`). Popovers (OverflowMenu portal, AnchoredPanel) sit above every dialog, except an `AnchoredPanel` with `layer="dialog"` (a panel whose actions open dialogs, e.g. the attention bell), which joins the dialog levels so those dialogs stack above it. For `AnchoredPanel` (`placement` `bottom-start`/`bottom-end`), a press inside a SearchPicker dropdown, another `[data-anchored-panel]`, an `[aria-modal="true"]` dialog or the toast region is not an outside press unless that container also holds the panel's anchor (its own host), and a nested non-trapping panel's Escape (capture phase, `markEscapeHandled`) closes only that panel (wiki Architecture › Grammar foundations)
- `CreateMenu` — the New menu (top-bar menu from 1024px, ＋ sheet below). Entries, order, Money-only rows and context pre-fill come from `navigation/createEntries.ts`. It provides `useCreateMenu()` (`open`/`close`/`isOpen`) and `useCreateContext()`. Pages open create targets with `useOpenCreate()` / `useCreateEntryLink()`, never a bare `navigate(routeUrl('…New'))`. The phone ＋ sheet starts with a "Log now" group of Photo · Note · Delivery tiles (last used first, kept per device; phone sheet only, not the top-bar menu). Quick-log links are built only with `useQuickLogLink()` / `quickLogHref()` (`/diary/new?start=photo|note|delivery`, carrying the page's area but never its date); the capture screen applies `start` once and removes it with a replace navigation
- `ObjectForm` — schema-driven create dialog (`Modal` from 768px, full-screen `Sheet` below): essentials first, "More details", Cancel/Save, optional Add another, discard confirm, child step for create-from-picker; a field's `visibleWhen(values)` shows it only while true (hidden fields skip focus, "More details" and errors), a `custom` field with `group: true` renders a `fieldset`/`legend`, and custom render contexts carry the step's `values`; the schema's optional `submitLabel` / `submittingLabel` replace "Save" / "Saving…". `/…/new` routes render it from `objectForms/ObjectFormRoutes` over the background or list page (wiki Architecture › Dialog routes)
- `Skeleton` — loading placeholder with configurable line count
- `EmptyState` — empty data display with icon, message, and optional action
- `FormError` — consistent error banner and field-level error display
- `Breadcrumbs` — location trail of a page's parents plus the "Back to ‹origin›" link; renders anchors via `useHref` + `useLinkClickHandler`, never a react-router `Link`. Pages use it through `navigation/PageBreadcrumbs` (parents from the route map and NavConfig, origin from router state via `readOrigin`), together with `useDocumentTitle` for the tab title (wiki Architecture › Page identity). `PageLayout` exposes a `breadcrumbs` slot for it.
- `PageLayout` has one width (1400px container, no width prop). Pages use extra width by placing sections side by side with a container query on an own wrapper, never by adding a page `max-width` or stretching one card; Settings card pages use `.settingsContainer` / `.settingsGrid` / `.settingsGridFull` (`shared.module.css`). Page containers are declared only from 1024px, because `Sheet` is not portaled (wiki Style Guide › Page widths).
- `InfiniteScrollFooter` — scroll-driven batch loading footer: sentinel, loading/error/end-of-list states, load-more/retry button; parameterized by label props and `testIdPrefix`, no hardcoded namespace. Paired with the `useInfiniteScroll` hook (`client/src/hooks/`), which owns the `IntersectionObserver`/state-machine logic, and the `useInfiniteScrollAnnouncements` hook (`client/src/hooks/`), which owns the live-region announcement bookkeeping.
- `TermHint` / `TermHintPopover` (`client/src/components/Tooltip/`) — in-place definitions of the glossary hint terms from one registry (`client/src/lib/termHints.ts`); underline + tooltip on a plain label, ⓘ popover where several terms meet, in table headers and headings; chips use `Badge` `title` from the same registry.
- `SpotThumbnail` — photo-spot thumbnail link with count overlay and date (`cell`/`card` variants), or a dashed empty placeholder; all text via props, parameterized by `testId`. Its `select` mode and `SpotSelectGrid` (`components/SpotThumbnail/`) are the multi-select photo grid (the Photos page's 'No area' group)
- `AreaLink` (`components/AreaLink/`) — the one link to an area (name or path), `tone` `default`/`onPhoto`, accessible name "‹name›, open area"; it resolves its own target (the Area page, `routeUrl('area', { id })`, since #2251), so no page builds an area link itself
- `PhotoDetailsPanel` (`components/photos/`) — the photo details of every photo viewer (spot viewer, entry photo viewer): diary date, area (`AreaLink`), orientation, caption, Edit tags (area, orientation, caption; Undo when the tags change), an optional From-diary-entry card and a list slot; a side column from 768px, a Details `Sheet` below
- `FeedRow` (`components/FeedRow/`) — one row of a feed: type badge (plus optional extra badges), time, one sentence, detail lines, and a link row (a `NavAnchor` with a trailing ›, or a muted "removed" text); `as` is `li` (default) or `div`, `compact` drops the link row; an optional `actions` slot after the link row (P4.11 "Revert submission"); omitted, it renders nothing; all strings come from props, parameterized by `testId`. System events (automatic diary rows) are shown only through `FeedRow/SystemEventFeedRow`, and their wording comes only from `lib/systemEventText.ts` (`renderSystemEvent`) — no event text anywhere else (ADR-040). `variant="entry"` (default `'event'`) is a person's diary entry: coloured type badge, the title as the row's one stretched link, up to 5 thumbnails and a "+n" tile, facts, text-only area chips; diary entries are shown only through `FeedRow/DiaryEntryFeedRow`. Pictures and text are two aligned columns: the picture column has the fixed width `--feed-entry-strip-width` (3 x 2 tiles, the 6th is "+n", at most "99+") and stays reserved without pictures, from 768px when the list is at least 32rem wide; below that the pictures sit above the text. A list element that holds entry rows composes `entryList` from `FeedRow.module.css` (`FeedGroup` already does). `variant="object"` (#2230) is an object row: severity border (`red`/`amber`/`none`), badges and a key figure, kind word, the title as the one link (or plain text), context, sentence, notes, actions and nested children — attention rows and Home's This-week items.
- `FeedGroup` (`components/FeedRow/FeedGroup.tsx`) — a dated group of feed rows (section, h2 with optional muted detail and a visually hidden suffix, list); Site diary weeks and History days. Optional `headingLevel` (2/3), `headingRef` (focusable heading), `collapse` (`{ open, onToggle }`, a disclosure button in the heading), `list={false}` (non-list body) and `busy` (`aria-busy`) — Home's sections (#2230).
- `AttentionList` (`components/AttentionList/`) — the one renderer of attention rows (`GET /api/attention`): wording, status actions with Undo, "Not now" with Undo, N2 group disclosure, the focus rule when a row leaves, and "Show all"; it owns no data (pair it with `useShellAttention()`). Used by Home's Needs attention, Tidy up and catch-up dialog, and the top-bar bell's popover. No other attention-row UI.
- `AttentionProvider` / `useShellAttention()` (`client/src/attention/`) — the one attention state (`GET /api/attention`), mounted by `AppShell` around both layouts and read by Home's sections, the top-bar bell (`components/TopBar/AttentionBell.tsx`, from 1024px), the bottom bar's Home slot badge and Home's `(n)` tab-title prefix, so one `removeRow` updates all four. Never call `useAttention()` a second time. Counts show `data.count` only, and only when it is above 0. Refreshes are silent, with no polling: `refreshStale(ATTENTION_STALE_MS)` (60 s) on route change, tab focus and bell open; Home's mount uses `HOME_ATTENTION_STALE_MS` (2 s) (wiki Architecture › App shell and top bar › Attention state and bell).
- `CountBadge` (`components/Badge/CountBadge.tsx`) — the decorative count pill (`count`, `max` default 99 → "99+", the host's position `className`, `testId`); renders nothing at 0 and is `aria-hidden`, so the host's accessible name carries the exact count. Used by the attention bell and the bottom bar's Home slot; no other count bubbles.
- `MoneyFigure` (`components/MoneyFigure/`) — the headline money figure card: a `<section>` with the label heading (`headingLevel` 2/3, optional muted `labelSuffix`), the figure alone in its element (`figureKind` → `data-figure`, `negative` danger colour, null → en dash named by `noFigureLabel`), a `verdict` slot (e.g. a `Badge`), the `range` line, an optional `detail` line and an optional "How is this calculated?" disclosure (`explanation`: `toggleLabel` + `content`); all strings come from props, parameterized by `testId`. Money › Overview's Left to spend headline (later Financing); no other headline-figure card.
- `CostBreakdownTable` (`components/CostBreakdownTable/`) — the Money › Overview breakdown card over `GET /api/budget/breakdown` (contract 25): views Area / Type / Cost category / Funding source, Payment (All / Paid / Not yet paid), "Show estimates at" Low / Expected / High, the Grants toggle (all client-side over the one response) and the funding-source filter (`ObjectListFiltersPanel`, the one server-filtered setting); a tree down to cost lines as a table from 768px of the card's own width (`@container`) or a drill-down list below; Print expands all (`usePrintExpansion`). Settings live in the page's URL (`useBreakdownSettings`, `?by=`, `?paymentStatus=`, `?estimate=`, `?grants=1`, `?deselectedSources=`). Its rows carry no `data-figure`.
- `StatTile` (`components/StatTile/`) — a linked figure tile (label, figure, optional `figureLabel` for a non-text figure, detail, `headingLevel`, `as`), parameterized by `testId`; Home's Pulse.
- `ObjectList` (`components/ObjectList/`) — the one object-list template (Tasks, Purchases, Invoices, Milestones, Companies, Documents): h1 with count, at most one primary "New ‹object›" (`primary` is optional; Documents has none, #2252) plus ⋯ (host items, Columns…, Print), a toolbar (search with `data-page-search` and `SearchEverywhereRow`, status chips, Filters, Group by, Sort, note row), the table and two-line card surfaces both mounted and switched by the list's own width (`@container`, 768px), groups, selection with `SelectionActionBar`, expandable child rows, load-all up to 100 then `InfiniteScrollFooter`. Pair it with `useObjectList` (URL state: `replace` writes, absent = default, unknown values and `page`/`pageSize` dropped; `retiredParams` and a filter's `values` clean old URLs). `fixedGroup` groups always by one key with no Group by control and loads every row first (Companies by trade); a search opens every group. Card rows carry two or three `facts`. Pages adopt it in P4.6, P5.1 and P5.2 (until then they keep `DataTable`). Nothing under `ObjectList/` may import, even type-only, `DataTable.tsx`, `DataTableHeader`, `DataTableColumnSettings`, `DataTableFilterPopover` or `DataTable/filters/*` (their closure would add primary buttons and a search field to the pattern baseline); use `DataTable/dataTableTestId.ts` and `DataTable/ColumnSettingsList.tsx`. `ObjectListFiltersPanel` is the one Filters surface (`AnchoredPanel` from 768px, bottom `Sheet` below; the Site diary's filters and the Money breakdown's funding-source filter use it; `labels.title` names the panel/sheet when it differs from the button, `buttonSuffix` replaces the active-count bubble, `panelFooter` adds the sheet's Clear and Done under the anchored panel) — no second Filters implementation (wiki Architecture › Object list).
- `CostLinesSection` / `CostLineTable` (`components/CostLineTable/`) — the cost lines of a task, purchase, offer or invoice. `CostLinesSection` takes `host: CostLineHost` (item host: the page passes its `lines` and reloads in `onChanged`; document host `kind: 'invoice'` loads its own via `useInvoiceCostLines`) and owns add, edit, duplicate, assign, link, unlink, remove and delete. Its header is `RelatedListHeader` ("Cost lines (n)" plus Add cost line and Add lines (grid)); Unlink (item host) and Remove from offer/invoice (document host) apply at once with an Undo toast (`DELETE /api/invoices/:invoiceId/budget-lines/:id` returns `{ undo }`), Delete keeps its `ConfirmDialog` with the 409 blocked state, and focus follows `useRelatedListFocus`. `CostLineTable` is the read-only list: `mode="item"` (Estimates, then one group per offer or invoice) or `mode="document"` (Entered as, Belongs to, Not yet split from 1.00 with Split); state derived from the link only (`deriveCostLineState`, chip `CostLineStateChip` via `useStatusBadgeVariants().costLine`, never a `data-figure`); amounts gross (a linked line at its itemized amount) with the net in `NetAmountTip`; table and cards both mounted (`dataTableTestId`)
- `CostLineForm` / `LinkInvoiceForm` / `CostLineGridDialog` / `CostLineGrid` (`components/CostLineForm/`) — `CostLineForm` is the one single-line form (an `ObjectForm`: create, edit, assign; edit sends only dirty fields), `LinkInvoiceForm` links a line to an offer or invoice, and `CostLineGridDialog` (`Modal` from 768px, full-screen `Sheet` below) around `CostLineGrid` is the one many-lines editor: keyboard map `gridKeyboard.ts`, spreadsheet paste `pasteRows.ts` (locale numbers, at most 200 rows, `PastePreviewDialog` for column mapping) and **one** atomic save through `createBudgetLinesBatch` (`POST /api/budget-lines/batch`). The Split with AI pages use the grid through `AutoItemizeLines` but keep their own save path (`useAutoItemizeLines`), not the batch endpoint. **No other cost-line renderer, form or multi-line editor**, and nothing under `CostLineTable/` or `CostLineForm/` imports `DataTable.tsx` or its parts (only `DataTable/dataTableTestId.ts`); the retired `budget/BudgetSection`, `BudgetLineCard`, `BudgetLineForm`, `InvoiceLinkModal`, `autoItemize/AutoItemizeLineList` and their peers must not return (wiki Architecture › Cost lines)
- `ReferenceList` (`components/ReferenceList/`) — the reorderable reference lists of Settings › Project setup (cost categories, purchase categories, photo orientations): count in the h2, and a local search field from 8 rows (`REFERENCE_LIST_SEARCH_MIN_ROWS`, no `data-page-search`); reorder is off while searching.
- `FilterChipGroup` — pick-one chip group, or multi-select with `selectedValues` (`aria-pressed` toggle buttons, horizontally scrollable); parameterized by `options`/`ariaLabel`/`testIdPrefix`. `variant="navigate"` makes each chip a link (`FilterChipLinkOption`, no pressed state; Home's "Where are you?" area chips).
- `FileList` — list of generated files with a per-file action, status badges and a detail line; all strings come from props, `testIdPrefix` parameterized (used by the report wizard's multi-PDF step)
- `UploadStatus` (`components/FileList/UploadStatus.tsx`) — the inline panel of one running file upload: file name and size, a native `<progress>` (percent while `uploading`, indeterminate while `checking`) and Cancel; all strings come from props, `testIdPrefix` parameterized. It has no live region: the host announces start, checking and the result, never each percent (used by Settings › Backups)
- `StatusMenu` — the one status control for every status vocabulary (`chip`/`button`/`action` appearances; date chips Today · As planned · Pick a date). Allowed transitions come only from the shared maps in `shared/src/lib/statusTransitions.ts` via `StatusMenu/statusVocabularies.ts` — no local transition list. Status changes on existing records use `StatusMenu` (with Undo); create forms, and diary drafts until saved, may set an initial status. Edit forms of saved records carry no status `<select>` or checkbox. Pair it with the `useUndoableStatusChange` hook. Its optional `className` replaces the trigger class of the `action`/`button` appearances (ObjectHeader passes its primary); StatusMenu never carries a primary class of its own.
- `ObjectHeader` (`components/ObjectHeader/`) — the header of every object page: breadcrumb slot, one h1 (user text), one status slot, **exactly one primary** (`ObjectHeaderPrimary`: `status` = the forward move via `forwardActionTo()` as a StatusMenu `action`; `link`, e.g. **Log** from `useLogPrimary()` when no forward move exists, or an offer's Convert to invoice; `button`), at most one secondary, and the ⋯ "Page actions" menu (Copy link, Print, `extraItems`, Delete only with `onDelete`; the page keeps its `ConfirmDialog`). The file has exactly one `className={styles.primary}` site, the private `PrimaryControl` (pattern baseline `primaryButtons`); keep it that way. Use it through `PageLayout`'s `header` slot (wiki Architecture › Detail template)
- `SummaryStrip` (`components/SummaryStrip/`) — the fact strip under an object header: a `<section>` "‹Type› summary" with a `<dl>` of 4–7 facts (clamped at 7; `columns` 4 (default: 4 columns from 768px, 2 below) or 5 (5 from 1024px, 3 from 768px, 2 below; Money › Overview); one-line values, empty → en dash + "Not set"); `SummaryFact` kinds `link` (another page, `NavAnchor` with origin), `tab` (same-page tab via `useObjectTabs().hrefFor`/`select`), `button` (opens a dialog, e.g. the Documents fact) and `static` (a plain value with no target, e.g. Money's Expected cost); `figureKind` → `data-figure`
- `ObjectTabs` (`components/ObjectTabs/`) — the one tab component (ARIA tabs, automatic activation, lazily mounted panels kept `hidden`), driven by `useObjectTabs(available)`. Tab ids are the `OBJECT_TAB_IDS` tuple in canonical order (labels via `I18N_UNION_KEYS.objectTab`); counts only on `cost`/`payments`/`diary`. **`?tab=` rules**: the first applicable tab is the no-param state (absent → first tab, URL untouched; unknown → param removed with `replace`; selecting the first tab removes it); every write is a `replace` that keeps other params. No hand-written tab arrays, no `SubNav`
- `SectionCard` (`components/SectionCard/`) — a read/edit card of an object page (h2 + "Edit ‹section›"; edit mode is a form with Cancel then Save, Save `aria-disabled` while clean or busy; Enter / Ctrl·⌘+Enter save; Escape cancels; dirty Cancel/Escape asks "Discard changes?" via `ConfirmDialog`; `beforeunload` guard while dirty). Wrap a page's cards in `SectionCardScope`: one card in edit mode at a time (a dirty open card asks Discard / Keep editing) and one shared `role="status"` for "‹Section› saved." Exactly one `styles.save` site in the file
- `DocumentsPanel` (`components/DocumentsPanel/`) — the linked Paperless-ngx documents of a record, in a `Sheet` (`side` from 768px, `fullScreen` below): rows (`documents/LinkedDocumentCard`: Details, ⋯ Open in Paperless · Itemize · Unlink), Link document (picker view inside the sheet; Escape returns to the list), Browse all only while route `documents` is served, and the read-only notice when Paperless is off but links exist. **Unlink applies at once with an Undo toast** (`DELETE /api/document-links/:id` returns `{ undo }`), no `ConfirmDialog`. Hosts call `useDocumentsPanel(entityType, entityId)` (owns status, links, open state; returns `mode`, `count`, the strip `fact` and the `panel` to render once). A host without a `SummaryStrip` (today only the Financing cards) renders `DocumentsPanelButton` ("Documents (n)") instead of the strip fact; nothing renders when Paperless is off and nothing is linked. There is no other documents section (`LinkedDocumentsSection` is deleted)
- `ConfirmDialog` — every delete, remove, revoke, deactivate, restore and discard confirmation (built on `Modal` with `role="alertdialog"`; counts from `GET /api/delete-impact/:entityType/:id` via the `useDeleteImpact` hook; its optional `blockers`, today only a grant's linked tasks, make `DeleteConfirmDialog` disable Delete with the reason before the click). No `window.confirm`, inline Confirm/Cancel swaps or hand-written overlays. Extra controls (e.g. the Merge dialog's trade picker) go in its `children` slot, which sits outside `aria-describedby`; an action that needs input first uses `actionDisabledReason` (`aria-disabled` plus the reason as its description), never native `disabled`.
- `CallButton` — the one Call control (`tel:` link with phone glyph; `showNumber`/`fullWidth` for phone cards; the accessible name always starts with the visible text: "Call ‹name› on ‹number›", or "Call ‹number›, ‹name›" with `showNumber`). Used by the Companies list and the command search; no hand-built `tel:` buttons.
- `TradesManager` — the Trades sheet content and container (`Modal` from 768px, bottom `Sheet` below): list with company counts, New, Rename, Merge duplicates (`POST /api/trades/:id/merge`), Delete. Opened from the Companies page via `?trades=1`; any other trades-management surface reuses it.
- `DateChips` / `TimeChips` — Today · Yesterday · Pick and recent times · Now · Other time, built on `FilterChipGroup` (`layout="wrap"`, `deselectable`, action chips) with an inline native date/time input. Every string comes in through `labels`; the host passes the formatters (`formatDayMonth`, `formatClockTime`). Use them for any quick-add date or time, never a bare `<input type="date">` row.
- `StickyActionBar` — the generic bottom action bar (status text left, the host's own buttons right, an always-mounted `role="status"` without `aria-atomic`). It is `position: fixed` above the shell bottom bar (`--shell-bottom-height`) with an in-flow spacer, and publishes its height as `--sticky-action-bar-height`; the Toast container sits above it, so Undo never hides Save.
- `useImmersiveShell(enabled)` (`client/src/hooks/`) — hides the phone shell bars (unmounts `TopBar` and `BottomBar`) for a full-screen page, today only the spot viewer below 768px; the page then provides its own way back (wiki Architecture › App shell and top bar)
- `CaptureScreen` (`components/diary/CaptureScreen/`) — the diary capture form body for a new entry, a draft and the edit of a saved entry (`DiaryCapturePage` resolves the mode and serves `/diary/new` and `/diary/:id/edit`). New: nothing is written until the first photo or first typed character; draft: autosave; saved: no autosave, "Save changes". Photo Remove deletes through `DELETE /api/photos/:id`, which returns `{ undo }`, and shows the Undo toast (no confirm).
- `PhotoStrip` (`components/photos/PhotoStrip/`) — the photo tiles of a draft (stored and still-uploading, with select, Retry, Remove), plus `PhotoTagSheet` (per-photo area, orientation, caption, Annotate, Remove), `PhotoAnnotateDialog` (hosts `PhotoAnnotator`), `PhotoBulkTagSheet` (Set tags for a selection: area and orientation, each "Leave as is" by default; `PATCH /api/photos/tags` with Undo) and `PhotosWaitingNotice` ("n photos waiting to upload", also on the entry page). `TagChips` is the sticky Area and Orientation chip rows (Other… opens an `EntityPickerDialog`, New area, New orientation; `idPrefix`, `tone="onPhoto"` for the camera). `RapidCamera` is the live viewfinder (`getUserMedia`, `Sheet` below 768px, `Modal` from 768px) with the native camera app (`<input capture>`) as the fallback when access is denied or unavailable; see `isLiveCameraSupported()` / `isCameraDeniedThisSession()`. Its exit button reads "Review (n)" or "Close" (never "Done") and waits for shots still being written (`onShot(frame: Promise<File>)`, `savingCount`; 10 s cap); it also shows an "n photos waiting to upload" line and a low-resolution hint (`resolution.ts`, 8 MP) suggesting the camera app.
- `CaptureUploadProvider` / `useCaptureUploads()` (`client/src/capture/`) — the App-root, app-wide photo upload queue: every picked or shot file is written to IndexedDB (`cornerstone-capture`) first, then uploaded (3 at a time, automatic retries), and it keeps running after the screen is left and resumes on the next load. Memory-only items (no storage) carry `persisted: false`; the screen owns the `beforeunload` guard for them. Pages read it through the hook and never upload capture photos themselves.
- `TagCreateProvider` / `useTagCreate()` (`client/src/objectForms/`) — mounted once by `App.tsx` beside `CompanyCreateProvider`: opens New area / New orientation / New trade / New purchase category in place (`request(kind, returnFocus, name?)`, `kind` `area` · `orientation` · `trade` · `category`, `name` pre-fills the Name field; resolves with the created tag or null; `isCreating` is true while the dialog is open). `EntityPicker`'s create rows for those kinds go through it. Pages and shared components use the hook instead of importing `ObjectForm`, so a page's primary-button count (the pattern baseline) does not grow.
- `ApiTokenCreateProvider` / `useApiTokenCreate()` (`client/src/objectForms/`) — mounted once by `App.tsx` inside `TagCreateProvider`: `request(returnFocus?)` opens New API token and resolves with the created token and its one-time secret, or null. The secret stays in the caller's component state only: never in storage, a URL, history state or a log.
- `SecretReveal` (`components/DavAccessCard/`) — the one panel for a secret that is shown once (API token, calendar and contacts sync token): optional heading, warning, the secret outside the `role="status"` region (so it is not read aloud), Copy with a fallback and an error, and the hide button; all strings come from props, parameterized by `testIdPrefix`. No other one-time-secret UI.
- `PhotoDialogsProvider` / `usePhotoDialogs()` (`client/src/photos/`) — mounted once by `App.tsx` inside `TagCreateProvider`: `annotate({ photo, returnFocusRef })` (`PhotoAnnotateDialog`) and `bulkTag(…)` (`PhotoBulkTagSheet`, `PATCH /api/photos/tags`, Undo) for pages, which use the hook instead of importing those dialogs, so their primary-button counts do not grow.
- `Toast` `undo` variant (UndoToast) — shown via `useToast().showUndoToast` (normally through `useUndoableStatusChange`); Undo posts the server's token to `POST /api/undo/:token`; toasts sit above every dialog and popover (`--z-toast`). Dialog and popover primitives (`Modal`, `Sheet`, `AnchoredPanel`) live in `client/src/components/Modal/` (wiki Architecture › Grammar foundations).

**Rules:**

1. New UI that resembles an existing shared component MUST use or extend that component
2. If a shared component doesn't quite fit, extend it with new props — don't create a parallel implementation
3. **Every new component must be built as a reusable shared component** — no one-off implementations. If a UI pattern doesn't fit an existing shared component, create a new shared component in `client/src/components/` that can be reused by future features
4. New shared components require UX designer visual spec approval
5. All CSS values must use design tokens from `tokens.css` — no hardcoded colors, spacing, radii, or font sizes
6. Stylelint enforces token usage automatically (via `npm run lint` locally and the CI `static-analysis` job's `Stylelint` step; covers `client/src/**/*.css` and `client/src/**/*.module.css`, not `docs/`)
7. **DataTable testids**: any `data-testid` emitted from `ColumnDef.render` or `renderActions` must be built with `dataTableTestId(prefix, id, surface)` — DataTable mounts the table and the mobile cards simultaneously (see wiki Architecture › Frontend Conventions).

### Internationalization & Translation

The application supports multiple locales (English and German) via `i18next` and `react-i18next`. All agents must follow these conventions:

- **Frontend**: All user-facing strings must use `t()` — never hardcode text in JSX. Translation files: `client/src/i18n/{lang}/{namespace}.json`. Dev agents write English (`en`) keys only; never write non-English translations.
- **Hard-coded strings (#2260)**: ESLint (`no-restricted-syntax`, client non-test files) fails on any letter-bearing literal in JSX text, in JSX children and text attributes (`aria-label`, `aria-description`, `title`, `placeholder`, `alt`, `label`, `heading`, `message`, `description`, `tooltip`, `caption`, `subtitle`, and any `…Label`/`…Title`/`…Message`/`…Heading`/`…Description`/`…Placeholder`/`…Tooltip`/`…Caption` prop), as a string, a template literal, or a direct operand of `?:`, `&&`/`||`/`??` or `+` (string or template). Symbols (—, ·, ×, …) stay legal. Non-language text uses an existing key (`common:appName`) or a named module constant (language endonyms: `LOCALE_ENDONYMS` in `client/src/lib/localeEndonyms.ts`). The rule does not see text in plain object properties (column defs, menu item arrays) or in non-`t` helper calls, and it does not check nested ternaries or operands two or more levels deep; review those by hand.
- **Translator owns non-English locales**: `translator` agent translates new keys and enforces glossary compliance. German UI text addresses the user with informal "du" (never "Sie"/"Ihr" for the user; text to third parties stays formal). Owner decision 2026-10-16, recorded in `glossary.json` `_meta.addressForm`.
- **Glossary** (`client/src/i18n/glossary.json`, schema v2, glossary v1 approved by the owner): domain terms and fixed UI words only. `_meta` holds `description` (a one-line summary of the glossary), `schemaVersion: 2`, `glossaryVersion`, `locales`, `lastUpdated`, `approval` (owner decision and the translator's sign-off), `transition` and `addressForm` (per-locale form of address: `de` is `du`). Each key of `terms` is the **English canon**. A term has:
  - `groups` (`primaryNoun`, `supportingNoun`, `view`, `diaryType`, `scheduleWord`, `statusWord`, `figureWord`, `homeWord`, `historyEventType`, `tabWord`, `verb`, `photoMarkup`, `general`);
  - `en` and `de` forms (`singular`, `plural`, `verb`, `noun`, `chip`, `sentence`, `shortForm`, `shortFormNote`, `note`);
  - `deSource` (`approved` | `shipped`);
  - a one-line English `definition`, the source of term hints and empty-state wording;
  - `doNotUse` (`{ word, locale, context? }`, the banned synonyms; a banned word that is also a valid canon carries a `context`);
  - `formerly`: former names, which are **permanent search aliases** and are never removed.

  Read it only through `client/src/i18n/glossary.ts` (`GLOSSARY`, `getSearchAliases`, `findTermsByAlias`, `getBannedSynonyms`), which validates the schema. Status labels come from the canonical `statusVocabulary.*` key sets in `I18N_UNION_KEYS` (namespace `common`), one per status vocabulary. During EPIC-21, words in `formerly` or `doNotUse` stay in existing strings until the story that renames that label. The translator proposes new terms and the product owner (or the owner) approves them. To add a locale: update `glossary.json` `_meta.locales`, add the locale's `_meta.addressForm` entry and every term's forms, create `client/src/i18n/{locale}/` namespace files, register them in `client/src/i18n/index.ts`, and in `client/src/i18n/glossary.ts` add the locale to `GLOSSARY_LOCALES` and add its forms field to `GlossaryTerm` and `parseTerm`.

- **Backend**: API error responses use `ErrorCode` enum values; frontend translates via `translateApiError()`. `CURRENCY` env var (default: `EUR`) exposed via `GET /api/config`.
- **User content language**: elements showing text the user typed (wrapping titles, names, descriptions, notes, document titles, previews) carry `lang` (the entries language) and the `.userText` class (`shared.module.css`) via `useUserText()` (`client/src/hooks/useUserText.ts`; pure form `userTextProps` in `client/src/lib/userText.ts`). Never on translated or fallback strings, formatted dates or amounts, or single-line ellipsised text (strip values, tab labels, crumbs); report text keeps the report language (wiki Architecture › Internationalization).
- **Formatting**: Use `formatDate`, `formatCurrency`, `formatPercent`, `formatWeekdayShort`, `formatFileSize` (1 KB = 1024 B, up to GB), `formatFileSizeDecimal` (1 MB = 1,000,000 B; used for the report size limit and the sizes shown beside it), `formatDayMonth` (day and short month, year only when not the current year; e.g. the untitled diary entry title), and `formatHours` from `client/src/lib/formatters.ts` (`formatCurrency`/`formatDate` are defined in `shared/src/lib/formatting.ts` and re-exported there; client code still imports `formatters.ts`) — never raw `toLocaleDateString()` or `Intl.NumberFormat`.
- **Union-derived keys**: A union enumerated at runtime is an exported `as const` tuple (in `shared/`, or client-local when only the client enumerates it, e.g. `ATTENTION_KIND_WORDS`) with its type derived from it (`export type X = (typeof XS)[number]`). Any i18n key built from a union member goes through a key set in `I18N_UNION_KEYS` (`client/src/i18n/unionKeys.ts`, `set.key(member)`; the report key sets are data in `shared/src/lib/reportKeys.ts` (`REPORT_KEY_SETS`, shared with the server's report renderer) and are registered there by reference) — never a template-literal key — so `unionKeys.test.ts` fails when a member lacks a key in any locale (#2029). ESLint (#2260) rejects a template-literal or `+`-concatenated key passed to `t`/`dt`/`tXxx`/any `.t()` method (`i18n.t`) or to an `i18nKey` attribute, and `templateLiteralKeys.test.ts` (allow-list: one non-i18n preference key) backs it up. Counts use i18next plurals (`t(key, { count })`), never a hand-built `_one`/`_other` key.
- **Dead keys and canonical labels**: `deadKeys.test.ts` fails on any `en` key that no production code references (literal, `ns:` literal, plural/context suffix, `'prefix.' +` concatenation, `t(` template head, `I18N_UNION_KEYS` member, or SQL `translation_key`). Register a dynamic key in `I18N_UNION_KEYS`; delete an unused one. Generic Cancel/Save/Close/Retry labels use `common:button.*`, and loading text uses `common:loading`, never a per-namespace copy (see wiki Architecture › Internationalization).
- **Testing**: QA verifies keys exist in both locales. E2E verifies locale detection and switching.
- **Specs**: Dev-team-lead specs must include translation namespace, English keys to add, and a Translator Spec section.

## Testing

### Testing Approach

- **Unit & integration tests**: Jest with ts-jest (co-located with source: `foo.test.ts` next to `foo.ts`)
- **Jest does not type-check** (#2431): every ts-jest transform is transpile-only (`isolatedModules`, `diagnostics: false`). A type error in a test or in production code shows only in `npm run typecheck` (CI "Type check" step) or the per-workspace `tsc --noEmit` of the Local Validation Policy, never in a local `npx jest <file>` run.
- **Server test setup** (#2431, `server/src/test/setupTests.ts`): new databases open from a migrated template (a test that must exercise migration replay calls `setMigratedTemplateForTesting(false)`), and `rebindSqliteAddonForTestFile()` rebinds better-sqlite3 per test file, so database errors are `instanceof Error` in every file whatever the file order (wiki Architecture › Fastify Database Plugin).
- **API integration tests**: Fastify's `app.inject()` method (no HTTP server needed)
- **E2E tests**: Playwright (runs against built app)
  - E2E test files live in `e2e/tests/` (separate workspace, not co-located with source)
  - E2E tests run against **desktop, tablet, and mobile** viewports via Playwright projects
  - Test environment managed by **testcontainers**: app, OIDC provider, upstream proxy
- **Test command**: `npm test` (runs all Jest tests across all workspaces via `--experimental-vm-modules` for ESM)
- **Coverage**: `npm run test:coverage` — **95% unit test coverage target** on all new and modified code
- Test files use `.test.ts` / `.test.tsx` extension
- No separate `__tests__/` directories -- tests live next to the code they test
- **E2E page coverage requirement**: Every page/route in the application must have E2E test coverage. Fully implemented pages need comprehensive tests (CRUD flows, validation, responsive layout, dark mode). Stub/placeholder pages need at minimum a smoke test verifying the page loads and renders its heading. Every page is also in the accessibility sweep (`e2e/fixtures/a11yPages.ts`: axe in both themes, 44 px targets, 320 px reflow).

### Coverage Enforcement

Coverage is enforced through three mechanisms:

- **CI**: 6 Jest shards (2 workers each — the 4-vCPU runners have only 2 physical cores; 3 workers cut shard time only ~10% in #2431, gave Quality Gates no gain and broke a timing-sensitive test) upload a `coverage-report` artifact (retained 30 days) — inspect via the CI run for per-file percentages. Shards are packed by recorded per-file runtime (`scripts/jest-shard-sequencer.mjs` + `scripts/jest-timings.json`), not path hash. When shard durations drift apart (e.g. after adding or splitting a slow test file), refresh the weights from a green run with `node scripts/update-jest-timings.mjs <run-id>` and commit the JSON. Keep any single test file well under a shard's ~4.5 minute test budget — `--shard` cannot subdivide a file, so one slow file sets its shard's floor. CI uses Jest's default 5 s `testTimeout`; a test needing more is a performance bug to profile (`node --cpu-prof`), not a timeout to raise.
- **Test file parity**: dev-team-lead `[MODE: review]` rejects production files without a corresponding test file (`VERDICT: CHANGES_REQUIRED` → routed to `qa-integration-tester`) — type-only files, pure re-export barrels, and configuration are exempt (see `.claude/checklists/implementation-checklist.md`).
- **Local**: QA runs `npx jest path/to/file.test.ts --coverage --coverageReporters=text --maxWorkers=1` before committing; 95%+ required.

### Test Failure Debugging Protocol

When tests fail during development, a structured diagnostic protocol determines whether the failure is in the test, the production code, or the spec — preventing wasted fix loops (e.g., weakening a correct test to make broken code pass).

- **Source-of-truth hierarchy**: Spec/Contract > Production code > Test code
- **Rule**: Correct tests must not be weakened to accommodate buggy code; correct code must not be broken to satisfy a wrong test
- **Protocol owner**: The `dev-team-lead` runs the diagnostic decision tree during `[MODE: review]` when test failures are present in the review input. See the dev-team-lead agent definition for the full classification table and escalation rules.
- **Test agents report, not diagnose**: `qa-integration-tester` and `e2e-test-engineer` submit structured failure reports but do not determine whether the fault lies in code or tests — that judgment belongs to the dev-team-lead.

## Development Workflow

### Getting Started

```bash
git submodule update --init   # Initialize wiki submodule
npm install                   # Install all workspace dependencies
npm run dev                   # Start server (port 3000) + client dev server (port 5173)
```

### Common Commands

| Command                    | Description                                                                     |
| -------------------------- | ------------------------------------------------------------------------------- |
| `npm run dev`              | Start both server and client in watch mode                                      |
| `npm run dev:server`       | Start only the Fastify server (tsc --watch + node --watch dist/server.js)       |
| `npm run dev:client`       | Start only the Webpack dev server                                               |
| `npm run build`            | Build all packages (shared -> client -> server)                                 |
| `npm test`                 | Run all tests                                                                   |
| `npm run test:collect`     | List all tests (suites + names) without executing them                          |
| `npm run lint`             | Lint all code                                                                   |
| `npm run format`           | Format all code                                                                 |
| `npm run typecheck`        | Type-check all packages (shared, server, client, e2e) and root `__mocks__/`     |
| `npm run test:e2e:smoke`   | Run E2E smoke tests (desktop/Chromium only)                                     |
| `npm run db:migrate`       | Run pending SQL migrations                                                      |
| `npm run docs:dev`         | Start docs site dev server (port 3001)                                          |
| `npm run docs:build`       | Build docs site to `docs/build/`                                                |
| `npm run docs:screenshots` | Capture app screenshots into `docs/static/img/screenshots/`                     |
| `npm run plan:check`       | Validate the EPIC-21 capability/route map, pattern baseline and defect registry |
| `npm run plan:build`       | Regenerate derived `plan/restructure/` JSON                                     |
| `npm run test:plan`        | Run the `plan/restructure/scripts` test suites                                  |

### Documentation Site

Docusaurus site in `docs/` deployed to GitHub Pages on stable releases via `.github/workflows/release.yml`.

### Database Migrations

Hand-written SQL files in `server/src/db/migrations/` with a numeric prefix (e.g., `0001_create_users.sql`). Run `npm run db:migrate` to apply. The runner (`server/src/db/migrate.ts`) tracks applied migrations in `_migrations` and runs new ones in a transaction. The runner reads `server/dist/db/migrations/`; `build`, `dev` and `db:migrate` copy the `.sql` files there with `npm run copy-migrations -w server` (`tsc` does not). A migration added while `npm run dev` is running needs a dev restart (or a `copy-migrations` run). Likewise `build` and `dev` run `npm run copy-report-locales -w server`, which copies the client's `en`/`de` `budget.json` and `common.json` to `server/dist/i18n/` for the server-rendered bank report (Jest reads `client/src/i18n/` directly); a change to those files while `npm run dev` runs reaches server-rendered reports only after a dev restart.

**Never edit a migration file after it was released (any tag, beta included), and change the schema only through migrations.** An uploaded backup is accepted only if its complete schema, after its pending migrations, equals the schema of a freshly migrated database, SQL text included (ADR-042 §5). A changed comment or space inside a `CREATE` statement is enough to refuse genuine backups. The same holds for the text of `CREATE TABLE IF NOT EXISTS _migrations (…)` in `server/src/db/migrate.ts`, including its line breaks and indentation. Fix a released migration with a new one. Remove triggers only with `DROP TRIGGER IF EXISTS`.

### Environment Variables

| Variable                     | Default                    | Description                                                                                                                                                                                                                                                                                      |
| ---------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`                       | `3000`                     | Server port                                                                                                                                                                                                                                                                                      |
| `HOST`                       | `0.0.0.0`                  | Server bind address                                                                                                                                                                                                                                                                              |
| `DATABASE_URL`               | `/app/data/cornerstone.db` | SQLite database path                                                                                                                                                                                                                                                                             |
| `LOG_LEVEL`                  | `info`                     | Log level (trace/debug/info/warn/error/fatal)                                                                                                                                                                                                                                                    |
| `NODE_ENV`                   | `production`               | Environment                                                                                                                                                                                                                                                                                      |
| `SESSION_DURATION`           | `604800`                   | Session duration in seconds (default: 7 days)                                                                                                                                                                                                                                                    |
| `SECURE_COOKIES`             | `true`                     | Enable HTTPS-only cookie flag                                                                                                                                                                                                                                                                    |
| `TRUST_PROXY`                | `false`                    | Trust X-Forwarded-\* headers from a reverse proxy                                                                                                                                                                                                                                                |
| `AUTH_RATE_LIMIT_MAX`        | `20`                       | Login endpoint rate limit: max requests per IP per window (positive integer); also the max failed API token attempts, failed OAuth access tokens (`csat_`; at `/mcp` every failed `Bearer <value>`, including `cst_` values) and failed `/oauth/token` grants                                    |
| `AUTH_RATE_LIMIT_WINDOW`     | `15 minutes`               | Time window for `AUTH_RATE_LIMIT_MAX`, login, failed API tokens, failed OAuth access tokens and failed `/oauth/token` grants (ms library format, e.g. `15 minutes`, `1h`)                                                                                                                        |
| `OIDC_ISSUER`                | (none)                     | OpenID Connect issuer URL                                                                                                                                                                                                                                                                        |
| `OIDC_CLIENT_ID`             | (none)                     | OIDC application client ID                                                                                                                                                                                                                                                                       |
| `OIDC_CLIENT_SECRET`         | (none)                     | OIDC application client secret                                                                                                                                                                                                                                                                   |
| `OIDC_JIT_PROVISIONING`      | `false`                    | Opt-in: create a `member` account on first OIDC login with a verified email that matches no account. Off = link-only                                                                                                                                                                             |
| `EXTERNAL_URL`               | (none)                     | Public-facing base URL (e.g., `https://myhouse.example.com`) for reverse-proxy setups; also the OAuth issuer for MCP (ADR-043)                                                                                                                                                                   |
| `MCP_ENABLED`                | `true`                     | Serve the MCP endpoint and the OAuth authorization server (`/.well-known/oauth-*`, `/oauth/*`). Active only with a usable `EXTERNAL_URL` (origin without path, query or fragment; `https`, or `http` with `SECURE_COOKIES=false`), else inactive with one startup log line. `false` turns it off |
| `PHOTO_MAX_FILE_SIZE_MB`     | `20`                       | Maximum photo upload size in MB (capped at 50; a higher value logs a startup warning)                                                                                                                                                                                                            |
| `PHOTO_STORAGE_PATH`         | `{DB_DIR}/photos`          | Directory for photo storage                                                                                                                                                                                                                                                                      |
| `CURRENCY`                   | `EUR`                      | ISO 4217 currency code for formatting (exposed via `GET /api/config`)                                                                                                                                                                                                                            |
| `VAT_RATE`                   | `0.19`                     | VAT/sales-tax rate as a fraction (e.g. `0.19` = 19%) for budget-line gross-up math (exposed via `GET /api/config`)                                                                                                                                                                               |
| `PAPERLESS_URL`              | (none)                     | Paperless-ngx instance base URL                                                                                                                                                                                                                                                                  |
| `PAPERLESS_API_TOKEN`        | (none)                     | Paperless-ngx API authentication token                                                                                                                                                                                                                                                           |
| `PAPERLESS_EXTERNAL_URL`     | (none)                     | Browser-facing URL for Paperless-ngx links (falls back to `PAPERLESS_URL` if unset)                                                                                                                                                                                                              |
| `PAPERLESS_FILTER_TAG`       | (none)                     | Tag name for automatic document pre-filtering                                                                                                                                                                                                                                                    |
| `BACKUP_DIR`                 | `/backups`                 | Backup destination directory (must be outside app data directory)                                                                                                                                                                                                                                |
| `BACKUP_CADENCE`             | (none)                     | Cron expression for automatic backups (e.g., `0 2 * * *` for daily at 2 AM)                                                                                                                                                                                                                      |
| `BACKUP_RETENTION`           | (none)                     | Maximum number of local backups to retain (oldest deleted when exceeded); uploaded backups do not count                                                                                                                                                                                          |
| `BACKUP_UPLOAD_MAX_SIZE_MB`  | `20480`                    | Maximum size of an uploaded backup in MB (positive integer; default 20 GB)                                                                                                                                                                                                                       |
| `DIARY_DRAFT_RETENTION_DAYS` | `30`                       | Days a draft diary entry can sit untouched before the daily orphan cleanup deletes it (set to `0` to disable)                                                                                                                                                                                    |
| `LLM_BASE_URL`               | (none)                     | Base URL for OpenAI-compatible LLM API (e.g., `https://api.openai.com/v1`)                                                                                                                                                                                                                       |
| `LLM_API_KEY`                | (none)                     | API key for LLM provider authentication                                                                                                                                                                                                                                                          |
| `LLM_MODEL`                  | (none)                     | LLM model identifier (e.g., `gpt-4-turbo`, `claude-3-opus-20240229`)                                                                                                                                                                                                                             |
| `LLM_REQUEST_TIMEOUT_MS`     | `30000`                    | Timeout in milliseconds for LLM requests (must be positive integer)                                                                                                                                                                                                                              |
| `LLM_MAX_TOKENS`             | `16384`                    | Maximum output tokens per LLM call. Increase if extractions truncate (see `finishReason: "length"`)                                                                                                                                                                                              |
| `LLM_PROVIDER`               | auto-detect                | Optional: `openai`, `anthropic`, `gemini`, `ollama`, or `generic`. Auto-detected from `LLM_BASE_URL` if unset                                                                                                                                                                                    |

Production images use Docker Hardened Images (DHI). See `Dockerfile` and `docker-compose.yml` for build/deploy details.

## Cross-Team Convention

Any agent making a decision that affects other agents (e.g., a new naming convention, a shared pattern, a configuration change) must update this file so the convention is documented in one place.

### Agent Memory Maintenance

Every agent has persistent memory in `.claude/agent-memory/<agent-name>/` (project-scope, shared via version control). `MEMORY.md` is auto-loaded into that agent's system prompt and truncated after 200 lines — keep it a concise index of one-line hooks linking to topic files for detail. Consult it before starting work; update it (or its topic files) whenever your work invalidates recorded facts or teaches something durable and generalizable.

- When a code change invalidates information in agent memory (e.g., fixing a bug documented in memory, changing a public API, updating routes), the implementing agent must update the relevant agent memory files.
- When policy or process changes, **delete or correct contradicted entries** — never leave an old instruction standing next to a new one.
- Do not record session-scoped status (issue progress, one-off timelines) — memory is for durable facts only.
