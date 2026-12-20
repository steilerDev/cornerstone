import { describe, it, expect, beforeEach, afterEach, afterAll, jest } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migratedTemplateFor, setMigratedTemplateForTesting } from './migrationTemplate.js';

describe('migrated template hook', () => {
  let build: jest.Mock<() => Buffer>;
  let dir: string;

  beforeEach(() => {
    build = jest.fn<() => Buffer>(() => Buffer.from('synthetic-image'));
    dir = mkdtempSync(join(tmpdir(), 'cornerstone-template-'));
    setMigratedTemplateForTesting(false);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  afterAll(() => {
    // Leave the hook in the state setupTests.ts set
    setMigratedTemplateForTesting(true);
  });

  it('returns nothing and never builds while the hook is off', () => {
    expect(migratedTemplateFor(join(dir, 'new.db'), build)).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
  });

  it('returns the built image for a database file that does not exist yet', () => {
    setMigratedTemplateForTesting(true);

    const image = migratedTemplateFor(join(dir, 'new.db'), build);

    expect(image?.toString()).toBe('synthetic-image');
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('builds the image once and hands the same buffer to every later call', () => {
    setMigratedTemplateForTesting(true);

    const first = migratedTemplateFor(join(dir, 'a.db'), build);
    const second = migratedTemplateFor(join(dir, 'b.db'), build);

    expect(second).toBe(first);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('returns nothing for a database file that already exists, and does not build', () => {
    setMigratedTemplateForTesting(true);
    const existing = join(dir, 'existing.db');
    writeFileSync(existing, 'x');

    expect(migratedTemplateFor(existing, build)).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
  });

  it('returns the image for an in-memory database', () => {
    setMigratedTemplateForTesting(true);

    expect(migratedTemplateFor(':memory:', build)?.toString()).toBe('synthetic-image');
  });

  it('discards the cached image when the hook is switched on again', () => {
    setMigratedTemplateForTesting(true);
    migratedTemplateFor(':memory:', build);
    setMigratedTemplateForTesting(true);
    migratedTemplateFor(':memory:', build);

    expect(build).toHaveBeenCalledTimes(2);
  });

  it('refuses to be switched outside the test environment', () => {
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => setMigratedTemplateForTesting(true)).toThrow(/NODE_ENV=test/);
    } finally {
      process.env.NODE_ENV = original;
    }
  });
});
