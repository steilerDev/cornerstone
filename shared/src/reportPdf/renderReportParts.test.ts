/**
 * Unit tests for shared/src/reportPdf/renderReportParts.ts (#2161, #2426): the multi-PDF split
 * with an injected engine. Text PDFs and attachments are real pdf-lib documents padded to known
 * sizes, so the planner, the merge and the real-size verification run for real. The size
 * relationships (one attachment fits, two do not) are derived from measured sizes, never from
 * literals, so the tests do not depend on pdf-lib's exact byte layout.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { PDFDocument } from 'pdf-lib';
import type { AcquireResult, ReportAttachment, ReportPdfEngine } from './pipelineTypes.js';
import type { ReportContent } from './contentTypes.js';
import { renderReportParts } from './renderReportParts.js';
import type { FakeEngine } from './test/fixtures.js';
import {
  buildPdf,
  makeAttachment,
  makeContent,
  makeEngine,
  makeInvoice,
  makeReport,
} from './test/fixtures.js';

const TEXT_PAD = 3000;
const ATT_PAD = 4000;
const SLACK = 1500;

interface Setup {
  invoiceIds: string[];
  content: ReportContent;
  textSize: number;
  attachments: ReportAttachment[];
  report: ReturnType<typeof makeReport>;
}

/** One invoice and one padded attachment per id, content with part texts. */
async function setup(invoiceIds: string[], options: { cover?: boolean } = {}): Promise<Setup> {
  const report = makeReport(invoiceIds.map((id, i) => makeInvoice(id, [i + 1])));
  const attachments: ReportAttachment[] = [];
  for (const [i, id] of invoiceIds.entries()) {
    attachments.push(await makeAttachment(id, i + 1, ATT_PAD));
  }
  return {
    invoiceIds,
    report,
    content: makeContent(report, { partTexts: true, cover: options.cover }),
    textSize: (await buildPdf(1, TEXT_PAD)).byteLength,
    attachments,
  };
}

function acquired(
  attachments: ReportAttachment[],
  skippedDocuments: AcquireResult['skippedDocuments'] = [],
): AcquireResult {
  return { attachments, skippedDocuments, failedFetches: [] };
}

async function run(
  s: Setup,
  limitBytes: number,
  extra: {
    engine?: ReportPdfEngine;
    attachments?: ReportAttachment[];
    skipped?: AcquireResult['skippedDocuments'];
    signal?: AbortSignal;
    hiddenColumns?: ReadonlySet<'invoiceNumber'>;
  } = {},
) {
  const engine = extra.engine ?? makeEngine(1, TEXT_PAD);
  const result = await renderReportParts({
    report: s.report,
    includedInvoiceIds: new Set(s.invoiceIds),
    content: s.content,
    hiddenColumns: extra.hiddenColumns,
    acquired: acquired(extra.attachments ?? s.attachments, extra.skipped),
    limitBytes,
    engine,
    signal: extra.signal,
  });
  // Tests that pass their own wrapper engine never read `definitions`.
  return { result, engine: engine as FakeEngine };
}

describe('renderReportParts — preconditions', () => {
  it('rejects content that was built without partTexts', async () => {
    const report = makeReport([makeInvoice('a', [1])]);

    await expect(
      renderReportParts({
        report,
        includedInvoiceIds: new Set(['a']),
        content: makeContent(report),
        acquired: acquired([]),
        limitBytes: 100000,
        engine: makeEngine(),
      }),
    ).rejects.toThrow('renderReportParts requires content.partTexts');
  });

  it('rejects an already-aborted signal before rendering any part', async () => {
    const s = await setup(['a']);
    const controller = new AbortController();
    controller.abort();

    await expect(run(s, 100000, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('renderReportParts — one part', () => {
  it('keeps a report that fits as one PDF with every attachment and no notice or warning', async () => {
    const s = await setup(['a', 'b']);
    const [a1, a2] = s.attachments;
    const limit = s.textSize + a1!.size + a2!.size + SLACK;

    const { result, engine } = await run(s, limit);

    expect(result.limitBytes).toBe(limit);
    expect(result.warnings).toEqual([]);
    expect(result.skippedDocuments).toEqual([]);
    expect(result.parts).toHaveLength(1);
    const part = result.parts[0]!;
    expect(part.index).toBe(0);
    expect(part.attachmentKeys).toEqual(['a:1', 'b:2']);
    expect(part.invoiceIds).toEqual(['a', 'b']);
    expect(part.size).toBe(part.bytes.byteLength);
    expect(part.overLimit).toBe(false);
    expect((await PDFDocument.load(part.bytes)).getPageCount()).toBe(3);
    // measured once for the fit check, once for the part itself; no 99-part estimate
    expect(engine.renderDocument).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(engine.definitions)).not.toContain(
      JSON.stringify(s.content.partTexts!.multiPartNoticeNoLetter(99)).slice(1, -1),
    );
  });

  it('returns the text PDF as is when there are no attachments', async () => {
    const s = await setup([]);
    const { result } = await run(s, 100000);

    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]!.attachmentKeys).toEqual([]);
    expect(result.parts[0]!.invoiceIds).toEqual([]);
    expect(result.parts[0]!.size).toBe(s.textSize);
    expect(result.warnings).toEqual([]);
  });

  it('passes hidden columns and acquisition skips to the overview and keeps the skips in the result', async () => {
    const s = await setup(['a']);
    const skip = {
      invoiceId: 'a',
      documentId: '9',
      reason: 'footnoteFetchFailed' as const,
      vendorName: 'Vendor a',
      invoiceNumber: 'INV-a',
    };
    const plain = await run(s, 100000);
    const tuned = await run(s, 100000, {
      skipped: [skip, { ...skip, documentId: '10', reason: 'footnoteInvalidPdf' }],
      hiddenColumns: new Set(['invoiceNumber'] as const),
    });

    expect(JSON.stringify(tuned.engine.definitions[0])).not.toBe(
      JSON.stringify(plain.engine.definitions[0]),
    );
    expect(JSON.stringify(tuned.engine.definitions[0])).toContain(
      s.content.labels.skipReasonLabels.footnoteInvalidPdf,
    );
    expect(tuned.result.skippedDocuments.map((d) => d.documentId)).toEqual(['9', '10']);
  });
});

describe('renderReportParts — splitting', () => {
  it('splits into one part per attachment when only one fits next to the text', async () => {
    const s = await setup(['a', 'b', 'c']);
    const limit = s.textSize + s.attachments[0]!.size + SLACK;

    const { result } = await run(s, limit);

    expect(result.parts.map((p) => p.attachmentKeys)).toEqual([['a:1'], ['b:2'], ['c:3']]);
    expect(result.parts.map((p) => p.index)).toEqual([0, 1, 2]);
    expect(result.parts.every((p) => p.size <= limit && !p.overLimit)).toBe(true);
    expect(result.warnings).toEqual([]);
    for (const part of result.parts) {
      expect((await PDFDocument.load(part.bytes)).getPageCount()).toBe(2);
    }
  });

  it('puts the multi-part notice into the cover letter of part 1 and a continuation letter before later attachments', async () => {
    const s = await setup(['a', 'b'], { cover: true });
    const limit = s.textSize + s.attachments[0]!.size + SLACK;

    const { result, engine } = await run(s, limit);
    const texts = s.content.partTexts!;
    const rendered = engine.definitions.map((d) => JSON.stringify(d.content));

    expect(result.parts).toHaveLength(2);
    expect(
      rendered.some((c) => c.includes(JSON.stringify(texts.multiPartNotice(2)).slice(1, -1))),
    ).toBe(true);
    expect(
      rendered.some((c) =>
        c.includes(JSON.stringify(texts.continuationSubject(2, 2)).slice(1, -1)),
      ),
    ).toBe(true);
    expect(rendered.some((c) => c.includes(texts.continuationInvoicesHeading))).toBe(true);
  });

  it('adds the short notice paragraph on part 1 when there is no cover letter', async () => {
    const s = await setup(['a', 'b']);
    const limit = s.textSize + s.attachments[0]!.size + SLACK;

    const { engine } = await run(s, limit);
    const noLetter = JSON.stringify(s.content.partTexts!.multiPartNoticeNoLetter(2)).slice(1, -1);

    expect(engine.definitions.some((d) => JSON.stringify(d.content).includes(noLetter))).toBe(true);
  });

  it('lists each invoice once in a continuation letter even when it contributes several documents', async () => {
    const report = makeReport([makeInvoice('a', [1, 2]), makeInvoice('b', [3, 4])]);
    const attachments = [
      await makeAttachment('a', 1, ATT_PAD),
      await makeAttachment('a', 2, ATT_PAD),
      await makeAttachment('b', 3, ATT_PAD),
      await makeAttachment('b', 4, ATT_PAD),
    ];
    const s: Setup = {
      invoiceIds: ['a', 'b'],
      report,
      content: makeContent(report, { partTexts: true }),
      textSize: (await buildPdf(1, TEXT_PAD)).byteLength,
      attachments,
    };
    // two attachments fit next to the text, three do not: part 1 = invoice a, part 2 = invoice b
    const limit = s.textSize + 2 * attachments[0]!.size + SLACK;

    const { result, engine } = await run(s, limit);
    const line = JSON.stringify(s.content.partTexts!.continuationInvoiceLine(s.content.rows[1]!));
    const lineText = line.slice(1, -1);
    const continuationOf = engine.definitions
      .map((d) => JSON.stringify(d.content))
      .filter((c) => c.includes(lineText));

    expect(result.parts.map((p) => p.attachmentKeys)).toEqual([
      ['a:1', 'a:2'],
      ['b:3', 'b:4'],
    ]);
    expect(result.parts[1]!.invoiceIds).toEqual(['b']);
    expect(continuationOf.length).toBeGreaterThan(0);
    for (const c of continuationOf) {
      expect(c.split(lineText).length - 1).toBe(1);
    }
  });

  it("moves a part's last attachment on when the real size exceeds the planned size, and reloads no source twice", async () => {
    const s = await setup(['a', 'b']);
    // The planner is told each attachment is tiny, so it plans one part; the real merge is too big.
    const lying = s.attachments.map((a) => ({ ...a, size: 100 }));
    const limit = s.textSize + s.attachments[0]!.size + SLACK;
    const loads = new Map<Uint8Array, number>();
    const base = makeEngine(1, TEXT_PAD);
    const engine: ReportPdfEngine = {
      renderDocument: base.renderDocument,
      PDFDocument: {
        create: () => PDFDocument.create(),
        load: async (bytes: Uint8Array) => {
          loads.set(bytes, (loads.get(bytes) ?? 0) + 1);
          return PDFDocument.load(bytes);
        },
      } as unknown as typeof PDFDocument,
    };

    const { result } = await run(s, limit, { attachments: lying, engine });

    expect(result.parts.map((p) => p.attachmentKeys)).toEqual([['a:1'], ['b:2']]);
    expect(result.parts.every((p) => p.size <= limit)).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(loads.get(lying[0]!.bytes)).toBe(1);
    expect(loads.get(lying[1]!.bytes)).toBe(1);
  });
});

describe('renderReportParts — verification passes over several parts', () => {
  it('moves an attachment on from a later part and keeps every key exactly once, in order', async () => {
    const s = await setup(['a', 'b', 'c', 'd']);
    // c claims to be tiny, so the planner packs it next to b; its real size breaks that part.
    const attachments = s.attachments.map((a) => (a.key === 'c:3' ? { ...a, size: 100 } : a));
    const limit = s.textSize + s.attachments[0]!.size + SLACK;

    const { result } = await run(s, limit, { attachments });

    expect(result.parts.flatMap((p) => p.attachmentKeys)).toEqual(['a:1', 'b:2', 'c:3', 'd:4']);
    expect(result.parts.every((p) => p.size <= limit)).toBe(true);
    expect(result.warnings).toEqual([]);
  });
});

describe('renderReportParts — warnings', () => {
  it('warns about an attachment that cannot fit in any part and gives it its own part', async () => {
    const s = await setup(['a']);
    const att = s.attachments[0]!;
    const limit = s.textSize + 2000; // text fits, the attachment alone never does

    const { result } = await run(s, limit);

    expect(result.warnings).toEqual([
      {
        kind: 'oversizedAttachment',
        invoiceId: 'a',
        vendorName: 'Vendor a',
        invoiceNumber: 'INV-a',
        documentId: 1,
        documentTitle: 'Document 1',
        size: att.size,
        limitBytes: limit,
      },
    ]);
    expect(result.parts.flatMap((p) => p.attachmentKeys)).toEqual(['a:1']);
    expect(result.parts.find((p) => p.attachmentKeys.length > 0)!.overLimit).toBe(true);
  });

  it('warns when the report itself is over the limit without any attachment', async () => {
    const s = await setup([]);
    const limit = Math.floor(s.textSize / 2);

    const { result } = await run(s, limit);

    expect(result.warnings).toEqual([
      { kind: 'reportExceedsLimit', size: s.textSize, limitBytes: limit, hasAttachments: false },
    ]);
    expect(result.parts[0]!.overLimit).toBe(true);
  });

  it('flags hasAttachments when the report is over the limit and attachments exist', async () => {
    const s = await setup(['a']);
    const limit = Math.floor(s.textSize / 2);

    const { result } = await run(s, limit);

    const warning = result.warnings.find((w) => w.kind === 'reportExceedsLimit');
    expect(warning).toMatchObject({ kind: 'reportExceedsLimit', hasAttachments: true });
  });

  it('reports a part that is still over the limit after the verification passes', async () => {
    const s = await setup(['a']);
    const lying = [{ ...s.attachments[0]!, size: 100 }];
    const limit = s.textSize + 2000; // the real attachment never fits, but the planner believes it does

    const { result } = await run(s, limit, { attachments: lying });

    const over = result.warnings.filter((w) => w.kind === 'partOverLimit');
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({ kind: 'partOverLimit', limitBytes: limit });
    const part = result.parts[(over[0] as { partIndex: number }).partIndex]!;
    expect(part.size).toBeGreaterThan(limit);
    expect(part.attachmentKeys).toEqual(['a:1']);
  });
});

describe('renderReportParts — invalid attachments and invariants', () => {
  it('skips an attachment pdf-lib cannot read at merge time once and keeps the other pages', async () => {
    const s = await setup(['a', 'b']);
    const broken: ReportAttachment = { ...s.attachments[0]!, bytes: new Uint8Array([1, 2, 3]) };
    const limit = s.textSize + s.attachments[1]!.size + 3 * SLACK;

    const { result } = await run(s, limit, { attachments: [broken, s.attachments[1]!] });

    expect(result.skippedDocuments).toEqual([
      {
        invoiceId: 'a',
        documentId: '1',
        reason: 'footnoteInvalidPdf',
        vendorName: 'Vendor a',
        invoiceNumber: 'INV-a',
      },
    ]);
    expect(result.parts.flatMap((p) => p.attachmentKeys)).toEqual(['a:1', 'b:2']);
    const pages = await Promise.all(
      result.parts.map(async (p) => (await PDFDocument.load(p.bytes)).getPageCount()),
    );
    expect(pages.reduce((a, b) => a + b, 0)).toBe(result.parts.length + 1);
  });

  it('throws an invariant error when a continuation part lists an invoice that has no content row', async () => {
    const s = await setup(['a', 'b']);
    const orphan: ReportAttachment = { ...s.attachments[1]!, invoiceId: 'ghost', key: 'ghost:2' };
    const limit = s.textSize + s.attachments[0]!.size + SLACK;

    await expect(run(s, limit, { attachments: [s.attachments[0]!, orphan] })).rejects.toThrow(
      'invariant: attachment invoice ghost has no row in the report content',
    );
  });
});

describe('renderReportParts — abort', () => {
  it('stops between parts when the signal aborts while a part is being rendered', async () => {
    const s = await setup(['a', 'b', 'c']);
    const limit = s.textSize + s.attachments[0]!.size + SLACK;
    const controller = new AbortController();
    const base = makeEngine(1, TEXT_PAD);
    // Calls: 1 single-part measure, 2-3 the 99-part estimates, 4 part 1, 5 part 2, ...
    base.renderDocument.mockImplementation(async (definition) => {
      base.definitions.push(definition);
      if (base.definitions.length === 4) controller.abort();
      return buildPdf(1, TEXT_PAD);
    });

    await expect(run(s, limit, { engine: base, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(base.definitions).toHaveLength(4);
    expect(jest.isMockFunction(base.renderDocument)).toBe(true);
  });
});
