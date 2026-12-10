/**
 * @jest-environment jsdom
 *
 * The Documents list hook (#2252, #2393): URL state to API params, the Type and Linked
 * filters and their options, the sort config, row de-duplication across batches.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, render, renderHook, screen, waitFor, fireEvent } from '@testing-library/react';
import type { PaperlessDocumentListQuery } from '@cornerstone/shared';
import { ApiClientError } from '../../lib/apiClient.js';
import { makeDocument } from '../../test/documentsPageFixtures.js';
import type {
  ObjectListFilterRenderContext,
  ObjectListQuery,
} from '../../components/ObjectList/types.js';
import type * as PaperlessApiTypes from '../../lib/paperlessApi.js';
import type * as ListModule from './useDocumentsList.js';

const mockListDocuments = jest.fn<typeof PaperlessApiTypes.listPaperlessDocuments>();
const mockListTypes = jest.fn<typeof PaperlessApiTypes.listPaperlessDocumentTypes>();
const mockListTags = jest.fn<typeof PaperlessApiTypes.listPaperlessTags>();
jest.unstable_mockModule('../../lib/paperlessApi.js', () => ({
  listPaperlessDocuments: mockListDocuments,
  listPaperlessDocumentTypes: mockListTypes,
  listPaperlessTags: mockListTags,
}));

let Hook: typeof ListModule;

const page = (ids: number[], totalItems = ids.length) => ({
  documents: ids.map((id) => makeDocument(id)),
  pagination: { page: 1, pageSize: 100, totalItems, totalPages: 1 },
});

function setup(url = '/documents') {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
  );
  return renderHook(() => Hook.useDocumentsList(), { wrapper });
}

async function loaded(result: { current: ListModule.UseDocumentsListResult }) {
  await waitFor(() => expect(result.current.list.totalItems).not.toBeNull());
}

/** Lets the resolved option requests apply (a macrotask is enough for already-resolved mocks). */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const lastQuery = (): PaperlessDocumentListQuery =>
  mockListDocuments.mock.calls[mockListDocuments.mock.calls.length - 1]![0]!;

beforeEach(async () => {
  if (!Hook) Hook = await import('./useDocumentsList.js');
  mockListDocuments.mockReset();
  mockListTypes.mockReset();
  mockListTags.mockReset();
  mockListDocuments.mockResolvedValue(page([1, 2, 3]));
  mockListTypes.mockResolvedValue({
    documentTypes: [
      { id: 9, name: 'Receipt' },
      { id: 3, name: 'Contract' },
      { id: 5, name: 'Plan' },
    ],
  });
});

describe('documentsApiQuery', () => {
  const base: ObjectListQuery = {
    q: '',
    chip: 'all',
    searchingAll: false,
    serverGroup: null,
    sortBy: 'added',
    sortOrder: 'desc',
    isDefaultSort: true,
    filters: {},
  };

  it('maps the default list to page, pageSize and the default sort only', () => {
    expect(Hook.documentsApiQuery(base, 1, 100)).toEqual({
      query: undefined,
      documentType: undefined,
      onlyLinked: undefined,
      excludeLinked: undefined,
      page: 1,
      pageSize: 100,
      sortBy: 'added',
      sortOrder: 'desc',
    });
  });

  it('maps the search and the type', () => {
    const query = Hook.documentsApiQuery({ ...base, q: 'roof', filters: { type: '5' } }, 3, 100);

    expect(query).toMatchObject({ query: 'roof', documentType: 5, page: 3, pageSize: 100 });
    expect(query).not.toHaveProperty('tags');
  });

  it('sends onlyLinked alone for linked=yes', () => {
    const query = Hook.documentsApiQuery({ ...base, filters: { linked: 'yes' } }, 1, 100);

    expect(query.onlyLinked).toBe(true);
    expect(query.excludeLinked).toBeUndefined();
  });

  it('sends excludeLinked alone for linked=no', () => {
    const query = Hook.documentsApiQuery({ ...base, filters: { linked: 'no' } }, 1, 100);

    expect(query.excludeLinked).toBe(true);
    expect(query.onlyLinked).toBeUndefined();
  });

  it('sends neither flag for an empty, absent or unknown linked value', () => {
    for (const filters of [
      {} as Record<string, string>,
      { linked: '' },
      { linked: '1' },
      { linked: 'true' },
      { linked: 'YES' },
    ]) {
      const query = Hook.documentsApiQuery({ ...base, filters }, 1, 100);
      expect(query.onlyLinked).toBeUndefined();
      expect(query.excludeLinked).toBeUndefined();
    }
  });

  it('never sends both flags together', () => {
    for (const linked of ['yes', 'no', '', 'x']) {
      const query = Hook.documentsApiQuery({ ...base, filters: { linked } }, 1, 100);
      expect(Boolean(query.onlyLinked) && Boolean(query.excludeLinked)).toBe(false);
    }
  });

  it('sends the document type only for a positive integer', () => {
    for (const type of ['abc', '0', '-3', '1.5', '', '03', '5x', '1e3']) {
      expect(
        Hook.documentsApiQuery({ ...base, filters: { type } }, 1, 100).documentType,
      ).toBeUndefined();
    }
    expect(Hook.documentsApiQuery({ ...base, filters: { type: '12' } }, 1, 100).documentType).toBe(
      12,
    );
  });

  it.each(['added', 'created', 'modified', 'title', 'archive_serial_number'])(
    'passes the known sort field %s through',
    (sortBy) => {
      expect(Hook.documentsApiQuery({ ...base, sortBy, sortOrder: 'asc' }, 1, 100)).toMatchObject({
        sortBy,
        sortOrder: 'asc',
      });
    },
  );

  it('drops an unknown sort field instead of sending it', () => {
    expect(Hook.documentsApiQuery({ ...base, sortBy: 'bogus' }, 1, 100).sortBy).toBeUndefined();
  });

  it('never sends tags, even for a former tags value', () => {
    expect(
      Hook.documentsApiQuery({ ...base, filters: { tags: '2,4' } }, 1, 100),
    ).not.toHaveProperty('tags');
  });
});

describe('useDocumentsList: fetchPage', () => {
  it('requests the first batch with the default sort (Date added, newest first) and maps the response', async () => {
    const { result } = setup();
    await loaded(result);

    expect(lastQuery()).toMatchObject({
      page: 1,
      pageSize: 100,
      sortBy: 'added',
      sortOrder: 'desc',
    });
    expect(result.current.list.items.map((d) => d.id)).toEqual([1, 2, 3]);
    expect(result.current.list.totalItems).toBe(3);
  });

  it('turns URL params into the API query', async () => {
    const { result } = setup('/documents?q=roof&type=5&linked=no&sortBy=title&sortOrder=asc');
    await loaded(result);

    expect(lastQuery()).toMatchObject({
      query: 'roof',
      documentType: 5,
      excludeLinked: true,
      sortBy: 'title',
      sortOrder: 'asc',
    });
    expect(lastQuery().onlyLinked).toBeUndefined();
  });

  it('turns linked=yes into onlyLinked on every batch', async () => {
    mockListDocuments.mockResolvedValueOnce(page([1, 2, 3], 150));
    mockListDocuments.mockResolvedValueOnce({
      ...page([4, 5], 150),
      pagination: { page: 2, pageSize: 100, totalItems: 150, totalPages: 2 },
    });
    const { result } = setup('/documents?linked=yes');
    await loaded(result);

    act(() => result.current.list.loadMore());
    await waitFor(() => expect(mockListDocuments).toHaveBeenCalledTimes(2));

    for (const call of mockListDocuments.mock.calls) {
      expect(call[0]).toMatchObject({ onlyLinked: true });
      expect(call[0]!.excludeLinked).toBeUndefined();
    }
    expect(mockListDocuments.mock.calls[1]![0]).toMatchObject({ page: 2 });
  });

  it('removes the former tags and unlinked params with one replace and keeps doc', async () => {
    const { result } = setup('/documents?tags=1&unlinked=1&doc=7');
    await loaded(result);

    expect(lastQuery().excludeLinked).toBeUndefined();
    expect(lastQuery().onlyLinked).toBeUndefined();
    expect(lastQuery()).not.toHaveProperty('tags');
    expect(result.current.list.activeFilterCount).toBe(0);
  });

  it('does not read linked=foo and drops it', async () => {
    const { result } = setup('/documents?linked=foo');
    await loaded(result);

    expect(lastQuery().onlyLinked).toBeUndefined();
    expect(lastQuery().excludeLinked).toBeUndefined();
    expect(result.current.list.activeFilterCount).toBe(0);
  });

  it('never loads the tags', async () => {
    const { result } = setup();
    await loaded(result);
    await settle();

    expect(mockListTags).not.toHaveBeenCalled();
  });

  it('keeps the doc param out of the API query', async () => {
    const { result } = setup('/documents?doc=7');
    await loaded(result);

    expect(Object.keys(lastQuery())).not.toContain('doc');
    expect(lastQuery().excludeLinked).toBeUndefined();
  });

  it('reports the exact server total, not the number of rows loaded', async () => {
    mockListDocuments.mockResolvedValue(page([1, 2], 250));
    const { result } = setup();
    await loaded(result);

    expect(result.current.list.items).toHaveLength(2);
    expect(result.current.list.totalItems).toBe(250);
    expect(result.current.list.hasMore).toBe(true);
  });

  it('drops rows already shown when a later batch repeats them (unstable full-text pages)', async () => {
    // 150 rows exist, so a second batch is requested; it repeats row 3
    mockListDocuments.mockResolvedValueOnce(page([1, 2, 3], 150));
    mockListDocuments.mockResolvedValueOnce({
      ...page([3, 4, 5], 150),
      pagination: { page: 2, pageSize: 100, totalItems: 150, totalPages: 2 },
    });
    const { result } = setup('/documents?q=roof');
    await loaded(result);

    act(() => result.current.list.loadMore());

    await waitFor(() => expect(result.current.list.items).toHaveLength(5));
    expect(result.current.list.items.map((d) => d.id)).toEqual([1, 2, 3, 4, 5]);
    expect(mockListDocuments.mock.calls[1]![0]).toMatchObject({ page: 2 });
  });

  it('starts the de-duplication over when the first batch is fetched again', async () => {
    mockListDocuments.mockResolvedValue(page([1, 2, 3], 3));
    const { result } = setup();
    await loaded(result);

    mockListDocuments.mockResolvedValue(page([2, 3], 2));
    act(() => result.current.list.setFilter('linked', 'no'));

    await waitFor(() => expect(result.current.list.items.map((d) => d.id)).toEqual([2, 3]));
    expect(lastQuery().excludeLinked).toBe(true);
  });

  it('surfaces a failed first batch as the list failure', async () => {
    mockListDocuments.mockRejectedValue(new Error('boom'));
    const { result } = setup();

    await waitFor(() => expect(result.current.list.status).toBe('error'));
    expect(result.current.list.items).toEqual([]);
  });
});

describe('useDocumentsList: config', () => {
  it('identifies the list and avoids the Documents panel testids', async () => {
    const { result } = setup();
    await loaded(result);

    expect(result.current.config.listKey).toBe('documents');
    expect(result.current.config.testIdPrefix).toBe('documents-library');
    expect(result.current.config.chips).toBeUndefined();
    expect(result.current.config.groupBy).toBeUndefined();
  });

  it('offers the five sorts, defaulting to Date added, newest first', async () => {
    const { result } = setup();
    await loaded(result);
    const { sort } = result.current.config;

    expect(sort.options).toEqual([
      { value: 'added', label: 'Date added' },
      { value: 'created', label: 'Document date' },
      { value: 'modified', label: 'Last modified' },
      { value: 'title', label: 'Title' },
      { value: 'archive_serial_number', label: 'Archive number' },
    ]);
    expect(sort.defaultValue).toBe('added');
    expect(sort.defaultOrder).toBe('desc');
  });

  it('declares only the Type and Linked filters, and retires the tags and unlinked params', async () => {
    const { result } = setup();
    await loaded(result);

    expect(result.current.config.filters!.map((f) => [f.param, f.label])).toEqual([
      ['type', 'Type'],
      ['linked', 'Linked'],
    ]);
    expect(result.current.config.filters![1]!.values).toEqual(['yes', 'no']);
    expect(result.current.config.retiredParams).toEqual(['tags', 'unlinked']);
  });

  it('labels the list from the documents namespace', async () => {
    const { result } = setup();
    await loaded(result);
    const { labels } = result.current;

    expect(labels.title).toBe('Documents');
    expect(labels.search).toBe('Search documents');
    expect(labels.resultCount(1)).toBe('1 document');
    expect(labels.resultCount(2)).toBe('2 documents');
    expect(labels.empty).toBe('No documents in Paperless yet.');
    expect(labels.noMatch).toBe('No documents match.');
    expect(labels.loadFailed).toBe('Documents could not be loaded.');
  });
});

describe('useDocumentsList: filter controls', () => {
  function renderFilter(
    result: { current: ListModule.UseDocumentsListResult },
    param: string,
    ctx: Partial<ObjectListFilterRenderContext> = {},
  ) {
    const onChange = jest.fn<ObjectListFilterRenderContext['onChange']>();
    const filter = result.current.config.filters!.find((f) => f.param === param)!;
    const view = render(<>{filter.render({ id: `f-${param}`, value: null, onChange, ...ctx })}</>);
    return { onChange, ...view };
  }

  it('lists every Paperless document type, by name, after "Any type"', async () => {
    const { result } = setup();
    await loaded(result);
    await settle();

    renderFilter(result, 'type');

    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Any type',
      'Contract',
      'Plan',
      'Receipt',
    ]);
  });

  it('writes the chosen type id and clears with "Any type"', async () => {
    const { result } = setup();
    await loaded(result);
    await settle();
    const { onChange } = renderFilter(result, 'type', { value: '3' });

    const select = screen.getByTestId('documents-library-filter-type');
    expect(select).toHaveValue('3');
    fireEvent.change(select, { target: { value: '5' } });
    expect(onChange).toHaveBeenLastCalledWith('5');
    fireEvent.change(select, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('shows a document type that no loaded row carries (options come from the type list, not the rows)', async () => {
    mockListDocuments.mockResolvedValue({
      ...page([1]),
      documents: [makeDocument(1, { documentType: 'Contract' })],
    });
    const { result } = setup();
    await loaded(result);
    await settle();

    renderFilter(result, 'type');

    expect(screen.getByRole('option', { name: 'Receipt' })).toBeInTheDocument();
  });

  it('shows the type load failure under the select without blocking the list', async () => {
    mockListTypes.mockRejectedValue(
      new ApiClientError(502, { code: 'PAPERLESS_UNREACHABLE', message: 'raw server text' }),
    );
    const { result } = setup();
    await loaded(result);
    await settle();

    renderFilter(result, 'type');

    expect(
      screen.getByText('The document management system could not be reached.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('raw server text')).toBeNull();
    expect(result.current.list.items.map((d) => d.id)).toEqual([1, 2, 3]);
  });

  it('uses the fallback message for a type failure without an API code', async () => {
    mockListTypes.mockRejectedValue(new Error('network down'));
    const { result } = setup();
    await loaded(result);
    await settle();

    renderFilter(result, 'type');

    expect(screen.getByText("Couldn't load the choices.")).toBeInTheDocument();
  });

  it('offers All, Already linked and Not yet linked in the Linked select, with the testid', async () => {
    const { result } = setup();
    await loaded(result);
    renderFilter(result, 'linked');

    const select = screen.getByTestId('documents-library-filter-linked');
    expect(select).toHaveValue('');
    expect(
      screen.getAllByRole('option').map((o) => [o.textContent, (o as HTMLOptionElement).value]),
    ).toEqual([
      ['All', ''],
      ['Already linked', 'yes'],
      ['Not yet linked', 'no'],
    ]);
  });

  it('writes yes, no or null from the Linked select', async () => {
    const { result } = setup();
    await loaded(result);
    const { onChange } = renderFilter(result, 'linked', { value: 'yes' });

    const select = screen.getByTestId('documents-library-filter-linked');
    expect(select).toHaveValue('yes');
    fireEvent.change(select, { target: { value: 'no' } });
    expect(onChange).toHaveBeenLastCalledWith('no');
    fireEvent.change(select, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('has no Tags or Hide-already-linked checkbox in any filter', async () => {
    const { result } = setup();
    await loaded(result);
    await settle();

    for (const filter of result.current.config.filters!) {
      const { unmount } = renderFilter(result, filter.param);
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      unmount();
    }
  });

  it('ignores the late type response after unmount', async () => {
    let resolveTypes: (v: { documentTypes: { id: number; name: string }[] }) => void = () =>
      undefined;
    mockListTypes.mockReturnValue(new Promise((r) => (resolveTypes = r)));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { unmount } = setup();
    unmount();

    resolveTypes({ documentTypes: [{ id: 1, name: 'Late' }] });
    await Promise.resolve();

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('ignores late failures after unmount', async () => {
    let rejectTypes: (e: Error) => void = () => undefined;
    mockListTypes.mockReturnValue(new Promise((_, r) => (rejectTypes = r)));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { unmount } = setup();
    unmount();

    rejectTypes(new Error('late'));
    await Promise.resolve();

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
