/**
 * Tests for the backup types (#2405).
 */

import { describe, it, expect } from '@jest/globals';
import { BACKUP_SOURCES } from './backup.js';
import type { BackupListResponse, BackupMeta, BackupResponse, BackupSource } from './backup.js';

describe('BACKUP_SOURCES', () => {
  it('lists local and upload, in that order, and nothing else', () => {
    expect(BACKUP_SOURCES).toEqual(['local', 'upload']);
  });

  it('derives the BackupSource type from the tuple', () => {
    const sources: BackupSource[] = [...BACKUP_SOURCES];
    expect(sources).toHaveLength(2);
  });
});

describe('backup response shapes', () => {
  it('carries the source and the upload time of an entry, and the upload limit of the list', () => {
    const local: BackupMeta = {
      filename: 'cornerstone-backup-2026-03-22T020000Z.tar.gz',
      createdAt: '2026-03-22T02:00:00.000Z',
      sizeBytes: 10,
      source: 'local',
      uploadedAt: null,
    };
    const uploaded: BackupMeta = {
      ...local,
      filename: 'cornerstone-upload-2026-04-01T101500Z-created-2026-03-22T020000Z.tar.gz',
      source: 'upload',
      uploadedAt: '2026-04-01T10:15:00.000Z',
    };
    const list: BackupListResponse = {
      backups: [local, uploaded],
      upload: { maxBytes: 20480 * 1024 * 1024 },
    };
    const created: BackupResponse = { backup: uploaded };

    expect(list.backups.map((b) => b.source)).toEqual(['local', 'upload']);
    expect(list.upload.maxBytes).toBe(21474836480);
    expect(created.backup.uploadedAt).toBe('2026-04-01T10:15:00.000Z');
  });
});
