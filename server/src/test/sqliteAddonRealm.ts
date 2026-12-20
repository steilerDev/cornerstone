import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

interface SqliteAddon {
  isInitialized?: boolean;
}

/**
 * better-sqlite3's native addon is loaded once per process, but Jest gives every test file its own
 * module registry (realm). The addon binds SqliteError and its row factories on the first
 * `new Database()` of the process, so without this every later test file in a worker gets errors from
 * another file's realm (`err instanceof Error` is false). Clearing the flag makes the next
 * `new Database()` bind this file's classes (#2431).
 */
export function rebindSqliteAddonForTestFile(): void {
  const binding = require(join(dirname(require.resolve('better-sqlite3')), 'binding.js')) as {
    getBinding: () => SqliteAddon;
  };
  binding.getBinding().isInitialized = false;
}
