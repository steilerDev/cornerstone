---
name: story-2405-backup-upload-download
description: #2405 backup download/upload E2E - BackupsPage POM API, own-container roundtrip spec, local no-Docker shim trick, traps found
metadata:
  type: project
---

Specs: `e2e/tests/admin/backup-upload.spec.ts` (mocked, U1-U11, `@responsive` where layout matters) and `backup-upload-roundtrip.spec.ts` (desktop only, serial, own container, real backend). `backup-restore.spec.ts` mocks now carry `source`, `uploadedAt`, `upload.maxBytes` (use `mockBackupMeta`, `mockUploadedBackupMeta`, `MOCK_UPLOAD_MAX_BYTES` exported from `pages/BackupsPage.ts`).

- POM is surface-agnostic: `row(f)`, `downloadLink(f)`, `restoreButton(f)`, `deleteButton(f)` pick table or card by `filter({ visible: true })`; `mockList(listOrFn, maxBytes)`; `waitForLoaded` accepts either surface.
- Restore/Upload buttons are `aria-disabled` during an upload: `click()` hangs ("not enabled"), use `click({ force: true })` to prove nothing happens.
- `GET /api/auth/me` answers 200 even without a session. Use `API.profile` for 200/401 session checks.
- The client checks the gzip magic before sending, so a text file named `.tar.gz` is refused by the page (no request); a truncated gzip or a gzip of text reaches the server (BACKUP_DAMAGED / BACKUP_INVALID).
- German first-visit for the shared admin: `test.use({ locale: 'de-DE' })`; members cannot open Backups, so `openAsLocaleUser` does not help here.
- Roundtrip proves: API token and member get 403 on download/upload; after an uploaded restore the old cookie is 401, password works, API token 401, `hasToken` false.
- Local run without Docker: fake `testcontainers` with a shim that spawns `node server/dist/server.js` (own port/data/BACKUP_DIR), reports `State.Running/ExitCode` from the child, `restart()` respawns; sed the spec imports in a scratch copy. Mocked specs need a fresh DB per run (auth-setup), restart the server each time. Scratch config must give desktop/phone `dependencies: ['auth-setup']`.
- Integrations "Real backend" spec fails locally without the OIDC container (SSO chip Off); not a regression.
