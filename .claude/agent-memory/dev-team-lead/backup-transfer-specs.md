---
name: backup-transfer-specs
description: Hazards for specs on streaming uploads/downloads and on backup/restore databases (measured in #2405)
metadata:
  type: project
---

Measured or found while writing the #2405 spec (backup download and upload):

- **Early refusal of a streamed body**: `stream.pipeline(req, ...)` and plain `for await (of req)` destroy the request, so the client sees a network error. `req.iterator({ destroyOnReturn: false })` keeps it open, but Node does **not** drain the rest by itself: Chromium hangs. After a refusal call `void iterator.return().then(() => req.resume(), () => {})`. A Node HTTP client test cannot show this; use a raw socket with a 100+ MB body and a second request on the same socket.
- **Piping into a node-tar parser**: listen with `parser.on('error')`, never `once`. A second error with no listener ends the process.
- **Auth runs in `preValidation`, after content-type parsing**: removing the inherited parsers on a route answers an API token with 415 instead of 403 SESSION_REQUIRED.
- **SQLite residue**: `DELETE` with `secure_delete=ON` still left live session ids in a snapshot file. Only `VACUUM INTO` a new file removed them. Tests must read the file's bytes.
- **node-tar strict mode** makes chown, utimes and read-only-directory problems fatal: pair it with `preserveOwner: false`, `noMtime: true` and mode normalising.
- **Migrating a staged copy** breaks every toy-database test fixture: mark all bundled migrations as applied.
- `formatFileSize` had no GB tier; German canon for backup is "Sicherung"; `App.test.tsx` mocks `backupsApi.js` export by export.
- Real restores in E2E work only in an own container. See [[crash-recovery-specs]] and [[api-token-specs]].

**Why:** each item would have failed only in CI, in a browser, or silently in production.
**How to apply:** check this list for any spec with a raw-body upload, a file download, or code that opens a database file from outside.
