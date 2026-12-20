/**
 * Build script `server/scripts/copyReportLocales.mjs` (#2426): copies the en/de budget + common
 * locale files next to the server build and exits 1 when a source file is missing.
 * The script resolves its paths from its own location, so each test copies it into a throwaway
 * `<tmp>/server/scripts/` tree with a synthetic `<tmp>/client/src/i18n/` beside it.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../../scripts/copyReportLocales.mjs', import.meta.url));
const FILES = ['en/budget', 'en/common', 'de/budget', 'de/common'];

describe('copyReportLocales.mjs', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cornerstone-copy-locales-'));
    mkdirSync(join(root, 'server', 'scripts'), { recursive: true });
    copyFileSync(SCRIPT, join(root, 'server', 'scripts', 'copyReportLocales.mjs'));
    for (const f of FILES) {
      const path = join(root, 'client', 'src', 'i18n', `${f}.json`);
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, JSON.stringify({ marker: f }));
    }
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function run() {
    return spawnSync(process.execPath, [join(root, 'server', 'scripts', 'copyReportLocales.mjs')], {
      encoding: 'utf8',
    });
  }

  it('copies the four locale files to server/dist/i18n and exits 0', () => {
    const result = run();

    expect(result.status).toBe(0);
    for (const f of FILES) {
      const dest = join(root, 'server', 'dist', 'i18n', `${f}.json`);
      expect(JSON.parse(readFileSync(dest, 'utf8'))).toEqual({ marker: f });
    }
  });

  it('is repeatable and overwrites an older copy', () => {
    run();
    writeFileSync(
      join(root, 'client', 'src', 'i18n', 'de', 'budget.json'),
      JSON.stringify({ marker: 'new' }),
    );

    expect(run().status).toBe(0);
    expect(
      JSON.parse(readFileSync(join(root, 'server', 'dist', 'i18n', 'de', 'budget.json'), 'utf8')),
    ).toEqual({ marker: 'new' });
  });

  it('exits 1, names the missing file and copies nothing when a source is missing', () => {
    rmSync(join(root, 'client', 'src', 'i18n', 'de', 'common.json'));

    const result = run();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('de/common.json');
    expect(existsSync(join(root, 'server', 'dist'))).toBe(false);
  });
});
