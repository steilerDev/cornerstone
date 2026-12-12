## What's New

This release reorganises Cornerstone around your build. The start page is now **Home**, and the menus use everyday words: **Tasks**, **Purchases**, **Money**, **Companies**, **Site diary**. Money figures agree everywhere, the schedule and cost tools are easier to use on a phone, and the new **History** and **Documents** pages show what changed and what needs filing.

### Highlights

- **Home that tells you what needs you** -- Home opens at sign-in with the things that need action, this week's dates, what is left to spend, and the latest site diary entries. A bell in the top bar shows the same items.
- **One Money overview** -- **Left to spend** is the headline figure. Show the cost breakdown by area, type, cost category or funding source, and print it.
- **Financing in one place** -- Funding sources and grants live on **Money > Financing**. Each grant shows its eligible costs and the amount it is expected to pay.
- **Companies with their own page** -- Companies moved out of Settings. A company page shows what you still owe it, its offers and invoices, its contacts, and its site diary entries.
- **Cost lines in one table and one grid** -- Every offer, invoice, task and purchase uses the same cost line table. Enter several lines at once in the grid, or paste rows from a spreadsheet.
- **Split with AI on the document** -- A linked Paperless-ngx document offers **Split with AI** in the Documents panel of its invoice.
- **Convert an offer on its own page** -- Turning an offer into a final invoice has a dedicated page with the cost lines grouped by task.
- **Areas with roll-ups** -- The Areas index and area pages show sub-areas, companies, photos and cost for each area.
- **Lists and pages with one layout** -- Tasks, purchases, milestones, companies and invoices share the same list and page layout.
- **History of changes** -- The History page lists system events newest first, grouped by day.
- **Documents page** -- Browse your Paperless-ngx library, filter by type, and see which documents are already linked to a task, purchase or invoice.
- **Faster site diary capture** -- The capture screen starts with photos. A live camera view opens in the app, and the **Log now** tiles in the New menu start a photo, note or delivery entry in one tap.
- **Find anything with one search** -- Press Ctrl K or ⌘K to search the whole project. On a list, `/` jumps to the list's search field.
- **Personal API tokens** -- Create a token under **Settings > Account > API access** to let a script or an AI agent work in Cornerstone as you. Cornerstone shows the token once.
- **Settings in clear groups** -- **Project setup** (house, cost and purchase categories, photo orientations), **Account**, **Users** and **Backups**. **Integrations** shows the status of Paperless-ngx, AI, single sign-on, calendar and contact sync, backups, History, and currency and VAT.
- **Download and upload backups** -- Admins can download any backup, and upload a backup from another Cornerstone instance, on the **Settings > Backups** page. An uploaded backup is checked before it can be restored.
- **Safer restores** -- A restore that fails keeps your current data. If the swap itself fails, the server rolls back and restarts. After a restore, everyone signs in again. Restored files are readable only by the Cornerstone user, so other accounts on the host cannot read your data.
- **Clearer words** -- German uses the informal "du" form, and both languages use plain words for money, status and schedule terms.
- **Accessibility pass** -- Focus, labels and touch targets were checked across the shell, sign-in pages and pickers.

### What moved where

Bookmarks still open the right page. These are the main moves. The full list of old and new addresses is on the [What moved where](https://cornerstone.steiler.dev/guides/home/what-moved-where) page.

| Before                         | Now                                                   |
| ------------------------------ | ----------------------------------------------------- |
| Project dashboard              | **Home**                                              |
| Work items                     | **Tasks**                                             |
| Household items                | **Purchases**                                         |
| Settings > Vendors             | **Companies**                                         |
| Budget                         | **Money**                                             |
| Budget > Sources and Subsidies | **Money > Financing** (funding sources and grants)    |
| Gantt chart                    | **Schedule** (chart)                                  |
| Milestone panel                | **Tasks > Milestones** (list and page)                |
| Diary, with automatic entries  | **Site diary**, and **History** for automatic entries |
| Settings > Manage              | **Settings > Project setup**                          |
| Settings > Profile             | **Settings > Account**                                |
| Admin > Users                  | **Settings > Users**                                  |
| Budget line                    | **Cost line**                                         |
| Quotation                      | **Offer**                                             |
| Discretionary Funding          | **Own funds** (renamed on upgrade)                    |
| Subsidy                        | **Grant**                                             |

### Important when you upgrade

- **Make a backup before you upgrade.** Database migrations run automatically when the server starts. Four migrations run in this release. Three change data, and one creates the table for API tokens. No record is deleted:
  - Old automatic diary entries are converted to the new History format. Their text stays as it was.
  - A new Home section starts hidden only if you had hidden all the old cards it replaces. The old preference is kept.
  - The built-in funding source named "Discretionary Funding" is renamed to "Own funds". A source you renamed keeps its name.
  - A new table stores API tokens (migration 0050). Existing records are not changed.
- **Large backup uploads may need a proxy setting.** Uploads are limited by `BACKUP_UPLOAD_MAX_SIZE_MB` (20 GB by default). If Cornerstone runs behind a reverse proxy, raise its body size and timeout limits so large uploads get through. The settings for nginx, Caddy and Traefik are in the [backup guide](https://cornerstone.steiler.dev/guides/backup#large-uploads-behind-a-reverse-proxy).
- **Left to spend counts only approved and received grants.** Before this release, eligible and applied grants were counted too. Grants that are eligible or applied now show a note that they do not count yet.
- **A grant set to only "No category" now counts only costs without a category.** Before, it counted every cost of its tasks and purchases. If such a grant is approved or received, Left to spend can go down, even to "Over budget". It pays nothing for purchases, because their costs always have a category.
- **A fixed grant pays nothing for an item without eligible cost lines.**
- **Companies have no trade filter and no Group by.** Companies are always grouped by trade, with "No trade" last.
- **Documents have no Paperless tag filter.** Use the Linked filter and the type filter instead. The `PAPERLESS_FILTER_TAG` setting still limits which documents Cornerstone shows.
- **Custom Node setups need Node 24.15 or newer.** If you run Cornerstone with Docker, you do nothing: the image includes its own Node 24.
- **Security:** This release fixes an authentication check that could be skipped for certain forms of API request paths, which could expose the user list (names, e-mail addresses, roles) to unauthenticated requests. Calendar and contacts sync tokens of deactivated users now stop working. We recommend that all users update.
- **Security (backups):** The library that reads backup archives was upgraded to tar 8, which includes fixes for known vulnerabilities in the runtime image.
