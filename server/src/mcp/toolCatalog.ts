import type { ToolCatalogEntry } from './types.js';

/**
 * One entry per MCP tool route (ADR-043 §11), keyed `METHOD /api/pattern`, ordered by pattern
 * then method. A route that is not listed here (and not in toolExclusions.ts) is never exposed
 * to MCP and never reachable with an OAuth token; toolRegistry.test.ts fails until it has one.
 *
 * `summary` is agent-facing English (not i18n). `hints` only holds values that differ from the
 * method default. `input` is required exactly when the route has neither a querystring nor a
 * body schema.
 */
export const TOOL_CATALOG: Readonly<Record<string, ToolCatalogEntry>> = Object.freeze({
  'GET /api/areas': { summary: 'List areas, optionally filtered by name or with usage counts' },
  'POST /api/areas': { summary: 'Create an area, optionally under a parent area' },
  'GET /api/areas/:id': { summary: 'Get one area', input: 'none' },
  'PATCH /api/areas/:id': {
    summary: 'Update an area: name, parent, description, color or sort order',
  },
  'DELETE /api/areas/:id': {
    summary: 'Delete an area and its sub-areas; fails while tasks or purchases use it',
    input: 'none',
  },
  'GET /api/areas/:id/cost-lines': {
    summary:
      'List the cost lines (budget lines) of the tasks and purchases in an area and its sub-areas',
    input: 'none',
  },
  'GET /api/areas/:id/summary': {
    summary: 'Get the totals and counts of an area and its sub-areas',
    input: 'none',
  },
  'PATCH /api/areas/reorder': {
    summary: 'Reorder the child areas of one parent area (give all their ids)',
  },
  'GET /api/attention': {
    summary: 'List what needs attention now, optionally including rows set to Not now',
  },
  'POST /api/attention/not-now': { summary: 'Hide an attention row for the caller (Not now)' },
  'DELETE /api/attention/not-now/:key': {
    summary: 'Show an attention row again that the caller set to Not now',
    input: 'none',
  },
  'GET /api/backups': { summary: 'List the backups (admins only)', input: 'none' },
  'POST /api/backups': {
    summary: 'Create a backup of the database and app data now',
    scope: 'admin',
    input: 'none',
  },
  'DELETE /api/backups/:filename': {
    summary: 'Delete a backup file',
    scope: 'admin',
    input: 'none',
  },
  'POST /api/backups/:filename/restore': {
    summary: 'Restore the database and app data from a backup, replacing all current data',
    scope: 'admin',
    hints: { destructiveHint: true },
    input: 'none',
  },
  'GET /api/backups/scheduler-status': {
    summary: 'Get the status of automatic backups (admins only)',
    input: 'none',
  },
  'GET /api/budget-categories': {
    summary: 'List cost categories (budget categories)',
    input: 'none',
  },
  'POST /api/budget-categories': { summary: 'Create a cost category (budget category)' },
  'GET /api/budget-categories/:id': {
    summary: 'Get one cost category (budget category)',
    input: 'none',
  },
  'PATCH /api/budget-categories/:id': { summary: 'Update a cost category (budget category)' },
  'DELETE /api/budget-categories/:id': {
    summary: 'Delete a cost category (budget category); fails while it is in use',
    input: 'none',
  },
  'PATCH /api/budget-categories/reorder': {
    summary: 'Reorder all cost categories (budget categories; give every id)',
  },
  'POST /api/budget-lines/:id/assign': {
    summary: 'Assign a cost line (budget line) without a task or purchase to one',
  },
  'POST /api/budget-lines/batch': {
    summary: 'Create or link many cost lines (budget lines) in one atomic step',
  },
  'GET /api/budget-sources': {
    summary: 'List funding sources (budget sources) with their figures',
    input: 'none',
  },
  'POST /api/budget-sources': {
    summary: 'Create a funding source (budget source), e.g. a loan or own funds',
  },
  'GET /api/budget-sources/:id': {
    summary: 'Get one funding source (budget source) with its figures',
    input: 'none',
  },
  'PATCH /api/budget-sources/:id': { summary: 'Update a funding source (budget source)' },
  'DELETE /api/budget-sources/:id': {
    summary:
      'Delete a funding source (budget source); fails while in use or for the default source',
    input: 'none',
  },
  'GET /api/budget-sources/:sourceId/budget-lines': {
    summary: 'List the cost lines (budget lines) paid from a funding source',
    input: 'none',
  },
  'PATCH /api/budget-sources/:sourceId/budget-lines/move': {
    summary: 'Move cost lines (budget lines) to another funding source',
  },
  'GET /api/budget/breakdown': {
    summary: 'Get the money breakdown by area, type, cost category and funding source',
  },
  'GET /api/budget/financing': {
    summary: 'Get all funding sources and grants with their figures (Financing)',
    input: 'none',
  },
  'GET /api/budget/overview': {
    summary: 'Get the money overview: left to spend, expected cost, paid and grants',
    input: 'none',
  },
  'GET /api/config': {
    summary: 'Get the app configuration: currency, VAT rate and enabled features',
    input: 'none',
  },
  'GET /api/delete-impact/:entityType/:id': {
    summary: 'Count what deleting a record would also remove or change',
    input: 'none',
  },
  'GET /api/diary-entries': { summary: 'List site diary entries with filters, search and paging' },
  'POST /api/diary-entries': { summary: 'Create a site diary entry (saved or draft)' },
  'GET /api/diary-entries/:id': { summary: 'Get one site diary entry', input: 'none' },
  'PATCH /api/diary-entries/:id': { summary: 'Update a site diary entry' },
  'DELETE /api/diary-entries/:id': {
    summary: 'Delete a site diary entry and its photos',
    input: 'none',
  },
  'PATCH /api/diary-entries/:id/promote': { summary: 'Save a draft site diary entry' },
  'GET /api/diary-entries/filter-options': {
    summary: 'List the values the site diary filters offer (types, areas, companies)',
  },
  'GET /api/diary-entries/lookup': {
    summary: 'Find site diary entries with the same date and title',
  },
  'GET /api/document-links': {
    summary: 'List document links of a record, or the records linked to a Paperless document',
    hints: { openWorldHint: true },
  },
  'POST /api/document-links': {
    summary: 'Link a Paperless document to a task, purchase or invoice',
  },
  'PATCH /api/document-links/:id': {
    summary: 'Set or clear what a linked document is (offer, progress payment or invoice)',
  },
  'DELETE /api/document-links/:id': {
    summary: 'Unlink a document from a record (the document stays in Paperless)',
    input: 'none',
  },
  'GET /api/document-links/linked-ids': {
    summary: 'List the ids of all Paperless documents linked to any record',
    input: 'none',
  },
  'GET /api/history': { summary: 'List history events newest first, with filters and paging' },
  'GET /api/home/pulse': {
    summary: 'Get the Home figures: left to spend, still to pay and progress',
    input: 'none',
  },
  'GET /api/home/setup': { summary: 'Get the set-up steps still open on Home', input: 'none' },
  'GET /api/home/week': {
    summary: 'Get the dated items of the next 3 weeks shown on Home',
    input: 'none',
  },
  'GET /api/household-item-categories': {
    summary: 'List purchase categories (household item categories)',
    input: 'none',
  },
  'POST /api/household-item-categories': {
    summary: 'Create a purchase category (household item category)',
  },
  'GET /api/household-item-categories/:id': {
    summary: 'Get one purchase category (household item category)',
    input: 'none',
  },
  'PATCH /api/household-item-categories/:id': {
    summary: 'Update a purchase category (household item category)',
  },
  'DELETE /api/household-item-categories/:id': {
    summary: 'Delete a purchase category (household item category); fails while in use',
    input: 'none',
  },
  'PATCH /api/household-item-categories/reorder': {
    summary: 'Reorder all purchase categories (household item categories; give every id)',
  },
  'GET /api/household-items': {
    summary: 'List purchases (household items) with filters, sorting and paging',
  },
  'POST /api/household-items': { summary: 'Create a purchase (household item)' },
  'GET /api/household-items/:householdItemId/budgets': {
    summary: 'List the cost lines (budget lines) of a purchase (household item)',
    input: 'none',
  },
  'POST /api/household-items/:householdItemId/budgets': {
    summary: 'Add a cost line (budget line) to a purchase (household item)',
  },
  'PATCH /api/household-items/:householdItemId/budgets/:budgetId': {
    summary: 'Update a cost line (budget line) of a purchase (household item)',
  },
  'DELETE /api/household-items/:householdItemId/budgets/:budgetId': {
    summary: 'Delete a cost line (budget line) of a purchase (household item)',
    input: 'none',
  },
  'GET /api/household-items/:householdItemId/subsidies': {
    summary: 'List the grants (subsidy programs) linked to a purchase (household item)',
    input: 'none',
  },
  'POST /api/household-items/:householdItemId/subsidies': {
    summary: 'Link a grant (subsidy program) to a purchase (household item)',
  },
  'DELETE /api/household-items/:householdItemId/subsidies/:subsidyProgramId': {
    summary: 'Unlink a grant (subsidy program) from a purchase (household item)',
    input: 'none',
  },
  'GET /api/household-items/:householdItemId/subsidy-payback': {
    summary: 'Get the expected grants of a purchase (household item)',
    input: 'none',
  },
  'GET /api/household-items/:id': {
    summary: 'Get one purchase (household item) with full detail',
    input: 'none',
  },
  'PATCH /api/household-items/:id': { summary: 'Update a purchase (household item)' },
  'DELETE /api/household-items/:id': {
    summary: 'Delete a purchase (household item)',
    input: 'none',
  },
  'GET /api/household-items/:id/dependencies': {
    summary: 'List what a purchase (household item) waits for (tasks and milestones)',
    input: 'none',
  },
  'POST /api/household-items/:id/dependencies': {
    summary: 'Make a purchase (household item) wait for a task or milestone',
  },
  'DELETE /api/household-items/:id/dependencies/:predecessorType/:predecessorId': {
    summary: 'Remove a dependency of a purchase (household item)',
    input: 'none',
  },
  'GET /api/invoices': {
    summary: 'List invoices of all companies with filters, sorting and paging',
  },
  'GET /api/invoices/:invoiceId': { summary: 'Get one invoice or offer', input: 'none' },
  'POST /api/invoices/:invoiceId/auto-itemize': {
    summary:
      'Split an invoice into cost lines with AI from its Paperless document (dry run or save)',
    hints: { destructiveHint: true, openWorldHint: true },
  },
  'GET /api/invoices/:invoiceId/budget-lines': {
    summary: 'List the cost lines (budget lines) an invoice pays',
    input: 'none',
  },
  'POST /api/invoices/:invoiceId/budget-lines': {
    summary: 'Link a cost line (budget line) to an invoice with an amount',
  },
  'PATCH /api/invoices/:invoiceId/budget-lines/:id': {
    summary:
      'Update a cost line (budget line) of an invoice, or move it to another task or purchase',
  },
  'DELETE /api/invoices/:invoiceId/budget-lines/:id': {
    summary: 'Remove a cost line (budget line) from an invoice',
    input: 'none',
  },
  'POST /api/invoices/:invoiceId/convert-quotation': {
    summary: 'Convert an offer (quotation) into the final invoice',
  },
  'GET /api/invoices/:invoiceId/deposits': {
    summary: 'List the progress payments (deposits) of an invoice',
    input: 'none',
  },
  'POST /api/invoices/:invoiceId/deposits': {
    summary: 'Add a progress payment (deposit) or refund to an invoice',
  },
  'PATCH /api/invoices/:invoiceId/deposits/:id': {
    summary: 'Update a progress payment (deposit) of an invoice',
  },
  'DELETE /api/invoices/:invoiceId/deposits/:id': {
    summary: 'Delete a progress payment (deposit) of an invoice',
    input: 'none',
  },
  'POST /api/invoices/auto-itemize/commit': {
    summary: 'Create an invoice from a Paperless document with reviewed cost lines in one step',
  },
  'POST /api/invoices/auto-itemize/merge-lines': {
    summary: 'Merge extracted invoice lines into one line with an AI-written description',
    hints: { readOnlyHint: true, openWorldHint: true },
  },
  'POST /api/invoices/auto-itemize/preview': {
    summary:
      'Extract invoice data and cost lines from a Paperless document with AI, without saving',
    hints: { readOnlyHint: true, openWorldHint: true },
  },
  'GET /api/milestones': { summary: 'List milestones by target date', input: 'none' },
  'POST /api/milestones': { summary: 'Create a milestone, optionally linking tasks (work items)' },
  'GET /api/milestones/:id': {
    summary: 'Get one milestone with its linked tasks (work items)',
    input: 'none',
  },
  'PATCH /api/milestones/:id': { summary: 'Update a milestone or mark it reached' },
  'DELETE /api/milestones/:id': { summary: 'Delete a milestone', input: 'none' },
  'GET /api/milestones/:id/dependent-household-items': {
    summary: 'List the purchases (household items) that wait for a milestone',
    input: 'none',
  },
  'POST /api/milestones/:id/dependents/:workItemId': {
    summary: 'Make a task (work item) wait for a milestone',
    input: 'none',
  },
  'DELETE /api/milestones/:id/dependents/:workItemId': {
    summary: 'Stop a task (work item) waiting for a milestone',
    input: 'none',
  },
  'POST /api/milestones/:id/work-items': { summary: 'Link a task (work item) to a milestone' },
  'DELETE /api/milestones/:id/work-items/:workItemId': {
    summary: 'Unlink a task (work item) from a milestone',
    input: 'none',
  },
  'GET /api/orientations': { summary: 'List photo orientations, optionally filtered by name' },
  'POST /api/orientations': { summary: 'Create a photo orientation' },
  'GET /api/orientations/:id': { summary: 'Get one photo orientation', input: 'none' },
  'PATCH /api/orientations/:id': { summary: 'Update a photo orientation' },
  'DELETE /api/orientations/:id': {
    summary: 'Delete a photo orientation; its photos lose the orientation',
    input: 'none',
  },
  'PATCH /api/orientations/reorder': { summary: 'Reorder all photo orientations (give every id)' },
  'GET /api/paperless/correspondents': {
    summary: 'List the correspondents in Paperless-ngx',
    hints: { openWorldHint: true },
    input: 'none',
  },
  'GET /api/paperless/document-types': {
    summary: 'List the document types in Paperless-ngx',
    hints: { openWorldHint: true },
    input: 'none',
  },
  'GET /api/paperless/documents': {
    summary: 'Search documents in Paperless-ngx with filters, sorting and paging',
    hints: { openWorldHint: true },
  },
  'GET /api/paperless/documents/:id': {
    summary: 'Get one Paperless-ngx document with its metadata and text',
    hints: { openWorldHint: true },
    input: 'none',
  },
  'GET /api/paperless/status': {
    summary: 'Check whether Paperless-ngx is configured and reachable',
    hints: { openWorldHint: true },
    input: 'none',
  },
  'GET /api/paperless/tags': {
    summary: 'List the tags in Paperless-ngx',
    hints: { openWorldHint: true },
    input: 'none',
  },
  'GET /api/photos': { summary: 'List the photos of a record (metadata only, no image data)' },
  'GET /api/photos/:id': {
    summary: 'Get the metadata of one photo (no image data)',
    input: 'none',
  },
  'PATCH /api/photos/:id': { summary: 'Update a photo: caption, area, orientation or sort order' },
  'DELETE /api/photos/:id': { summary: 'Delete a photo', input: 'none' },
  'DELETE /api/photos/:id/annotation': {
    summary: 'Remove the annotation (drawing) of a photo and keep the original',
    input: 'none',
  },
  'PATCH /api/photos/reorder': { summary: 'Reorder the photos of a record (give every photo id)' },
  'GET /api/photos/spots': {
    summary: 'List photo spots (area and orientation pairs) with photo counts',
    input: 'none',
  },
  'GET /api/photos/spots/photos': {
    summary: 'List the photos of one photo spot, newest first (metadata only)',
  },
  'PATCH /api/photos/tags': {
    summary: 'Set the area, the orientation or both on many photos at once',
  },
  'POST /api/schedule': {
    summary: 'Calculate the schedule of tasks (work items) without saving it',
    hints: { readOnlyHint: true },
  },
  'GET /api/search': {
    summary: 'Search all records by text, grouped by type (also Paperless-ngx when configured)',
    hints: { openWorldHint: true },
  },
  'GET /api/settings': {
    summary: 'Get the house settings: name, address and entries language',
    input: 'none',
  },
  'PATCH /api/settings': {
    summary: 'Update the house settings: name, address or entries language',
  },
  'GET /api/settings/integrations': {
    summary: 'Get the configuration status of the integrations (admins only)',
    input: 'none',
  },
  'GET /api/source-reports': {
    summary: 'Get a bank report (source report) for a funding source',
    hints: { openWorldHint: true },
  },
  'POST /api/source-reports/batches/:batchId/revert': {
    summary: 'Revert a draw-down request: its invoices and payments get their previous status',
    hints: { destructiveHint: true },
    input: 'none',
  },
  'POST /api/source-reports/generate-content': {
    summary:
      'Write the cover letter and invoice descriptions of a bank report with AI, without saving',
    hints: { readOnlyHint: true, openWorldHint: true },
  },
  'POST /api/source-reports/mark-claimed': {
    summary:
      'Mark invoices and payments of a funding source as submitted (give both id lists, one non-empty)',
  },
  'POST /api/source-reports/paperless-upload': {
    summary:
      'File a bank report as new PDFs in Paperless-ngx on every call; does not mark invoices submitted',
    hints: { openWorldHint: true },
  },
  'GET /api/subsidy-programs': { summary: 'List grants (subsidy programs)', input: 'none' },
  'POST /api/subsidy-programs': { summary: 'Create a grant (subsidy program)' },
  'GET /api/subsidy-programs/:id': { summary: 'Get one grant (subsidy program)', input: 'none' },
  'PATCH /api/subsidy-programs/:id': { summary: 'Update a grant (subsidy program)' },
  'DELETE /api/subsidy-programs/:id': {
    summary: 'Delete a grant (subsidy program); fails while it is in use',
    input: 'none',
  },
  'GET /api/subsidy-programs/:id/items': {
    summary: 'List the tasks and purchases a grant (subsidy program) covers, with their shares',
    input: 'none',
  },
  'POST /api/subsidy-programs/:id/items': {
    summary: 'Link tasks and purchases to a grant (subsidy program) in one step',
    hints: { idempotentHint: true },
  },
  'GET /api/timeline': {
    summary: 'Get the schedule: dated tasks (work items), dependencies, milestones, critical path',
    input: 'none',
  },
  'GET /api/trades': { summary: 'List trades, optionally filtered by name' },
  'POST /api/trades': { summary: 'Create a trade' },
  'GET /api/trades/:id': { summary: 'Get one trade', input: 'none' },
  'PATCH /api/trades/:id': { summary: 'Update a trade' },
  'DELETE /api/trades/:id': {
    summary: 'Delete a trade; fails while companies use it',
    input: 'none',
  },
  'POST /api/trades/:id/merge': {
    summary: 'Merge a trade into another: move its companies, then delete it',
    hints: { destructiveHint: true },
  },
  'POST /api/undo/:token': {
    summary: 'Undo a change with the single-use undo token a previous call returned',
    hints: { destructiveHint: true },
    input: 'none',
  },
  'GET /api/users': { summary: 'List household members (users)' },
  'POST /api/users': { summary: 'Create a user account', scope: 'admin' },
  'PATCH /api/users/:id': { summary: "Change another user's name, e-mail or role", scope: 'admin' },
  'DELETE /api/users/:id': { summary: 'Deactivate a user account', scope: 'admin', input: 'none' },
  'POST /api/users/:id/unlock': {
    summary: 'Unlock a user account locked after failed sign-ins',
    scope: 'admin',
    input: 'none',
  },
  'GET /api/users/me': { summary: 'Get the profile of the signed-in user', input: 'none' },
  'GET /api/users/me/preferences': {
    summary: 'List the preferences of the signed-in user',
    input: 'none',
  },
  'PATCH /api/users/me/preferences': { summary: 'Set one preference of the signed-in user' },
  'DELETE /api/users/me/preferences/:key': {
    summary: 'Delete one preference of the signed-in user',
    input: 'none',
  },
  'GET /api/vendors': {
    summary: 'List companies (vendors) with search, trade filter, sorting and paging',
  },
  'POST /api/vendors': { summary: 'Create a company (vendor)' },
  'GET /api/vendors/:id': {
    summary: 'Get one company (vendor) with its invoice totals',
    input: 'none',
  },
  'PATCH /api/vendors/:id': { summary: 'Update a company (vendor)' },
  'DELETE /api/vendors/:id': {
    summary: 'Delete a company (vendor); fails while it is in use',
    input: 'none',
  },
  'GET /api/vendors/:id/relations': {
    summary: 'List the tasks, purchases and cost lines of a company (vendor)',
    input: 'none',
  },
  'GET /api/vendors/:vendorId/contacts': {
    summary: 'List the contact persons of a company (vendor)',
    input: 'none',
  },
  'POST /api/vendors/:vendorId/contacts': { summary: 'Add a contact person to a company (vendor)' },
  'PATCH /api/vendors/:vendorId/contacts/:contactId': {
    summary: 'Update a contact person of a company (vendor)',
  },
  'DELETE /api/vendors/:vendorId/contacts/:contactId': {
    summary: 'Delete a contact person of a company (vendor)',
    input: 'none',
  },
  'GET /api/vendors/:vendorId/invoices': {
    summary: 'List the invoices and offers of a company (vendor), newest first',
    input: 'none',
  },
  'POST /api/vendors/:vendorId/invoices': {
    summary: 'Create an invoice or offer for a company (vendor)',
  },
  'PATCH /api/vendors/:vendorId/invoices/:invoiceId': {
    summary: 'Update an invoice or offer, or move it to another company (vendor)',
  },
  'DELETE /api/vendors/:vendorId/invoices/:invoiceId': {
    summary: 'Delete an invoice or offer of a company (vendor)',
    input: 'none',
  },
  'GET /api/vendors/:vendorId/invoices/:invoiceId/deposits': {
    summary: 'List the progress payments (deposits) of an invoice of a company',
    input: 'none',
  },
  'POST /api/vendors/:vendorId/invoices/:invoiceId/deposits': {
    summary: 'Add a progress payment (deposit) or refund to an invoice of a company',
  },
  'PATCH /api/vendors/:vendorId/invoices/:invoiceId/deposits/:id': {
    summary: 'Update a progress payment (deposit) of an invoice of a company',
  },
  'DELETE /api/vendors/:vendorId/invoices/:invoiceId/deposits/:id': {
    summary: 'Delete a progress payment (deposit) of an invoice of a company',
    input: 'none',
  },
  'GET /api/work-items': { summary: 'List tasks (work items) with filters, sorting and paging' },
  'POST /api/work-items': { summary: 'Create a task (work item)' },
  'GET /api/work-items/:id': {
    summary: 'Get one task (work item) with full detail',
    input: 'none',
  },
  'PATCH /api/work-items/:id': { summary: 'Update a task (work item): fields, dates or status' },
  'DELETE /api/work-items/:id': { summary: 'Delete a task (work item)', input: 'none' },
  'GET /api/work-items/:id/dependent-household-items': {
    summary: 'List the purchases (household items) that wait for a task',
    input: 'none',
  },
  'GET /api/work-items/:workItemId/budgets': {
    summary: 'List the cost lines (budget lines) of a task (work item)',
    input: 'none',
  },
  'POST /api/work-items/:workItemId/budgets': {
    summary: 'Add a cost line (budget line) to a task (work item)',
  },
  'PATCH /api/work-items/:workItemId/budgets/:budgetId': {
    summary: 'Update a cost line (budget line) of a task (work item)',
  },
  'DELETE /api/work-items/:workItemId/budgets/:budgetId': {
    summary: 'Delete a cost line (budget line) of a task; fails while an invoice pays it',
    input: 'none',
  },
  'GET /api/work-items/:workItemId/dependencies': {
    summary: 'List the dependencies of a task (work item), both directions',
    input: 'none',
  },
  'POST /api/work-items/:workItemId/dependencies': {
    summary: 'Make a task (work item) depend on another task',
  },
  'PATCH /api/work-items/:workItemId/dependencies/:predecessorId': {
    summary: 'Change the type or lead/lag days of a task dependency',
  },
  'DELETE /api/work-items/:workItemId/dependencies/:predecessorId': {
    summary: 'Remove a task (work item) dependency',
    input: 'none',
  },
  'GET /api/work-items/:workItemId/milestones': {
    summary: 'List the milestones a task (work item) needs or counts towards',
    input: 'none',
  },
  'POST /api/work-items/:workItemId/milestones/linked/:milestoneId': {
    summary: 'Make a task (work item) count towards a milestone',
    input: 'none',
  },
  'DELETE /api/work-items/:workItemId/milestones/linked/:milestoneId': {
    summary: 'Stop a task (work item) counting towards a milestone',
    input: 'none',
  },
  'POST /api/work-items/:workItemId/milestones/required/:milestoneId': {
    summary: 'Make a task (work item) wait for a milestone',
    input: 'none',
  },
  'DELETE /api/work-items/:workItemId/milestones/required/:milestoneId': {
    summary: 'Stop a task (work item) waiting for a milestone',
    input: 'none',
  },
  'GET /api/work-items/:workItemId/notes': {
    summary: 'List the notes of a task (work item), newest first',
    input: 'none',
  },
  'POST /api/work-items/:workItemId/notes': { summary: 'Add a note to a task (work item)' },
  'PATCH /api/work-items/:workItemId/notes/:noteId': {
    summary: 'Edit a note of a task (author or admin only)',
  },
  'DELETE /api/work-items/:workItemId/notes/:noteId': {
    summary: 'Delete a note of a task (author or admin only)',
    input: 'none',
  },
  'GET /api/work-items/:workItemId/subsidies': {
    summary: 'List the grants (subsidy programs) linked to a task (work item)',
    input: 'none',
  },
  'POST /api/work-items/:workItemId/subsidies': {
    summary: 'Link a grant (subsidy program) to a task (work item)',
  },
  'DELETE /api/work-items/:workItemId/subsidies/:subsidyProgramId': {
    summary: 'Unlink a grant (subsidy program) from a task (work item)',
    input: 'none',
  },
  'GET /api/work-items/:workItemId/subsidy-payback': {
    summary: 'Get the expected grants of a task (work item)',
    input: 'none',
  },
  'GET /api/work-items/:workItemId/subtasks': {
    summary: 'List the checklist items (subtasks) of a task',
    input: 'none',
  },
  'POST /api/work-items/:workItemId/subtasks': {
    summary: 'Add a checklist item (subtask) to a task',
  },
  'PATCH /api/work-items/:workItemId/subtasks/:subtaskId': {
    summary: 'Update a checklist item (subtask): title, done or order',
  },
  'DELETE /api/work-items/:workItemId/subtasks/:subtaskId': {
    summary: 'Delete a checklist item (subtask) of a task',
    input: 'none',
  },
  'PATCH /api/work-items/:workItemId/subtasks/reorder': {
    summary: 'Reorder the checklist items (subtasks) of a task (give every id)',
  },
  'GET /api/work-items/:workItemId/vendors': {
    summary: 'List the companies (vendors) assigned to a task (work item)',
    input: 'none',
  },
  'POST /api/work-items/:workItemId/vendors': {
    summary: 'Assign a company (vendor) to a task (work item)',
  },
  'DELETE /api/work-items/:workItemId/vendors/:vendorId': {
    summary: 'Unassign a company (vendor) from a task (work item)',
    input: 'none',
  },
});
