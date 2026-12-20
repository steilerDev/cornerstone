import { existsSync } from 'node:fs';

let enabled = false;
let image: Buffer | undefined;

/** Test hook (NODE_ENV=test only): open new databases from a migrated image instead of replaying every migration. */
export function setMigratedTemplateForTesting(on: boolean): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('setMigratedTemplateForTesting is only available when NODE_ENV=test');
  }
  enabled = on;
  image = undefined;
}

/** The migrated image for a database that does not exist yet, while the test hook is on; otherwise undefined (always in production). */
export function migratedTemplateFor(dbPath: string, build: () => Buffer): Buffer | undefined {
  if (!enabled) return undefined;
  if (dbPath !== ':memory:' && existsSync(dbPath)) return undefined;
  image ??= build();
  return image;
}
