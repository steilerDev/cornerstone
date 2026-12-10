---
name: docs-structure
description: Docusaurus site layout, page inventory, authoring conventions, and config quirks for docs/src. Read before adding or moving a page.
metadata:
  type: reference
---

## Site config

- Content: `docs/src/` (`docs.path: 'src'`), served at root (`routeBasePath: '/'`), site `https://cornerstone.steiler.dev/`, `baseUrl` `/`, `blog: false`.
- Config files are `.js` (not `.ts`) to avoid the jiti/babel.js corruption path. Sidebar: `docs/sidebars.js`. Site: `docs/docusaurus.config.js`.
- `onBrokenLinks`, `onBrokenMarkdownLinks`, `onBrokenAnchors` are `'throw'`. `onBrokenMarkdownImages` must sit under `markdown.hooks` (Docusaurus 3.9.2), set to `'warn'` because screenshots only exist after a stable release.
- React 18.3.1 pinned in the docs workspace (Docusaurus 3.9.2 is incompatible with React 19).
- Footer and navbar links in `docusaurus.config.js` use the shipped nav labels (Tasks, Money, Schedule, Purchases, Documents, Site diary, Backups). Update them when a top-level nav label changes.

## Conventions

- Frontmatter: `title:` required, `sidebar_position:` for ordering.
- Missing screenshots: `:::info Screenshot needed`, never a broken image ref. See [screenshot-coverage](screenshot-coverage.md).
- `:::caution` for destructive actions. Use `--` instead of em dashes.
- Same-directory links are relative (`(gantt-chart)`). Cross-section links are absolute from root (`/guides/work-items/dependencies`). Anchor `gantt-chart#touch-devices` is gone (phones now use `gantt-chart#phones`); `gantt-chart#auto-schedule` and `milestones#editing-a-milestone` are still valid.
- Headings that start with a number drop the period in anchors ("6. Assign..." becomes `#6-assign...`).
- `guides/home/what-moved-where.md` is a permanent help page: `HOME_HELP_URL` in `client/src/lib/externalLinks.ts` points at it, so keep the path.
- Menu paths use `>` (`Settings > Project setup`), matching the existing guides.

## Page inventory (guides and sections)

- `intro.md` (slug `/`), `getting-started/` (index, docker-setup, first-login, configuration)
- `guides/glossary.md` (sidebar after Home; generated from `client/src/i18n/glossary.json`, seven English groups)
- `guides/work-items/` (index, creating-work-items, areas-and-trades, notes-and-subtasks, dependencies); sidebar label Tasks
- `guides/users/` (index, oidc-setup, admin-panel); the admin-panel page is titled "Users" (Settings > Users)
- `guides/budget/` (index, categories, financing-sources, work-item-budgets, vendors-and-invoices, auto-itemize, invoice-deposits, subsidies, budget-overview, bank-reports); sidebar label Money, the Money overview is `budget-overview`, and the Split with AI page is `auto-itemize`
- `guides/timeline/` (index, gantt-chart, milestones, calendar-view); sidebar label Schedule
- `guides/documents/` (index, setup, browsing-documents, linking-documents)
- `guides/household-items/` (index, creating-editing-items, budget-and-invoices, work-item-linking, delivery-and-dependencies); sidebar label Purchases
- `guides/diary/` (index, manual-entries, automatic-events, signatures, photo-annotation); sidebar label Site diary, and `automatic-events` is titled History
- `guides/home/` (index, what-moved-where)
- `guides/feeds/` (index, subscribing), `guides/backup/` (index), `guides/appearance/` (dark-mode)
- `development/` (index "Behind the Scenes", tech-stack, agentic/ overview, agent-team, skills, workflow, quality-gates, setup). Developer audience: the "work item" wording there is generic process language, so leave it alone.

Sidebar entries live in `sidebars.js`; keep it in sync when adding a page.

## Config and env var docs

- `docs/src/getting-started/configuration.md` is the only general env-var reference. It has `## Authentication Rate Limiting` (AUTH_RATE_LIMIT_MAX default 20, AUTH_RATE_LIMIT_WINDOW default `15 minutes`) and a `## Reverse Proxy` section explaining TRUST_PROXY. The setup endpoint's fixed limit is not configurable.
- `guides/users/oidc-setup.md` has an OIDC-scoped var table only. It is not a second reference.
- Diff `.env.example` against `server/src/plugins/config.ts` directly. Drift can exist even when `CLAUDE.md`'s table is current. Ignore the `EUR` false positive from `grep -oE "[A-Z][A-Z_]+"`.
- `DIARY_AUTO_EVENTS` is removed: config.ts only warns when it is set. Do not document it.
- `PAPERLESS_FILTER_TAG` still pre-filters every Paperless read on the server; the Documents page has no tag filter, but the note "Showing only documents tagged" still shows when the env var is set.

## Financing flow (#2242)

- `financing-sources.md` is now the **Financing** page (title "Financing"); `subsidies.md` is now **Grants** (title "Grants"). Slugs are kept stable, so inbound links did not change.
- The old Budget Sources and Subsidies pages, their routes, and the "Budget > Reports" sidebar entry are gone. The bank report wizard has no sidebar entry; it opens from Financing, a loan card's ⋯ menu, or a funding source page.
- Old screenshots `budget-sources-light.png` and `budget-subsidies-light.png` were removed with the old pages; the spec re-captures the names under the new pages.
- "Discretionary Funding" is now "Own funds" (migration 0049). Docs use "Own funds" everywhere.

## Object-list pages (#2246)

- Purchases, Companies and Milestones lists run on the ObjectList template: chips, Filters, Group by, Sort, Columns, footer totals, rows load as you scroll. Page paging is gone.
- The milestone slide-over panel is gone. Milestones live under Tasks in the sidebar; rows open the milestone page. Anchor `#milestone-panel` is removed (calendar-view and gantt-chart were fixed).
- Purchase status words in the UI are Planned / Ordered / Delivery scheduled / Delivered (not the old Purchased / Scheduled / Arrived).
- Household items guide is now titled Purchases (sidebar label too; URL slug `guides/household-items` kept). Form field label stays "Vendor" in the UI, so the bold label stays "Vendor" and prose says company. (Not re-checked in the EPIC-21 release pass; re-verify the purchase form before relying on it.)
- Milestone detail page sections are **Linked Items** (contributing tasks) and **Dependent Work Items** (UI strings, not renamed).
- Schedule (#2247): the Timeline section is titled Schedule (sidebar and footer). `gantt-chart.md` is titled "Schedule Chart"; file names are kept so links survive. Sidebar entries are Schedule, Calendar and Milestones under Tasks. The Calendar lives at `/schedule/calendar`, the chart at `/schedule/gantt`. Two-tap, column buttons, Add menu and filter toggles are gone from docs.

## Money and split terms (EPIC-21 release pass)

- Shipped UI words: "Split with AI" (page and the Documents panel action), "Create invoice and split" (the invoice create button), "Offer" (document type), "Company" (bank report column and signature field), "Done" (schedule legend), "Rooms" (Area section heading).
- The Money overview is the `budget-overview` page; its verdict words are On budget / Over budget.
