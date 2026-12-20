/** `isAbortError` (#2426): only a DOMException named AbortError counts as an abort. */
import { describe, it, expect } from '@jest/globals';
import { isAbortError } from './abort.js';

describe('isAbortError', () => {
  it('is true for a DOMException named AbortError', () => {
    expect(isAbortError(new DOMException('Aborted', 'AbortError'))).toBe(true);
  });

  it.each([
    ['a TimeoutError DOMException', new DOMException('t', 'TimeoutError')],
    ['a plain Error named AbortError', Object.assign(new Error('x'), { name: 'AbortError' })],
    ['a generic Error', new Error('boom')],
    ['a string', 'AbortError'],
    ['null', null],
    ['undefined', undefined],
    ['an object with the same name', { name: 'AbortError' }],
  ])('is false for %s', (_label, value) => {
    expect(isAbortError(value)).toBe(false);
  });
});
