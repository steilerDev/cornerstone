/**
 * Line-level exclusions for the source report. The implementation moved to
 * `@cornerstone/shared/reportPdf` (the server renders the same report); re-exported here so the
 * wizard's import stays.
 */
export { applyLineExclusions } from '@cornerstone/shared/reportPdf';
