import { describe, it, expect } from '@jest/globals';
import {
  API_TOKEN_EXPIRY_DAYS,
  API_TOKEN_LIMIT,
  API_TOKEN_NAME_MAX_LENGTH,
  type ApiToken,
  type ApiTokenExpiryDays,
  type CreateApiTokenRequest,
} from './apiToken.js';
import * as shared from '../index.js';

describe('personal API token constants', () => {
  it('offers exactly 30, 90 and 365 days, in that order', () => {
    expect([...API_TOKEN_EXPIRY_DAYS]).toEqual([30, 90, 365]);
  });

  it('limits a user to 20 tokens and a name to 100 characters', () => {
    expect(API_TOKEN_LIMIT).toBe(20);
    expect(API_TOKEN_NAME_MAX_LENGTH).toBe(100);
  });

  it('is exported from the package entry point', () => {
    expect(shared.API_TOKEN_EXPIRY_DAYS).toBe(API_TOKEN_EXPIRY_DAYS);
    expect(shared.API_TOKEN_LIMIT).toBe(API_TOKEN_LIMIT);
    expect(shared.API_TOKEN_NAME_MAX_LENGTH).toBe(API_TOKEN_NAME_MAX_LENGTH);
  });

  it('derives the expiry type from the tuple, and null means no expiry', () => {
    const days: ApiTokenExpiryDays = API_TOKEN_EXPIRY_DAYS[1];
    const request: CreateApiTokenRequest = { name: 'CI', expiresInDays: null };
    const token: ApiToken = {
      id: 'id',
      name: 'CI',
      hint: 'abcd',
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: null,
      lastUsedAt: null,
      isExpired: false,
    };
    expect(days).toBe(90);
    expect(request.expiresInDays).toBeNull();
    expect(token.expiresAt).toBeNull();
  });
});
