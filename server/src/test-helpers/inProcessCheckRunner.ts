/**
 * A stand-in for `backupCheckRunner.ts` in tests of the upload and restore flows (#2405).
 *
 * The real runner starts `backupCheckChild.js`, which only exists after a build; under ts-jest
 * it is missing and the runner fails closed. These tests are about what the flows do with the
 * result, so the stand-in runs the very same check (`prepareBackupDatabase`, untrusted) in the
 * test process and maps its outcome like the real runner does. The runner itself (limits,
 * kill, environment) is tested in `backupCheckRunner.test.ts` with stub scripts.
 *
 * Register it before the services are imported:
 *   jest.unstable_mockModule('<path>/backupCheckRunner.js', async () =>
 *     (await import('<path>/test-helpers/inProcessCheckRunner.js')).inProcessCheckRunner());
 */

export async function inProcessCheckRunner() {
  const { prepareBackupDatabase } = await import('../services/backupDatabase.js');

  class BackupCheckAbortedError extends Error {
    constructor() {
      super('Backup database check aborted');
      this.name = 'BackupCheckAbortedError';
    }
  }

  return {
    BackupCheckAbortedError,
    backupCheckLimits: {},
    killAllBackupChecks: (): void => {},
    runUntrustedDatabaseCheck: async (
      dbPath: string,
      options: { signal?: AbortSignal } = {},
    ): Promise<void> => {
      if (options.signal?.aborted) throw new BackupCheckAbortedError();
      prepareBackupDatabase(dbPath, { untrusted: true });
      // The child exits with the file closed; give the event loop a turn like a real process
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (options.signal?.aborted) throw new BackupCheckAbortedError();
    },
  };
}
