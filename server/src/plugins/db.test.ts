import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { buildApp } from '../app.js';
import { runMigrations, listMigrationFiles } from '../db/migrate.js';
import { setMigratedTemplateForTesting } from '../db/migrationTemplate.js';
import type { FastifyInstance } from 'fastify';

describe('Database Plugin', () => {
  // These tests cover the production path (every migration replayed); setupTests turns the
  // migrated-image hook on for everyone else.
  beforeAll(() => setMigratedTemplateForTesting(false));
  afterAll(() => setMigratedTemplateForTesting(true));

  let app: FastifyInstance;
  let tempDir: string;
  let dbPath: string;
  let originalDatabaseUrl: string | undefined;

  beforeEach(() => {
    // Save original DATABASE_URL
    originalDatabaseUrl = process.env.DATABASE_URL;

    // Create a temporary directory for each test
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-test-'));
    dbPath = join(tempDir, 'test.db');
    process.env.DATABASE_URL = dbPath;
  });

  afterEach(async () => {
    // Close the app if it was created
    if (app) {
      await app.close();
    }

    // Restore original DATABASE_URL
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }

    // Clean up temporary directory
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  it('Scenario 1: Server starts successfully and database is accessible', async () => {
    // Given: DATABASE_URL is set (via beforeEach to a temp path)
    // When: The server is started
    app = await buildApp();

    // Then: Server starts without errors and db is available
    expect(app.db).toBeDefined();

    // Verify connection works
    const result = app.db.$client.prepare('SELECT 1 as value').get() as { value: number };
    expect(result).toEqual({ value: 1 });

    // Verify database file was created at the configured path
    expect(existsSync(dbPath)).toBe(true);
  });

  it('registers the search SQL functions fold() and digits() on the connection', async () => {
    app = await buildApp();

    const row = app.db.$client
      .prepare("SELECT fold('Müller') AS f, digits('+1 (2)') AS d, fold(NULL) AS n")
      .get() as { f: string; d: string; n: null };
    expect(row).toEqual({ f: 'muller', d: '12', n: null });
  });

  it('Scenario 2: Server starts with custom DATABASE_URL', async () => {
    // Given: DATABASE_URL is set to custom path
    const customDir = join(tempDir, 'custom-data');
    const customDb = join(customDir, 'custom.db');
    process.env.DATABASE_URL = customDb;

    // When: The server is started
    app = await buildApp();

    // Then: Server starts and database is created at custom path
    expect(app.db).toBeDefined();
    expect(existsSync(customDb)).toBe(true);
    expect(existsSync(customDir)).toBe(true);
  });

  it('Scenario 3: Database connection is available to route handlers', async () => {
    // Given: Server has started
    app = await buildApp();

    // When: A route handler accesses fastify.db
    app.get('/test-db', async (request) => {
      const result = request.server.db.$client.prepare('SELECT 42 as value').get() as {
        value: number;
      };
      return { result };
    });

    const response = await app.inject({
      method: 'GET',
      url: '/test-db',
    });

    // Then: The handler can execute queries
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ result: { value: 42 } });
  });

  it('Scenario 4: WAL mode is enabled after connection', async () => {
    // Given: Server has started
    app = await buildApp();

    // When: The database connection is inspected
    const result = app.db.$client.pragma('journal_mode', { simple: true }) as string;

    // Then: WAL mode is enabled
    expect(result).toBe('wal');
  });

  it('turns trusted_schema off, so triggers and views of a database file cannot call unsafe functions (#2405)', async () => {
    app = await buildApp();

    expect(app.db.$client.pragma('trusted_schema', { simple: true })).toBe(0);
  });

  it('Scenario 5: Pending migrations run on startup (fresh database)', () => {
    // Given: Fresh database with test migrations in a temp directory
    const migrationsDir = join(tempDir, 'migrations');
    mkdirSync(migrationsDir, { recursive: true });

    writeFileSync(
      join(migrationsDir, '0001_test_users.sql'),
      'CREATE TABLE test_users (id INTEGER PRIMARY KEY, name TEXT);',
    );
    writeFileSync(
      join(migrationsDir, '0002_test_posts.sql'),
      'CREATE TABLE test_posts (id INTEGER PRIMARY KEY, title TEXT);',
    );

    // When: Migrations are run against a fresh database
    const sqlite = new Database(dbPath);
    runMigrations(sqlite, migrationsDir);

    // Then: Both migrations are applied
    const migrations = (
      sqlite.prepare('SELECT name FROM _migrations ORDER BY name').all() as Array<{
        name: string;
      }>
    ).map((row) => row.name);

    expect(migrations).toContain('0001_test_users.sql');
    expect(migrations).toContain('0002_test_posts.sql');

    // Verify tables exist
    const tables = (
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'test_%'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);

    expect(tables).toContain('test_users');
    expect(tables).toContain('test_posts');

    sqlite.close();
  });

  it('Scenario 6: Only new migrations run on startup (existing database)', () => {
    // Given: Database with one migration already applied
    const migrationsDir = join(tempDir, 'migrations');
    mkdirSync(migrationsDir, { recursive: true });

    writeFileSync(
      join(migrationsDir, '0003_existing.sql'),
      'CREATE TABLE test_existing (id INTEGER PRIMARY KEY, data TEXT);',
    );

    // Run migrations once to apply the first migration
    const sqlite = new Database(dbPath);
    runMigrations(sqlite, migrationsDir);

    // Add a second migration
    writeFileSync(
      join(migrationsDir, '0004_new.sql'),
      'CREATE TABLE test_new (id INTEGER PRIMARY KEY, info TEXT);',
    );

    // When: Migrations are run again
    runMigrations(sqlite, migrationsDir);

    // Then: Both migrations are recorded
    const migrations = (
      sqlite.prepare('SELECT name FROM _migrations ORDER BY name').all() as Array<{
        name: string;
      }>
    ).map((row) => row.name);

    expect(migrations).toContain('0003_existing.sql');
    expect(migrations).toContain('0004_new.sql');

    // Verify new table exists
    const tables = (
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='test_new'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);

    expect(tables).toContain('test_new');

    sqlite.close();
  });

  it('Scenario 7: Migration failure prevents startup (throws error)', () => {
    // Given: A migration with invalid SQL
    const migrationsDir = join(tempDir, 'migrations');
    mkdirSync(migrationsDir, { recursive: true });

    writeFileSync(
      join(migrationsDir, '0005_invalid.sql'),
      'CREATE TABLEX invalid_syntax (id INT);',
    );

    // When: Migrations are run
    // Then: It should throw an error
    const sqlite = new Database(dbPath);
    expect(() => runMigrations(sqlite, migrationsDir)).toThrow();

    // The failed migration should not be recorded
    const migrations = sqlite.prepare('SELECT name FROM _migrations').all() as Array<{
      name: string;
    }>;
    expect(migrations).toHaveLength(0);

    sqlite.close();
  });

  it('Scenario 8: Database connection closes on server shutdown', async () => {
    // Given: Server is running
    app = await buildApp();

    // Verify connection works
    const beforeClose = app.db.$client.prepare('SELECT 1 as value').get() as { value: number };
    expect(beforeClose).toEqual({ value: 1 });

    // When: Server is shut down
    await app.close();

    // Then: Connection should be closed (subsequent queries should fail)
    // Note: better-sqlite3 throws "The database connection is not open" after close
    expect(() => {
      app.db.$client.prepare('SELECT 1').get();
    }).toThrow();
  });

  it('Scenario 9: Server works when database file already exists (idempotent startup)', async () => {
    // Given: Database file already exists with migrations applied
    app = await buildApp();
    const firstMigrations = (
      app.db.$client.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>
    ).map((row) => row.name);
    await app.close();

    // When: Server starts again
    app = await buildApp();

    // Then: Server starts successfully, no migrations re-applied
    const secondMigrations = (
      app.db.$client.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>
    ).map((row) => row.name);

    expect(secondMigrations).toEqual(firstMigrations);

    // WAL mode is still enabled
    const result = app.db.$client.pragma('journal_mode', { simple: true }) as string;
    expect(result).toBe('wal');
  });

  it('Scenario 10: Plugin creates nested parent directories', async () => {
    // Given: DATABASE_URL points to deeply nested path
    const nestedPath = join(tempDir, 'data', 'nested', 'deep', 'db.sqlite');
    process.env.DATABASE_URL = nestedPath;

    // When: Server starts
    app = await buildApp();

    // Then: All parent directories are created
    expect(existsSync(join(tempDir, 'data'))).toBe(true);
    expect(existsSync(join(tempDir, 'data', 'nested'))).toBe(true);
    expect(existsSync(join(tempDir, 'data', 'nested', 'deep'))).toBe(true);
    expect(existsSync(nestedPath)).toBe(true);
  });

  it('Additional Scenario 1: Concurrent requests can access the database', async () => {
    // Given: Server is running with WAL mode
    app = await buildApp();

    // Create a test table
    app.db.$client.exec('CREATE TABLE test_concurrent (id INTEGER PRIMARY KEY, value TEXT)');

    // Add a test route
    app.post('/test-concurrent', async (request) => {
      const { value } = request.body as { value: string };
      const result = request.server.db.$client
        .prepare('INSERT INTO test_concurrent (value) VALUES (?)')
        .run(value);
      return { id: result.lastInsertRowid };
    });

    app.get('/test-concurrent', async (request) => {
      const rows = request.server.db.$client.prepare('SELECT * FROM test_concurrent').all();
      return { rows };
    });

    // When: Multiple requests access the database concurrently
    const writes = await Promise.all([
      app.inject({ method: 'POST', url: '/test-concurrent', payload: { value: 'test1' } }),
      app.inject({ method: 'POST', url: '/test-concurrent', payload: { value: 'test2' } }),
      app.inject({ method: 'POST', url: '/test-concurrent', payload: { value: 'test3' } }),
      app.inject({ method: 'GET', url: '/test-concurrent' }),
    ]);

    // Then: All requests succeed without "database locked" errors
    writes.forEach((response) => {
      expect(response.statusCode).toBe(200);
    });
  });

  describe('interrupted restore recovery at startup', () => {
    /** A real SQLite file holding one row, so we can tell exactly which database got opened. */
    function writeCanaryDb(file: string, value: string): void {
      mkdirSync(join(file, '..'), { recursive: true });
      const db = new Database(file);
      db.exec('CREATE TABLE canary (v TEXT)');
      db.prepare('INSERT INTO canary (v) VALUES (?)').run(value);
      db.close();
    }

    it('rolls back an interrupted restore BEFORE the database is opened (moving-aside: original db is in pre-restore)', async () => {
      // The original database was already moved aside; nothing sits at dbPath
      writeCanaryDb(join(tempDir, '.pre-restore-1', 'test.db'), 'original');
      writeFileSync(join(tempDir, '.pre-restore-1', 'notes.txt'), 'original notes');
      mkdirSync(join(tempDir, '.restore-staging-1'));
      writeFileSync(
        join(tempDir, '.restore-state.json'),
        JSON.stringify({
          phase: 'moving-aside',
          staging: '.restore-staging-1',
          preRestore: '.pre-restore-1',
        }),
      );

      app = await buildApp();

      // Guards: recovery running after `new Database(dbPath)`: the connection would be bound to a
      // freshly created empty file while the rollback swaps the original in underneath it
      expect(app.db.$client.prepare('SELECT v FROM canary').all()).toEqual([{ v: 'original' }]);
      expect(readFileSync(join(tempDir, 'notes.txt'), 'utf-8')).toBe('original notes');
      expect(existsSync(join(tempDir, '.pre-restore-1'))).toBe(false);
      expect(existsSync(join(tempDir, '.restore-staging-1'))).toBe(false);
      expect(existsSync(join(tempDir, '.restore-state.json'))).toBe(false);
    });

    it('cleans up a finished restore (swapped) and keeps the restored database', async () => {
      writeCanaryDb(dbPath, 'restored');
      writeCanaryDb(join(tempDir, '.pre-restore-1', 'test.db'), 'previous');
      mkdirSync(join(tempDir, '.restore-staging-1'));
      writeFileSync(
        join(tempDir, '.restore-state.json'),
        JSON.stringify({
          phase: 'swapped',
          staging: '.restore-staging-1',
          preRestore: '.pre-restore-1',
        }),
      );

      app = await buildApp();

      // Guards: rolling a completed restore back (the previous database would come back)
      expect(app.db.$client.prepare('SELECT v FROM canary').all()).toEqual([{ v: 'restored' }]);
      expect(readdirSync(tempDir).filter((e) => e.startsWith('.'))).toEqual([]);
    });

    it('sweeps stray backup artifacts left in the data directory when there is no marker', async () => {
      writeFileSync(join(tempDir, 'cornerstone-backup-old.db'), 'stray');
      writeFileSync(join(tempDir, 'cornerstone-backup-manifest.json'), '{}');
      mkdirSync(join(tempDir, '.restore-staging-9'));

      app = await buildApp();

      // Guards: skipping the no-marker sweep (strays would be archived into every later backup)
      expect(existsSync(join(tempDir, 'cornerstone-backup-old.db'))).toBe(false);
      expect(existsSync(join(tempDir, 'cornerstone-backup-manifest.json'))).toBe(false);
      expect(existsSync(join(tempDir, '.restore-staging-9'))).toBe(false);
      expect(existsSync(dbPath)).toBe(true);
    });

    it('rejects plugin registration on an invalid marker and opens no database', async () => {
      writeFileSync(join(tempDir, '.restore-state.json'), '{not json');
      writeFileSync(join(tempDir, 'cornerstone-backup-old.db'), 'stray');

      // Guards: swallowing the error (guessing which side to delete risks data loss)
      await expect(buildApp()).rejects.toThrow(/Invalid restore marker/);

      // Guards: opening/creating the database or sweeping before the marker was validated
      expect(existsSync(dbPath)).toBe(false);
      expect(existsSync(join(tempDir, 'cornerstone-backup-old.db'))).toBe(true);
      expect(readFileSync(join(tempDir, '.restore-state.json'), 'utf-8')).toBe('{not json');
    });

    it('skips recovery for an in-memory database (dirname(":memory:") is the cwd)', async () => {
      // An invalid marker in the cwd would make recovery throw if it ran for :memory:
      const originalCwd = process.cwd();
      writeFileSync(join(tempDir, '.restore-state.json'), '{not json');
      process.env.DATABASE_URL = ':memory:';
      process.chdir(tempDir);
      try {
        app = await buildApp();
      } finally {
        process.chdir(originalCwd);
      }

      // Guards: dropping the :memory: guard (startup would throw on the cwd's marker)
      expect(app.db.$client.prepare('SELECT 1 AS v').get()).toEqual({ v: 1 });
      expect(readFileSync(join(tempDir, '.restore-state.json'), 'utf-8')).toBe('{not json');
    });
  });

  describe('migrated template path (#2431)', () => {
    type SchemaRow = { type: string; name: string; tbl_name: string; sql: string | null };

    function snapshot(db: Database.Database): {
      schema: SchemaRow[];
      migrations: string[];
      counts: Record<string, number>;
    } {
      const schema = db
        .prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name')
        .all() as SchemaRow[];
      const migrations = (
        db.prepare('SELECT name FROM _migrations ORDER BY name').all() as Array<{ name: string }>
      ).map((r) => r.name);
      const counts: Record<string, number> = {};
      for (const row of schema.filter((r) => r.type === 'table')) {
        counts[row.name] = (
          db.prepare(`SELECT COUNT(*) AS n FROM "${row.name}"`).get() as { n: number }
        ).n;
      }
      return { schema, migrations, counts };
    }

    async function snapshotOfFreshApp(file: string): Promise<ReturnType<typeof snapshot>> {
      process.env.DATABASE_URL = file;
      const built = await buildApp();
      try {
        return snapshot(built.db.$client);
      } finally {
        await built.close();
      }
    }

    afterEach(() => setMigratedTemplateForTesting(false));

    it('builds the same schema, migration list and row counts as replaying every migration', async () => {
      setMigratedTemplateForTesting(false);
      const replayed = await snapshotOfFreshApp(join(tempDir, 'replayed.db'));
      setMigratedTemplateForTesting(true);
      const fromTemplate = await snapshotOfFreshApp(join(tempDir, 'template.db'));

      expect(replayed.migrations.length).toBeGreaterThan(50);
      expect(fromTemplate.migrations).toEqual(replayed.migrations);
      expect(fromTemplate.schema).toEqual(replayed.schema);
      expect(fromTemplate.counts).toEqual(replayed.counts);
    });

    it('opens a file database from the template in WAL mode with the search functions registered', async () => {
      setMigratedTemplateForTesting(true);
      app = await buildApp();

      expect(app.db.$client.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(app.db.$client.prepare("SELECT fold('Müller') AS f").get()).toEqual({ f: 'muller' });
    });

    it('keeps two in-memory databases from the same image independent', async () => {
      setMigratedTemplateForTesting(true);
      process.env.DATABASE_URL = ':memory:';
      const first = await buildApp();
      const second = await buildApp();
      try {
        first.db.$client.exec('CREATE TABLE only_in_first (id INTEGER)');
        first.db.$client.exec('INSERT INTO only_in_first VALUES (1)');

        const seen = second.db.$client
          .prepare("SELECT name FROM sqlite_master WHERE name = 'only_in_first'")
          .all();
        expect(seen).toEqual([]);
        expect(first.db.$client.prepare('SELECT COUNT(*) AS n FROM only_in_first').get()).toEqual({
          n: 1,
        });
      } finally {
        await first.close();
        await second.close();
      }
    });

    it('replays migrations on an existing database file and keeps its rows', async () => {
      setMigratedTemplateForTesting(true);
      const firstMigration = listMigrationFiles()[0] as string;
      const early = new Database(dbPath);
      runMigrations(early, undefined, { quiet: true, only: new Set([firstMigration]) });
      early.exec("CREATE TABLE canary (v TEXT); INSERT INTO canary VALUES ('kept');");
      early.close();

      app = await buildApp();

      expect(app.db.$client.prepare('SELECT v FROM canary').all()).toEqual([{ v: 'kept' }]);
      const applied = app.db.$client.prepare('SELECT COUNT(*) AS n FROM _migrations').get() as {
        n: number;
      };
      expect(applied.n).toBe(listMigrationFiles().length);
    });
  });
});
