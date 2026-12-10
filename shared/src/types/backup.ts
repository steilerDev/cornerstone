/**
 * Backup/Restore API types
 *
 * EPIC-19: Backup and Restore Feature
 *
 * Manages database and file system snapshots for disaster recovery.
 */

/** Where a backup came from: made by this instance, or uploaded by an admin (#2405) */
export const BACKUP_SOURCES = ['local', 'upload'] as const;
export type BackupSource = (typeof BACKUP_SOURCES)[number];

/** Single backup archive metadata */
export interface BackupMeta {
  filename: string;
  /** When the backup was made (ISO 8601) */
  createdAt: string;
  sizeBytes: number;
  source: BackupSource;
  /** When the file was uploaded (ISO 8601); null for local backups */
  uploadedAt: string | null;
}

/** Response for creating a backup */
export interface BackupResponse {
  backup: BackupMeta;
}

/** Response for listing all backups */
export interface BackupListResponse {
  backups: BackupMeta[];
  /** Upload limit (BACKUP_UPLOAD_MAX_SIZE_MB) in bytes */
  upload: { maxBytes: number };
}

/** Response when restore is initiated */
export interface RestoreInitiatedResponse {
  message: string;
}

/** Outcome of the automatic backup scheduler's most recent run */
export interface BackupSchedulerLastRun {
  timestamp: string; // ISO 8601 UTC
  success: boolean;
}

/** Automatic backup scheduler status */
export interface BackupSchedulerStatus {
  /** Whether the automatic scheduler is currently active (a valid BACKUP_CADENCE is configured) */
  enabled: boolean;
  /** Outcome of the most recent scheduled run, or null if none has run yet */
  lastRun: BackupSchedulerLastRun | null;
  /** Upcoming scheduled run times (ISO 8601 UTC), ascending order; empty when disabled */
  nextRuns: string[];
}

/** Response for the scheduler status endpoint */
export interface BackupSchedulerStatusResponse {
  scheduler: BackupSchedulerStatus;
}
