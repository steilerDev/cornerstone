import { describe, it, expect } from '@jest/globals';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import Database from 'better-sqlite3';
import { rebindSqliteAddonForTestFile } from './sqliteAddonRealm.js';

const require = createRequire(import.meta.url);

interface SqliteAddon {
  isInitialized?: boolean;
  initialize: (...args: unknown[]) => unknown;
}

function loadAddon(): SqliteAddon {
  const binding = require(join(dirname(require.resolve('better-sqlite3')), 'binding.js')) as {
    getBinding: () => SqliteAddon;
  };
  return binding.getBinding();
}

function failingQueryError(db: Database.Database): unknown {
  try {
    db.exec('SELECT * FROM nope');
  } catch (error) {
    return error;
  }
  throw new Error('expected the query to fail');
}

describe('rebindSqliteAddonForTestFile', () => {
  it('makes a database opened after it throw errors of this test file realm, even after another realm bound the addon', () => {
    const addon = loadAddon();
    const realInitialize = addon.initialize;
    let captured: unknown[] | undefined;
    try {
      // Step 2: capture the real arguments of the next initialize call
      addon.initialize = (...args: unknown[]) => {
        captured = args;
        return realInitialize.apply(addon, args);
      };
      rebindSqliteAddonForTestFile();
      new Database(':memory:').close();
      expect(captured).toHaveLength(5);

      // Step 3: simulate a previous test file in another realm binding the addon first
      const ForeignSqliteError = runInNewContext(
        '(class SqliteError extends Error { constructor(m, c) { super(m); this.code = c; } })',
      ) as unknown;
      const [, ...factories] = captured as unknown[];
      realInitialize.call(addon, ForeignSqliteError, ...factories);
      addon.isInitialized = true;

      const foreignDb = new Database(':memory:');
      const foreignError = failingQueryError(foreignDb);
      foreignDb.close();
      // Proves the simulation reproduces the CI failure
      expect(foreignError).not.toBeInstanceOf(Error);

      // Step 5: the helper rebinds the addon to this file's classes
      rebindSqliteAddonForTestFile();
      const db = new Database(':memory:');
      const error = failingQueryError(db);
      db.close();

      expect(error).toBeInstanceOf(Error);
      expect((error as { code: string }).code).toBe('SQLITE_ERROR');
    } finally {
      addon.initialize = realInitialize;
      rebindSqliteAddonForTestFile();
    }
  });
});
