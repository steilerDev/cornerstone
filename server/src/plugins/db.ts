import fp from 'fastify-plugin';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { recoverInterruptedRestore } from '../services/restoreSwap.js';
import { runMigrations } from '../db/migrate.js';
import { registerSqlFunctions } from '../db/sqlFunctions.js';
import * as schema from '../db/schema.js';
import { migratedTemplateFor } from '../db/migrationTemplate.js';

function buildMigratedImage(): Buffer {
  const image = new Database(':memory:');
  try {
    registerSqlFunctions(image);
    image.pragma('trusted_schema = OFF');
    runMigrations(image, undefined, { quiet: true });
    return image.serialize();
  } finally {
    image.close();
  }
}

// Type augmentation: makes fastify.db available across all routes/plugins
declare module 'fastify' {
  interface FastifyInstance {
    db: BetterSQLite3Database<typeof schema> & { $client: Database.Database };
  }
}

export default fp(
  async function dbPlugin(fastify) {
    const dbPath = fastify.config.databaseUrl;

    // Ensure parent directory exists
    mkdirSync(dirname(dbPath), { recursive: true });

    // Finish or roll back an interrupted restore before the database is opened
    if (dbPath !== ':memory:') {
      recoverInterruptedRestore(dirname(dbPath), basename(dbPath), fastify.log);
    }

    fastify.log.info({ dbPath }, 'Opening SQLite database');

    // Test-only: start from a migrated image instead of replaying every migration (#2431)
    const template = migratedTemplateFor(dbPath, buildMigratedImage);
    if (template && dbPath !== ':memory:') writeFileSync(dbPath, template);
    const sqlite =
      template && dbPath === ':memory:' ? new Database(template) : new Database(dbPath);

    // Search helpers (fold(), digits()) must exist before any query that uses them
    registerSqlFunctions(sqlite);

    // Triggers and views of a database file must not call unsafe SQL functions (ADR-042 §5)
    sqlite.pragma('trusted_schema = OFF');

    // Enable WAL mode for better concurrent read performance
    sqlite.pragma('journal_mode = WAL');
    fastify.log.info('WAL mode enabled');

    // Run pending migrations (throws on failure, preventing startup)
    runMigrations(sqlite);
    fastify.log.info('Database migrations completed');

    // Create the Drizzle ORM instance wrapping the connection
    const db = drizzle(sqlite, { schema });

    // Decorate the Fastify instance so all routes can access fastify.db
    fastify.decorate('db', db);

    // Close the connection on server shutdown
    fastify.addHook('onClose', () => {
      fastify.log.info('Closing SQLite database connection');
      sqlite.close();
    });
  },
  {
    name: 'db',
    dependencies: ['config'],
  },
);
