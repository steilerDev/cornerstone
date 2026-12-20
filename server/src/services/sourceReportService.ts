import { randomUUID } from 'node:crypto';
import { eq, inArray, and, sql, asc } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schemaTypes from '../db/schema.js';
import {
  budgetSources,
  invoices,
  invoiceDeposits,
  documentLinks,
  diaryEntries,
} from '../db/schema.js';
import { REPORT_TYPE_INVOICE_STATUSES } from '@cornerstone/shared';
import type {
  SourceReportType,
  SourceReportResponse,
  SourceReportInvoice,
  SourceReportUnallocatedInvoice,
  SourceReportSourceSummary,
  MarkClaimedResponse,
  RevertSubmissionResponse,
  SubmissionChangedItem,
  AttachmentType,
  SourceReportDocument,
  SourceReportBudgetLine,
  SourceReportDeposit,
  SourceReportLinkedItem,
  InvoiceDepositStatus,
  InvoiceDepositEntryType,
} from '@cornerstone/shared';
import {
  NotFoundError,
  ValidationError,
  InvoicesNotClaimableError,
  SubmissionAlreadyRevertedError,
  SubmissionChangedError,
} from '../errors/AppError.js';
import { toCents } from './shared/money.js';
import {
  computeLineContributionsExcludingTagged,
  sumTaggedDepositContributionsByInvoice,
  type DepositAwareRow,
} from './shared/depositAggregateUtils.js';
import { isDocumentIncludedForReportType } from './shared/attachmentTierUtils.js';
import { onInvoiceStatusChanged, onDepositStatusChanged } from './diaryAutoEventService.js';
import * as paperlessService from './paperlessService.js';
import { ALLOWED_TRANSITIONS } from './invoiceDepositService.js';

type DbType = BetterSQLite3Database<typeof schemaTypes>;

/**
 * Get today's date in ISO YYYY-MM-DD format (server's local timezone).
 */
function today(): string {
  return new Date().toLocaleDateString('en-CA');
}

/**
 * Invoice statuses (and deposit statuses) that a report type includes.
 * `claim` is the draw-down set: what is ready to submit to the bank (ADR-039).
 */
export const REPORT_TYPE_STATUSES: Record<SourceReportType, ReadonlySet<string>> = {
  'budget-overview': new Set<string>(REPORT_TYPE_INVOICE_STATUSES['budget-overview']),
  claim: new Set<string>(REPORT_TYPE_INVOICE_STATUSES.claim),
  'proof-of-funds': new Set<string>(REPORT_TYPE_INVOICE_STATUSES['proof-of-funds']),
};

/**
 * Rail A predicate: invoice budget lines (`ibl`) whose budget line is funded by `sourceId`.
 * Shared by the bank report and the draw-down set so both select exactly the same lines.
 * Embedded in a query over `invoice_budget_lines ibl`.
 */
function railALineFilter(sourceId: string) {
  return sql`(
      (ibl.work_item_budget_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM work_item_budgets wib2
        WHERE wib2.id = ibl.work_item_budget_id AND wib2.budget_source_id = ${sourceId}
      ))
      OR
      (ibl.household_item_budget_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM household_item_budgets hib2
        WHERE hib2.id = ibl.household_item_budget_id AND hib2.budget_source_id = ${sourceId}
      ))
    )`;
}

/** Rail B rows: deposits tagged to a source. */
interface RailBContributionRow {
  invoiceId: string;
  amount: number;
  status: string;
  entryType: string;
}

type RailAContributionRow = Parameters<typeof computeLineContributionsExcludingTagged>[0][number];

/** Merges Rail A line contributions and Rail B tagged-deposit contributions per invoice (raw sums). */
function mergeContributions(
  railALineContributions: Map<string, { invoiceId: string; contribution: number }>,
  railBContributions: Map<string, number>,
): Map<string, number> {
  const combined = new Map<string, number>();
  for (const [_iblId, lineContrib] of railALineContributions) {
    const existing = combined.get(lineContrib.invoiceId) ?? 0;
    combined.set(lineContrib.invoiceId, existing + lineContrib.contribution);
  }
  for (const [invoiceId, railBAmount] of railBContributions) {
    const existing = combined.get(invoiceId) ?? 0;
    combined.set(invoiceId, existing + railBAmount);
  }
  return combined;
}

/** Rail B rows of a source: deposits tagged to it. Shared by the bank report and the draw-down set. */
function loadRailBRows(db: DbType, sourceId: string): RailBContributionRow[] {
  return db.all<RailBContributionRow>(
    sql`SELECT
      d.invoice_id AS invoiceId,
      d.amount AS amount,
      d.status AS status,
      d.entry_type AS entryType
    FROM invoice_deposits d
    WHERE d.budget_source_id = ${sourceId}`,
  );
}

/** Rounds each invoice's raw contribution to whole cents and drops zero rows. */
function roundContributions(raw: Map<string, number>): Map<string, number> {
  const rounded = new Map<string, number>();
  for (const [invoiceId, rawAmount] of raw) {
    const roundedAmount = toCents(rawAmount) / 100;
    if (roundedAmount !== 0) {
      rounded.set(invoiceId, roundedAmount);
    }
  }
  return rounded;
}

/** Total of already-rounded invoice amounts, rounded to whole cents. */
function sumRoundedAmounts(amounts: Iterable<number>): number {
  let sum = 0;
  for (const amount of amounts) sum += amount;
  return toCents(sum) / 100;
}

/**
 * Combines Rail A and Rail B contributions per invoice, rounds each invoice to whole cents and
 * drops zero rows. One combiner for the bank report and the money service (ADR-039).
 */
export function combineSourceContributions(
  railARows: RailAContributionRow[],
  railBRows: RailBContributionRow[],
  statuses: ReadonlySet<string>,
): Map<string, number> {
  const targetStatuses = new Set(statuses);
  const combined = mergeContributions(
    computeLineContributionsExcludingTagged(railARows, targetStatuses),
    sumTaggedDepositContributionsByInvoice(railBRows, targetStatuses),
  );
  return roundContributions(combined);
}

/**
 * The draw-down set of a funding source: exactly what the `claim` bank report lists
 * (pending/paid, Rail A + Rail B, per-invoice rounding, zero rows dropped). Amounts may be
 * negative (refund adjustments); `totalAmount` is computed as `getSourceReport` computes it.
 */
export function getDrawDownSet(
  db: DbType,
  sourceId: string,
): { invoices: Array<{ invoiceId: string; amount: number }>; totalAmount: number } {
  const railARows = db.all<DepositAwareRow & { deposit_budget_source_id: string | null }>(
    sql`SELECT
      ibl.id              AS ibl_id,
      ibl.itemized_amount AS itemized_amount,
      i.id                AS invoice_id,
      i.amount            AS invoice_amount,
      i.status            AS invoice_status,
      d.id                AS deposit_id,
      d.amount            AS deposit_amount,
      d.status            AS deposit_status,
      d.entry_type        AS deposit_entry_type,
      d.budget_source_id  AS deposit_budget_source_id
    FROM invoice_budget_lines ibl
    INNER JOIN invoices i ON i.id = ibl.invoice_id
    LEFT JOIN invoice_deposits d ON d.invoice_id = i.id
    WHERE ${railALineFilter(sourceId)}`,
  );
  const railBRows = loadRailBRows(db, sourceId);

  const combined = combineSourceContributions(railARows, railBRows, REPORT_TYPE_STATUSES.claim);
  const invoicesOut = Array.from(combined, ([invoiceId, amount]) => ({ invoiceId, amount }));
  const totalAmount = sumRoundedAmounts(invoicesOut.map((inv) => inv.amount));
  return { invoices: invoicesOut, totalAmount };
}

/**
 * Get a source report for a given budget source and report type.
 * Story #1891: Implements Rail A (line-derived via ExcludingTagged) + Rail B (deposit-direct).
 * The report includes all invoices whose budget lines or deposits reference this source,
 * filtered by the statuses specified for the report type.
 */
export async function getSourceReport(
  db: DbType,
  type: SourceReportType,
  sourceId: string,
  paperlessConfig: {
    paperlessEnabled: boolean;
    paperlessUrl?: string;
    paperlessApiToken?: string;
    paperlessFilterTag?: string;
  },
  options?: { signal?: AbortSignal },
): Promise<SourceReportResponse> {
  // 1. Fetch budget source
  const source = db.select().from(budgetSources).where(eq(budgetSources.id, sourceId)).get();
  if (!source) {
    throw new NotFoundError('Budget source not found');
  }

  // 2. Determine target statuses based on report type
  const targetStatuses = new Set<string>(REPORT_TYPE_STATUSES[type]);

  // Step a: Query rows (invoice + deposits) for Rail A (line-derived via ExcludingTagged)
  type RailARow = DepositAwareRow & {
    invoice_number: string | null;
    invoice_date: string;
    vendor_id: string;
    vendor_name: string;
    deposit_budget_source_id: string | null;
    line_description: string | null;
    work_item_id: string | null;
    work_item_title: string | null;
    household_item_id: string | null;
    household_item_name: string | null;
    area_id: string | null;
    area_name: string | null;
  };

  const railARows = db.all<RailARow>(
    sql`SELECT
      ibl.id              AS ibl_id,
      ibl.itemized_amount AS itemized_amount,
      i.id                AS invoice_id,
      i.amount            AS invoice_amount,
      i.status            AS invoice_status,
      i.invoice_number    AS invoice_number,
      i.date              AS invoice_date,
      i.vendor_id         AS vendor_id,
      v.name              AS vendor_name,
      d.id                AS deposit_id,
      d.amount            AS deposit_amount,
      d.status            AS deposit_status,
      d.entry_type        AS deposit_entry_type,
      d.budget_source_id  AS deposit_budget_source_id,
      COALESCE(wib.description, hib.description) AS line_description,
      wib.work_item_id    AS work_item_id,
      wi.title            AS work_item_title,
      hib.household_item_id AS household_item_id,
      hi.name             AS household_item_name,
      COALESCE(awi.id, ahi.id)     AS area_id,
      COALESCE(awi.name, ahi.name) AS area_name
    FROM invoice_budget_lines ibl
    INNER JOIN invoices i ON i.id = ibl.invoice_id
    INNER JOIN vendors v ON v.id = i.vendor_id
    LEFT JOIN invoice_deposits d ON d.invoice_id = i.id
    LEFT JOIN work_item_budgets wib ON wib.id = ibl.work_item_budget_id
    LEFT JOIN work_items wi ON wi.id = wib.work_item_id
    LEFT JOIN household_item_budgets hib ON hib.id = ibl.household_item_budget_id
    LEFT JOIN household_items hi ON hi.id = hib.household_item_id
    LEFT JOIN areas awi ON awi.id = wi.area_id
    LEFT JOIN areas ahi ON ahi.id = hi.area_id
    WHERE ${railALineFilter(sourceId)}`,
  );

  // Step b: Rail A contributions per invoice (excluding tagged deposits)
  const railALineContributions = computeLineContributionsExcludingTagged(railARows, targetStatuses);

  // Build ibl-level details map for budgetLinesForSource[] per invoice
  const iblDetails = new Map<
    string,
    {
      id: string;
      description: string | null;
      linkedItem: SourceReportLinkedItem | null;
    }
  >();
  for (const row of railARows) {
    if (!iblDetails.has(row.ibl_id)) {
      let linkedItem: SourceReportLinkedItem | null = null;
      if (row.work_item_id && row.work_item_title) {
        linkedItem = {
          type: 'work_item',
          id: row.work_item_id,
          name: row.work_item_title,
          areaId: row.area_id,
          areaName: row.area_name,
        };
      } else if (row.household_item_id && row.household_item_name) {
        linkedItem = {
          type: 'household_item',
          id: row.household_item_id,
          name: row.household_item_name,
          areaId: row.area_id,
          areaName: row.area_name,
        };
      }
      iblDetails.set(row.ibl_id, {
        id: row.ibl_id,
        description: row.line_description,
        linkedItem,
      });
    }
  }

  // Build invoice metadata from Rail A rows
  const invoiceMetadata = new Map<
    string,
    {
      vendorId: string;
      vendorName: string;
      invoiceNumber: string | null;
      date: string;
      status: string;
      invoiceAmount: number;
    }
  >();
  for (const row of railARows) {
    if (!invoiceMetadata.has(row.invoice_id)) {
      invoiceMetadata.set(row.invoice_id, {
        vendorId: row.vendor_id,
        vendorName: row.vendor_name,
        invoiceNumber: row.invoice_number,
        date: row.invoice_date,
        status: row.invoice_status,
        invoiceAmount: row.invoice_amount,
      });
    }
  }

  // Step c: Rail B - deposits tagged to this source
  const railBRows = loadRailBRows(db, sourceId);

  const railBContributions = sumTaggedDepositContributionsByInvoice(railBRows, targetStatuses);

  // Step d: Merge Rail B-only invoices (deposits with no budget lines)
  for (const invoiceId of railBContributions.keys()) {
    if (!invoiceMetadata.has(invoiceId)) {
      // Rail B-only invoice: fetch metadata. The tagged deposit's invoice and its (NOT NULL)
      // vendor exist by foreign key, so both lookups are non-null.
      const inv = db.select().from(invoices).where(eq(invoices.id, invoiceId)).get()!;
      const vendor = db.get<{ vendor_name: string }>(
        sql`SELECT name AS vendor_name FROM vendors WHERE id = ${inv.vendorId}`,
      )!;
      invoiceMetadata.set(invoiceId, {
        vendorId: inv.vendorId,
        vendorName: vendor.vendor_name,
        invoiceNumber: inv.invoiceNumber,
        date: inv.date,
        status: inv.status,
        invoiceAmount: inv.amount,
      });
    }
  }

  // Step e: Combined contributions (Rail A + Rail B), same merge as combineSourceContributions
  const combinedContributions = mergeContributions(railALineContributions, railBContributions);

  // Step f: Compute isSplit for all report invoices in one query
  // isSplit = true if invoice's funding spans 2+ distinct budget sources across budget lines and tagged deposits
  const reportInvoiceIds = Array.from(combinedContributions.keys());
  const joinedInvoiceIds = sql.join(
    reportInvoiceIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const splitRows = db.all<{
    invoice_id: string;
    source_count: number;
    has_foreign_line_source: number;
    has_foreign_deposit_source: number;
  }>(
    sql`SELECT split_data.invoice_id AS invoice_id,
           -- LOAD-BEARING DISTINCT (#1911): the 'origin' column below makes the same
           -- (invoice_id, source_id) pair produce two rows when both a budget line and a tagged
           -- deposit resolve to that source, because 'origin' now differs between the arms.
           -- UNION ALL (see below) no longer collapses that pair at all, so this DISTINCT is the
           -- only thing standing between this count and double-counting. Do NOT simplify to
           -- COUNT(*): an invoice with a same-source line AND a same-source tagged deposit would
           -- get source_count = 2 and isSplit would flip to true for every such invoice, even
           -- though it funds from exactly one source. COUNT(DISTINCT source_id) is unaffected by
           -- row duplication because it operates on the source_id column, not row identity — keep
           -- it that way. AC 1.9's regression fixture pins this.
           COUNT(DISTINCT split_data.source_id) AS source_count,
           MAX(CASE WHEN split_data.origin = 'line' AND split_data.source_id != ${sourceId} THEN 1 ELSE 0 END) AS has_foreign_line_source,
           MAX(CASE WHEN split_data.origin = 'deposit' AND split_data.source_id != ${sourceId} THEN 1 ELSE 0 END) AS has_foreign_deposit_source
    FROM (
      SELECT ibl.invoice_id,
             COALESCE(wib.budget_source_id, hib.budget_source_id) AS source_id,
             'line' AS origin
      FROM invoice_budget_lines ibl
      LEFT JOIN work_item_budgets wib ON wib.id = ibl.work_item_budget_id
      LEFT JOIN household_item_budgets hib ON hib.id = ibl.household_item_budget_id
      WHERE ibl.invoice_id IN (${joinedInvoiceIds})
        AND COALESCE(wib.budget_source_id, hib.budget_source_id) IS NOT NULL

      -- UNION ALL, not UNION (#1911): with the 'origin' column, UNION's cross-arm dedup on
      -- (invoice_id, source_id, origin) never fires anyway, since 'origin' always differs between
      -- the two arms — so UNION here bought nothing but an unnecessary sort/dedup pass, while
      -- reading as though it still guarantees uniqueness (it doesn't; see the DISTINCT note
      -- above). Both aggregates that consume this union are multiplicity-insensitive:
      -- COUNT(DISTINCT source_id) ignores duplicate rows by construction, and MAX(CASE ...) is
      -- idempotent under duplicates. No other consumer of this query depends on row uniqueness.
      UNION ALL

      SELECT d.invoice_id,
             d.budget_source_id AS source_id,
             'deposit' AS origin
      FROM invoice_deposits d
      WHERE d.invoice_id IN (${joinedInvoiceIds})
        AND d.budget_source_id IS NOT NULL
    ) AS split_data
    GROUP BY split_data.invoice_id`,
  );

  const isSplitMap = new Map<string, boolean>();
  const splitKindMap = new Map<string, SourceReportInvoice['splitKind']>();
  for (const row of splitRows) {
    isSplitMap.set(row.invoice_id, row.source_count > 1);
    const hasForeignLine = row.has_foreign_line_source === 1;
    const hasForeignDeposit = row.has_foreign_deposit_source === 1;
    splitKindMap.set(
      row.invoice_id,
      hasForeignLine && hasForeignDeposit
        ? 'both'
        : hasForeignLine
          ? 'lines'
          : hasForeignDeposit
            ? 'deposits'
            : null,
    );
  }

  // Step g: Batch fetch document links
  const allInvoiceIds = Array.from(invoiceMetadata.keys());
  const allDocumentLinks = db
    .select()
    .from(documentLinks)
    .where(
      and(eq(documentLinks.entityType, 'invoice'), inArray(documentLinks.entityId, allInvoiceIds)),
    )
    .all();

  const linksByInvoiceId = new Map<string, (typeof documentLinks.$inferSelect)[]>();
  const allPaperlessDocIds = new Set<number>();

  for (const invoiceId of allInvoiceIds) {
    const invoiceLinks = allDocumentLinks
      .filter(
        (link) =>
          link.entityId === invoiceId &&
          isDocumentIncludedForReportType(type, link.attachmentType as AttachmentType | null),
      )
      .map((link) => {
        allPaperlessDocIds.add(link.paperlessDocumentId);
        return link;
      });

    linksByInvoiceId.set(invoiceId, invoiceLinks);
  }

  // Fetch Paperless metadata
  const paperlessDocMap = new Map<
    number,
    { archiveSerialNumber: number | null; title: string | null }
  >();
  if (
    paperlessConfig.paperlessEnabled &&
    paperlessConfig.paperlessUrl &&
    paperlessConfig.paperlessApiToken &&
    allPaperlessDocIds.size > 0
  ) {
    try {
      const docs = await paperlessService.getDocuments(
        paperlessConfig.paperlessUrl,
        paperlessConfig.paperlessApiToken,
        Array.from(allPaperlessDocIds),
        paperlessConfig.paperlessFilterTag,
        options?.signal ? { signal: options.signal } : undefined,
      );
      for (const doc of docs.values()) {
        paperlessDocMap.set(doc.id, {
          archiveSerialNumber: doc.archiveSerialNumber,
          title: doc.title,
        });
      }
    } catch (err) {
      console.warn('[sourceReport] Paperless.getDocuments failed, degrading to null ASN/title', {
        error: (err as Error).message, // the Paperless client always throws Error
      });
    }
  }

  // Step h: Build budget lines per invoice
  const budgetLinesByInvoiceId = new Map<string, SourceReportBudgetLine[]>();
  for (const [iblId, lineContrib] of railALineContributions) {
    const invoiceId = lineContrib.invoiceId;
    const details = iblDetails.get(iblId)!;
    const portion = toCents(lineContrib.contribution) / 100;

    // For 'claim' reports, skip budget lines with zero contribution. This handles cases where
    // quotation invoices have invoiced-but-untagged deposits (sweepable) that eliminate the
    // invoice's bank-funded portion but leave the line structurally present.
    if (type === 'claim' && portion === 0) {
      continue;
    }

    const lines = budgetLinesByInvoiceId.get(invoiceId) ?? [];
    lines.push({
      id: details.id,
      description: details.description,
      allocatedPortion: portion,
      linkedItem: details.linkedItem,
    });
    budgetLinesByInvoiceId.set(invoiceId, lines);
  }

  // Step i: Fetch deposits for each invoice (unfiltered by status, but filtered by source tag) -> depositsVisibleToSource
  const depositsByInvoiceId = new Map<string, SourceReportDeposit[]>();
  for (const invoiceId of allInvoiceIds) {
    const deposits = db
      .select()
      .from(invoiceDeposits)
      .where(eq(invoiceDeposits.invoiceId, invoiceId))
      .orderBy(asc(invoiceDeposits.dueDate), asc(invoiceDeposits.createdAt))
      .all();

    const filtered: SourceReportDeposit[] = deposits
      // Scope invariant (#2018): this filter must keep deposits tagged to THIS source. The client's
      // `hasOwnTaggedDeposit` (buildReportContent.ts) is a same-scope predicate over
      // depositsVisibleToSource and drives the "(Deposit)" badge; narrowing this to untagged-only
      // silently removes that badge. Guarded by the "#2018 guard" tests in sourceReportService.test.ts
      // and buildReportContent.test.ts.
      .filter((d) => d.budgetSourceId === null || d.budgetSourceId === sourceId)
      .map((d) => ({
        id: d.id,
        amount: d.amount,
        status: d.status as InvoiceDepositStatus,
        entryType: d.entryType as InvoiceDepositEntryType,
        dueDate: d.dueDate,
        paidDate: d.paidDate,
        claimedDate: d.claimedDate,
        budgetSourceId: d.budgetSourceId,
      }));

    depositsByInvoiceId.set(invoiceId, filtered);
  }

  // Build report invoices
  const reportInvoices: SourceReportInvoice[] = [];
  for (const [invoiceId, roundedAmount] of roundContributions(combinedContributions)) {
    const metadata = invoiceMetadata.get(invoiceId)!;

    const lineKind = roundedAmount > 0 ? 'invoice' : 'refund-adjustment';

    const links = linksByInvoiceId.get(invoiceId)!;
    const documents: SourceReportDocument[] = links.map((link) => {
      const paperlessEntry = paperlessDocMap.get(link.paperlessDocumentId);
      return {
        documentId: link.paperlessDocumentId,
        archiveSerialNumber: paperlessEntry?.archiveSerialNumber ?? null,
        title: paperlessEntry?.title ?? null,
        attachmentType: link.attachmentType as AttachmentType | null,
      };
    });

    reportInvoices.push({
      invoiceId,
      vendorId: metadata.vendorId,
      vendorName: metadata.vendorName,
      invoiceNumber: metadata.invoiceNumber,
      date: metadata.date,
      status: metadata.status as SourceReportInvoice['status'],
      invoiceAmount: metadata.invoiceAmount,
      allocatedAmount: roundedAmount,
      lineKind,
      isSplit: isSplitMap.get(invoiceId)!, // true iff invoice's funding spans 2+ distinct budget sources across budget lines and tagged deposits
      splitKind: splitKindMap.get(invoiceId)!,
      documents,
      budgetLinesForSource: budgetLinesByInvoiceId.get(invoiceId) ?? [],
      depositsVisibleToSource: depositsByInvoiceId.get(invoiceId)!,
    });
  }

  // Step j: Query unallocated invoices (excluding those with tagged deposits)
  const unallocatedInvoices: SourceReportUnallocatedInvoice[] = [];
  const unallocRows = db.all<{
    invoice_id: string;
    vendor_id: string;
    vendor_name: string;
    invoice_number: string | null;
    invoice_date: string;
    invoice_status: string;
    invoice_amount: number;
  }>(
    sql`SELECT
      i.id            AS invoice_id,
      i.vendor_id     AS vendor_id,
      v.name          AS vendor_name,
      i.invoice_number AS invoice_number,
      i.date          AS invoice_date,
      i.status        AS invoice_status,
      i.amount        AS invoice_amount
    FROM invoices i
    INNER JOIN vendors v ON v.id = i.vendor_id
    WHERE i.status IN (${sql.join(
      Array.from(targetStatuses).map((status) => sql`${status}`),
      sql`, `,
    )})
    AND NOT EXISTS (SELECT 1 FROM invoice_budget_lines ibl WHERE ibl.invoice_id = i.id)
    AND NOT EXISTS (SELECT 1 FROM invoice_deposits d WHERE d.invoice_id = i.id AND d.budget_source_id = ${sourceId})`,
  );

  for (const row of unallocRows) {
    unallocatedInvoices.push({
      invoiceId: row.invoice_id,
      vendorId: row.vendor_id,
      vendorName: row.vendor_name,
      invoiceNumber: row.invoice_number,
      date: row.invoice_date,
      status: row.invoice_status as SourceReportUnallocatedInvoice['status'],
      invoiceAmount: row.invoice_amount,
    });
  }

  // Compute total from rounded lines
  const totalAmount = sumRoundedAmounts(reportInvoices.map((inv) => inv.allocatedAmount));

  return {
    type,
    source: {
      id: source.id,
      name: source.name,
      sourceType: source.sourceType as SourceReportSourceSummary['sourceType'],
      reference: source.reference,
      contactAddress: source.contactAddress,
    },
    invoices: reportInvoices,
    totalAmount,
    unallocatedInvoices,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Mark invoices as claimed within a source scope, with source-scoped deposit sweep.
 * All work happens in a single transaction — any error rolls everything back.
 * Returns the IDs of invoices and deposits that were actually modified.
 *
 * Behavior:
 * - Invoices with status pending/paid and no other-source budget line interest are flipped to claimed
 * - Invoices with status pending/paid BUT other-source budget line interest are left unchanged (deposit-only close-out)
 * - Quotation/already-claimed invoices are left unchanged
 * - All sweep-eligible deposits (budgetSourceId === null || sourceId) whose status allows transition are flipped to claimed
 *
 * @param sourceId Budget source scope for the operation
 * @param invoiceIds Invoices to attempt to claim (only these are checked for claimability)
 * @param depositIds Deposits to consider for sweep (filtered to sweep-eligible server-side)
 * @throws ValidationError if invoiceIds is empty
 * @throws InvoicesNotClaimableError if any invoice is not claimable (409 with offending IDs)
 */
export function markInvoicesClaimed(
  db: DbType,
  sourceId: string,
  invoiceIds: string[],
  depositIds: string[],
  userId: string | null = null,
): MarkClaimedResponse {
  // 1. Validate input
  if (invoiceIds.length === 0 && depositIds.length === 0) {
    throw new ValidationError('At least one invoice or deposit ID must be provided');
  }

  // One batch id per call: every system event of the submission carries it (ADR-040 W5)
  const batchId = randomUUID();

  const claimedInvoiceIds: string[] = [];
  const claimedDepositIds: string[] = [];

  // 2. Transaction: validate, then write
  db.transaction((tx: typeof db) => {
    // Step 0: Validate that sourceId exists
    const source = tx.select().from(budgetSources).where(eq(budgetSources.id, sourceId)).get();
    if (!source) {
      throw new NotFoundError('Budget source not found');
    }
    // Step a: Fetch deposits for depositIds and filter to sweep-eligible (budgetSourceId === null || === sourceId)
    const requestedDeposits = tx
      .select()
      .from(invoiceDeposits)
      .where(inArray(invoiceDeposits.id, depositIds))
      .all();

    const sweepEligibleDeposits = requestedDeposits.filter(
      (d) => d.budgetSourceId === null || d.budgetSourceId === sourceId,
    );

    // Step b: Fetch invoices for union of invoiceIds and sweep-eligible deposits' invoiceIds
    const invoiceIdsFromDeposits = sweepEligibleDeposits.map((d) => d.invoiceId);
    const allInvoiceIds = Array.from(new Set([...invoiceIds, ...invoiceIdsFromDeposits]));

    const invoiceRows = tx.select().from(invoices).where(inArray(invoices.id, allInvoiceIds)).all();

    const invoiceById = new Map(invoiceRows.map((inv) => [inv.id, inv]));

    // Step c: Claimability check over invoiceIds only
    // An invoice is claimable iff status is {pending, paid} OR has ≥1 sweep-eligible deposit whose status allows transition to claimed
    const offendingIds: string[] = [];

    for (const invoiceId of invoiceIds) {
      const invoice = invoiceById.get(invoiceId);
      if (!invoice) {
        offendingIds.push(invoiceId);
        continue;
      }

      const invoiceStatus = invoice.status as string;

      const claimableDirectly = invoiceStatus === 'pending' || invoiceStatus === 'paid';

      const invoiceSweepEligibleDeposits = sweepEligibleDeposits.filter(
        (d) => d.invoiceId === invoiceId,
      );

      const hasClaimableDeposits =
        invoiceSweepEligibleDeposits.length > 0 &&
        invoiceSweepEligibleDeposits.some((dep) => {
          return ALLOWED_TRANSITIONS[dep.status].includes('claimed');
        });

      const isClaimable = claimableDirectly || hasClaimableDeposits;
      if (!isClaimable) {
        offendingIds.push(invoiceId);
      }
    }

    if (offendingIds.length > 0) {
      throw new InvoicesNotClaimableError(undefined, { invoiceIds: offendingIds });
    }

    // Step d: Compute invoices where another budget source funds a budget line
    const otherSourceInvoiceIds = new Set<string>();
    if (invoiceIds.length > 0) {
      const joinedInvoiceIds = sql.join(
        invoiceIds.map((id) => sql`${id}`),
        sql`, `,
      );

      type OtherSourceRow = {
        invoice_id: string;
      };

      const otherSourceRows = tx.all<OtherSourceRow>(
        sql`SELECT DISTINCT ibl.invoice_id
        FROM invoice_budget_lines ibl
        LEFT JOIN work_item_budgets wib ON wib.id = ibl.work_item_budget_id
        LEFT JOIN household_item_budgets hib ON hib.id = ibl.household_item_budget_id
        WHERE ibl.invoice_id IN (${joinedInvoiceIds})
          AND COALESCE(wib.budget_source_id, hib.budget_source_id) IS NOT NULL
          AND COALESCE(wib.budget_source_id, hib.budget_source_id) != ${sourceId}`,
      );

      for (const row of otherSourceRows) {
        otherSourceInvoiceIds.add(row.invoice_id);
      }
    }

    // Step e: Write invoices (flip to claimed only if status in {pending, paid} AND no other-source interest)
    for (const invoiceId of invoiceIds) {
      const invoice = invoiceById.get(invoiceId)!;
      const invoiceStatus = invoice.status as string;

      const hasOtherSourceInterest = otherSourceInvoiceIds.has(invoiceId);

      if ((invoiceStatus === 'pending' || invoiceStatus === 'paid') && !hasOtherSourceInterest) {
        // Flip to claimed
        tx.update(invoices)
          .set({
            status: 'claimed',
            updatedAt: new Date().toISOString(),
          })
          .where(eq(invoices.id, invoiceId))
          .run();

        claimedInvoiceIds.push(invoiceId);

        // Fire diary event
        onInvoiceStatusChanged(
          tx,
          invoiceId,
          invoice.invoiceNumber,
          invoiceStatus,
          'claimed',
          { userId },
          { amount: invoice.amount, batchId, budgetSourceId: sourceId },
        );
      }
    }

    // Step f: Write deposits (sweep every sweep-eligible deposit whose status allows transition to claimed)
    for (const deposit of sweepEligibleDeposits) {
      if (ALLOWED_TRANSITIONS[deposit.status].includes('claimed')) {
        tx.update(invoiceDeposits)
          .set({
            status: 'claimed',
            claimedDate: today(),
            updatedAt: new Date().toISOString(),
          })
          .where(eq(invoiceDeposits.id, deposit.id))
          .run();

        claimedDepositIds.push(deposit.id);

        // Fire diary event with parent invoice number
        const invoice = invoiceById.get(deposit.invoiceId)!;
        onDepositStatusChanged(
          tx,
          {
            id: deposit.id,
            invoiceId: deposit.invoiceId,
            amount: deposit.amount,
            entryType: deposit.entryType as 'deposit' | 'refund',
          },
          invoice.invoiceNumber,
          deposit.status,
          'claimed',
          { userId },
          { batchId, budgetSourceId: sourceId },
        );
      }
    }
  });

  return {
    batchId,
    claimedInvoiceIds,
    claimedDepositIds,
  };
}

/** One item of a submission batch to restore. */
type RevertItem =
  { kind: 'invoice'; id: string; from: unknown } | { kind: 'deposit'; id: string; from: unknown };

/**
 * Revert a bank-report submission (#2243, contract 14): every invoice and progress payment the
 * batch moved to `claimed` goes back to the status it had (`pending` or `paid`). All or nothing,
 * in one transaction; a 409 writes nothing. Reads only the batch's own events.
 *
 * @throws NotFoundError if no submission events carry `batchId` (unknown id or a revert batch)
 * @throws SubmissionAlreadyRevertedError if a revert batch already names this batch
 * @throws SubmissionChangedError if any item is no longer `claimed` (or is gone)
 */
export function revertSubmission(
  db: DbType,
  batchId: string,
  userId: string | null = null,
): RevertSubmissionResponse {
  const revertBatchId = randomUUID();
  const restoredInvoiceIds: string[] = [];
  const restoredDepositIds: string[] = [];

  db.transaction((tx: typeof db) => {
    const eventRows = tx
      .select({
        sourceEntityId: diaryEntries.sourceEntityId,
        metadata: diaryEntries.metadata,
      })
      .from(diaryEntries)
      .where(
        and(
          eq(diaryEntries.isAutomatic, true),
          eq(diaryEntries.entryType, 'invoice_status'),
          sql`json_valid(${diaryEntries.metadata})`,
          sql`json_extract(${diaryEntries.metadata}, '$.batchId') = ${batchId}`,
          sql`json_extract(${diaryEntries.metadata}, '$.to') = 'claimed'`,
          sql`json_extract(${diaryEntries.metadata}, '$.revertOf') IS NULL`,
        ),
      )
      .orderBy(asc(diaryEntries.createdAt), asc(diaryEntries.id))
      .all();
    if (eventRows.length === 0) {
      throw new NotFoundError('Submission not found');
    }

    const alreadyReverted = tx
      .select({ id: diaryEntries.id })
      .from(diaryEntries)
      .where(
        and(
          eq(diaryEntries.isAutomatic, true),
          eq(diaryEntries.entryType, 'invoice_status'),
          sql`json_valid(${diaryEntries.metadata})`,
          sql`json_extract(${diaryEntries.metadata}, '$.revertOf') = ${batchId}`,
        ),
      )
      .limit(1)
      .get();
    if (alreadyReverted) {
      throw new SubmissionAlreadyRevertedError();
    }

    // Items in event order, first event per key
    const items: RevertItem[] = [];
    const seen = new Set<string>();
    let budgetSourceId: string | undefined;
    for (const row of eventRows) {
      const meta = JSON.parse(row.metadata as string) as Record<string, unknown>;
      if (budgetSourceId === undefined && typeof meta.budgetSourceId === 'string') {
        budgetSourceId = meta.budgetSourceId;
      }
      const isDeposit = typeof meta.depositId === 'string';
      const id = (isDeposit ? meta.depositId : row.sourceEntityId) as string;
      const key = `${isDeposit ? 'd' : 'i'}:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ kind: isDeposit ? 'deposit' : 'invoice', id, from: meta.from });
    }

    const invoiceItems = items.filter((i) => i.kind === 'invoice');
    const depositItems = items.filter((i) => i.kind === 'deposit');
    const invoiceById = new Map(
      tx
        .select()
        .from(invoices)
        .where(
          inArray(
            invoices.id,
            invoiceItems.map((i) => i.id),
          ),
        )
        .all()
        .map((r) => [r.id, r]),
    );
    const depositById = new Map(
      tx
        .select()
        .from(invoiceDeposits)
        .where(
          inArray(
            invoiceDeposits.id,
            depositItems.map((i) => i.id),
          ),
        )
        .all()
        .map((r) => [r.id, r]),
    );

    const changed: SubmissionChangedItem[] = [];
    for (const item of items) {
      const live = item.kind === 'invoice' ? invoiceById.get(item.id) : depositById.get(item.id);
      const validFrom = item.from === 'pending' || item.from === 'paid';
      if (!live || live.status !== 'claimed' || !validFrom) {
        changed.push({
          type: item.kind === 'invoice' ? 'invoice' : 'progress_payment',
          id: item.id,
          status: live ? live.status : null,
        });
      }
    }
    if (changed.length > 0) {
      throw new SubmissionChangedError(undefined, { items: changed });
    }

    const parentIds = [...new Set(depositItems.map((i) => depositById.get(i.id)!.invoiceId))];
    const parentById = new Map(
      tx
        .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber })
        .from(invoices)
        .where(inArray(invoices.id, parentIds))
        .all()
        .map((r) => [r.id, r.invoiceNumber]),
    );

    const now = new Date().toISOString();
    for (const item of items) {
      const from = item.from as 'pending' | 'paid';
      if (item.kind === 'invoice') {
        const invoice = invoiceById.get(item.id)!;
        tx.update(invoices)
          .set({ status: from, updatedAt: now })
          .where(eq(invoices.id, item.id))
          .run();
        restoredInvoiceIds.push(item.id);
        onInvoiceStatusChanged(
          tx,
          item.id,
          invoice.invoiceNumber,
          'claimed',
          from,
          { userId },
          { amount: invoice.amount, batchId: revertBatchId, budgetSourceId, revertOf: batchId },
        );
      } else {
        const deposit = depositById.get(item.id)!;
        tx.update(invoiceDeposits)
          .set({ status: from, claimedDate: null, updatedAt: now })
          .where(eq(invoiceDeposits.id, item.id))
          .run();
        restoredDepositIds.push(item.id);
        onDepositStatusChanged(
          tx,
          {
            id: deposit.id,
            invoiceId: deposit.invoiceId,
            amount: deposit.amount,
            entryType: deposit.entryType as 'deposit' | 'refund',
          },
          parentById.get(deposit.invoiceId) ?? null,
          'claimed',
          from,
          { userId },
          { batchId: revertBatchId, budgetSourceId, revertOf: batchId },
        );
      }
    }
  });

  return { batchId: revertBatchId, restoredInvoiceIds, restoredDepositIds };
}
