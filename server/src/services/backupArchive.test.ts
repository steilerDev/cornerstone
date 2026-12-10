/**
 * Unit tests for backupArchive.ts (#2405, ADR-042): names, entry check, manifest, snapshot choice.
 */

import { describe, it, expect } from '@jest/globals';
import * as tar from 'tar';
import { tarBytes } from '../test-helpers/backupArchives.js';
import type { RawEntry } from '../test-helpers/backupArchives.js';
import {
  ArchiveRejection,
  createEntryChecker,
  entryLinkTarget,
  formatArchiveTimestamp,
  isDiskFullError,
  localBackupName,
  newestSnapshot,
  parseArchiveName,
  parseManifest,
  snapshotNameTime,
  uploadedBackupName,
} from './backupArchive.js';

const LOCAL = 'cornerstone-backup-2026-03-22T020000Z.tar.gz';
const UPLOAD = 'cornerstone-upload-2026-04-01T101500Z-created-2026-03-22T020000Z.tar.gz';

describe('archive names', () => {
  it('formats a UTC timestamp without separators in the time part', () => {
    expect(formatArchiveTimestamp(new Date('2026-03-22T02:00:05.999Z'))).toBe('2026-03-22T020005Z');
  });

  it('builds local and uploaded names that parse back to their times', () => {
    const made = new Date('2026-03-22T02:00:00.000Z');
    const uploaded = new Date('2026-04-01T10:15:00.000Z');
    expect(localBackupName(made)).toBe(LOCAL);
    expect(uploadedBackupName(uploaded, made)).toBe(UPLOAD);
    expect(parseArchiveName(localBackupName(made))).toEqual({
      source: 'local',
      createdAt: '2026-03-22T02:00:00.000Z',
      uploadedAt: null,
    });
    expect(parseArchiveName(uploadedBackupName(uploaded, made))).toEqual({
      source: 'upload',
      createdAt: '2026-03-22T02:00:00.000Z',
      uploadedAt: '2026-04-01T10:15:00.000Z',
    });
  });

  it.each([
    ['a local name with a prefix', `x${LOCAL}`],
    ['a local name with a suffix', `${LOCAL}.bak`],
    ['an upload name with a prefix', `x${UPLOAD}`],
    ['an upload name with a suffix', `${UPLOAD}x`],
    ['a name with a leading dot', `.${LOCAL}`],
    ['a name with a path separator', `../${LOCAL}`],
    ['a name with a backslash', `..\\${LOCAL}`],
    ['a name with a NUL', `${LOCAL}\0`],
    ['a name with a newline before the end', `${LOCAL}\n`],
    ['a name with an impossible month', 'cornerstone-backup-2026-13-22T020000Z.tar.gz'],
    ['a name with an impossible day', 'cornerstone-backup-2026-02-30T020000Z.tar.gz'],
    [
      'an upload name with an impossible created time',
      'cornerstone-upload-2026-04-01T101500Z-created-2026-02-30T020000Z.tar.gz',
    ],
    [
      'an upload name with an impossible upload time',
      'cornerstone-upload-2026-04-31T101500Z-created-2026-03-22T020000Z.tar.gz',
    ],
    ['a partial file', '.cornerstone-backup-2026-03-22T020000Z.partial'],
    ['a snapshot', 'cornerstone-backup-2026-03-22T020000Z.db'],
    ['an empty name', ''],
  ])('refuses %s', (_label, name) => {
    expect(parseArchiveName(name)).toBeNull();
  });

  it('reads the time of a snapshot name and nothing else', () => {
    expect(snapshotNameTime('cornerstone-backup-2026-03-22T020000Z.db')).toBe(
      '2026-03-22T02:00:00.000Z',
    );
    expect(snapshotNameTime('cornerstone-backup-2026-03-22T020000Z.raw.db')).toBeNull();
    expect(snapshotNameTime('cornerstone-backup-2026-13-22T020000Z.db')).toBeNull();
    expect(snapshotNameTime('cornerstone.db')).toBeNull();
  });
});

describe('createEntryChecker', () => {
  it('accepts a root directory, directories and regular files in order', () => {
    const check = createEntryChecker();
    expect(check('data/', 'Directory')).toEqual({ depth: 1, name: '', isDirectory: true });
    expect(check('data/cornerstone.db', 'File')).toEqual({
      depth: 2,
      name: 'cornerstone.db',
      isDirectory: false,
    });
    expect(check('data/photos/', 'Directory')).toEqual({
      depth: 2,
      name: 'photos',
      isDirectory: true,
    });
    expect(check('data/photos/a/b.jpg', 'OldFile')).toEqual({
      depth: 4,
      name: '',
      isDirectory: false,
    });
    expect(check('data/c.bin', 'ContiguousFile').depth).toBe(2);
  });

  it.each([
    ['a symbolic link', 'data/link', 'SymbolicLink'],
    ['a hard link', 'data/link', 'Link'],
    ['a FIFO', 'data/fifo', 'FIFO'],
    ['a character device', 'data/tty', 'CharacterDevice'],
    ['a block device', 'data/disk', 'BlockDevice'],
    ['a sparse file', 'data/sparse', 'GNUSparse'],
    ['a GNU dump directory', 'data/dump', 'GNUDumpDir'],
    ['an unknown type', 'data/odd', 'Unknown'],
    ['no type at all', 'data/odd', undefined],
    ['a path with a ".." segment', 'data/../x', 'File'],
    ['a path with a "." segment', 'data/./x', 'File'],
    ['a path with an empty segment', 'data//x', 'File'],
    ['an absolute path', '/data/x', 'File'],
    ['a backslash', 'data\\x', 'File'],
    ['a NUL', 'data/x\0y', 'File'],
  ])('refuses %s', (_label, entryPath, type) => {
    const check = createEntryChecker();
    check('data/', 'Directory');
    expect(() => check(entryPath, type)).toThrow(ArchiveRejection);
    try {
      check(entryPath, type);
    } catch (e) {
      expect((e as ArchiveRejection).reason).toBe('invalid');
      // Fixed text: nothing of the archive is repeated
      expect((e as Error).message).not.toContain(entryPath.slice(0, 6) + 'x');
    }
  });

  describe('a link target and control characters (T1)', () => {
    it.each(['File', 'OldFile', 'ContiguousFile', 'Directory'])(
      'refuses a %s entry that carries a link target',
      (type) => {
        const check = createEntryChecker();
        check('data/', 'Directory');
        expect(() => check('data/x', type, 'somewhere/else')).toThrow(ArchiveRejection);
      },
    );

    it.each([
      ['undefined', undefined],
      ['an empty string', ''],
    ])('accepts a file entry whose link target is %s', (_label, linkpath) => {
      const check = createEntryChecker();
      check('data/', 'Directory');
      expect(check('data/x', 'File', linkpath).depth).toBe(2);
    });

    it('refuses a link target that is only a space or a dot (anything non-empty)', () => {
      const check = createEntryChecker();
      check('data/', 'Directory');
      expect(() => check('data/x', 'File', ' ')).toThrow(ArchiveRejection);
      expect(() => check('data/x', 'File', '.')).toThrow(ArchiveRejection);
    });

    it.each([
      ['a newline', 'data/a\nb'],
      ['a carriage return', 'data/a\rb'],
      ['a tab', 'data/a\tb'],
      ['an escape character', 'data/a\x1bb'],
      ['a DEL', 'data/a\x7fb'],
      ['a bell', 'data/a\x07b'],
      ['a newline in a directory name', 'data/a\nb/'],
      ['a newline in the root', 'da\nta/x'],
      ['a trailing newline', 'data/x\n'],
    ])('refuses a path with %s', (_label, entryPath) => {
      const check = createEntryChecker();
      expect(() => check(entryPath, entryPath.endsWith('/') ? 'Directory' : 'File')).toThrow(
        ArchiveRejection,
      );
    });

    it('accepts spaces, unicode and punctuation that are no control characters', () => {
      const check = createEntryChecker();
      check('data/', 'Directory');
      expect(check('data/Foto Küche (1) – final.jpg', 'File').depth).toBe(2);
      expect(check('data/photos/日本語.jpg', 'File').depth).toBe(3);
    });

    it('does not repeat the path in the message', () => {
      const check = createEntryChecker();
      try {
        check('data/SECRET\nNAME', 'File');
      } catch (e) {
        expect((e as Error).message).not.toContain('SECRET');
      }
      expect.assertions(1);
    });
  });

  it('refuses a second top-level root', () => {
    const check = createEntryChecker();
    check('data/', 'Directory');
    check('data/a', 'File');
    expect(() => check('other/b', 'File')).toThrow('Backup archive layout is not allowed');
  });

  it('refuses a file where the root directory is expected', () => {
    const check = createEntryChecker();
    expect(() => check('data', 'File')).toThrow('Backup archive layout is not allowed');
  });

  it('takes the first entry as the root even when it is a file inside it', () => {
    const check = createEntryChecker();
    expect(check('data/a', 'File').depth).toBe(2);
    expect(() => check('other/a', 'File')).toThrow(ArchiveRejection);
  });

  it('keeps separate state per checker', () => {
    const a = createEntryChecker();
    const b = createEntryChecker();
    a('one/', 'Directory');
    expect(() => b('two/x', 'File')).not.toThrow();
    expect(() => a('two/x', 'File')).toThrow(ArchiveRejection);
  });
});

describe('parseManifest', () => {
  const snap = 'cornerstone-backup-2026-03-22T020000Z.db';

  it('returns the database, the format and a clean app version', () => {
    expect(
      parseManifest(
        JSON.stringify({ formatVersion: 2, database: snap, appVersion: '1.2.3-rc.1+b5' }),
        [snap],
      ),
    ).toEqual({ formatVersion: 2, database: snap, appVersion: '1.2.3-rc.1+b5' });
  });

  it.each([
    ['missing', {}],
    ['not a string', { appVersion: 5 }],
    ['with a space', { appVersion: '1.0 beta' }],
    ['with markup', { appVersion: '<b>1</b>' }],
    ['too long', { appVersion: 'a'.repeat(65) }],
    ['empty', { appVersion: '' }],
  ])('reads an app version that is %s as null', (_label, extra) => {
    const manifest = parseManifest(JSON.stringify({ formatVersion: 2, database: snap, ...extra }), [
      snap,
    ]);
    expect(manifest.appVersion).toBeNull();
  });

  it.each([
    ['not JSON', '{oops'],
    ['JSON null', 'null'],
    ['an array', '[]'],
    ['a number', '5'],
    ['formatVersion as a string', JSON.stringify({ formatVersion: '2', database: snap })],
    ['no database', JSON.stringify({ formatVersion: 2 })],
    ['a database that is not a string', JSON.stringify({ formatVersion: 2, database: 7 })],
    [
      'a database that is not a snapshot name',
      JSON.stringify({ formatVersion: 2, database: 'x.db' }),
    ],
    [
      'a database with a path separator',
      JSON.stringify({ formatVersion: 2, database: 'cornerstone-backup-../x.db' }),
    ],
    [
      'a database with a backslash',
      JSON.stringify({ formatVersion: 2, database: 'cornerstone-backup-..\\x.db' }),
    ],
    [
      'a database that is not in the archive',
      JSON.stringify({ formatVersion: 2, database: 'cornerstone-backup-2020-01-01T000000Z.db' }),
    ],
  ])('refuses a manifest with %s as invalid', (_label, text) => {
    expect.assertions(2);
    try {
      parseManifest(text, [snap]);
    } catch (e) {
      expect(e).toBeInstanceOf(ArchiveRejection);
      expect((e as ArchiveRejection).reason).toBe('invalid');
    }
  });

  it('reports a newer format as newer, also for far-future formats', () => {
    for (const formatVersion of [3, 99]) {
      expect.assertions(4);
      try {
        parseManifest(JSON.stringify({ formatVersion, database: snap }), [snap]);
      } catch (e) {
        expect((e as ArchiveRejection).reason).toBe('newer');
        expect((e as Error).message).toBe('Backup is from a newer version of Cornerstone');
      }
    }
  });

  it('accepts format 1 and 2', () => {
    for (const formatVersion of [1, 2]) {
      expect(
        parseManifest(JSON.stringify({ formatVersion, database: snap }), [snap]).formatVersion,
      ).toBe(formatVersion);
    }
  });
});

describe('newestSnapshot', () => {
  it('chooses the newest by name and ignores names that are not snapshots', () => {
    expect(
      newestSnapshot([
        'cornerstone-backup-2026-01-01T000000Z.db',
        'cornerstone-backup-2026-03-01T000000Z.db',
        'cornerstone-backup-2026-02-01T000000Z.db',
        'cornerstone.db',
        'zzz.db',
      ]),
    ).toBe('cornerstone-backup-2026-03-01T000000Z.db');
  });

  it('returns null without any snapshot', () => {
    expect(newestSnapshot([])).toBeNull();
    expect(newestSnapshot(['cornerstone.db'])).toBeNull();
  });

  it('does not reorder the caller list', () => {
    const names = [
      'cornerstone-backup-2026-03-01T000000Z.db',
      'cornerstone-backup-2026-01-01T000000Z.db',
    ];
    const copy = [...names];
    newestSnapshot(names);
    expect(names).toEqual(copy);
  });
});

describe('isDiskFullError', () => {
  it('is true for ENOSPC and SQLITE_FULL only', () => {
    expect(isDiskFullError({ code: 'ENOSPC' })).toBe(true);
    expect(isDiskFullError(Object.assign(new Error('full'), { code: 'SQLITE_FULL' }))).toBe(true);
    for (const other of [
      { code: 'EIO' },
      { code: 'SQLITE_BUSY' },
      new Error('ENOSPC'),
      null,
      undefined,
      'ENOSPC',
    ]) {
      expect(isDiskFullError(other)).toBe(false);
    }
  });
});

describe('entryLinkTarget', () => {
  it('returns undefined for an entry without any link target', () => {
    expect(entryLinkTarget({})).toBeUndefined();
    expect(entryLinkTarget({ header: {}, extended: {}, globalExtended: {} })).toBeUndefined();
  });

  it.each([
    ['an empty linkpath', { linkpath: '' }],
    [
      'empty header, extended and global link targets',
      {
        header: { linkpath: '' },
        extended: { linkpath: '' },
        globalExtended: { linkpath: '' },
      },
    ],
  ])('returns undefined for %s', (_label, entry) => {
    expect(entryLinkTarget(entry)).toBeUndefined();
  });

  it.each([
    ['entry.linkpath', { linkpath: 'a/target' }, 'a/target'],
    ['the header field', { header: { linkpath: 'b/target' } }, 'b/target'],
    ['an extended (PAX) header', { extended: { linkpath: 'c/target' } }, 'c/target'],
    ['a global header', { globalExtended: { linkpath: 'd/target' } }, 'd/target'],
  ])('finds a link target in %s', (_label, entry, expected) => {
    expect(entryLinkTarget(entry)).toBe(expected);
  });

  it('prefers entry.linkpath, then the header, the extended header and the global header', () => {
    const all = {
      linkpath: 'one',
      header: { linkpath: 'two' },
      extended: { linkpath: 'three' },
      globalExtended: { linkpath: 'four' },
    };
    expect(entryLinkTarget(all)).toBe('one');
    expect(entryLinkTarget({ ...all, linkpath: undefined })).toBe('two');
    expect(entryLinkTarget({ ...all, linkpath: undefined, header: {} })).toBe('three');
    expect(entryLinkTarget({ ...all, linkpath: undefined, header: {}, extended: {} })).toBe('four');
  });

  it('feeds the entry check: any target on a file or a directory is refused', () => {
    for (const type of ['File', 'Directory']) {
      for (const entry of [
        { linkpath: 'x' },
        { header: { linkpath: 'x' } },
        { extended: { linkpath: 'x' } },
        { globalExtended: { linkpath: 'x' } },
      ]) {
        const check = createEntryChecker();
        check('data/', 'Directory');
        expect(() => check('data/f', type, entryLinkTarget(entry))).toThrow(ArchiveRejection);
      }
      const check = createEntryChecker();
      check('data/', 'Directory');
      expect(check('data/f', type, entryLinkTarget({})).depth).toBe(2);
    }
  });

  /** What node-tar 8 itself reports for hand-written archives: the shape entryLinkTarget reads. */
  async function targetsOf(entries: RawEntry[]): Promise<Array<string | undefined>> {
    // node-tar 8's parser is a state machine: give it the bytes, then ask for events
    const parser = new tar.Parser({ strict: false });
    const targets: Array<string | undefined> = [];
    parser.push(tarBytes(entries));
    parser.end();
    for (let event = parser.next(); event; event = parser.next()) {
      if (event.type === 'entry') targets.push(entryLinkTarget(event.entry));
    }
    return targets;
  }

  it('sees no target on a plain file and a plain directory read by node-tar', async () => {
    expect(
      await targetsOf([
        { name: 'data/', type: '5' },
        { name: 'data/a.txt', data: 'x' },
      ]),
    ).toEqual([undefined, undefined]);
  });

  it.each([
    ['a file', { name: 'data/f', data: 'x' }],
    ['a directory', { name: 'data/d/', type: '5' }],
  ])('sees a target from the header field on %s read by node-tar', async (_label, entry) => {
    const targets = await targetsOf([
      { name: 'data/', type: '5' },
      { ...entry, linkname: 'somewhere/else' },
    ]);
    expect(targets.slice(1).filter(Boolean)).toEqual(['somewhere/else']);
  });

  it.each([
    ['a file', { name: 'data/f', data: 'x' }],
    ['a directory', { name: 'data/d/', type: '5' }],
  ])('sees a target from a PAX header on %s read by node-tar', async (_label, entry) => {
    const targets = await targetsOf([
      { name: 'data/', type: '5' },
      { ...entry, pax: { linkpath: 'somewhere/else' } },
    ]);
    expect(targets[1]).toBe('somewhere/else');
    expect(targets[0]).toBeUndefined();
  });

  it.each([
    ['a file', { name: 'data/f', data: 'x' }],
    ['a directory', { name: 'data/d/', type: '5' }],
  ])(
    'node-tar 8 refuses a link target in a global header before %s is seen (defence in depth)',
    async (_label, entry) => {
      // The global branch of entryLinkTarget is then not reachable through node-tar 8 itself;
      // it stays for other readers of the same entries. The service sees the parser's error.
      await expect(
        targetsOf([{ name: 'data/', type: '5', globalPax: { linkpath: 'somewhere/else' } }, entry]),
      ).rejects.toThrow(/global PAX header/);
    },
  );
});
