/**
 * Entry script of the uploaded-database check: `node backupCheckChild.js <database file> <time limit in ms>`.
 *
 * Runs `prepareBackupDatabase(…, { untrusted: true })` in its own process, because a hostile
 * definition can keep SQLite busy inside one native call for minutes, which nothing in the
 * server process could interrupt. The parent (`backupCheckRunner.ts`) kills this process on a
 * time or memory limit. The result is the exit code only (`backupCheckProtocol.ts`).
 *
 * Keep the imports small: this process must start fast and stay small.
 */

import fs from 'node:fs';
import { Worker } from 'node:worker_threads';
import { ArchiveRejection, isDiskFullError } from './backupArchive.js';
import { CHECK_EXIT } from './backupCheckProtocol.js';
import { prepareBackupDatabase } from './backupDatabase.js';

// Be the first to go when the machine runs out of memory, never the server
try {
  fs.writeFileSync('/proc/self/oom_score_adj', '1000');
} catch {
  // Not Linux, or not allowed: the memory limit of the parent still applies
}

// The main thread may sit inside one native SQLite call for minutes, and nothing there can
// interrupt it, not even a timer. A worker thread has its own event loop: it ends this whole
// process (SIGKILL) when the time limit passed to us is over, and when our parent is gone
// (a hard crash of the server leaves no other way to notice).
const limitMs = Number(process.argv[3]);
new Worker(
  `
  const { setTimeout: later, setInterval: every } = require('node:timers');
  const kill = () => process.kill(process.pid, 'SIGKILL');
  const parent = ${process.ppid};
  const limitMs = ${Number.isFinite(limitMs) && limitMs > 0 ? limitMs : 0};
  if (limitMs > 0) later(kill, limitMs);
  every(() => { if (process.ppid !== parent) kill(); }, 1000);
`,
  { eval: true },
);

let code: number = CHECK_EXIT.invalid;
try {
  const file = process.argv[2];
  if (!file) throw new Error('no file');
  prepareBackupDatabase(file, { untrusted: true });
  code = CHECK_EXIT.ok;
} catch (e) {
  if (e instanceof ArchiveRejection) {
    code =
      e.reason === 'damaged'
        ? CHECK_EXIT.damaged
        : e.reason === 'newer'
          ? CHECK_EXIT.newer
          : CHECK_EXIT.invalid;
  } else if (isDiskFullError(e)) {
    code = CHECK_EXIT.noSpace;
  }
}
process.exit(code);
