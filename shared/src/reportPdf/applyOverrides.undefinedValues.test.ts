/**
 * applyOverrides (#2426): an override key that is present but holds `undefined` (a cleared field
 * in a form state that spreads into the map) must leave the baseline text alone. Complements
 * applyOverrides.test.ts, which covers real string values.
 */
import { describe, it, expect } from '@jest/globals';
import type { ReportContent } from './contentTypes.js';
import { applyOverrides } from './applyOverrides.js';
import { overrideKey } from './overrideKeys.js';
import { makeContent, makeInvoice, makeReport } from './test/fixtures.js';

function baseline(): ReportContent {
  const report = makeReport([makeInvoice('a')]);
  return makeContent(report, { cover: true });
}

const undef = undefined as unknown as string;

describe('applyOverrides — keys present with an undefined value', () => {
  it.each([
    ['sender', overrideKey.coverLetter.sender],
    ['recipient', overrideKey.coverLetter.recipient],
    ['reference', overrideKey.coverLetter.reference],
    ['subject', overrideKey.coverLetter.subject],
    ['body', overrideKey.coverLetter.body],
    ['signature', overrideKey.coverLetter.signature],
  ] as const)('keeps the baseline cover letter %s', (field, key) => {
    const content = baseline();

    const result = applyOverrides(content, { [key]: undef });

    expect(result.coverLetter![field]).toBe(content.coverLetter![field]);
  });

  it('does not recompute the signature from an undefined sender override', () => {
    const content = baseline();

    const result = applyOverrides(content, { [overrideKey.coverLetter.sender]: undef });

    expect(result.coverLetter!.sender).toBe(content.coverLetter!.sender);
    expect(result.coverLetter!.signature).toBe(content.coverLetter!.signature);
  });

  it('clears a row usage text when its override key holds undefined', () => {
    const content = baseline();
    const row = content.rows[0]!;
    row.usageText = 'baseline usage';

    const result = applyOverrides(content, { [overrideKey.row(row.invoiceId).usageText]: undef });

    expect(result.rows[0]!.usageText).toBe('');
  });
});
