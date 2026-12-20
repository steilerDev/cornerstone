/**
 * @jest-environment jsdom
 */
/**
 * Upload and download flows of Settings > Backups (#2405).
 *
 * The real backupsApi and apiClient run here: `fetch` is a small router over an in-memory list,
 * and the upload goes through a fake XMLHttpRequest the test drives (progress, end of body,
 * response, failure). Only the formatters and the auth context are mocked.
 */
import { jest, describe, it, expect, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { screen, waitFor, render, within, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import type * as AuthContextTypes from '../../contexts/AuthContext.js';
import { ToastProvider } from '../../components/Toast/ToastContext.js';
import { ToastList } from '../../components/Toast/Toast.js';
import { dataTableTestId } from '../../components/DataTable/dataTableTestId.js';
import enErrors from '../../i18n/en/errors.json';
import enSettings from '../../i18n/en/settings.json';
import { FakeXhr } from '../../test/fakeXhr.js';
import {
  makeBackupMeta,
  makeGzipFile,
  makeNonGzipFile,
  polyfillBlobArrayBuffer,
} from '../../test/backupUploadFixtures.js';
import type { BackupMeta } from '@cornerstone/shared';

// ─── Mocks ───────────────────────────────────────────────────────────────────

const mockUseAuth = jest.fn<typeof AuthContextTypes.useAuth>();
jest.unstable_mockModule('../../contexts/AuthContext.js', () => ({
  useAuth: mockUseAuth,
  AuthProvider: ({ children }: { children: ReactNode }) => children,
}));

jest.unstable_mockModule('../../lib/formatters.js', () => {
  const fmtSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  };
  const fns = {
    formatDate: (d: string | null | undefined) => (d ? d.slice(0, 10) : '—'),
    formatDateTime: (d: string | null | undefined) => d ?? '—',
    formatPercent: (n: number, digits = 2) => `${n.toFixed(digits)}%`,
    formatFileSize: fmtSize,
  };
  return { ...fns, useFormatters: () => fns };
});

const { BackupsPage } = await import('./BackupsPage.js');

// ─── Fixtures and harness ────────────────────────────────────────────────────

const GB = 1024 ** 3;
const SENTINEL = 'RAW-SERVER-SENTINEL';
const local1 = makeBackupMeta({
  filename: 'cornerstone-backup-2026-03-22T020000Z.tar.gz',
  sizeBytes: 102400,
});
const local2 = makeBackupMeta({
  filename: 'cornerstone-backup-2026-01-01T000000Z.tar.gz',
  createdAt: '2026-01-01T00:00:00.000Z',
  sizeBytes: 81920,
});
const uploaded = makeBackupMeta({
  filename: 'cornerstone-backup-2026-04-02T101500Z.tar.gz',
  createdAt: '2026-04-02T10:15:00.000Z',
  sizeBytes: 2048,
  source: 'upload',
  uploadedAt: '2026-04-02T10:15:00.000Z',
});

interface Server {
  backups: BackupMeta[];
  maxBytes: number;
  listFails: boolean;
  listFailsAfter: number | null;
  listDelay: Promise<void> | null;
  createGate: Promise<void> | null;
}
let server: Server;
let fetchCalls: Array<{ method: string; path: string }>;

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function installFetch() {
  globalThis.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const path = String(input).replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    fetchCalls.push({ method, path });
    if (path === '/backups/scheduler-status') {
      return jsonResponse(200, { scheduler: { enabled: false, lastRun: null, nextRuns: [] } });
    }
    if (path === '/backups' && method === 'GET') {
      const listCalls = fetchCalls.filter(
        (c) => c.method === 'GET' && c.path === '/backups',
      ).length;
      if (server.listDelay) await server.listDelay;
      if (
        server.listFails ||
        (server.listFailsAfter !== null && listCalls > server.listFailsAfter)
      ) {
        return jsonResponse(500, { error: { code: 'INTERNAL_ERROR', message: SENTINEL } });
      }
      return jsonResponse(200, {
        backups: [...server.backups],
        upload: { maxBytes: server.maxBytes },
      });
    }
    if (path === '/backups' && method === 'POST') {
      const created = makeBackupMeta({
        filename: 'cornerstone-backup-2026-05-01T000000Z.tar.gz',
        createdAt: '2026-05-01T00:00:00.000Z',
      });
      server.backups = [created, ...server.backups];
      if (server.createGate) await server.createGate;
      return jsonResponse(201, { backup: created });
    }
    const del = /^\/backups\/([^/]+)$/.exec(path);
    if (del && method === 'DELETE') {
      server.backups = server.backups.filter((b) => b.filename !== decodeURIComponent(del[1]!));
      return { ok: true, status: 204, json: async () => undefined } as Response;
    }
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: SENTINEL } });
  }) as unknown as typeof fetch;
}

const listCalls = () =>
  fetchCalls.filter((c) => c.method === 'GET' && c.path === '/backups').length;

function GoElsewhere() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate('/elsewhere')}>
      go elsewhere
    </button>
  );
}

function renderPage({ withToasts = false } = {}) {
  return render(
    <ToastProvider>
      {withToasts && <ToastList />}
      <MemoryRouter initialEntries={['/settings/backups']}>
        <GoElsewhere />
        <Routes>
          <Route path="/settings/backups" element={<BackupsPage />} />
          <Route path="/elsewhere" element={<p>Elsewhere page</p>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
}

async function renderLoaded(
  backups: BackupMeta[] = [local1, local2],
  maxBytes = 20 * GB,
  options: { withToasts?: boolean } = {},
) {
  server.backups = backups;
  server.maxBytes = maxBytes;
  const view = renderPage(options);
  await screen.findByTestId('backups-live-region');
  await waitFor(() =>
    expect(
      screen.queryByRole('status', { name: enSettings.backups.scheduler.loading }),
    ).not.toBeInTheDocument(),
  );
  return view;
}

const uploadInput = () => screen.getByTestId('backup-upload-input') as HTMLInputElement;
const uploadButton = () => screen.getByTestId('backup-upload-button');
const liveRegion = () => screen.getByTestId('backups-live-region');
const table = () => within(screen.getByRole('table'));
const cards = () => within(screen.getByRole('list'));

function choose(file: File) {
  fireEvent.change(uploadInput(), { target: { files: [file] } });
}

/** Chooses a valid file and waits for the request to be on its way. */
async function startUpload(file = makeGzipFile('mine.tar.gz')) {
  const before = FakeXhr.instances.length;
  choose(file);
  await waitFor(() => expect(FakeXhr.instances.length).toBe(before + 1));
  return { file, xhr: FakeXhr.last };
}

/** Records every text the live region shows. */
function recordLiveRegion() {
  const el = liveRegion();
  const seen: string[] = [];
  const observer = new MutationObserver(() => seen.push(el.textContent ?? ''));
  observer.observe(el, { childList: true, subtree: true, characterData: true });
  return { seen, stop: () => observer.disconnect() };
}

let visibleSurface: 'table' | 'card' = 'table';
let scrollSpy: jest.Mock;
const realGetClientRects = HTMLElement.prototype.getClientRects;
const realScrollIntoView = Element.prototype.scrollIntoView;

beforeAll(() => polyfillBlobArrayBuffer());

beforeEach(() => {
  server = {
    backups: [],
    maxBytes: 20 * GB,
    listFails: false,
    listFailsAfter: null,
    listDelay: null,
    createGate: null,
  };
  fetchCalls = [];
  installFetch();
  FakeXhr.install();
  visibleSurface = 'table';
  // jsdom has no layout: say which surface is visible, as the container query would.
  HTMLElement.prototype.getClientRects = function getClientRects(this: HTMLElement) {
    const id = this.getAttribute('data-testid') ?? '';
    const isCard = id.includes('-mobile-');
    const isRow = id.startsWith('backup-row');
    const visible = !isRow || (visibleSurface === 'card') === isCard;
    return (visible ? [{}] : []) as unknown as DOMRectList;
  };
  scrollSpy = jest.fn();
  Element.prototype.scrollIntoView =
    scrollSpy as unknown as typeof Element.prototype.scrollIntoView;
  mockUseAuth.mockReturnValue({
    user: {
      id: 'user-admin',
      email: 'admin@example.com',
      displayName: 'Admin',
      role: 'admin' as const,
      authProvider: 'local' as const,
      oidcLinked: false,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      deactivatedAt: null,
    },
    oidcEnabled: false,
    status: 'authenticated',
    setupRequired: false,
    isLoading: false,
    error: null,
    refreshAuth: jest.fn(async () => Promise.resolve()),
    logout: jest.fn(async () => Promise.resolve()),
  });
});

afterEach(() => {
  FakeXhr.uninstall();
  HTMLElement.prototype.getClientRects = realGetClientRects;
  Element.prototype.scrollIntoView = realScrollIntoView;
  jest.restoreAllMocks();
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('BackupsPage upload and download (#2405)', () => {
  describe('toolbar and notes', () => {
    it('has Create Backup as the one primary action and Upload backup as a secondary button', async () => {
      await renderLoaded();
      const create = screen.getByRole('button', { name: 'Create Backup' });
      expect(create.className).toContain('btnPrimary');
      expect(uploadButton()).toHaveTextContent('Upload backup');
      expect(uploadButton().className).toContain('btnSecondary');
      expect(uploadButton().className).not.toContain('btnPrimary');
    });

    it('keeps the file input hidden and limited to gzip archives', async () => {
      await renderLoaded();
      expect(uploadInput()).toHaveAttribute('type', 'file');
      expect(uploadInput()).toHaveAttribute('hidden');
      expect(uploadInput()).toHaveAttribute('accept', '.gz,.tar.gz,application/gzip');
    });

    it('opens the file picker from the Upload backup button', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      const click = jest.spyOn(uploadInput(), 'click');
      await user.click(uploadButton());
      expect(click).toHaveBeenCalledTimes(1);
    });

    it('shows the limit (20.0 GB, not MB) and that uploads are kept, always', async () => {
      await renderLoaded([]);
      expect(screen.getByTestId('backups-upload-note')).toHaveTextContent(
        'You can upload a backup of up to 20.0 GB. Uploaded backups stay until you delete them.',
      );
    });

    it('shows the safety line while there is a backup, and hides it on an empty list', async () => {
      const { unmount } = await renderLoaded([local1]);
      expect(screen.getByTestId('backups-keep-safe')).toHaveTextContent(
        enSettings.backups.keepSafe,
      );
      unmount();
      await renderLoaded([]);
      expect(screen.queryByTestId('backups-keep-safe')).not.toBeInTheDocument();
    });

    it('shows the safety line while an upload runs, even on an empty list', async () => {
      await renderLoaded([]);
      expect(screen.queryByTestId('backups-keep-safe')).not.toBeInTheDocument();
      await startUpload();
      expect(screen.getByTestId('backups-keep-safe')).toBeInTheDocument();
    });

    it('leaves the limit sentence out when the list failed to load', async () => {
      server.listFails = true;
      renderPage();
      await screen.findByTestId('backups-live-region');
      const note = screen.getByTestId('backups-upload-note');
      expect(note).toHaveTextContent('Uploaded backups stay until you delete them.');
      expect(note).not.toHaveTextContent(/You can upload/);
    });

    it('shows no toolbar, limit or size check before the list has loaded', async () => {
      server.listDelay = new Promise(() => undefined);
      renderPage();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(screen.queryByTestId('backup-upload-button')).not.toBeInTheDocument();
      expect(screen.getByRole('status', { name: enSettings.backups.loading })).toBeInTheDocument();
    });
  });

  describe('list surfaces', () => {
    it('mounts both the table and the card list, with ids built by dataTableTestId', async () => {
      await renderLoaded([local1, uploaded]);
      for (const b of [local1, uploaded]) {
        for (const surface of ['table', 'card'] as const) {
          expect(
            screen.getByTestId(dataTableTestId('backup-row', b.filename, surface)),
          ).toBeInTheDocument();
          expect(
            screen.getByTestId(dataTableTestId('backup-download', b.filename, surface)),
          ).toBeInTheDocument();
          expect(
            screen.getByTestId(dataTableTestId('backup-restore-open', b.filename, surface)),
          ).toBeInTheDocument();
          expect(
            screen.getByTestId(dataTableTestId('backup-delete-open', b.filename, surface)),
          ).toBeInTheDocument();
        }
      }
    });

    it('names the three row actions after the file on both surfaces', async () => {
      await renderLoaded([local1]);
      for (const scope of [table(), cards()]) {
        expect(
          scope.getByRole('link', { name: `Download ${local1.filename}` }),
        ).toBeInTheDocument();
        expect(
          scope.getByRole('button', { name: `Restore ${local1.filename}` }),
        ).toBeInTheDocument();
        expect(
          scope.getByRole('button', { name: `Delete ${local1.filename}` }),
        ).toBeInTheDocument();
      }
    });

    it('marks an uploaded backup with the Uploaded badge and a row label, on both surfaces', async () => {
      await renderLoaded([local1, uploaded]);
      for (const surface of ['table', 'card'] as const) {
        const row = screen.getByTestId(dataTableTestId('backup-row', uploaded.filename, surface));
        expect(within(row).getByText('Uploaded')).toBeInTheDocument();
        expect(row).toHaveAttribute('aria-label', `${uploaded.filename}, uploaded`);
        const localRow = screen.getByTestId(
          dataTableTestId('backup-row', local1.filename, surface),
        );
        expect(within(localRow).queryByText('Uploaded')).not.toBeInTheDocument();
        expect(localRow).not.toHaveAttribute('aria-label');
      }
    });

    it('makes rows and cards focusable by script only (tabindex -1)', async () => {
      await renderLoaded([local1]);
      expect(
        screen.getByTestId(dataTableTestId('backup-row', local1.filename, 'table')),
      ).toHaveAttribute('tabindex', '-1');
      expect(
        screen.getByTestId(dataTableTestId('backup-row', local1.filename, 'card')),
      ).toHaveAttribute('tabindex', '-1');
    });

    it('shows file size and date on the card too', async () => {
      await renderLoaded([local1]);
      expect(cards().getByText('100.0 KB')).toBeInTheDocument();
      expect(cards().getByText('2026-03-22')).toBeInTheDocument();
    });
  });

  describe('a successful upload', () => {
    it('shows name, size and progress, announces the start, and follows the percent', async () => {
      await renderLoaded();
      const { xhr } = await startUpload(makeGzipFile('mine.tar.gz', 1500));
      const panel = screen.getByTestId('backup-upload-status');
      expect(within(panel).getByText('mine.tar.gz')).toBeInTheDocument();
      expect(within(panel).getByText('1.5 KB')).toBeInTheDocument();
      expect(panel).toHaveAttribute('data-phase', 'uploading');
      expect(liveRegion()).toHaveTextContent('Uploading mine.tar.gz.');

      act(() => xhr.progress(30, 100));
      const bar = screen.getByTestId('backup-upload-status-progress') as HTMLProgressElement;
      expect(bar.value).toBe(30);
      act(() => xhr.progress(75, 100));
      expect(bar.value).toBe(75);
    });

    it('posts the chosen file as the body of POST /backups/upload', async () => {
      await renderLoaded();
      const { file, xhr } = await startUpload();
      expect(xhr.method).toBe('POST');
      expect(xhr.url).toBe('/api/backups/upload');
      expect(xhr.headers['Content-Type']).toBe('application/gzip');
      expect(xhr.body).toBe(file);
    });

    it('switches to "checking" when the last byte is sent, keeping Cancel', async () => {
      await renderLoaded();
      const { xhr } = await startUpload();
      act(() => xhr.finishSending());
      const panel = screen.getByTestId('backup-upload-status');
      expect(panel).toHaveAttribute('data-phase', 'checking');
      expect(screen.getByTestId('backup-upload-status-progress')).not.toHaveAttribute('value');
      expect(within(panel).getByText('Checking the backup…')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cancel upload' })).toBeInTheDocument();
      expect(liveRegion()).toHaveTextContent('Checking the backup…');
    });

    it('never announces a percent: the live region only changes at start, checking and the end', async () => {
      await renderLoaded();
      const live = recordLiveRegion();
      const { xhr } = await startUpload(makeGzipFile('mine.tar.gz'));
      for (const p of [5, 20, 45, 70, 99]) act(() => xhr.progress(p, 100));
      act(() => xhr.finishSending());
      server.backups = [uploaded, local1, local2];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      await waitFor(() =>
        expect(liveRegion()).toHaveTextContent(`Backup ${uploaded.filename} uploaded.`),
      );
      live.stop();
      expect(live.seen.length).toBeGreaterThan(0);
      for (const text of live.seen) expect(text).not.toMatch(/\d\s*%/);
      expect(live.seen).toEqual([
        'Uploading mine.tar.gz.',
        'Checking the backup…',
        `Backup ${uploaded.filename} uploaded.`,
      ]);
    });

    it('has exactly one status region on the loaded page in every phase', async () => {
      await renderLoaded();
      expect(screen.getAllByRole('status')).toHaveLength(1);
      const { xhr } = await startUpload();
      expect(screen.getAllByRole('status')).toHaveLength(1);
      act(() => xhr.finishSending());
      expect(screen.getAllByRole('status')).toHaveLength(1);
    });

    it('lists the stored backup, announces it, shows no banner, and never shows the loading skeleton', async () => {
      await renderLoaded();
      const { xhr } = await startUpload();
      act(() => xhr.finishSending());
      server.backups = [uploaded, local1, local2];
      await act(async () => xhr.respond(201, { backup: uploaded }));

      await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());
      expect(screen.queryByTestId('backup-upload-status')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('status', { name: enSettings.backups.loading }),
      ).not.toBeInTheDocument();
      expect(liveRegion()).toHaveTextContent(`Backup ${uploaded.filename} uploaded.`);
      expect(listCalls()).toBe(2);
    });

    it('moves focus to the new row on the visible table and scrolls it into view', async () => {
      await renderLoaded();
      const { xhr } = await startUpload();
      server.backups = [uploaded, local1, local2];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      const row = screen.getByTestId(dataTableTestId('backup-row', uploaded.filename, 'table'));
      await waitFor(() => expect(row).toHaveFocus());
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
      expect(scrollSpy.mock.contexts[0]).toBe(row);
    });

    it('focuses the card instead when the card list is the visible surface', async () => {
      visibleSurface = 'card';
      await renderLoaded();
      const { xhr } = await startUpload();
      server.backups = [uploaded, local1, local2];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      const card = screen.getByTestId(dataTableTestId('backup-row', uploaded.filename, 'card'));
      await waitFor(() => expect(card).toHaveFocus());
      expect(scrollSpy.mock.contexts[0]).toBe(card);
    });

    it('scrolls without animation under reduced motion', async () => {
      const original = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })) as unknown as typeof window.matchMedia;
      try {
        await renderLoaded();
        const { xhr } = await startUpload();
        server.backups = [uploaded, local1, local2];
        await act(async () => xhr.respond(201, { backup: uploaded }));
        await waitFor(() =>
          expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' }),
        );
      } finally {
        window.matchMedia = original;
      }
    });

    it('shows the new backup even when the reload after the upload fails, and focuses it', async () => {
      await renderLoaded();
      server.listFailsAfter = 1;
      const { xhr } = await startUpload();
      await act(async () => xhr.respond(201, { backup: uploaded }));
      const row = await screen.findByTestId(
        dataTableTestId('backup-row', uploaded.filename, 'table'),
      );
      await waitFor(() => expect(row).toHaveFocus());
      expect(table().getByText(local1.filename)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('replaces the empty state with the list', async () => {
      await renderLoaded([]);
      expect(screen.getByText(enSettings.backups.emptyStateMessage)).toBeInTheDocument();
      const { xhr } = await startUpload();
      server.backups = [uploaded];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());
      expect(screen.queryByText(enSettings.backups.emptyStateMessage)).not.toBeInTheDocument();
    });

    it('does not duplicate the new backup when the reload already lists it', async () => {
      await renderLoaded();
      const { xhr } = await startUpload();
      server.backups = [uploaded, local1, local2];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      await waitFor(() => expect(table().getAllByText(uploaded.filename)).toHaveLength(1));
    });

    it('clears the file input after a choice, so the same file can be chosen again', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      const file = makeGzipFile('same.tar.gz');
      await user.upload(uploadInput(), file);
      await waitFor(() => expect(FakeXhr.instances).toHaveLength(1));
      expect(uploadInput().value).toBe('');
      act(() => FakeXhr.last.fail());
      await screen.findByTestId('backup-upload-error');
      await user.upload(uploadInput(), file);
      await waitFor(() => expect(FakeXhr.instances).toHaveLength(2));
    });

    it('ignores an empty file selection (the picker was dismissed)', async () => {
      await renderLoaded();
      fireEvent.change(uploadInput(), { target: { files: [] } });
      expect(FakeXhr.instances).toHaveLength(0);
      expect(screen.queryByTestId('backup-upload-status')).not.toBeInTheDocument();
    });
  });

  describe('overlapping actions', () => {
    it('lets Create Backup finish during an upload without losing either backup', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1]);
      const { xhr } = await startUpload();
      const create = screen.getByRole('button', { name: 'Create Backup' });
      expect(create).toBeEnabled();
      await user.click(create);
      await waitFor(() =>
        expect(
          table().getByText('cornerstone-backup-2026-05-01T000000Z.tar.gz'),
        ).toBeInTheDocument(),
      );
      server.backups = [uploaded, ...server.backups];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());
      expect(table().getByText('cornerstone-backup-2026-05-01T000000Z.tar.gz')).toBeInTheDocument();
      expect(table().getByText(local1.filename)).toBeInTheDocument();
    });

    it('lets a delete finish during an upload', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1, local2]);
      const { xhr } = await startUpload();
      await user.click(table().getByRole('button', { name: `Delete ${local1.filename}` }));
      await user.click(await screen.findByTestId('backup-delete-confirm'));
      await waitFor(() => expect(table().queryByText(local1.filename)).not.toBeInTheDocument());
      expect(screen.getByTestId('backup-upload-status')).toBeInTheDocument();
      server.backups = [uploaded, local2];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());
      expect(table().queryByText(local1.filename)).not.toBeInTheDocument();
    });

    it('lets Download work during an upload', async () => {
      await renderLoaded([local1]);
      await startUpload();
      const click = jest
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => undefined);
      fireEvent.click(table().getByRole('link', { name: `Download ${local1.filename}` }));
      await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    });

    it('disables Upload backup and Restore with the reason while an upload runs', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1]);
      const { xhr } = await startUpload();
      const click = jest.spyOn(uploadInput(), 'click');

      expect(uploadButton()).toHaveAttribute('aria-disabled', 'true');
      expect(uploadButton()).not.toBeDisabled();
      expect(uploadButton()).toHaveAccessibleDescription('An upload is running.');
      await user.click(uploadButton());
      expect(click).not.toHaveBeenCalled();

      for (const scope of [table(), cards()]) {
        const restore = scope.getByRole('button', { name: `Restore ${local1.filename}` });
        expect(restore).toHaveAttribute('aria-disabled', 'true');
        expect(restore).toHaveAccessibleDescription('An upload is running.');
        await user.click(restore);
      }
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

      act(() => xhr.finishSending());
      expect(uploadButton()).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByText('An upload is running.')).toBeInTheDocument();
    });

    it('enables them again when the upload ends, by success', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1]);
      const { xhr } = await startUpload();
      server.backups = [uploaded, local1];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      await waitFor(() => expect(uploadButton()).not.toHaveAttribute('aria-disabled'));
      expect(uploadButton()).not.toHaveAttribute('aria-describedby');
      expect(screen.queryByText('An upload is running.')).not.toBeInTheDocument();
      const restore = table().getByRole('button', { name: `Restore ${local1.filename}` });
      expect(restore).not.toHaveAttribute('aria-disabled');
      await user.click(restore);
      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    });

    it('enables them again when the upload fails', async () => {
      await renderLoaded([local1]);
      const { xhr } = await startUpload();
      await act(async () => xhr.fail());
      await screen.findByTestId('backup-upload-error');
      expect(uploadButton()).not.toHaveAttribute('aria-disabled');
      expect(
        table().getByRole('button', { name: `Restore ${local1.filename}` }),
      ).not.toHaveAttribute('aria-disabled');
    });

    it('keeps Delete usable (it is not locked by the upload)', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1]);
      await startUpload();
      const del = cards().getByRole('button', { name: `Delete ${local1.filename}` });
      expect(del).not.toHaveAttribute('aria-disabled');
      await user.click(del);
      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    });
  });

  describe('cancel', () => {
    it.each(['uploading', 'checking'] as const)(
      'while %s: aborts the request, closes the panel, announces, focuses Upload backup and reloads the list',
      async (phase) => {
        const user = userEvent.setup();
        await renderLoaded();
        const { xhr } = await startUpload();
        if (phase === 'checking') act(() => xhr.finishSending());
        const before = listCalls();

        await user.click(screen.getByRole('button', { name: 'Cancel upload' }));

        expect(xhr.aborted).toBe(true);
        expect(screen.queryByTestId('backup-upload-status')).not.toBeInTheDocument();
        expect(liveRegion()).toHaveTextContent('Upload cancelled.');
        expect(uploadButton()).toHaveFocus();
        await waitFor(() => expect(listCalls()).toBe(before + 1));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(
          screen.queryByRole('status', { name: enSettings.backups.loading }),
        ).not.toBeInTheDocument();
        expect(uploadButton()).not.toHaveAttribute('aria-disabled');
      },
    );

    it('shows nothing when the server answers after the cancel', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      const { xhr } = await startUpload();
      await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
      await act(async () => xhr.respond(201, { backup: uploaded }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(liveRegion()).toHaveTextContent('Upload cancelled.');
      expect(screen.queryByTestId('backup-upload-status')).not.toBeInTheDocument();
    });

    it('keeps a backup that the server stored just before the cancel, once the list reloads', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1]);
      const { xhr } = await startUpload();
      act(() => xhr.finishSending());
      server.backups = [uploaded, local1];
      await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
      await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());
    });

    it('lets the next upload start straight after a cancel', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      await startUpload(makeGzipFile('first.tar.gz'));
      await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
      await startUpload(makeGzipFile('second.tar.gz'));
      expect(
        within(screen.getByTestId('backup-upload-status')).getByText('second.tar.gz'),
      ).toBeInTheDocument();
    });
  });

  describe('errors', () => {
    const cases: Array<{
      name: string;
      respond: (xhr: FakeXhr) => void;
      text: string | (() => string);
      button: 'Choose another file' | 'Retry';
    }> = [
      {
        name: 'BACKUP_INVALID',
        respond: (x) => x.respond(400, { error: { code: 'BACKUP_INVALID', message: SENTINEL } }),
        text: enErrors.BACKUP_INVALID,
        button: 'Choose another file',
      },
      {
        name: 'BACKUP_DAMAGED',
        respond: (x) => x.respond(400, { error: { code: 'BACKUP_DAMAGED', message: SENTINEL } }),
        text: enErrors.BACKUP_DAMAGED,
        button: 'Choose another file',
      },
      {
        name: 'BACKUP_UPLOAD_TOO_LARGE with the limit from the server',
        respond: (x) =>
          x.respond(413, {
            error: {
              code: 'BACKUP_UPLOAD_TOO_LARGE',
              message: SENTINEL,
              details: { maxBytes: 2048 },
            },
          }),
        text: 'This file is too large (10 B). The limit is 2.0 KB.',
        button: 'Choose another file',
      },
      {
        name: 'a 413 from a proxy without our error body',
        respond: (x) => x.respond(413, '<html>413 Request Entity Too Large</html>'),
        text: enSettings.backups.upload.proxyTooLarge,
        button: 'Choose another file',
      },
      {
        name: 'BACKUP_NEWER_VERSION with both versions',
        respond: (x) =>
          x.respond(409, {
            error: {
              code: 'BACKUP_NEWER_VERSION',
              message: SENTINEL,
              details: { backupVersion: '9.1.0', currentVersion: '1.2.3' },
            },
          }),
        text: 'This backup was made with Cornerstone 9.1.0. This is version 1.2.3. Update Cornerstone first, then upload it again.',
        button: 'Choose another file',
      },
      {
        name: 'BACKUP_NEWER_VERSION without details',
        respond: (x) =>
          x.respond(409, { error: { code: 'BACKUP_NEWER_VERSION', message: SENTINEL } }),
        text: 'This backup was made with a newer version of Cornerstone than this one (0.0.0-test). Update Cornerstone first, then upload it again.',
        button: 'Choose another file',
      },
      {
        name: 'BACKUP_UPLOAD_NO_SPACE',
        respond: (x) =>
          x.respond(507, { error: { code: 'BACKUP_UPLOAD_NO_SPACE', message: SENTINEL } }),
        text: enErrors.BACKUP_UPLOAD_NO_SPACE,
        button: 'Retry',
      },
      {
        name: 'BACKUP_UPLOAD_IN_PROGRESS',
        respond: (x) =>
          x.respond(409, { error: { code: 'BACKUP_UPLOAD_IN_PROGRESS', message: SENTINEL } }),
        text: enErrors.BACKUP_UPLOAD_IN_PROGRESS,
        button: 'Retry',
      },
      {
        name: '401 (signed out)',
        respond: (x) => x.respond(401, { error: { code: 'UNAUTHORIZED', message: SENTINEL } }),
        text: enErrors.UNAUTHORIZED,
        button: 'Retry',
      },
      {
        name: '403 (not an admin)',
        respond: (x) => x.respond(403, { error: { code: 'FORBIDDEN', message: SENTINEL } }),
        text: enErrors.FORBIDDEN,
        button: 'Retry',
      },
      {
        name: 'a lost connection',
        respond: (x) => x.fail(),
        text: enSettings.backups.upload.connectionLost,
        button: 'Retry',
      },
      {
        name: 'BACKUP_FAILED (not the "could not be created" text)',
        respond: (x) => x.respond(500, { error: { code: 'BACKUP_FAILED', message: SENTINEL } }),
        text: enSettings.backups.upload.failed,
        button: 'Retry',
      },
      {
        name: 'INTERNAL_ERROR',
        respond: (x) => x.respond(500, { error: { code: 'INTERNAL_ERROR', message: SENTINEL } }),
        text: enSettings.backups.upload.failed,
        button: 'Retry',
      },
      {
        name: 'an HTML 502 from a proxy',
        respond: (x) => x.respond(502, '<html>Bad gateway</html>'),
        text: enSettings.backups.upload.failed,
        button: 'Retry',
      },
    ];

    it.each(cases)(
      '$name: shows one alert with the right text and button, and moves focus to the button',
      async ({ respond, text, button }) => {
        await renderLoaded();
        const { xhr } = await startUpload(makeGzipFile('mine.tar.gz', 8));
        act(() => xhr.finishSending());
        await act(async () => respond(xhr));

        const banner = await screen.findByTestId('backup-upload-error');
        expect(banner).toHaveAttribute('role', 'alert');
        expect(screen.getAllByRole('alert')).toHaveLength(1);
        expect(banner).toHaveTextContent(typeof text === 'function' ? text() : text);
        expect(screen.queryByTestId('backup-upload-status')).not.toBeInTheDocument();
        const action = within(banner).getByRole('button');
        expect(action).toHaveAccessibleName(button);
        expect(action).toHaveFocus();
        expect(banner).not.toHaveTextContent(SENTINEL);
      },
    );

    it('says "Try again" is not used as the Retry label text (uses the common Retry wording)', async () => {
      await renderLoaded();
      const { xhr } = await startUpload();
      await act(async () => xhr.fail());
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    });

    it('refuses a file over the list limit before sending, naming size and limit, with focus on the button', async () => {
      await renderLoaded([local1], 4);
      choose(makeGzipFile('mine.tar.gz', 8)); // 10 bytes
      const banner = await screen.findByTestId('backup-upload-error');
      expect(banner).toHaveTextContent('This file is too large (10 B). The limit is 4 B.');
      expect(FakeXhr.instances).toHaveLength(0);
      const action = within(banner).getByRole('button', { name: 'Choose another file' });
      expect(action).toHaveFocus();
    });

    it('refuses a file that is not gzip before sending, with focus on the button', async () => {
      await renderLoaded();
      choose(makeNonGzipFile());
      const banner = await screen.findByTestId('backup-upload-error');
      expect(banner).toHaveTextContent(enErrors.BACKUP_INVALID);
      expect(FakeXhr.instances).toHaveLength(0);
      expect(within(banner).getByRole('button', { name: 'Choose another file' })).toHaveFocus();
    });

    it('refuses an empty file as invalid', async () => {
      await renderLoaded();
      choose(new File([], 'empty.tar.gz'));
      expect(await screen.findByTestId('backup-upload-error')).toHaveTextContent(
        enErrors.BACKUP_INVALID,
      );
      expect(FakeXhr.instances).toHaveLength(0);
    });

    it('"Choose another file" opens the file picker and keeps the banner until a file is chosen', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      choose(makeNonGzipFile());
      const action = await screen.findByRole('button', { name: 'Choose another file' });
      const click = jest.spyOn(uploadInput(), 'click');
      await user.click(action);
      expect(click).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('backup-upload-error')).toBeInTheDocument();
    });

    it('"Retry" sends the kept file again and closes the banner', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      const { file, xhr } = await startUpload();
      await act(async () => xhr.fail());
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(FakeXhr.instances).toHaveLength(2));
      expect(FakeXhr.last.body).toBe(file);
      expect(screen.queryByTestId('backup-upload-error')).not.toBeInTheDocument();
      expect(screen.getByTestId('backup-upload-status')).toBeInTheDocument();
      expect(liveRegion()).toHaveTextContent('Uploading mine.tar.gz.');
    });

    it('can succeed after a Retry', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      const { xhr } = await startUpload();
      await act(async () => xhr.respond(503, '<html>try later</html>'));
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(FakeXhr.instances).toHaveLength(2));
      server.backups = [uploaded, local1, local2];
      await act(async () => FakeXhr.last.respond(201, { backup: uploaded }));
      await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('closes the banner when another file is chosen', async () => {
      await renderLoaded();
      const { xhr } = await startUpload();
      await act(async () => xhr.fail());
      await screen.findByTestId('backup-upload-error');
      await startUpload(makeGzipFile('other.tar.gz'));
      expect(screen.queryByTestId('backup-upload-error')).not.toBeInTheDocument();
    });

    it('keeps Upload backup usable after an error (the upload has ended)', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      const { xhr } = await startUpload();
      await act(async () => xhr.fail());
      await screen.findByTestId('backup-upload-error');
      const click = jest.spyOn(uploadInput(), 'click');
      await user.click(uploadButton());
      expect(click).toHaveBeenCalledTimes(1);
    });

    it('does not announce the error in the status region (the alert carries it)', async () => {
      await renderLoaded();
      const { xhr } = await startUpload();
      await act(async () => xhr.fail());
      await screen.findByTestId('backup-upload-error');
      expect(liveRegion()).not.toHaveTextContent(/connection was lost/);
    });

    it('leaves the list unchanged after a failed upload', async () => {
      await renderLoaded([local1, local2]);
      const { xhr } = await startUpload();
      await act(async () => xhr.fail());
      await screen.findByTestId('backup-upload-error');
      expect(table().getByText(local1.filename)).toBeInTheDocument();
      expect(table().getByText(local2.filename)).toBeInTheDocument();
      expect(listCalls()).toBe(1);
    });
  });

  describe('focus never falls to the page body', () => {
    it.each(['table', 'card'] as const)(
      'after deleting a row on the %s surface',
      async (surface) => {
        const user = userEvent.setup();
        await renderLoaded([local1, local2]);
        const scope = surface === 'table' ? table() : cards();
        await user.click(scope.getByRole('button', { name: `Delete ${local1.filename}` }));
        await user.click(await screen.findByTestId('backup-delete-confirm'));
        await waitFor(() => expect(scope.queryByText(local1.filename)).not.toBeInTheDocument());
        expect(document.activeElement).not.toBe(document.body);
      },
    );

    it('after Retry starts the upload again', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      const { xhr } = await startUpload();
      await act(async () => xhr.fail());
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await screen.findByTestId('backup-upload-status');
      expect(document.activeElement).not.toBe(document.body);
    });

    it('after a new file is chosen from the error banner', async () => {
      await renderLoaded();
      choose(makeNonGzipFile());
      await screen.findByTestId('backup-upload-error');
      await startUpload(makeGzipFile('second.tar.gz'));
      expect(document.activeElement).not.toBe(document.body);
    });

    it('after the upload ends with success', async () => {
      await renderLoaded();
      const { xhr } = await startUpload();
      server.backups = [uploaded, local1, local2];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());
      expect(document.activeElement).not.toBe(document.body);
    });
  });

  describe('leaving the page', () => {
    function beforeUnloadEvent() {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event;
    }

    it('asks the browser to confirm closing or reloading while a file is sent', async () => {
      await renderLoaded();
      expect(beforeUnloadEvent().defaultPrevented).toBe(false);
      const { xhr } = await startUpload();
      expect(beforeUnloadEvent().defaultPrevented).toBe(true);
      act(() => xhr.finishSending());
      expect(beforeUnloadEvent().defaultPrevented).toBe(true);
    });

    it.each([
      ['succeeds', async (xhr: FakeXhr) => xhr.respond(201, { backup: uploaded })],
      ['fails', async (xhr: FakeXhr) => xhr.fail()],
    ])('stops asking once the upload %s', async (_label, finish) => {
      await renderLoaded();
      const { xhr } = await startUpload();
      await act(async () => finish(xhr));
      await waitFor(() => expect(beforeUnloadEvent().defaultPrevented).toBe(false));
    });

    it('stops asking once the upload is cancelled', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      await startUpload();
      await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
      expect(beforeUnloadEvent().defaultPrevented).toBe(false);
    });

    it('stops an upload and shows an info toast when the user goes to another page in the app', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1, local2], 20 * GB, { withToasts: true });
      const { xhr } = await startUpload();
      await user.click(screen.getByRole('button', { name: 'go elsewhere' }));
      expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
      expect(xhr.aborted).toBe(true);
      expect(
        await screen.findByText('The upload stopped because you left the page. Nothing was saved.'),
      ).toBeInTheDocument();
      expect(beforeUnloadEvent().defaultPrevented).toBe(false);
    });

    it('shows no toast when the user leaves without an upload', async () => {
      const user = userEvent.setup();
      await renderLoaded();
      await user.click(screen.getByRole('button', { name: 'go elsewhere' }));
      await screen.findByText('Elsewhere page');
      expect(screen.queryByText(/The upload stopped/)).not.toBeInTheDocument();
    });
  });

  describe('an open dialog keeps focus when an upload ends', () => {
    const dialogCases = [
      ['Delete', 'backup-delete-open', 'backup-delete-cancel'],
      ['Restore', 'backup-restore-open', 'backup-restore-cancel'],
    ] as const;

    it.each(dialogCases)(
      'the %s dialog keeps focus when the upload succeeds, and focus moves to the new row after it closes',
      async (_name, openPrefix, cancelId) => {
        const user = userEvent.setup();
        await renderLoaded([local1, local2]);
        // Restore is locked while an upload runs, so the dialog opens first.
        await user.click(screen.getByTestId(dataTableTestId(openPrefix, local1.filename, 'table')));
        const dialog = await screen.findByRole('alertdialog');
        const { xhr } = await startUpload();
        expect(dialog).toContainElement(document.activeElement as HTMLElement);

        server.backups = [uploaded, local1, local2];
        await act(async () => xhr.respond(201, { backup: uploaded }));
        await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());

        const row = screen.getByTestId(dataTableTestId('backup-row', uploaded.filename, 'table'));
        expect(row).not.toHaveFocus();
        expect(dialog).toContainElement(document.activeElement as HTMLElement);
        expect(screen.getByRole('alertdialog')).toBeInTheDocument();

        await user.click(screen.getByTestId(cancelId));
        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        await waitFor(() => expect(row).toHaveFocus());
      },
    );

    it('the Delete dialog keeps focus when the upload fails (the error button waits until it closes)', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1]);
      const { xhr } = await startUpload();
      await user.click(table().getByRole('button', { name: `Delete ${local1.filename}` }));
      const dialog = await screen.findByRole('alertdialog');
      await act(async () => xhr.fail());
      await screen.findByTestId('backup-upload-error');
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
      await user.click(screen.getByTestId('backup-delete-cancel'));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('backup-upload-error-action')).toHaveFocus());
    });
  });

  describe('an unreadable file', () => {
    it('shows "The upload failed. Try again." with Retry, and sends nothing', async () => {
      await renderLoaded();
      const file = makeGzipFile('locked.tar.gz');
      Object.defineProperty(file, 'slice', {
        value: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }),
      });
      choose(file);
      const banner = await screen.findByTestId('backup-upload-error');
      expect(banner).toHaveTextContent(enSettings.backups.upload.failed);
      expect(banner).not.toHaveTextContent('NotReadableError');
      expect(within(banner).getByRole('button', { name: 'Retry' })).toHaveFocus();
      expect(FakeXhr.instances).toHaveLength(0);
      expect(screen.queryByTestId('backup-upload-status')).not.toBeInTheDocument();
    });
  });

  describe('Create Backup and a list reload overlap', () => {
    it('shows the new backup once when a reload already lists it before Create answers', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1]);
      let release!: () => void;
      server.createGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await startUpload();
      await user.click(screen.getByRole('button', { name: 'Create Backup' }));
      await waitFor(() =>
        expect(fetchCalls.some((c) => c.method === 'POST' && c.path === '/backups')).toBe(true),
      );
      // Cancelling the upload reloads the list, which now includes the created backup.
      await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
      const created = 'cornerstone-backup-2026-05-01T000000Z.tar.gz';
      await waitFor(() => expect(table().getByText(created)).toBeInTheDocument());

      await act(async () => release());
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Create Backup' })).toBeEnabled(),
      );
      expect(table().getAllByText(created)).toHaveLength(1);
      expect(cards().getAllByText(created)).toHaveLength(1);
    });
  });

  describe('restore dialog per source', () => {
    it.each(['table', 'card'] as const)(
      'a local backup shows only the standard warning (%s)',
      async (surface) => {
        const user = userEvent.setup();
        await renderLoaded([local1, uploaded]);
        const scope = surface === 'table' ? table() : cards();
        await user.click(scope.getByRole('button', { name: `Restore ${local1.filename}` }));
        const dialog = await screen.findByRole('alertdialog');
        expect(
          within(dialog).getByText(enSettings.backups.restoreModal.warning),
        ).toBeInTheDocument();
        expect(
          within(dialog).queryByText(enSettings.backups.restoreModal.uploadedWarning),
        ).not.toBeInTheDocument();
      },
    );

    it.each(['table', 'card'] as const)(
      'an uploaded backup adds the paragraph about users, passwords and tokens (%s)',
      async (surface) => {
        const user = userEvent.setup();
        await renderLoaded([local1, uploaded]);
        const scope = surface === 'table' ? table() : cards();
        await user.click(scope.getByRole('button', { name: `Restore ${uploaded.filename}` }));
        const dialog = await screen.findByRole('alertdialog');
        expect(
          within(dialog).getByText(enSettings.backups.restoreModal.warning),
        ).toBeInTheDocument();
        expect(
          within(dialog).getByText(
            'Users and passwords from this backup replace the current ones. Calendar apps and API tokens must be set up again.',
          ),
        ).toBeInTheDocument();
      },
    );

    it('shows the extra paragraph for a backup that has just been uploaded', async () => {
      const user = userEvent.setup();
      await renderLoaded([local1]);
      const { xhr } = await startUpload();
      server.backups = [uploaded, local1];
      await act(async () => xhr.respond(201, { backup: uploaded }));
      await waitFor(() => expect(table().getByText(uploaded.filename)).toBeInTheDocument());
      await user.click(table().getByRole('button', { name: `Restore ${uploaded.filename}` }));
      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByText(enSettings.backups.restoreModal.uploadedWarning),
      ).toBeInTheDocument();
    });
  });

  describe('download', () => {
    let anchorClicks: Array<{
      href: string;
      download: string;
      rel: string;
      connected: boolean;
      hidden: boolean;
    }>;

    beforeEach(() => {
      anchorClicks = [];
      jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        anchorClicks.push({
          href: this.getAttribute('href') ?? '',
          download: this.download,
          rel: this.rel,
          connected: this.isConnected,
          hidden: Boolean(this.hidden),
        });
      });
    });

    const link = (scope = table(), b = local1) =>
      scope.getByRole('link', { name: `Download ${b.filename}` });

    it('is a plain link to the download endpoint with the download attribute', async () => {
      await renderLoaded([local1]);
      expect(link()).toHaveAttribute(
        'href',
        `/api/backups/${encodeURIComponent(local1.filename)}/download`,
      );
      expect(link()).toHaveAttribute('download');
      expect(link().tagName).toBe('A');
    });

    it('encodes a file name that needs it', async () => {
      const odd = makeBackupMeta({ filename: 'my backup #1.tar.gz' });
      await renderLoaded([odd]);
      expect(link(table(), odd)).toHaveAttribute(
        'href',
        '/api/backups/my%20backup%20%231.tar.gz/download',
      );
    });

    it.each(['table', 'card'] as const)(
      'a plain click on the %s link first checks the list, then starts the download and announces it',
      async (surface) => {
        await renderLoaded([local1]);
        const before = listCalls();
        const proceeded = fireEvent.click(link(surface === 'table' ? table() : cards()));
        expect(proceeded).toBe(false); // default prevented: the page starts the download itself
        await waitFor(() => expect(anchorClicks).toHaveLength(1));
        expect(listCalls()).toBe(before + 1);
        expect(anchorClicks[0]).toEqual({
          href: `/api/backups/${encodeURIComponent(local1.filename)}/download`,
          download: local1.filename,
          rel: 'noopener',
          connected: true,
          hidden: true,
        });
        expect(liveRegion()).toHaveTextContent(`Downloading ${local1.filename}.`);
        expect(screen.queryByTestId('backup-download-error')).not.toBeInTheDocument();
      },
    );

    it('removes the temporary anchor after starting the download', async () => {
      await renderLoaded([local1]);
      const anchorsBefore = document.querySelectorAll('a').length;
      fireEvent.click(link());
      await waitFor(() => expect(anchorClicks).toHaveLength(1));
      expect(document.querySelectorAll('a')).toHaveLength(anchorsBefore);
    });

    it.each([
      ['Ctrl', { ctrlKey: true }],
      ['Cmd', { metaKey: true }],
      ['Shift', { shiftKey: true }],
      ['Alt', { altKey: true }],
      ['middle button', { button: 1 }],
    ])(
      'a %s click keeps its native behaviour: no list check, no script download',
      async (_n, init) => {
        await renderLoaded([local1]);
        const before = listCalls();
        // Record the page's own verdict, then stop jsdom from "navigating" to the href.
        let preventedByPage = true;
        const record = (event: Event) => {
          preventedByPage = event.defaultPrevented;
          event.preventDefault();
        };
        document.addEventListener('click', record);
        fireEvent.click(link(), init);
        document.removeEventListener('click', record);
        expect(preventedByPage).toBe(false);
        await act(async () => Promise.resolve());
        expect(listCalls()).toBe(before);
        expect(anchorClicks).toHaveLength(0);
        expect(liveRegion()).toHaveTextContent('');
      },
    );

    it('shows an error banner, starts no download and leaves the list when the list call fails', async () => {
      await renderLoaded([local1, local2]);
      server.listFails = true;
      fireEvent.click(link());
      const banner = await screen.findByTestId('backup-download-error');
      expect(banner).toHaveAttribute('role', 'alert');
      expect(banner).toHaveTextContent('The download could not start. Try again.');
      expect(anchorClicks).toHaveLength(0);
      expect(table().getByText(local1.filename)).toBeInTheDocument();
      expect(table().getByText(local2.filename)).toBeInTheDocument();
    });

    it('says the backup is gone when the server no longer lists it, and keeps the row', async () => {
      await renderLoaded([local1, local2]);
      server.backups = [local2];
      fireEvent.click(link());
      const banner = await screen.findByTestId('backup-download-error');
      expect(banner).toHaveTextContent('This backup is no longer on the server.');
      expect(anchorClicks).toHaveLength(0);
      expect(table().getByText(local1.filename)).toBeInTheDocument();
    });

    it('clears the banner on the next plain click', async () => {
      await renderLoaded([local1]);
      server.listFails = true;
      fireEvent.click(link());
      await screen.findByTestId('backup-download-error');
      server.listFails = false;
      fireEvent.click(link());
      await waitFor(() => expect(anchorClicks).toHaveLength(1));
      expect(screen.queryByTestId('backup-download-error')).not.toBeInTheDocument();
    });

    it('does not reload the list into the page (the check is only a check)', async () => {
      await renderLoaded([local1, local2]);
      server.backups = [local1, local2, uploaded];
      fireEvent.click(link());
      await waitFor(() => expect(anchorClicks).toHaveLength(1));
      expect(table().queryByText(uploaded.filename)).not.toBeInTheDocument();
    });
  });
});
