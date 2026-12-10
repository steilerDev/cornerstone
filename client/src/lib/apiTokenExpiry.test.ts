import { describe, it, expect } from '@jest/globals';
import { API_TOKEN_EXPIRY_DAYS } from '@cornerstone/shared';
import {
  API_TOKEN_EXPIRY_CHOICES,
  DEFAULT_EXPIRY_CHOICE,
  NO_EXPIRY,
  parseExpiryChoice,
} from './apiTokenExpiry.js';

describe('apiTokenExpiry', () => {
  it('offers every API option as a string, in order, then No expiry', () => {
    expect(API_TOKEN_EXPIRY_CHOICES).toEqual([...API_TOKEN_EXPIRY_DAYS.map(String), NO_EXPIRY]);
    expect(API_TOKEN_EXPIRY_CHOICES).toEqual(['30', '90', '365', 'none']);
  });

  it('uses "none" for No expiry', () => {
    expect(NO_EXPIRY).toBe('none');
  });

  it('defaults to 90 days, which is one of the choices', () => {
    expect(DEFAULT_EXPIRY_CHOICE).toBe('90');
    expect(API_TOKEN_EXPIRY_CHOICES).toContain(DEFAULT_EXPIRY_CHOICE);
  });

  describe('parseExpiryChoice', () => {
    it.each([
      ['30', 30],
      ['90', 90],
      ['365', 365],
    ])('turns %s into %i days', (value, days) => {
      expect(parseExpiryChoice(value)).toBe(days);
    });

    it('turns "none" into null (No expiry)', () => {
      expect(parseExpiryChoice('none')).toBeNull();
    });

    it('parses every offered choice to something other than undefined', () => {
      for (const choice of API_TOKEN_EXPIRY_CHOICES) {
        expect(parseExpiryChoice(choice)).not.toBeUndefined();
      }
    });

    it.each([
      ['undefined', undefined],
      ['an empty string', ''],
      ['null', null],
      ['a number (not a form value)', 30],
      ['a day count not on the list', '45'],
      ['a padded number', ' 30'],
      ['a decimal', '30.0'],
      ['upper case none', 'None'],
      ['an object', {}],
    ])('returns undefined for %s, never a default', (_label, value) => {
      expect(parseExpiryChoice(value)).toBeUndefined();
    });
  });
});
