/**
 * What the child process of the uploaded-database check tells its parent: only a fixed exit
 * code (stdout and stderr are ignored, so nothing the file contains can travel back).
 */

export const CHECK_EXIT = {
  ok: 0,
  invalid: 20,
  damaged: 21,
  newer: 22,
  noSpace: 23,
} as const;
