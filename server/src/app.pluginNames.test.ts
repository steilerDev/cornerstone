import { describe, it, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appSource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'app.ts'), 'utf-8');

// Any app.register( whose first argument is a name ending in Routes, wrapped or not
const ROUTE_REGISTRATION = /app\.register\(\s*(withDisplayName\(\s*)?([A-Za-z0-9_]*Routes)\b/g;

describe('app.ts route plugin registration', () => {
  const registrations = [...appSource.matchAll(ROUTE_REGISTRATION)];

  it('wraps every route plugin in withDisplayName', () => {
    const unwrapped = registrations.filter((m) => m[1] === undefined).map((m) => m[2]);

    expect(unwrapped).toEqual([]);
  });

  it('registers exactly 59 route plugins, so a new one must be added to this count', () => {
    expect(registrations).toHaveLength(59);
  });
});
