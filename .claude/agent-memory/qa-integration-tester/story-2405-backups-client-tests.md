---
name: story-2405-backups-client-tests
description: Backups page upload/download client tests (#2405) - fake XHR, real-api page harness, two focus defects pinned, env recipe
metadata:
  type: project
---

Client tests for #2405 live in `BackupsPage.upload.test.tsx` (real backupsApi + fetch router + `test/fakeXhr.ts`), `useBackupUpload.test.tsx`, `UploadStatus.test.tsx`, `test/backupUploadFixtures.ts`.

- Env: `/tmp/cs-deps` is a full repo copy; `cp -a` its node_modules into a scratch dir (2 s), tar-copy `client/` and `shared/` over it, build shared there, run jest from that copy. No rsync in the sandbox.
- Skeleton is `role=status` named by `aria-label`, not text: `queryByText(loading)` is vacuous; use `queryByRole('status', { name })`.
- `ToastList` is not inside `ToastProvider`; render it only in tests that read toast text (it adds a permanent `role=status`).
- jsdom: `getClientRects` returns empty, so stub it per surface to test "focus the visible row"; `Blob.arrayBuffer` needs a FileReader polyfill; modified-click tests need a document `click` listener that `preventDefault`s after recording, else jsdom logs "navigation not implemented".
- Defects pinned with `it.failing`: focus falls to body after Retry and after choosing a file while the error banner is shown (the removed button held focus).
- Progress track border (`--color-border-strong` on `--color-bg-secondary`) is 1.41 light / 2.64 dark; spec only requires fill 3:1 (it passes), so not pinned.
