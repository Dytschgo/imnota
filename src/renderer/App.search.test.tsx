import { annotationCanvasSpy, snapshot, renderApp, renderEditingProject } from './__tests__/app-fixtures';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge, ProjectSnapshot } from '../shared/types';
import type { ContentSearchResult } from '../shared/content-search';
import type { AnnotationCanvasProps } from './components/AnnotationCanvas';
import { useAppStore } from './store';

describe('feedback controls', () => {
  it('saves current notes before opening global search', async () => {
    const { save, note } = await renderEditingProject();
    fireEvent.change(note, { target: { value: 'Latest note' } });
    fireEvent.click(screen.getByTestId('search-trigger'));
    const search = await screen.findByTestId('global-search-input');
    await waitFor(() => expect(search).toHaveFocus());
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ screenshot: expect.objectContaining({ description: 'Latest note' }) }),
    );
    expect(useAppStore.getState().snapshot).not.toBeNull();
  });

  it('opens search from its shortcut as a modal over the focused row and keeps what is typed', async () => {
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>();
    await renderEditingProject({ deleteScreenshot });
    const row = screen.getByTestId('screenshot-shot');
    row.focus();

    fireEvent.keyDown(row, { key: 'f', ctrlKey: true });
    const search = await screen.findByTestId('global-search-input');
    await waitFor(() => expect(search).toHaveFocus());
    fireEvent.change(search, { target: { value: 'checkout' } });
    fireEvent.keyDown(search, { key: 'Delete', ctrlKey: true });
    expect(search).toHaveValue('checkout');
    expect(screen.queryByRole('dialog', { name: 'Delete this screenshot?' })).not.toBeInTheDocument();
    expect(deleteScreenshot).not.toHaveBeenCalled();

    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByTestId('global-search-input')).not.toBeInTheDocument();
    expect(row).toHaveFocus();
  });

  it('keeps the workspace location while global search is open', async () => {
    const loadProject = vi.fn(async () => snapshot);
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
      loadProject,
    });
    await screen.findByTestId('library-full-search');
    act(() => useAppStore.getState().setProject(snapshot));

    fireEvent.click(screen.getByTestId('search-trigger'));
    const search = await screen.findByTestId('global-search-input');
    fireEvent.change(search, { target: { value: 'restored query' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(snapshot.projectPath));
    expect(useAppStore.getState().view).toBe('workspace');
    expect(loadProject).not.toHaveBeenCalled();
  });

  it('keeps the project and notes open when saving before search fails', async () => {
    const { save, note, editingSnapshot } = await renderEditingProject();
    fireEvent.change(note, { target: { value: 'Unsaved note' } });
    save.mockRejectedValueOnce(new Error('Workspace unavailable'));
    fireEvent.click(screen.getByTestId('search-trigger'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/cancelled|Workspace unavailable/i);
    expect(useAppStore.getState().snapshot?.project.id).toBe(editingSnapshot.project.id);
    expect(useAppStore.getState().activeScreenshot()?.description).toBe('Unsaved note');
    expect(screen.getByTestId('save-state')).toHaveTextContent('Save failed');
    expect(screen.getByTestId('save-state').closest('.topbar')).not.toBeNull();
    expect(note).toHaveValue('Unsaved note');
    expect(screen.queryByTestId('global-search-input')).not.toBeInTheDocument();
  });

  it('keeps the editor available when global search opens', async () => {
    const { note, editingSnapshot } = await renderEditingProject();
    fireEvent.click(screen.getByTestId('search-trigger'));
    await screen.findByTestId('global-search-dialog');
    expect(useAppStore.getState().snapshot).toBe(editingSnapshot);
    expect(note).toHaveValue('Original note');
  });

  it.each(['current', 'removed', 'replaced'])(
    'checks a workspace match in another collection before navigating (%s)',
    async (scenario) => {
      const item = {
        kind: 'text' as const,
        id: 'found-note',
        collectionId: 'review',
        position: 1,
        includeInExport: true,
        markdownFilename: 'second.md',
        createdAt: 'now',
        updatedAt: 'now',
      };
      const first = { ...item, id: 'unrelated', markdownFilename: 'first.md', position: 0 };
      const destination: ProjectSnapshot = {
        ...snapshot,
        project: {
          ...snapshot.project,
          id: 'other-project',
          schemaVersion: 4,
          collections: [
            ...snapshot.project.collections,
            {
              ...snapshot.project.collections[0],
              id: 'review',
              name: 'Review',
              createdAt: '2025-01-01T00:00:00.000Z',
            },
          ],
          contentItems: scenario === 'removed' ? [first] : [first, item],
        },
      };
      localStorage.setItem('imnota:last-collection:other-project', '001-collection');
      renderApp({
        searchProjects: async ({ query }) => ({
          query,
          scope: 'active',
          truncated: false,
          results: [
            {
              id: 'found',
              kind: 'text',
              title: 'Payment note',
              excerpt: 'Review the checkout',
              projectName: 'Project',
              target: {
                projectId: scenario === 'replaced' ? 'previous-project' : destination.project.id,
                projectPath: destination.projectPath,
                collectionId: item.collectionId,
                itemId: item.id,
              },
            },
          ],
        }),
        loadProject: async () => destination,
        loadContentItem: async ({ itemId }) => ({
          item: itemId === item.id ? item : first,
          markdown: itemId === item.id ? 'Review the checkout' : 'Different note',
          contentRevision: 'a'.repeat(64),
        }),
      });
      const trigger = await screen.findByTestId('library-full-search');
      await act(async () => {
        fireEvent.click(trigger);
      });
      fireEvent.change(screen.getByTestId('global-search-input'), { target: { value: 'checkout' } });
      fireEvent.click(await screen.findByRole('option', { name: /Payment note/ }));
      if (scenario !== 'current') {
        expect(await screen.findByText(/result changed or is no longer available/i)).toBeVisible();
        expect(screen.getByTestId('global-search-input')).toHaveValue('checkout');
        expect(useAppStore.getState().snapshot).toBeNull();
      } else {
        await waitFor(() => expect(useAppStore.getState().activeCollectionId).toBe('review'));
        expect(useAppStore.getState().activeScreenshotId).toBe(item.id);
        expect(await screen.findByDisplayValue('Review the checkout')).toBeVisible();
      }
    },
  );

  function createSearchMarkFixture(
    annotations: AnnotationCanvasProps['annotations'] = [
      { id: 'annotation-id', kind: 'text', x: 12, y: 18, zIndex: 0, text: 'Change this copy' },
    ],
  ) {
    const editingSnapshot: ProjectSnapshot = {
      ...snapshot,
      projectRevision: 'project-1',
      project: {
        ...snapshot.project,
        screenshots: [
          {
            id: 'shot',
            collectionId: '001-collection',
            originalFilename: 'screen.png',
            storedFilename: 'screen.png',
            title: 'Screen',
            description: '',
            position: 0,
            createdAt: snapshot.project.createdAt,
            updatedAt: snapshot.project.updatedAt,
            priority: 'medium',
            annotationFile: 'collections/001-collection/annotations/screen.png.json',
            descriptionFile: 'collections/001-collection/descriptions/screen.png.md',
            originalWidth: 100,
            originalHeight: 100,
            includeInExport: true,
          },
        ],
      },
    };
    const secondSnapshot: ProjectSnapshot = {
      ...editingSnapshot,
      projectPath: '/workspace/second-project',
      projectRevision: 'second-1',
      project: {
        ...editingSnapshot.project,
        id: 'second-project',
        name: 'Second project',
        favourite: true,
      },
    };
    const searchProjects = vi.fn<ImnotaBridge['searchProjects']>(async ({ query, scope }) => ({
      query,
      scope: scope ?? 'active',
      truncated: false,
      results: [
        {
          id: 'annotation-result',
          kind: 'annotation',
          title: 'Button label',
          excerpt: 'Change this copy',
          projectName: 'Project',
          collectionName: 'Workspace / Collection 01',
          target: {
            projectPath: snapshot.projectPath,
            projectId: snapshot.project.id,
            collectionId: '001-collection',
            itemId: 'shot',
            annotationId: 'annotation-id',
          },
        },
      ],
    }));
    let release!: () => void;
    const loading = new Promise<void>((resolve) => {
      release = resolve;
    });
    const loadScreenshotContent = vi.fn<ImnotaBridge['loadScreenshotContent']>(async ({ projectPath }) => {
      if (projectPath === snapshot.projectPath) await loading;
      return {
        image: {
          filename: projectPath === snapshot.projectPath ? 'screen.png' : 'second.png',
          dataUrl: '',
          width: 100,
          height: 100,
        },
        annotations: annotations.map((annotation) => ({
          ...annotation,
          text: projectPath === snapshot.projectPath ? 'Change this copy' : 'Other project',
        })),
        description: '',
        contentRevision: 'content-1',
      };
    });
    renderApp({
      listProjects: async () => [
        { ...snapshot.project, projectPath: snapshot.projectPath },
        { ...secondSnapshot.project, projectPath: secondSnapshot.projectPath },
      ],
      searchProjects,
      loadProject: async (projectPath) =>
        projectPath === secondSnapshot.projectPath ? secondSnapshot : editingSnapshot,
      loadScreenshotContent,
    });
    const canvas = () => annotationCanvasSpy.mock.lastCall?.[0] as AnnotationCanvasProps;

    async function openSearch(trigger = 'library-full-search', initialLoads = 1) {
      const searchButton = await screen.findByTestId(trigger);
      // Opening awaits save completion. Flush that action and its effects before typing:
      // the input can enter the DOM before the dialog's open effect resets its query.
      await act(async () => {
        fireEvent.click(searchButton);
      });
      const searchInput = screen.getByTestId('global-search-input');
      fireEvent.change(searchInput, { target: { value: 'button' } });
      expect(searchInput).toHaveValue('button');
      const result = await screen.findByRole('option', { name: /Button label/ }, { timeout: 3_000 });
      expect(searchProjects).toHaveBeenCalledExactlyOnceWith({ query: 'button', scope: 'active', limit: 50 });
      fireEvent.click(result);

      await waitFor(() => expect(loadScreenshotContent).toHaveBeenCalledTimes(initialLoads));
      expect(annotationCanvasSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ revealAnnotationId: 'annotation-id' }),
      );
      expect(canvas()).toMatchObject({ selectedId: null, revealAnnotationId: null });
      expect(screen.queryByText(/annotation is no longer available/i)).toBeNull();
    }

    async function finishLoading(expectedLoads: number) {
      await act(async () => release());
      await waitFor(() => expect(canvas().image?.filename).toBe('screen.png'));
      expect(loadScreenshotContent).toHaveBeenCalledTimes(expectedLoads);
    }

    function expectSelectedMark() {
      expect(canvas()).toMatchObject({
        selectedId: 'annotation-id',
        revealAnnotationId: 'annotation-id',
        annotations: [expect.objectContaining({ id: 'annotation-id', text: 'Change this copy' })],
      });
    }

    function selectMarkAgain() {
      act(() => canvas().onSelect(null));
      expect(canvas().selectedId).toBeNull();
      act(() => canvas().onSelect('annotation-id'));
      expect(canvas()).toMatchObject({ selectedId: 'annotation-id', revealAnnotationId: null });
    }

    async function navigateAway(expectedLoads: number) {
      fireEvent.click(screen.getByRole('button', { name: /^Projects/ }));
      fireEvent.click(await screen.findByRole('button', { name: /^Second project/ }));
      await waitFor(() =>
        expect(useAppStore.getState().snapshot?.projectPath).toBe(secondSnapshot.projectPath),
      );
      await waitFor(() => expect(canvas().image?.filename).toBe('second.png'));
      await act(async () => release());
      expect(loadScreenshotContent).toHaveBeenCalledTimes(expectedLoads + 1);
      expect(screen.queryByText(/annotation is no longer available/i)).toBeNull();
      await waitFor(() =>
        expect(annotationCanvasSpy).toHaveBeenLastCalledWith(
          expect.objectContaining({ selectedId: null, revealAnnotationId: null }),
        ),
      );
    }

    return {
      canvas,
      loadScreenshotContent,
      openSearch,
      finishLoading,
      expectSelectedMark,
      selectMarkAgain,
      navigateAway,
    };
  }

  it('resolves a search mark after loading (present)', async () => {
    const mark = createSearchMarkFixture();
    await mark.openSearch();
    await mark.finishLoading(1);
    mark.expectSelectedMark();
    mark.selectMarkAgain();
    await mark.navigateAway(1);
  });

  it('resolves a search mark after loading (removed)', async () => {
    const mark = createSearchMarkFixture([]);
    await mark.openSearch();
    await mark.finishLoading(1);
    expect(await screen.findByText(/annotation is no longer available/i)).toBeVisible();
    expect(mark.canvas()).toMatchObject({ selectedId: null, revealAnnotationId: null });
  });

  it('resolves a search mark after loading (navigated)', async () => {
    const mark = createSearchMarkFixture();
    await mark.openSearch();
    await mark.navigateAway(1);
  });

  it('resolves a search mark after loading (retry)', async () => {
    const mark = createSearchMarkFixture();
    mark.loadScreenshotContent.mockRejectedValueOnce(new Error('Load failed'));
    await mark.openSearch();
    await waitFor(() => expect(mark.canvas().loadFailed).toBe(true));
    expect(screen.queryByText(/annotation is no longer available/i)).toBeNull();
    act(() => mark.canvas().onRetryLoad!());
    await waitFor(() => expect(mark.loadScreenshotContent).toHaveBeenCalledTimes(2));
    await mark.finishLoading(2);
    mark.expectSelectedMark();
    mark.selectMarkAgain();
    await mark.navigateAway(2);
  });

  it('resolves a search mark after loading (same IDs)', async () => {
    const mark = createSearchMarkFixture();
    fireEvent.click(await screen.findByTitle('Second project'));
    await waitFor(() => expect(mark.canvas().image?.filename).toBe('second.png'));
    expect(mark.canvas().annotations).toMatchObject([{ id: 'annotation-id', text: 'Other project' }]);
    annotationCanvasSpy.mockClear();
    await mark.openSearch('search-trigger', 2);
    await mark.finishLoading(2);
    mark.expectSelectedMark();
  });

  it('uses full-content search from the library and scopes it to the current project list', async () => {
    renderApp();
    fireEvent.click(await screen.findByTestId('library-full-search'));
    await screen.findByTestId('global-search-input');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Active' })).toHaveAttribute('aria-pressed', 'true'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    await screen.findByRole('heading', { name: 'Archived', level: 1 });
    fireEvent.click(screen.getByTestId('library-full-search'));
    await screen.findByTestId('global-search-input');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Archive' })).toHaveAttribute('aria-pressed', 'true'),
    );
  });

  it('opens search from Settings with Ctrl+F and clears a stale query', async () => {
    renderApp();
    await screen.findByRole('button', { name: 'Settings' });
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    useAppStore.getState().set({ search: 'stale query' });
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    const search = await screen.findByTestId('global-search-input');
    await waitFor(() => expect(search).toHaveFocus());
    expect(search).toHaveValue('');
  });

  it('opens global search from Recent without changing the active library filter', async () => {
    renderApp();
    await screen.findByRole('button', { name: 'View all recent' });
    fireEvent.click(screen.getByRole('button', { name: 'View all recent' }));
    const search = await screen.findByRole('textbox', { name: 'Filter recent collections' });
    fireEvent.change(search, { target: { value: 'recent filter' } });
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    await screen.findByTestId('global-search-input');
    expect(useAppStore.getState().view).toBe('recent');
    expect(search).toHaveValue('recent filter');
  });

  it('shows a structured content result and opens its exact item', async () => {
    const text = {
      kind: 'text' as const,
      id: 'second-text',
      collectionId: 'archived',
      position: 1,
      includeInExport: false,
      markdownFilename: 'second.md',
      createdAt: 'now',
      updatedAt: 'now',
    };
    const destination: ProjectSnapshot = {
      ...snapshot,
      project: {
        ...snapshot.project,
        schemaVersion: 4,
        favourite: true,
        status: 'archived',
        collections: [
          ...snapshot.project.collections,
          { ...snapshot.project.collections[0], id: 'archived', name: 'Archived collection', archived: true },
        ],
        contentItems: [{ ...text, id: 'first-text', position: 0, markdownFilename: 'first.md' }, text],
      },
    };
    const loadProject = vi.fn(async () => destination);
    const found: ContentSearchResult = {
      projectPath: destination.projectPath,
      projectId: destination.project.id,
      projectName: destination.project.name,
      collectionId: 'archived',
      collectionName: 'Archived collection',
      itemId: text.id,
      kind: 'text',
      label: 'Found Markdown',
      matchSource: 'markdown',
      excerpt: 'Matching context.',
    };
    renderApp({
      searchContent: async () => ({ results: [found], warnings: [], totalMatches: 1 }),
      loadProject,
      loadContentItem: async () => ({
        item: text,
        markdown: 'A matching context far beyond the preview.',
        contentRevision: 'a'.repeat(64),
      }),
    });
    const search = await screen.findByRole('textbox', { name: 'Search projects' });
    fireEvent.change(search, { target: { value: 'context' } });
    const result = await screen.findByRole('button', { name: /Found Markdown.*Matching context/i });
    expect(screen.getByText('Projects and content')).toBeVisible();
    fireEvent.click(result);
    await waitFor(() => expect(loadProject).toHaveBeenCalledWith(snapshot.projectPath));
    const editor = await screen.findByRole('textbox', { name: 'Markdown' });
    await waitFor(() => expect(editor).toHaveFocus());
    expect(useAppStore.getState().activeCollectionId).toBe('archived');
    expect(useAppStore.getState().activeScreenshotId).toBe(text.id);
    expect(useAppStore.getState().snapshot?.project).toEqual(destination.project);
    await waitFor(() => expect((editor as HTMLTextAreaElement).selectionStart).toBe(11));
  });

  it.each(['resolve', 'reject'] as const)(
    'keeps the newest search navigation when an earlier load later %ss',
    async (completion) => {
      const second: ProjectSnapshot = {
        ...snapshot,
        projectPath: '/workspace/second',
        project: { ...snapshot.project, id: 'second', name: 'Second project' },
      };
      const found = (target: ProjectSnapshot): ContentSearchResult => ({
        projectPath: target.projectPath,
        projectId: target.project.id,
        projectName: target.project.name,
        kind: 'collection',
        collectionId: target.project.collections[0].id,
        label: target.project.name,
        collectionName: target.project.collections[0].name,
        matchSource: 'context',
      });
      let resolveFirst!: (value: ProjectSnapshot) => void;
      let rejectFirst!: (error: Error) => void;
      let resolveSecond!: (value: ProjectSnapshot) => void;
      const firstLoad = new Promise<ProjectSnapshot>((yes, no) => {
        resolveFirst = yes;
        rejectFirst = no;
      });
      const secondLoad = new Promise<ProjectSnapshot>((yes) => {
        resolveSecond = yes;
      });
      const loadProject = vi.fn((projectPath: string) =>
        projectPath === snapshot.projectPath ? firstLoad : secondLoad,
      );
      renderApp({
        searchContent: async () => ({
          results: [found(snapshot), found(second)],
          warnings: [],
          totalMatches: 2,
        }),
        loadProject,
      });
      fireEvent.change(await screen.findByRole('textbox', { name: 'Search projects' }), {
        target: { value: 'context' },
      });
      const first = await screen.findByRole('button', { name: /^Project Project/ });
      fireEvent.click(first);
      await waitFor(() => expect(loadProject).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: /Second project.*matched context/ }));
      await waitFor(() => expect(loadProject).toHaveBeenCalledTimes(2));
      await act(async () => resolveSecond(second));
      await waitFor(() => expect(useAppStore.getState().snapshot?.project.id).toBe('second'));
      await act(async () =>
        completion === 'resolve' ? resolveFirst(snapshot) : rejectFirst(new Error('old load failed')),
      );
      expect(useAppStore.getState().snapshot?.project.id).toBe('second');
      expect(screen.queryByText('old load failed')).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Collection' })).toHaveFocus());
    },
  );

  it.each(['project identity', 'missing item'])(
    'rejects %s without applying a search selection',
    async (invalid) => {
      const item = {
        id: 'removed',
        kind: 'text' as const,
        collectionId: '001-collection',
        position: 0,
        includeInExport: true,
        createdAt: 'now',
        updatedAt: 'now',
        markdownFilename: 'text.md',
      };
      const found: ContentSearchResult = {
        projectPath: snapshot.projectPath,
        projectId: invalid === 'project identity' ? 'original-id' : snapshot.project.id,
        projectName: 'Old project',
        collectionId: '001-collection',
        itemId: 'removed',
        kind: 'text',
        label: 'Old item',
        matchSource: 'markdown',
      };
      renderApp({
        searchContent: async () => ({ results: [found], warnings: [], totalMatches: 1 }),
        loadContentItem: async () => ({ item, markdown: '', contentRevision: 'content-1' }),
        loadProject: async () => ({
          ...snapshot,
          project: {
            ...snapshot.project,
            contentItems: invalid === 'project identity' ? [item] : [],
          },
        }),
      });
      fireEvent.change(await screen.findByRole('textbox', { name: 'Search projects' }), {
        target: { value: 'old' },
      });
      fireEvent.click(await screen.findByRole('button', { name: /Old item/ }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This search result changed or is no longer available',
      );
      expect(useAppStore.getState().snapshot).toBeNull();
      expect(useAppStore.getState().activeScreenshotId).toBeNull();
    },
  );
});

it('returns to the library query after opening a content result, then reopens it with Forward', async () => {
  const found: ContentSearchResult = {
    projectPath: snapshot.projectPath,
    projectId: snapshot.project.id,
    projectName: 'Project',
    collectionId: '001-collection',
    kind: 'collection',
    label: 'Search destination',
    matchSource: 'context',
  };
  renderApp({
    searchContent: async () => ({ results: [found], warnings: [], totalMatches: 1 }),
    loadProject: async () => snapshot,
  });
  fireEvent.change(await screen.findByRole('textbox', { name: 'Search projects' }), {
    target: { value: 'context phrase' },
  });
  fireEvent.click(await screen.findByRole('button', { name: /Search destination/ }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workspace'));
  expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(await screen.findByRole('textbox', { name: 'Search projects' })).toHaveValue('context phrase');
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workspace'));
  expect(useAppStore.getState().activeCollectionId).toBe('001-collection');
});
