/**
 * Single-PDF report generation and merging pipeline. The PDF engine and the document fetcher are
 * injected by the host (browser or server); this module imports neither pdfmake nor pdf-lib at
 * runtime.
 */
import type { Content } from 'pdfmake/interfaces';
import type { SourceReportResponse } from '../types/sourceReport.js';
import type { ReportContent, ReportSkipReason } from './contentTypes.js';
import { buildCoverLetterContent } from './coverLetterPdf.js';
import { buildOverviewContent } from './overviewPdf.js';
import type {
  FetchReportDocument,
  RenderedReport,
  ReportPdfEngine,
  ReportPdfOptions,
  SkippedDocument,
} from './pipelineTypes.js';
import { buildReportDocDefinition } from './docDefinition.js';
import { isAbortError } from './abort.js';

export interface RenderReportInput {
  report: SourceReportResponse;
  includedInvoiceIds: ReadonlySet<string>;
  content: ReportContent;
  options: ReportPdfOptions;
  engine: ReportPdfEngine;
  fetchDocument: FetchReportDocument;
}

export async function renderReportPdf(input: RenderReportInput): Promise<RenderedReport> {
  const { report, includedInvoiceIds, options, engine, fetchDocument } = input;
  const reportContent = input.content;
  const hiddenColumns = options.hiddenColumns ?? new Set();
  const { PDFDocument } = engine;
  const skippedDocuments: SkippedDocument[] = [];
  const appendixByInvoiceId = new Map<string, number>();
  const documentBytesByInvoiceAndDoc = new Map<string, Uint8Array>();

  // Step 1: Load and validate invoice PDFs
  if (options.attachDocuments) {
    let appendixNum = 1;
    for (const invoice of report.invoices) {
      if (!includedInvoiceIds.has(invoice.invoiceId) || !invoice.documents?.length) {
        continue;
      }

      let invoiceHasValidDoc = false;
      for (const doc of invoice.documents) {
        try {
          const bytes = await fetchDocument(doc.documentId);

          if (!bytes) {
            skippedDocuments.push({
              invoiceId: invoice.invoiceId,
              documentId: doc.documentId.toString(),
              reason: 'footnoteFetchFailed',
              vendorName: invoice.vendorName,
              invoiceNumber: invoice.invoiceNumber,
            });
            continue;
          }

          try {
            await PDFDocument.load(bytes);
            documentBytesByInvoiceAndDoc.set(`${invoice.invoiceId}:${doc.documentId}`, bytes);
            if (!invoiceHasValidDoc) {
              appendixByInvoiceId.set(invoice.invoiceId, appendixNum);
              appendixNum++;
              invoiceHasValidDoc = true;
            }
          } catch {
            skippedDocuments.push({
              invoiceId: invoice.invoiceId,
              documentId: doc.documentId.toString(),
              reason: 'footnoteInvalidPdf',
              vendorName: invoice.vendorName,
              invoiceNumber: invoice.invoiceNumber,
            });
          }
        } catch (err) {
          // An abort ends the whole render; it is not a skipped document.
          if (isAbortError(err)) throw err;
          skippedDocuments.push({
            invoiceId: invoice.invoiceId,
            documentId: doc.documentId.toString(),
            reason: 'footnoteFetchFailed',
            vendorName: invoice.vendorName,
            invoiceNumber: invoice.invoiceNumber,
          });
        }
      }
    }
  }

  // Step 2: Build PDF content
  const skippedByInvoice = new Map<string, ReportSkipReason[]>();
  for (const skip of skippedDocuments) {
    if (!skippedByInvoice.has(skip.invoiceId)) {
      skippedByInvoice.set(skip.invoiceId, []);
    }
    skippedByInvoice.get(skip.invoiceId)!.push(skip.reason);
  }

  const content: Content[] = [];

  if (reportContent.coverLetter) {
    const coverLetter = buildCoverLetterContent(reportContent);
    content.push(...coverLetter);
  }

  const overview = buildOverviewContent(reportContent, skippedByInvoice, hiddenColumns);
  content.push(...overview);

  // Step 3: Generate the text PDF
  const textBytes = await engine.renderDocument(buildReportDocDefinition(content, reportContent));

  // Step 4: Attach invoice PDFs if needed
  if (options.attachDocuments && appendixByInvoiceId.size > 0) {
    const finalDoc = await PDFDocument.create();

    // Copy pages from the text PDF
    const textPdfDoc = await PDFDocument.load(textBytes);
    const textPages = await finalDoc.copyPages(textPdfDoc, textPdfDoc.getPageIndices());
    textPages.forEach((page) => {
      finalDoc.addPage(page);
    });

    // Append invoice PDFs in order (reuse cached bytes from step 1)
    for (const invoice of report.invoices) {
      if (!includedInvoiceIds.has(invoice.invoiceId)) {
        continue;
      }

      const appendixNum = appendixByInvoiceId.get(invoice.invoiceId);
      if (!appendixNum) {
        continue;
      }

      for (const doc of invoice.documents || []) {
        const docKey = `${invoice.invoiceId}:${doc.documentId}`;
        const bytes = documentBytesByInvoiceAndDoc.get(docKey);
        if (!bytes) continue;

        try {
          const invoicePdfDoc = await PDFDocument.load(bytes);
          const invoicePages = await finalDoc.copyPages(
            invoicePdfDoc,
            invoicePdfDoc.getPageIndices(),
          );
          invoicePages.forEach((page) => {
            finalDoc.addPage(page);
          });
        } catch {
          // Track failed documents as skipped
          skippedDocuments.push({
            invoiceId: invoice.invoiceId,
            documentId: doc.documentId.toString(),
            reason: 'footnoteInvalidPdf',
            vendorName: invoice.vendorName,
            invoiceNumber: invoice.invoiceNumber,
          });
        }
      }
    }

    const finalBytes = await finalDoc.save();
    return { bytes: finalBytes, skippedDocuments };
  }

  // No attachments, return the text PDF as-is
  return { bytes: textBytes, skippedDocuments };
}
