/**
 * @jest-environment jsdom
 */
import { describe, it, expect, afterEach } from '@jest/globals';
import { assignLocation } from './browserLocation.js';

describe('assignLocation', () => {
  afterEach(() => {
    window.location.hash = '';
  });

  it('navigates the window to the given URL (a hash change is the one jsdom applies)', () => {
    assignLocation('#connected-apps');
    expect(window.location.hash).toBe('#connected-apps');
  });
});
