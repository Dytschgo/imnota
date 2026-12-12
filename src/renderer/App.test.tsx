import { COMMITTED_WRITE_WARNING, RESTORE_CONFIRMATION_FAILURE } from '../shared/write-outcome';
import { reloadWindow, setReloadProtection } from './app/reload-guard';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Profiler, type ProfilerOnRenderCallback } from 'react';
import type { ImnotaBridge, ProjectSnapshot } from '../shared/types';
import type { ContentSearchResult } from '../shared/content-search';
import type { ProjectWatchEvent, WorkflowBridge } from '../shared/workflow-bridge';
import { DEFAULT_PREFERENCE_SETTINGS } from '../shared/preferences';
import { CANVAS_COMMAND_EVENT, type CanvasCommand } from './canvas/commands';
import type { AnnotationCanvasProps } from './components/AnnotationCanvas';
import { useAppStore } from './store';
import { SettingsView } from './settings/SettingsView';
import { OnboardingDemo } from './app/lazy-surfaces';
import App, { CollectionControls, TOAST_ACTION_MS, TOAST_STATUS_MS, userFacingErrorMessage } from './App';

// These tests exercise navigation and the real note editor; canvas rendering is covered by Electron smoke.
const annotationCanvasSpy = vi.hoisted(() => vi.fn());
const navigatorPlatformDescriptor = Object.getOwnPropertyDescriptor(navigator, 'platform');
vi.mock('./components/AnnotationCanvas', () => ({
  AnnotationCanvas: (props: unknown) => {
    annotationCanvasSpy(props);
    return null;
  },
}));

afterEach(() => {
  cleanup();
  setReloadProtection(null);
  annotationCanvasSpy.mockClear();
  useAppStore.setState({
    snapshot: null,
    activeCollectionId: '001-collection',
    activeScreenshotId: null,
    view: 'projects',
    search: '',
    rightPanelOpen: true,
    recentCollections: [],
  });
  if (navigatorPlatformDescriptor) Object.defineProperty(navigator, 'platform', navigatorPlatformDescriptor);
});

const snapshot: ProjectSnapshot = {
  projectPath: '/workspace/project',
  thumbnails: {},
  recoveryFound: false,
  project: {
    schemaVersion: 3,
    id: 'project-id',
    name: 'Project',
    description: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'active',
    favourite: false,
    collections: [
      {
        id: '001-collection',
        name: 'Workspace / Collection 01',
        archived: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        overallContext: '',
      },
    ],
    screenshots: [],
    exportPreferences: {
      includeOriginalScreenshots: true,
      includeAnnotationMetadata: true,
      template: 'default',
    },
  },
};

/** Open the collection rail's Add menu and return one of its items. */
function addMenuItem(name: RegExp): HTMLElement {
  fireEvent.click(screen.getByTestId('add-item-trigger'));
  return screen.getByRole('menuitem', { name });
}

/** Choose a delay beside Take screenshot, then take it. */
function takeDelayedScreenshot(seconds: 3 | 5): void {
  fireEvent.click(screen.getByTestId('add-item-trigger'));
  fireEvent.click(screen.getByRole('menuitemradio', { name: `Capture after ${seconds} seconds` }));
  fireEvent.click(screen.getByTestId('add-item-capture'));
}

function pasteFromAddMenu(): void {
  fireEvent.click(addMenuItem(/^Paste from clipboard/));
}

describe('feedback controls', () => {
  let changeViewport: (narrow: boolean) => void;
  function renderApp(
    overrides: Partial<ImnotaBridge & WorkflowBridge> = {},
    narrowViewport = false,
    { resumeRecent = false, onRender }: { resumeRecent?: boolean; onRender?: ProfilerOnRenderCallback } = {},
  ) {
    // Launch resumes the most recent project unless a saved session names another page.
    // Most tests start from the Library, so they save that page first.
    if (!resumeRecent && !localStorage.getItem('imnota:last-session'))
      localStorage.setItem(
        'imnota:last-session',
        JSON.stringify({
          workspacePath: '/workspace',
          view: 'projects',
          projectPath: null,
          collectionId: '001-collection',
          itemId: null,
          search: '',
          savedAt: new Date().toISOString(),
        }),
      );
    window.imnota = {
      getSettings: async () => ({
        ...useAppStore.getState().settings,
        workspacePath: '/workspace',
      }),
      listProjects: vi.fn(async () => []),
      onUpdateStatus: () => () => {},
      getUpdateStatus: async () => ({ state: 'idle' as const }),
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: DEFAULT_PREFERENCE_SETTINGS,
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      setPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: DEFAULT_PREFERENCE_SETTINGS,
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      getNativePerformanceProfile: async () => ({
        ok: true,
        value: {
          platform: 'windows',
          performanceClass: 'standard',
          reducedEffectsRecommended: false,
          reasons: [],
        },
      }),
      getNativeCapabilities: async () => ({
        ok: true,
        value: { fileClipboard: true, globalCaptureShortcutRegistered: true },
      }),
      raiseMainWindow: async () => ({ ok: true as const, value: undefined }),
      onRegionCaptureHotkey: () => () => {},
      onCaptureTray: () => () => {},
      captureRendererReady: async () => ({ ok: true as const, value: undefined }),
      commitBufferedCapture: async () => ({
        ok: true as const,
        value: { snapshot, screenshotId: 'shot' },
      }),
      discardBufferedCapture: async () => ({ ok: true as const, value: undefined }),
      startProjectWatch: async ({ projectPath }: { projectPath: string }) => ({
        ok: true,
        value: { watchId: 'watch', projectPath, projectRevision: 'project-1' },
      }),
      stopProjectWatch: async () => ({ ok: true, value: undefined }),
      onProjectWatchEvent: () => () => {},
      saveProjectCompareAndSwap: async ({ project }: { project: ProjectSnapshot['project'] }) => ({
        ok: true,
        value: { snapshot: { ...snapshot, project }, projectRevision: 'project-2' },
      }),
      reloadWatchedProject: async () => ({ ok: true, value: { snapshot, projectRevision: 'project-2' } }),
      ...overrides,
    } as unknown as ImnotaBridge;
    const viewportListeners = new Set<() => void>();
    const viewport = {
      matches: narrowViewport,
      addEventListener: (_event: string, callback: () => void) => viewportListeners.add(callback),
      removeEventListener: (_event: string, callback: () => void) => viewportListeners.delete(callback),
    };
    changeViewport = (narrow) => {
      viewport.matches = narrow;
      viewportListeners.forEach((callback) => callback());
    };
    window.matchMedia = vi.fn((query) =>
      query === '(max-width: 950px)'
        ? viewport
        : {
            matches: false,
            addEventListener() {},
            removeEventListener() {},
          },
    ) as unknown as typeof window.matchMedia;
    return render(
      onRender ? (
        <Profiler id="startup" onRender={onRender}>
          <App />
        </Profiler>
      ) : (
        <App />
      ),
    );
  }

  it.each([null, '/tmp/imnota-smoke-fresh'])(
    'settles fresh-profile startup without pin or settings writes (workspace: %s)',
    async (workspacePath) => {
      const previousState = useAppStore.getState();
      const previousStorage = { ...localStorage };
      localStorage.clear();
      useAppStore.setState({
        snapshot: null,
        projects: [],
        recentCollections: [],
        view: 'projects',
        search: '',
        navigationOpen: true,
        settings: { ...previousState.settings, workspacePath: null },
      });
      const getSettings = vi.fn<ImnotaBridge['getSettings']>(async () => ({
        ...previousState.settings,
        workspacePath,
      }));
      const listProjects = vi.fn<ImnotaBridge['listProjects']>(async () => []);
      const getPreferenceSettings = vi.fn<ImnotaBridge['getPreferenceSettings']>(async () => ({
        ok: true,
        value: {
          settings: DEFAULT_PREFERENCE_SETTINGS,
          profile: { settingsFileExists: false, migratedFromLegacyProfile: false },
        },
      }));
      const idleProjectCalls = {
        loadProject: vi.fn<ImnotaBridge['loadProject']>(),
        startProjectWatch: vi.fn<ImnotaBridge['startProjectWatch']>(),
        onProjectWatchEvent: vi.fn<ImnotaBridge['onProjectWatchEvent']>(),
        reloadWatchedProject: vi.fn<ImnotaBridge['reloadWatchedProject']>(),
        updateProjectMetadata: vi.fn<ImnotaBridge['updateProjectMetadata']>(),
        saveProject: vi.fn<ImnotaBridge['saveProject']>(),
        saveProjectCompareAndSwap: vi.fn<ImnotaBridge['saveProjectCompareAndSwap']>(),
        saveScreenshotContent: vi.fn<ImnotaBridge['saveScreenshotContent']>(),
        setSettings: vi.fn<ImnotaBridge['setSettings']>(),
        setPreferenceSettings: vi.fn<ImnotaBridge['setPreferenceSettings']>(),
      };
      const onRender = vi.fn<ProfilerOnRenderCallback>(() => {
        // Fail at the render boundary rather than letting an effect loop run until the test deadline.
        if (onRender.mock.calls.length > 100)
          throw new Error('Fresh-profile startup exceeded 100 commits; possible render/effect loop.');
      });
      let view!: ReturnType<typeof renderApp>;
      // Onboarding is a separate chunk; load it first so fake timers cannot hold its first render.
      await OnboardingDemo.preload();
      vi.useFakeTimers();
      try {
        await act(async () => {
          view = renderApp(
            {
              getSettings,
              listProjects,
              getPreferenceSettings,
              getNativePerformanceProfile: async () => ({
                ok: true,
                value: {
                  platform: 'linux',
                  performanceClass: 'standard',
                  reducedEffectsRecommended: false,
                  reasons: [],
                },
              }),
              ...idleProjectCalls,
            },
            false,
            { resumeRecent: true, onRender },
          );
        });
        expect(screen.getByText(/Pin a project from Recent/)).toBeInTheDocument();
        expect(screen.getByText('No recently opened collections.')).toBeInTheDocument();
        if (workspacePath) {
          expect(document.querySelector('.library')).toBeInTheDocument();
          expect(screen.getByText('Your project library is empty')).toBeInTheDocument();
          expect(screen.getByTestId('onboarding-dialog')).toBeInTheDocument();
        } else {
          expect(screen.getByRole('button', { name: 'Choose workspace' })).toBeInTheDocument();
        }
        // Drain scheduled work once; this advances virtual time without sleeps or retrying assertions.
        await act(async () => {
          await vi.runOnlyPendingTimersAsync();
        });
        await act(async () => {
          view.rerender(
            <Profiler id="startup" onRender={onRender}>
              <App />
            </Profiler>,
          );
        });
        await act(async () => {
          await vi.runOnlyPendingTimersAsync();
        });
        expect(screen.getByText(/Pin a project from Recent/)).toBeInTheDocument();
        expect(screen.getByText('No recently opened collections.')).toBeInTheDocument();
        expect(useAppStore.getState().settings.workspacePath).toBe(workspacePath);
        expect(getSettings).toHaveBeenCalledOnce();
        expect(getPreferenceSettings).toHaveBeenCalledOnce();
        expect(listProjects).toHaveBeenCalledTimes(workspacePath ? 1 : 0);
        for (const call of Object.values(idleProjectCalls)) expect(call).not.toHaveBeenCalled();
        expect(localStorage.getItem('imnota:sidenav-disclosures')).toBeNull();
        expect(useAppStore.getState().snapshot).toBeNull();
      } finally {
        cleanup();
        vi.useRealTimers();
        useAppStore.setState(previousState);
        localStorage.clear();
        for (const [key, value] of Object.entries(previousStorage)) localStorage.setItem(key, value);
      }
    },
  );

  async function renderEditingProject(
    overrides: Partial<ImnotaBridge & WorkflowBridge> = {},
    narrowViewport = false,
  ) {
    const editingSnapshot: ProjectSnapshot = {
      ...snapshot,
      project: {
        ...snapshot.project,
        screenshots: [
          {
            id: 'shot',
            collectionId: '001-collection',
            originalFilename: 'screen.png',
            storedFilename: 'screen.png',
            title: 'Screen',
            description: 'Original note',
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
    const save = vi.fn<ImnotaBridge['saveScreenshotContent']>(async (input) => ({
      project: {
        ...editingSnapshot.project,
        screenshots: editingSnapshot.project.screenshots.map((shot) =>
          shot.id === input.screenshot.id ? input.screenshot : shot,
        ),
      },
      savedScreenshotId: input.screenshot.id,
      conflictCreated: false,
      contentRevision: 'b'.repeat(64),
      projectRevision: 'project-content-2',
      projectRevisionTransition: { before: 'next', after: 'project-content-2' },
    }));
    renderApp(
      {
        saveScreenshotContent: save,
        loadScreenshotContent: async () => ({
          image: { filename: 'screen.png', dataUrl: '', width: 100, height: 100 },
          annotations: [],
          description: 'Original note',
          contentRevision: 'a'.repeat(64),
        }),
        ...overrides,
      },
      narrowViewport,
    );
    await screen.findByTestId('library-full-search');
    act(() => useAppStore.getState().setProject(editingSnapshot));
    const note = await screen.findByRole('textbox', { name: 'Description' });
    await waitFor(() => expect(note).toHaveValue('Original note'));
    return { save, note, editingSnapshot };
  }

  it('shows prompt-open failures once in the sharing dialog without an App error toast', async () => {
    const loadScreenshotContent = vi.fn<ImnotaBridge['loadScreenshotContent']>(async () => ({
      image: { filename: 'screen.png', dataUrl: '', width: 100, height: 100 },
      annotations: [],
      description: 'Original note',
      contentRevision: 'a'.repeat(64),
    }));
    await renderEditingProject({ loadScreenshotContent });
    loadScreenshotContent.mockRejectedValue(new Error('IPC rejected D:/private/screenshot.png'));
    fireEvent.click(screen.getByTestId('share-prompt-bundles'));
    // The eager loading shell is replaced when the dialog chunk resolves. Observe
    // the error from the document, then assert its owner in the current dialog.
    const alert = await screen.findByRole('alert');
    const dialog = screen.getByRole('dialog', { name: 'Share bundles' });
    expect(within(dialog).getByRole('alert')).toBe(alert);
    expect(alert).toHaveTextContent('Rebuild bundles');
    expect(screen.queryByTestId('error-toast')).not.toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Rebuild bundles' })).toBeEnabled();
  });

  it('keeps prompt shortcut failures in the App toast when the sharing dialog is closed', async () => {
    const loadScreenshotContent = vi.fn<ImnotaBridge['loadScreenshotContent']>(async () => ({
      image: { filename: 'screen.png', dataUrl: '', width: 100, height: 100 },
      annotations: [],
      description: 'Original note',
      contentRevision: 'a'.repeat(64),
    }));
    await renderEditingProject({ loadScreenshotContent });
    loadScreenshotContent.mockRejectedValue(new Error('IPC rejected D:/private/screenshot.png'));
    fireEvent.keyDown(window, { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true });
    expect(await screen.findByTestId('error-toast')).toHaveTextContent('Rebuild bundles');
    expect(screen.queryByRole('dialog', { name: 'Share bundles' })).not.toBeInTheDocument();
  });

  it('switches between all, favourite and archived projects from the Library filter', async () => {
    renderApp({
      listProjects: async () => [
        { ...snapshot.project, projectPath: snapshot.projectPath, name: 'Loved', favourite: true },
        {
          ...snapshot.project,
          id: 'old',
          projectPath: '/workspace/old',
          name: 'Old',
          status: 'archived' as const,
        },
      ],
    });
    const filter = within(await screen.findByRole('group', { name: 'Show projects' }));
    expect(filter.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(filter.getByRole('button', { name: 'Archived' }));
    expect(await screen.findByRole('heading', { name: 'Archived projects' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Old/ })).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Show projects' })).getByRole('button', {
        name: 'Favourites',
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Favourite projects' })).toBeInTheDocument();
    const library = within(document.querySelector<HTMLElement>('.library')!);
    expect(library.getByRole('button', { name: /^Loved/ })).toBeInTheDocument();
    expect(library.queryByRole('button', { name: /^Old/ })).not.toBeInTheDocument();
  });

  it('shows archived projects and archived collections as two groups under the Archived filter', async () => {
    const openCollection = (id: string, name: string, archived: boolean) => ({
      ...snapshot.project.collections[0],
      id,
      name,
      archived,
    });
    renderApp({
      listProjects: async () => [
        {
          ...snapshot.project,
          projectPath: snapshot.projectPath,
          name: 'Active project',
          collections: [
            openCollection('live', 'Live review', false),
            openCollection('done', 'Old review', true),
          ],
        },
        {
          ...snapshot.project,
          id: 'old',
          projectPath: '/workspace/old',
          name: 'Old',
          status: 'archived' as const,
          collections: [openCollection('inside', 'Inside archived project', true)],
        },
      ],
    });
    // Archived collections stay out of the active views.
    await screen.findByRole('group', { name: 'Show projects' });
    expect(screen.queryByRole('heading', { name: 'Archived collections' })).not.toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Show projects' })).getByRole('button', { name: 'Archived' }),
    );
    const projectsGroup = within(await screen.findByRole('group', { name: 'Archived projects' }));
    expect(projectsGroup.getByRole('button', { name: /^Old/ })).toBeInTheDocument();
    expect(projectsGroup.queryByText('Active project')).not.toBeInTheDocument();
    const collectionsGroup = within(screen.getByRole('group', { name: 'Archived collections' }));
    const row = collectionsGroup.getByRole('button', { name: /Old review/ });
    expect(row).toHaveTextContent('Active project');
    expect(collectionsGroup.queryByText('Live review')).not.toBeInTheDocument();
    // A collection of an archived project is covered by its project row, not listed twice.
    expect(collectionsGroup.queryByText('Inside archived project')).not.toBeInTheDocument();
  });

  it('resumes the most recent project when no session page is saved', async () => {
    localStorage.removeItem('imnota:last-session');
    const loadProject = vi.fn(async () => snapshot);
    renderApp(
      {
        listProjects: async () => [
          { ...snapshot.project, projectPath: snapshot.projectPath, icon: 'target' },
        ],
        loadProject,
      },
      false,
      { resumeRecent: true },
    );
    await waitFor(() => expect(loadProject).toHaveBeenCalledWith(snapshot.projectPath));
    expect(screen.queryByTestId('library-full-search')).not.toBeInTheDocument();
  });

  it('restores a settings checkpoint instead of the most recent project', async () => {
    localStorage.setItem(
      'imnota:last-session',
      JSON.stringify({
        workspacePath: '/workspace',
        view: 'settings',
        projectPath: null,
        collectionId: '001-collection',
        itemId: null,
        search: 'saved search',
        savedAt: new Date().toISOString(),
      }),
    );
    renderApp();
    await screen.findByTestId('settings-view');
    expect(useAppStore.getState().search).toBe('saved search');
    expect(localStorage.getItem('imnota:last-session')).toBeNull();
  });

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

  it.each([false, true])(
    'uses workspace labels consistently with an unvisited archived collision: %s',
    async (collision) => {
      const current = structuredClone(snapshot);
      current.projectPath = 'C:/Work/Imnota/imnota-feedback';
      current.project.name = 'Imnota Feedback';
      current.project.favourite = true;
      current.project.collections[0]!.name = 'Imnota / Collection 01';
      if (collision)
        current.project.collections.push({
          ...current.project.collections[0]!,
          id: 'archived',
          name: 'Collection 01',
          archived: true,
        });
      const label = collision ? 'Imnota / Collection 01' : 'Collection 01';
      const original = structuredClone(current.project);
      useAppStore.setState({
        recentCollections: [
          {
            projectPath: current.projectPath,
            collectionId: '001-collection',
            openedAt: '2026-01-01',
          },
        ],
      });
      renderApp({
        listProjects: async () => [{ ...current.project, projectPath: current.projectPath }],
        loadProject: async () => current,
      });
      await screen.findByTestId('library-full-search');
      act(() => useAppStore.getState().setProject(current));
      expect(document.querySelector('.crumb-current')).toHaveTextContent(label);
      expect(screen.getByTestId('collection-picker')).toHaveTextContent(label);
      const recent = within(document.getElementById('quick-access-collections')!);
      // The row's pin button also names the project, so match the collection row by its label.
      expect(recent.getByTitle(label)).toHaveAccessibleName(expect.stringContaining('Imnota Feedback'));
      fireEvent.click(screen.getByTestId('collection-picker'));
      expect(
        within(screen.getByRole('menu', { name: 'Collections' })).getByRole('menuitemradio', {
          name: label,
        }),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('menuitem', { name: `Rename ${label}` }));
      expect(screen.getByDisplayValue('Imnota / Collection 01')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: 'View all recent' }));
      await screen.findByRole('heading', { name: 'Recent collections' });
      const row = document.querySelector('.library .project-row')!;
      expect(row.querySelector('strong')).toHaveTextContent(label);
      expect(row).toHaveAttribute('title', label);
      expect(current.project).toEqual(original);
    },
  );

  it('updates quick collections immediately after archiving and restoring in the picker', async () => {
    let current = structuredClone(snapshot);
    current.project.favourite = true;
    const listProjects = vi.fn(async () => [
      { ...snapshot.project, favourite: true, projectPath: snapshot.projectPath },
    ]);
    useAppStore.setState({
      recentCollections: [
        { projectPath: current.projectPath, collectionId: '001-collection', openedAt: '2026-01-01' },
      ],
    });
    renderApp({
      listProjects,
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: current, projectRevision: 'project-edited' },
      }),
      editCollection: async ({ action }) => {
        current = structuredClone(current);
        current.project.collections[0]!.archived = action === 'archive';
        return current;
      },
    });
    await screen.findByTestId('library-full-search');
    act(() => useAppStore.getState().setProject(current));
    const recent = within(document.getElementById('quick-access-collections')!);
    expect(recent.getByRole('button', { name: /Collection 01/ })).toBeVisible();
    fireEvent.click(screen.getByTestId('collection-picker'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive Collection 01' }));
    await waitFor(() => expect(useAppStore.getState().snapshot?.project.collections[0]?.archived).toBe(true));
    await waitFor(() =>
      expect(recent.queryByRole('button', { name: /Collection 01/ })).not.toBeInTheDocument(),
    );
    expect(useAppStore.getState().recentCollections).toHaveLength(1);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore Collection 01' }));
    await waitFor(() =>
      expect(useAppStore.getState().snapshot?.project.collections[0]?.archived).toBe(false),
    );
    await waitFor(() => expect(recent.getByRole('button', { name: /Collection 01/ })).toBeVisible());
    expect(listProjects).toHaveBeenCalledTimes(1);
  });

  it('opens a collection from the full Recent page and records only a successful visit', async () => {
    const second = { ...snapshot.project.collections[0], id: 'second', name: 'Review two' };
    const project = { ...snapshot.project, collections: [...snapshot.project.collections, second] };
    const loadProject = vi.fn(async () => ({ ...snapshot, project }));
    useAppStore.setState({
      recentCollections: [
        { projectPath: snapshot.projectPath, collectionId: second.id, openedAt: '2026-01-01' },
      ],
    });
    renderApp({ listProjects: async () => [{ ...project, projectPath: snapshot.projectPath }], loadProject });
    await screen.findByTestId('library-full-search');
    fireEvent.click(screen.getByRole('button', { name: 'View all recent' }));
    await screen.findByRole('heading', { name: 'Recent collections' });
    const row = document.querySelector<HTMLButtonElement>('.library .project-row')!;
    expect(row).toHaveTextContent('Review two');
    fireEvent.click(row);
    await waitFor(() => expect(useAppStore.getState().activeCollectionId).toBe('second'));
    expect(useAppStore.getState().recentCollections).toHaveLength(1);
    expect(useAppStore.getState().recentCollections[0].openedAt).not.toBe('2026-01-01');
  });

  it('keeps the previous history when a recent collection cannot be opened', async () => {
    const history = [
      { projectPath: snapshot.projectPath, collectionId: '001-collection', openedAt: '2026-01-01' },
    ];
    useAppStore.setState({ recentCollections: history });
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
      loadProject: async () => {
        throw new Error('Project moved');
      },
    });
    await screen.findByTestId('library-full-search');
    fireEvent.click(screen.getByRole('button', { name: 'View all recent' }));
    await screen.findByRole('heading', { name: 'Recent collections' });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.library .project-row')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Project moved');
    expect(useAppStore.getState().recentCollections).toEqual(history);
  });

  it('uses navigation shortcuts without intercepting typing in search', async () => {
    renderApp();
    await screen.findByTestId('library-full-search');
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', ctrlKey: true });
    await screen.findByRole('heading', { name: 'Recent collections' });
    const input = screen.getByRole('textbox', { name: 'Filter recent collections' });
    fireEvent.keyDown(input, { key: '3', code: 'Digit3', ctrlKey: true });
    expect(useAppStore.getState().view).toBe('recent');
  });

  it.each(['text', 'drawing'] as const)('cancels then confirms %s deletion once in the app', async (kind) => {
    const text = {
      id: 'text',
      kind: 'text' as const,
      collectionId: '001-collection',
      position: 0,
      includeInExport: true,
      createdAt: 'now',
      updatedAt: 'now',
      markdownFilename: 'text.md',
    };
    const drawing = {
      id: 'drawing',
      kind: 'drawing' as const,
      collectionId: '001-collection',
      position: 1,
      includeInExport: true,
      createdAt: 'now',
      updatedAt: 'now',
      title: 'Diagram',
      sourceFilename: 'drawing.excalidraw',
      imageFilename: 'drawing.png',
      originalWidth: 100,
      originalHeight: 100,
    };
    let persisted: ProjectSnapshot = {
      ...snapshot,
      project: { ...snapshot.project, schemaVersion: 4, contentItems: [text, drawing] },
    };
    const deleteContentItem = vi.fn<ImnotaBridge['deleteContentItem']>(async ({ itemId }) => {
      persisted = {
        ...persisted,
        project: {
          ...persisted.project,
          contentItems: persisted.project.contentItems!.filter((item) => item.id !== itemId),
        },
      };
      return { snapshot: persisted, undoToken: 'undo' };
    });
    renderApp({
      loadContentItem: async () => ({ item: text, markdown: 'Original', contentRevision: 'revision' }),
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted, projectRevision: 'updated' },
      }),
      deleteContentItem,
    });
    await screen.findByTestId('library-full-search');
    act(() => {
      useAppStore.getState().setProject(persisted);
      useAppStore.setState((state) => ({ settings: { ...state.settings, confirmBeforeDeletion: true } }));
    });
    await screen.findByRole('textbox', { name: 'Markdown' });
    const label = kind === 'text' ? /^Delete text block:/ : /^Delete drawing:/;
    fireEvent.click(screen.getByRole('button', { name: label }));
    await screen.findByRole('dialog', { name: 'Delete this item?' });
    expect(deleteContentItem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('dialog', { name: 'Delete this item?' })).toBeNull();
    expect(deleteContentItem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: label }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
    await waitFor(() =>
      expect(deleteContentItem).toHaveBeenCalledExactlyOnceWith({
        projectPath: snapshot.projectPath,
        itemId: kind,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete this item?' })).toBeNull());
  });

  it('deletes the conflict copy selected by a preceding text flush, preserving the external original', async () => {
    const text = {
      id: 'text',
      kind: 'text' as const,
      collectionId: '001-collection',
      position: 0,
      includeInExport: true,
      createdAt: 'now',
      updatedAt: 'now',
      markdownFilename: 'text.md',
    };
    const conflict = {
      ...text,
      id: 'text-conflict',
      position: 1,
      includeInExport: false,
      markdownFilename: 'conflict.md',
    };
    let persisted: ProjectSnapshot = {
      ...snapshot,
      project: { ...snapshot.project, schemaVersion: 4, contentItems: [text] },
    };
    const deleteContentItem = vi.fn<ImnotaBridge['deleteContentItem']>(async ({ itemId }) => {
      persisted = {
        ...persisted,
        project: {
          ...persisted.project,
          contentItems: persisted.project.contentItems?.filter((item) => item.id !== itemId),
        },
      };
      return { snapshot: persisted, undoToken: 'undo' };
    });
    renderApp({
      loadContentItem: async ({ itemId }) => ({
        item: itemId === conflict.id ? conflict : text,
        markdown: 'Original',
        contentRevision: 'revision',
      }),
      saveContentItem: async () => {
        persisted = { ...persisted, project: { ...persisted.project, contentItems: [text, conflict] } };
        return {
          snapshot: persisted,
          itemId: conflict.id,
          contentRevision: 'revision-2',
          conflictCreated: true,
        };
      },
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted, projectRevision: 'updated' },
      }),
      deleteContentItem,
    });
    await screen.findByTestId('library-full-search');
    act(() => useAppStore.getState().setProject(persisted));
    const editor = await screen.findByRole('textbox', { name: 'Markdown' });
    fireEvent.change(editor, { target: { value: 'Local edit' } });
    fireEvent.click(screen.getByRole('button', { name: /^Delete text block:/ }));
    expect(await screen.findByRole('dialog', { name: 'Delete this item?' })).toBeInTheDocument();
    act(() => useAppStore.getState().set({ activeScreenshotId: text.id }));
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    await waitFor(() =>
      expect(deleteContentItem).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        itemId: conflict.id,
      }),
    );
    expect(persisted.project.contentItems?.map((item) => item.id)).toEqual([text.id]);
  });

  it('cancels and confirms screenshot deletion when confirmation is enabled', async () => {
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot,
      undoToken: 'undo',
    }));
    await renderEditingProject({ deleteScreenshot });

    fireEvent.click(await screen.findByRole('button', { name: /^Delete screenshot:/ }));
    expect(await screen.findByRole('dialog', { name: 'Delete this screenshot?' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(deleteScreenshot).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^Delete screenshot:/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
    await waitFor(() =>
      expect(deleteScreenshot).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        screenshotId: 'shot',
      }),
    );
  });

  it('deletes immediately when confirmation is disabled', async () => {
    useAppStore.setState((state) => ({
      settings: { ...state.settings, confirmBeforeDeletion: false },
    }));
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot,
      undoToken: 'undo',
    }));
    const undoDeleteScreenshot = vi.fn<ImnotaBridge['undoDeleteScreenshot']>(async () => snapshot);
    await renderEditingProject({ deleteScreenshot, undoDeleteScreenshot });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: /^Delete screenshot:/ }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(deleteScreenshot).toHaveBeenCalled();
      const undo = screen.getByRole('button', { name: 'Undo' });
      const notice = document.querySelector('.toast');
      if (!notice) throw new Error('Delete confirmation did not appear.');
      fireEvent.mouseEnter(notice);
      act(() => vi.advanceTimersByTime(TOAST_ACTION_MS));
      expect(undo).toBeInTheDocument();
      fireEvent.mouseLeave(notice);
      act(() => vi.advanceTimersByTime(TOAST_STATUS_MS + 1));
      expect(undo).toBeInTheDocument();
      fireEvent.click(undo);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(undoDeleteScreenshot).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        undoToken: 'undo',
      });
      expect(screen.queryByRole('dialog', { name: 'Delete this screenshot?' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
    useAppStore.setState((state) => ({
      settings: { ...state.settings, confirmBeforeDeletion: true },
    }));
  });

  it.each([false, true])(
    'holds Undo after an unpaired native mouseover, with keyboard focus %s',
    async (focused) => {
      useAppStore.setState((state) => ({ settings: { ...state.settings, confirmBeforeDeletion: false } }));
      const undoDeleteScreenshot = vi.fn<ImnotaBridge['undoDeleteScreenshot']>(async () => snapshot);
      await renderEditingProject({
        deleteScreenshot: vi.fn(async () => ({ snapshot, undoToken: 'undo' })),
        undoDeleteScreenshot,
      });
      vi.useFakeTimers();
      try {
        fireEvent.click(screen.getByRole('button', { name: /^Delete screenshot:/ }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        const undo = screen.getByRole('button', { name: 'Undo' });
        const rail = screen.getByLabelText('Content sequence');
        const text = document.querySelector('.toast > span')!;
        // Replays the native trace: managed relatedTarget, with no preceding mouseout.
        fireEvent.mouseOver(undo, { relatedTarget: rail });
        if (focused) fireEvent.focus(undo);
        // Moving between descendants must neither release nor duplicate a hover hold.
        fireEvent.mouseOut(undo, { relatedTarget: text });
        fireEvent.mouseOver(text, { relatedTarget: undo });
        act(() => vi.advanceTimersByTime(TOAST_ACTION_MS + 1));
        expect(undo).toBeInTheDocument();
        fireEvent.mouseOut(text, { relatedTarget: rail });
        if (focused) {
          act(() => vi.advanceTimersByTime(TOAST_ACTION_MS + 1));
          expect(undo).toBeInTheDocument();
          fireEvent.blur(undo, { relatedTarget: rail });
        }
        act(() => vi.advanceTimersByTime(TOAST_ACTION_MS - 1));
        expect(undo).toBeInTheDocument();
        act(() => vi.advanceTimersByTime(2));
        expect(undo).not.toBeInTheDocument();
        expect(undoDeleteScreenshot).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
        useAppStore.setState((state) => ({ settings: { ...state.settings, confirmBeforeDeletion: true } }));
      }
    },
  );

  it('does not adopt a Recently deleted restore after a different project opens', async () => {
    const deleted = {
      kind: 'screenshot' as const,
      undoToken: 'delete-token',
      itemId: 'deleted',
      title: 'Old screen',
      collectionId: snapshot.project.collections[0].id,
      deletedAt: '2026-01-05T10:00:00.000Z',
    };
    let finish!: (value: ProjectSnapshot) => void;
    const undoDeleteScreenshot = vi.fn(
      () =>
        new Promise<ProjectSnapshot>((resolve) => {
          finish = resolve;
        }),
    );
    await renderEditingProject({ listRecentlyDeleted: async () => [deleted], undoDeleteScreenshot });
    fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore screenshot: Old screen' }));
    await waitFor(() => expect(undoDeleteScreenshot).toHaveBeenCalledOnce());
    act(() => useAppStore.getState().setProject({ ...snapshot, projectPath: '/workspace/other' }));
    expect(screen.queryByRole('dialog', { name: 'Recently deleted' })).toBeNull();
    await act(async () => finish(snapshot));
    expect(useAppStore.getState().snapshot?.projectPath).toBe('/workspace/other');
  });

  it('keeps a committed Restore warning in the focused dialog success message', async () => {
    const deleted = {
      kind: 'screenshot' as const,
      undoToken: 'delete-token',
      itemId: 'deleted',
      title: 'Warned screen',
      collectionId: snapshot.project.collections[0].id,
      deletedAt: '2026-01-05T10:00:00.000Z',
    };
    const listRecentlyDeleted = vi
      .fn<ImnotaBridge['listRecentlyDeleted']>()
      .mockResolvedValueOnce([deleted])
      .mockResolvedValue([]);
    const undoDeleteScreenshot = vi
      .fn<ImnotaBridge['undoDeleteScreenshot']>()
      .mockResolvedValue({ ...snapshot, warnings: [COMMITTED_WRITE_WARNING] });
    await renderEditingProject({ listRecentlyDeleted, undoDeleteScreenshot });
    fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
    const dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Restore screenshot: Warned screen' }));
    await waitFor(() => {
      expect(within(dialog).getByRole('status')).toHaveTextContent(
        `Restored “Warned screen”. ${COMMITTED_WRITE_WARNING}`,
      );
      expect(within(dialog).getByRole('status')).toHaveFocus();
    });
    expect(undoDeleteScreenshot).toHaveBeenCalledOnce();
  });

  it('shows an unconfirmed Restore warning in the dialog and keeps later saves blocked', async () => {
    const deleted = {
      kind: 'screenshot' as const,
      undoToken: 'delete-token',
      itemId: 'deleted',
      title: 'Unconfirmed screen',
      collectionId: snapshot.project.collections[0].id,
      deletedAt: '2026-01-05T10:00:00.000Z',
    };
    const message = `${COMMITTED_WRITE_WARNING} ${RESTORE_CONFIRMATION_FAILURE} Readback unavailable. Reload and compare the project before saving or restoring again.`;
    const undoDeleteScreenshot = vi
      .fn<ImnotaBridge['undoDeleteScreenshot']>()
      .mockRejectedValue(new Error(message));
    const saveProjectCompareAndSwap = vi.fn();
    await renderEditingProject({
      listRecentlyDeleted: async () => [deleted],
      undoDeleteScreenshot,
      saveProjectCompareAndSwap,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
    const dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Restore screenshot: Unconfirmed screen' }),
    );
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore screenshot: Unconfirmed screen' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(message);
    expect(undoDeleteScreenshot).toHaveBeenCalledOnce();
    expect(saveProjectCompareAndSwap).not.toHaveBeenCalled();
  });

  it.each(['screenshot', 'drawing', 'text'] as const)(
    'allows retrying %s Restore after Duplicate resolves the conflict while retaining the warning',
    async (kind) => {
      const deleted = {
        kind,
        undoToken: 'delete-token',
        itemId: 'deleted',
        title: 'Unconfirmed item',
        collectionId: snapshot.project.collections[0].id,
        deletedAt: '2026-01-05T10:00:00.000Z',
      };
      const message = `${COMMITTED_WRITE_WARNING} ${RESTORE_CONFIRMATION_FAILURE} Reload and compare the project before saving or restoring again.`;
      const restore = vi.fn().mockRejectedValueOnce(new Error(message));
      const duplicateScreenshot = vi.fn<ImnotaBridge['duplicateScreenshot']>();
      const reloadWatchedProject = vi.fn<WorkflowBridge['reloadWatchedProject']>();
      const listRecentlyDeleted = vi.fn<ImnotaBridge['listRecentlyDeleted']>(async () => [deleted]);
      const { editingSnapshot } = await renderEditingProject({
        listRecentlyDeleted,
        undoDeleteScreenshot: restore,
        undoDeleteContentItem: restore,
        duplicateScreenshot,
        reloadWatchedProject,
      });
      const duplicated = {
        ...editingSnapshot,
        project: {
          ...editingSnapshot.project,
          screenshots: [
            ...editingSnapshot.project.screenshots,
            { ...editingSnapshot.project.screenshots[0], id: 'duplicate', title: 'Duplicated screen' },
          ],
        },
      };
      duplicateScreenshot.mockResolvedValue(duplicated);
      reloadWatchedProject.mockResolvedValue({
        ok: true,
        value: { snapshot: duplicated, projectRevision: 'project-2' },
      });
      restore.mockResolvedValue(duplicated);
      const restoreLabel = `Restore ${kind === 'text' ? 'text block' : kind}: Unconfirmed item`;
      fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
      let dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
      fireEvent.click(await within(dialog).findByRole('button', { name: restoreLabel }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
      expect(screen.getByTestId('external-change-banner')).toHaveTextContent(message);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));

      fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
      await waitFor(() => expect(useAppStore.getState().activeScreenshotId).toBe('duplicate'));
      expect(duplicateScreenshot).toHaveBeenCalledOnce();
      expect(reloadWatchedProject).toHaveBeenCalledOnce();
      const banner = screen.getByTestId('external-change-banner');
      expect(banner).toHaveTextContent(message);
      expect(within(banner).getByRole('button', { name: 'Reload project' })).toBeEnabled();

      fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
      dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
      listRecentlyDeleted.mockResolvedValue([]);
      fireEvent.click(await within(dialog).findByRole('button', { name: restoreLabel }));
      await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
      expect(restore).toHaveBeenLastCalledWith({
        projectPath: snapshot.projectPath,
        undoToken: 'delete-token',
      });
      await waitFor(() =>
        expect(within(dialog).getByRole('status')).toHaveTextContent('Restored “Unconfirmed item”.'),
      );
      expect(screen.getByTestId('external-change-banner')).toHaveTextContent(message);
    },
  );

  it.each(
    (['screenshot', 'drawing', 'text'] as const).flatMap((kind) =>
      (['external-change', 'watch-error'] as const).map((noticeKind) => ({ kind, noticeKind })),
    ),
  )(
    'reveals recovery for $kind Restore after dismissing a real $noticeKind and allows retry after reload',
    async ({ kind, noticeKind }) => {
      const deleted = {
        kind,
        undoToken: 'delete-token',
        itemId: 'deleted',
        title: 'Deleted item',
        collectionId: snapshot.project.collections[0].id,
        deletedAt: '2026-01-05T10:00:00.000Z',
      };
      let onWatchEvent!: (event: ProjectWatchEvent) => void;
      const restore = vi.fn();
      const reloadWatchedProject = vi.fn<WorkflowBridge['reloadWatchedProject']>();
      const listRecentlyDeleted = vi.fn<ImnotaBridge['listRecentlyDeleted']>(async () => [deleted]);
      const { editingSnapshot } = await renderEditingProject({
        listRecentlyDeleted,
        undoDeleteScreenshot: restore,
        undoDeleteContentItem: restore,
        reloadWatchedProject,
        onProjectWatchEvent: (callback) => {
          onWatchEvent = callback;
          return () => {};
        },
      });
      const reloaded = { ...editingSnapshot, projectRevision: 'foreign-revision' };
      const restored = { ...editingSnapshot, projectRevision: 'restored-revision' };
      reloadWatchedProject.mockResolvedValue({
        ok: true,
        value: { snapshot: reloaded, projectRevision: reloaded.projectRevision },
      });
      restore.mockResolvedValue(restored);
      act(() =>
        onWatchEvent({
          watchId: 'watch',
          projectPath: snapshot.projectPath,
          kind: noticeKind,
          projectRevision: 'foreign-revision',
          changedPaths: ['project.json'],
        }),
      );
      const banner = await screen.findByTestId('external-change-banner');
      const message = banner.querySelector('span')!.textContent!;
      const restoreLabel = `Restore ${kind === 'text' ? 'text block' : kind}: Deleted item`;
      for (const dismiss of [false, true]) {
        if (dismiss) {
          fireEvent.click(screen.getByRole('button', { name: 'Dismiss external change notice' }));
          expect(screen.queryByTestId('external-change-banner')).not.toBeInTheDocument();
        }
        fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
        const dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
        fireEvent.click(await within(dialog).findByRole('button', { name: restoreLabel }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(
          dismiss ? 'Reload and compare the project before restoring again.' : message,
        );
        expect(restore).not.toHaveBeenCalled();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
        expect(screen.getByTestId('external-change-banner')).toHaveTextContent(message);
      }
      fireEvent.click(screen.getByRole('button', { name: 'Reload project' }));
      await waitFor(() => expect(screen.queryByTestId('external-change-banner')).not.toBeInTheDocument());
      expect(reloadWatchedProject).toHaveBeenCalledExactlyOnceWith({ watchId: 'watch' });
      expect(useAppStore.getState().snapshot).toBe(reloaded);

      fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
      const dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
      listRecentlyDeleted.mockResolvedValue([]);
      reloadWatchedProject.mockResolvedValue({
        ok: true,
        value: { snapshot: restored, projectRevision: restored.projectRevision },
      });
      fireEvent.click(await within(dialog).findByRole('button', { name: restoreLabel }));
      await waitFor(() =>
        expect(within(dialog).getByRole('status')).toHaveTextContent('Restored “Deleted item”.'),
      );
      expect(restore).toHaveBeenCalledExactlyOnceWith({
        projectPath: snapshot.projectPath,
        undoToken: deleted.undoToken,
      });
      expect(useAppStore.getState().snapshot?.projectRevision).toBe(restored.projectRevision);
    },
  );

  it.each(['external-change', 'watch-error'] as const)(
    'reveals recovery for deletion Undo after dismissing a real %s and allows Restore after reload',
    async (noticeKind) => {
      let onWatchEvent!: (event: ProjectWatchEvent) => void;
      const deleted = {
        kind: 'screenshot' as const,
        undoToken: 'delete-token',
        itemId: 'shot',
        title: 'Screen',
        collectionId: snapshot.project.collections[0].id,
        deletedAt: '2026-01-05T10:00:00.000Z',
      };
      const listRecentlyDeleted = vi.fn<ImnotaBridge['listRecentlyDeleted']>(async () => [deleted]);
      const undoDeleteScreenshot = vi.fn<ImnotaBridge['undoDeleteScreenshot']>();
      const removed = { ...snapshot, projectRevision: 'deleted-revision' };
      const reloaded = { ...snapshot, projectRevision: 'foreign-revision' };
      const reloadWatchedProject = vi.fn<WorkflowBridge['reloadWatchedProject']>(async () => ({
        ok: true,
        value: { snapshot: removed, projectRevision: removed.projectRevision },
      }));
      const { editingSnapshot } = await renderEditingProject({
        deleteScreenshot: async () => ({ snapshot: removed, undoToken: deleted.undoToken }),
        undoDeleteScreenshot,
        listRecentlyDeleted,
        reloadWatchedProject,
        onProjectWatchEvent: (callback) => {
          onWatchEvent = callback;
          return () => {};
        },
      });
      const restored = { ...editingSnapshot, projectRevision: 'restored-revision' };
      undoDeleteScreenshot.mockResolvedValue(restored);
      act(() =>
        useAppStore.setState((state) => ({ settings: { ...state.settings, confirmBeforeDeletion: true } })),
      );
      fireEvent.click(screen.getByRole('button', { name: /^Delete screenshot:/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
      const undo = await screen.findByRole('button', { name: 'Undo' });
      reloadWatchedProject.mockClear();
      reloadWatchedProject.mockResolvedValue({
        ok: true,
        value: { snapshot: reloaded, projectRevision: reloaded.projectRevision },
      });
      act(() =>
        onWatchEvent({
          watchId: 'watch',
          projectPath: snapshot.projectPath,
          kind: noticeKind,
          projectRevision: reloaded.projectRevision,
          changedPaths: ['project.json'],
        }),
      );
      const message = screen.getByTestId('external-change-banner').querySelector('span')!.textContent!;
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss external change notice' }));
      expect(screen.queryByTestId('external-change-banner')).not.toBeInTheDocument();
      fireEvent.click(undo);
      expect(await screen.findByTestId('error-toast')).toHaveTextContent(
        'Reload and compare the project before restoring again.',
      );
      expect(undoDeleteScreenshot).not.toHaveBeenCalled();
      expect(screen.getByTestId('external-change-banner')).toHaveTextContent(message);
      fireEvent.click(screen.getByRole('button', { name: 'Reload project' }));
      await waitFor(() => expect(screen.queryByTestId('external-change-banner')).not.toBeInTheDocument());
      expect(reloadWatchedProject).toHaveBeenCalledExactlyOnceWith({ watchId: 'watch' });
      expect(useAppStore.getState().snapshot).toBe(reloaded);
      expect(screen.queryByTestId('error-toast')).not.toBeInTheDocument();

      // The immediate Undo offer is consumed; retry the same token through Recently deleted.
      fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
      const dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
      listRecentlyDeleted.mockResolvedValue([]);
      reloadWatchedProject.mockResolvedValue({
        ok: true,
        value: { snapshot: restored, projectRevision: restored.projectRevision },
      });
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Restore screenshot: Screen' }));
      await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent('Restored “Screen”.'));
      expect(undoDeleteScreenshot).toHaveBeenCalledExactlyOnceWith({
        projectPath: snapshot.projectPath,
        undoToken: deleted.undoToken,
      });
      expect(useAppStore.getState().snapshot?.projectRevision).toBe('restored-revision');
    },
  );

  it('allows immediate deletion Undo while a retained Restore warning is visible', async () => {
    const deleted = {
      kind: 'screenshot' as const,
      undoToken: 'old-delete-token',
      itemId: 'deleted',
      title: 'Unconfirmed item',
      collectionId: snapshot.project.collections[0].id,
      deletedAt: '2026-01-05T10:00:00.000Z',
    };
    const message = `${COMMITTED_WRITE_WARNING} ${RESTORE_CONFIRMATION_FAILURE} Reload and compare.`;
    const undoDeleteScreenshot = vi
      .fn<ImnotaBridge['undoDeleteScreenshot']>()
      .mockRejectedValueOnce(new Error(message))
      .mockImplementation(async () => persisted);
    const duplicateScreenshot = vi.fn<ImnotaBridge['duplicateScreenshot']>(async () => persisted);
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot: persisted,
      undoToken: 'new-delete-token',
    }));
    const { editingSnapshot: persisted } = await renderEditingProject({
      listRecentlyDeleted: async () => [deleted],
      undoDeleteScreenshot,
      duplicateScreenshot,
      deleteScreenshot,
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted, projectRevision: 'project-2' },
      }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
    const dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Restore screenshot: Unconfirmed item' }),
    );
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
    await waitFor(() => expect(duplicateScreenshot).toHaveBeenCalledOnce());
    // Wait for adoption, then use the normal confirmed deletion and its Undo offer.
    await waitFor(() => expect(useAppStore.getState().snapshot).not.toBe(persisted));
    act(() =>
      useAppStore.setState((state) => ({ settings: { ...state.settings, confirmBeforeDeletion: true } })),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Delete screenshot:/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    expect(screen.getByTestId('external-change-banner')).toHaveTextContent(message);
    fireEvent.click(undo);
    await waitFor(() => expect(undoDeleteScreenshot).toHaveBeenCalledTimes(2));
    expect(undoDeleteScreenshot).toHaveBeenLastCalledWith({
      projectPath: snapshot.projectPath,
      undoToken: 'new-delete-token',
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument());
    expect(screen.getByTestId('external-change-banner')).toHaveTextContent(message);
  });

  it('restores from Recently deleted through the Undo bridge and shows an Undo conflict in the dialog', async () => {
    const deleted = {
      kind: 'screenshot' as const,
      undoToken: 'delete-token',
      itemId: 'shot-deleted',
      title: 'Deleted screen',
      collectionId: snapshot.project.collections[0].id,
      deletedAt: '2026-01-05T10:00:00.000Z',
    };
    const listRecentlyDeleted = vi.fn<ImnotaBridge['listRecentlyDeleted']>(async () => [deleted]);
    const undoDeleteScreenshot = vi
      .fn<ImnotaBridge['undoDeleteScreenshot']>()
      .mockRejectedValueOnce(new Error('A later screenshot already owns one of the paths required by Undo.'))
      .mockResolvedValue(snapshot);
    await renderEditingProject({ listRecentlyDeleted, undoDeleteScreenshot });

    fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
    const dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
    expect(listRecentlyDeleted).toHaveBeenCalledWith('/workspace/project');
    const restore = await within(dialog).findByRole('button', { name: 'Restore screenshot: Deleted screen' });

    fireEvent.click(restore);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'A later screenshot already owns one of the paths required by Undo.',
    );
    expect(undoDeleteScreenshot).toHaveBeenCalledWith({
      projectPath: '/workspace/project',
      undoToken: 'delete-token',
    });

    listRecentlyDeleted.mockResolvedValue([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore screenshot: Deleted screen' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('status')).toHaveTextContent('Restored “Deleted screen”.'),
    );
    expect(undoDeleteScreenshot).toHaveBeenCalledTimes(2);
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps an Undo offer alive while an error notice covers it', async () => {
    useAppStore.setState((state) => ({
      settings: { ...state.settings, confirmBeforeDeletion: false },
    }));
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot,
      undoToken: 'undo',
    }));
    const undoDeleteScreenshot = vi.fn<ImnotaBridge['undoDeleteScreenshot']>(async () => snapshot);
    await renderEditingProject({
      deleteScreenshot,
      undoDeleteScreenshot,
      pasteImage: vi.fn(async () => {
        throw new Error('The clipboard does not contain an image.');
      }),
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: /^Delete screenshot:/ }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
      pasteFromAddMenu();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByTestId('error-toast')).toHaveTextContent('The clipboard does not contain an image.');
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(TOAST_ACTION_MS * 2));
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
      const undo = screen.getByRole('button', { name: 'Undo' });
      act(() => vi.advanceTimersByTime(TOAST_ACTION_MS - 1));
      expect(undo).toBeInTheDocument();
      fireEvent.click(undo);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(undoDeleteScreenshot).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        undoToken: 'undo',
      });
    } finally {
      vi.useRealTimers();
    }
    useAppStore.setState((state) => ({
      settings: { ...state.settings, confirmBeforeDeletion: true },
    }));
  });

  it.each(['expire', 'change-project'])('pauses hovered Undo during errors then handles %s', async (next) => {
    useAppStore.setState((state) => ({
      settings: { ...state.settings, confirmBeforeDeletion: false },
    }));
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot,
      undoToken: 'undo',
    }));
    const undoDeleteScreenshot = vi.fn<ImnotaBridge['undoDeleteScreenshot']>(async () => snapshot);
    await renderEditingProject({
      deleteScreenshot,
      undoDeleteScreenshot,
      pasteImage: vi.fn(async () => {
        throw new Error('The clipboard does not contain an image.');
      }),
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: /^Delete screenshot:/ }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
      fireEvent.mouseEnter(document.querySelector('.toast')!);
      pasteFromAddMenu();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByTestId('error-toast')).toHaveTextContent('The clipboard does not contain an image.');
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(TOAST_ACTION_MS * 2));
      if (next === 'change-project') {
        act(() => useAppStore.getState().setProject({ ...snapshot, projectPath: '/workspace/other' }));
      }
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
      if (next === 'change-project') {
        expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
        expect(undoDeleteScreenshot).not.toHaveBeenCalled();
        return;
      }
      const undo = screen.getByRole('button', { name: 'Undo' });
      act(() => vi.advanceTimersByTime(TOAST_ACTION_MS - 1));
      expect(undo).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(2));
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      useAppStore.setState((state) => ({ settings: { ...state.settings, confirmBeforeDeletion: true } }));
    }
    useAppStore.setState((state) => ({
      settings: { ...state.settings, confirmBeforeDeletion: true },
    }));
  });

  it('lets the conflict-copy notice be dismissed', async () => {
    const text = {
      id: 'text',
      kind: 'text' as const,
      collectionId: '001-collection',
      position: 0,
      includeInExport: true,
      createdAt: 'now',
      updatedAt: 'now',
      markdownFilename: 'text.md',
    };
    const conflict = {
      ...text,
      id: 'text-conflict',
      position: 1,
      includeInExport: false,
      markdownFilename: 'conflict.md',
    };
    let persisted: ProjectSnapshot = {
      ...snapshot,
      project: { ...snapshot.project, schemaVersion: 4, contentItems: [text] },
    };
    renderApp({
      loadContentItem: async ({ itemId }) => ({
        item: itemId === conflict.id ? conflict : text,
        markdown: 'Original',
        contentRevision: 'revision',
      }),
      saveContentItem: async () => {
        persisted = { ...persisted, project: { ...persisted.project, contentItems: [text, conflict] } };
        return {
          snapshot: persisted,
          itemId: conflict.id,
          contentRevision: 'revision-2',
          conflictCreated: true,
        };
      },
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted, projectRevision: 'updated' },
      }),
    });
    await screen.findByTestId('library-full-search');
    act(() => useAppStore.getState().setProject(persisted));
    const editor = await screen.findByRole('textbox', { name: 'Markdown' });
    fireEvent.change(editor, { target: { value: 'Local edit' } });
    const notice = await screen.findByTestId('error-toast', undefined, { timeout: 3000 });
    expect(notice).toHaveTextContent('saved as an excluded conflict copy');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(screen.queryByTestId('error-toast')).not.toBeInTheDocument();
  });

  it.each([false, true])(
    'flushes stopped-watch drafts before reload (content fails: %s)',
    async (failContent) => {
      const text = {
        id: 'text',
        kind: 'text' as const,
        collectionId: '001-collection',
        position: 1,
        includeInExport: true,
        createdAt: 'now',
        updatedAt: 'now',
        markdownFilename: 'text.md',
      };
      let persisted = snapshot;
      const saveContentItem = vi.fn(async () => {
        if (failContent) throw new Error('Content disk full');
        return {
          snapshot: persisted,
          itemId: text.id,
          contentRevision: 'next',
          conflictCreated: false,
          projectRevisionTransition: { before: 'project-1', after: 'next' },
        };
      });
      const stopProjectWatch = vi.fn(async () => ({ ok: true as const, value: undefined }));
      const startProjectWatch = vi.fn(async () => ({
        ok: true as const,
        value: {
          watchId: 'recovery-watch',
          projectPath: snapshot.projectPath,
          projectRevision: 'project-1',
        },
      }));
      const { note, save, editingSnapshot } = await renderEditingProject({
        startProjectWatch,
        stopProjectWatch,
        saveContentItem,
        loadContentItem: async () => ({ item: text, markdown: 'Original', contentRevision: 'revision' }),
        reloadWatchedProject: async () => ({
          ok: true,
          value: { snapshot: persisted, projectRevision: 'next' },
        }),
      });
      persisted = {
        ...editingSnapshot,
        project: { ...editingSnapshot.project, schemaVersion: 4, contentItems: [text] },
      };
      fireEvent.change(note, { target: { value: 'Screenshot draft before crash' } });
      act(() => useAppStore.getState().setProject(persisted, text.id));
      const editor = await screen.findByRole('textbox', { name: 'Markdown' });
      fireEvent.change(editor, { target: { value: 'Text draft before crash' } });
      cleanup(); // The same unmount cleanup that runs when the app boundary catches a render crash.
      expect(stopProjectWatch).toHaveBeenCalled();
      const reload = vi.fn();
      expect(await reloadWindow({}, reload)).toBe(!failContent);
      expect(startProjectWatch).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          screenshot: expect.objectContaining({ description: 'Screenshot draft before crash' }),
        }),
      );
      expect(saveContentItem).toHaveBeenCalledWith(
        expect.objectContaining({ markdown: 'Text draft before crash' }),
      );
      expect(reload).toHaveBeenCalledTimes(failContent ? 0 : 1);
    },
  );

  it('offers Retry save after a screenshot save fails', async () => {
    const { save, note } = await renderEditingProject();
    save.mockRejectedValueOnce(new Error('Workspace unavailable'));
    fireEvent.change(note, { target: { value: 'Unsaved note' } });
    const retry = await screen.findByRole('button', { name: 'Retry save' }, { timeout: 3000 });
    expect(screen.getByTestId('save-state')).toHaveTextContent('Save failed');
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByTestId('save-state')).toHaveTextContent('Saved'));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]?.[0].screenshot.description).toBe('Unsaved note');
    expect(screen.queryByRole('button', { name: 'Retry save' })).not.toBeInTheDocument();
  });

  it('keeps the rail and inspector usable when the canvas crashes', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    annotationCanvasSpy.mockImplementation(() => {
      throw new Error('Konva exploded');
    });
    try {
      const { note } = await renderEditingProject();
      expect(screen.getByTestId('error-fallback-panel')).toHaveTextContent('This item could not be shown');
      expect(screen.queryByTestId('error-fallback-app')).not.toBeInTheDocument();
      expect(note).toBeInTheDocument();
      expect(screen.getByTestId('add-item-trigger')).toBeInTheDocument();
      annotationCanvasSpy.mockReset();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(screen.queryByTestId('error-fallback-panel')).not.toBeInTheDocument();
    } finally {
      annotationCanvasSpy.mockReset();
      consoleError.mockRestore();
    }
  });

  it('tells the canvas when the screenshot failed to load and retries on request', async () => {
    const loadScreenshotContent = vi
      .fn<ImnotaBridge['loadScreenshotContent']>()
      .mockRejectedValueOnce(new Error('File is locked'))
      .mockResolvedValue({
        image: { filename: 'screen.png', dataUrl: '', width: 100, height: 100 },
        annotations: [],
        description: 'Original note',
        contentRevision: 'a'.repeat(64),
      });
    await renderEditingProject({ loadScreenshotContent });
    const lastProps = () =>
      annotationCanvasSpy.mock.lastCall?.[0] as {
        image: unknown;
        loadFailed?: boolean;
        onRetryLoad?: () => void;
      };
    await waitFor(() => expect(lastProps().loadFailed).toBe(true));
    expect(lastProps().image).toBeNull();
    act(() => lastProps().onRetryLoad?.());
    await waitFor(() => expect(lastProps().image).not.toBeNull());
    expect(lastProps().loadFailed).toBe(false);
    expect(loadScreenshotContent).toHaveBeenCalledTimes(2);
  });

  it('deletes the screenshot captured before confirmation when the selection changes', async () => {
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot,
      undoToken: 'undo',
    }));
    await renderEditingProject({ deleteScreenshot });
    act(() =>
      useAppStore.setState((state) => ({
        snapshot: {
          ...state.snapshot!,
          project: {
            ...state.snapshot!.project,
            screenshots: [
              ...state.snapshot!.project.screenshots,
              { ...state.snapshot!.project.screenshots[0], id: 'second-shot', title: 'Second screen' },
            ],
          },
        },
      })),
    );

    fireEvent.click(screen.getByTestId('item-delete-shot'));
    await screen.findByRole('dialog', { name: 'Delete this screenshot?' });
    act(() => useAppStore.getState().set({ activeScreenshotId: 'second-shot' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));

    await waitFor(() =>
      expect(deleteScreenshot).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        screenshotId: 'shot',
      }),
    );
  });

  it('keeps a clicked row bound when another selection was already waiting for its save', async () => {
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot,
      undoToken: 'undo',
    }));
    const { save, note } = await renderEditingProject({ deleteScreenshot });
    act(() =>
      useAppStore.setState((state) => ({
        snapshot: {
          ...state.snapshot!,
          project: {
            ...state.snapshot!.project,
            screenshots: [
              ...state.snapshot!.project.screenshots,
              { ...state.snapshot!.project.screenshots[0], id: 'second-shot', title: 'Second screen' },
            ],
          },
        },
      })),
    );
    let finishSave!: () => void;
    save.mockImplementation(
      (input) =>
        new Promise((resolve) => {
          finishSave = () =>
            resolve({
              project: {
                ...useAppStore.getState().snapshot!.project,
                screenshots: useAppStore
                  .getState()
                  .snapshot!.project.screenshots.map((shot) =>
                    shot.id === input.screenshot.id ? input.screenshot : shot,
                  ),
              },
              savedScreenshotId: input.screenshot.id,
              conflictCreated: false,
              contentRevision: 'b'.repeat(64),
              projectRevision: 'project-content-2',
            });
        }),
    );
    fireEvent.change(note, { target: { value: 'Pending edit' } });
    fireEvent.click(screen.getByTestId('screenshot-second-shot'));
    await waitFor(() => expect(save).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId('item-delete-shot'));
    await act(async () => finishSave());
    await screen.findByRole('dialog', { name: 'Delete this screenshot?' });
    expect(useAppStore.getState().activeScreenshotId).toBe('shot');
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    await waitFor(() =>
      expect(deleteScreenshot).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        screenshotId: 'shot',
      }),
    );
  });

  it('deletes an unselected row without changing the active screenshot', async () => {
    let persisted: ProjectSnapshot;
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async ({ screenshotId }) => {
      const current = useAppStore.getState().snapshot!;
      persisted = {
        ...current,
        project: {
          ...current.project,
          screenshots: current.project.screenshots.filter((shot) => shot.id !== screenshotId),
        },
      };
      return { snapshot: persisted, undoToken: 'undo' };
    });
    await renderEditingProject({
      deleteScreenshot,
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted, projectRevision: 'updated' },
      }),
    });
    act(() =>
      useAppStore.setState((state) => ({
        snapshot: {
          ...state.snapshot!,
          project: {
            ...state.snapshot!.project,
            screenshots: [
              ...state.snapshot!.project.screenshots,
              { ...state.snapshot!.project.screenshots[0], id: 'second-shot', title: 'Second screen' },
            ],
          },
        },
      })),
    );
    fireEvent.click(screen.getByTestId('item-delete-second-shot'));
    await screen.findByRole('dialog', { name: 'Delete this screenshot?' });
    expect(useAppStore.getState().activeScreenshotId).toBe('shot');
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    await waitFor(() =>
      expect(deleteScreenshot).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        screenshotId: 'second-shot',
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('item-delete-second-shot')).not.toBeInTheDocument());
    expect(useAppStore.getState().activeScreenshotId).toBe('shot');
  });

  it('aborts a confirmed deletion when the project changed while the modal was open', async () => {
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot,
      undoToken: 'undo',
    }));
    await renderEditingProject({ deleteScreenshot });

    fireEvent.click(screen.getByRole('button', { name: /^Delete screenshot:/ }));
    await screen.findByRole('dialog', { name: 'Delete this screenshot?' });
    act(() =>
      useAppStore.setState((state) => ({
        snapshot: { ...state.snapshot!, projectPath: '/workspace/other-project' },
      })),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Delete this screenshot?' })).not.toBeInTheDocument(),
    );
    expect(deleteScreenshot).not.toHaveBeenCalled();
  });

  it('opens the inspector as a focusable narrow-window drawer and dismisses it with Escape', async () => {
    await renderEditingProject({}, true);
    fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));

    const trigger = screen.getByRole('button', { name: 'Expand inspector' });
    fireEvent.click(trigger);
    const dismiss = await screen.findByRole('button', { name: 'Close inspector' });
    expect(screen.getByRole('dialog', { name: 'Inspector' })).toBeInTheDocument();
    expect(dismiss).toHaveFocus();

    const preventedEscape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' });
    preventedEscape.preventDefault();
    dismiss.dispatchEvent(preventedEscape);
    expect(screen.getByRole('dialog', { name: 'Inspector' })).toBeInTheDocument();

    fireEvent.keyDown(dismiss, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Close inspector' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Expand inspector' })).toHaveFocus();
  });

  it.each(['loading', 'error'] as const)(
    'keeps the collapsed inspector reachable while drawing content is %s',
    async (state) => {
      const drawing = {
        id: 'drawing',
        kind: 'drawing' as const,
        collectionId: '001-collection',
        position: 0,
        includeInExport: true,
        createdAt: 'now',
        updatedAt: 'now',
        title: 'Diagram',
        sourceFilename: 'drawing.excalidraw',
        imageFilename: 'drawing.png',
        originalWidth: 100,
        originalHeight: 100,
      };
      renderApp({
        loadContentItem: () =>
          state === 'loading' ? new Promise(() => {}) : Promise.reject(new Error('Could not read drawing')),
      });
      await screen.findByTestId('library-full-search');
      act(() => {
        useAppStore.getState().setProject({
          ...snapshot,
          project: { ...snapshot.project, schemaVersion: 4, contentItems: [drawing] },
        });
      });
      await screen.findByText(state === 'loading' ? 'Loading content…' : 'Content could not be loaded.');
      fireEvent.click(screen.getByRole('button', { name: 'Collapse inspector' }));
      const restore = screen.getByRole('button', { name: 'Expand inspector' });
      expect(restore.closest('.drawing-editor-tools')).not.toBeNull();
      fireEvent.click(restore);
      expect(screen.getByRole('button', { name: 'Collapse inspector' })).toBeInTheDocument();
    },
  );

  it('keeps the desktop inspector modeless', async () => {
    await renderEditingProject();
    expect(screen.queryByRole('dialog', { name: 'Inspector' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Collapse inspector' }).closest('.inspector-heading'),
    ).not.toBeNull();
    expect(screen.getByTestId('save-state')).toHaveTextContent('Saved');
    expect(screen.getByTestId('save-state').closest('.topbar')).not.toBeNull();
    expect(screen.getByRole('textbox', { name: 'Title' })).toBeInTheDocument();
  });

  it('restores focus when an already-open inspector enters and leaves drawer mode', async () => {
    await renderEditingProject();
    const trigger = screen.getByTestId('inspector-toggle');
    trigger.focus();
    act(() => changeViewport(true));
    expect(screen.getByRole('dialog', { name: 'Inspector' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close inspector' })).toHaveFocus();
    act(() => changeViewport(false));
    expect(screen.queryByRole('dialog', { name: 'Inspector' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    act(() => changeViewport(true));
    fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
    expect(screen.getByRole('button', { name: 'Expand inspector' })).toHaveFocus();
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

  it('keeps context C visible when delayed context B finishes saving first', async () => {
    let resolveB!: (value: unknown) => void;
    let projectB!: ProjectSnapshot['project'];
    const saveMetadata = vi
      .fn()
      .mockImplementationOnce(({ project }: { project: ProjectSnapshot['project'] }) => {
        projectB = project;
        return new Promise((resolve) => {
          resolveB = resolve;
        });
      })
      .mockImplementationOnce(async ({ project }: { project: ProjectSnapshot['project'] }) => ({
        ok: true as const,
        value: {
          snapshot: { ...useAppStore.getState().snapshot!, project },
          projectRevision: 'project-C',
        },
      }));
    const { editingSnapshot } = await renderEditingProject({
      saveProjectCompareAndSwap: saveMetadata as never,
    });
    const context = screen.getByRole('textbox', { name: 'Overall context' });
    fireEvent.change(context, { target: { value: 'B' } });
    await waitFor(() => expect(saveMetadata).toHaveBeenCalledTimes(1));
    fireEvent.change(context, { target: { value: 'C' } });
    await act(async () =>
      resolveB({
        ok: true,
        value: {
          snapshot: { ...editingSnapshot, project: projectB },
          projectRevision: 'project-B',
        },
      }),
    );
    await waitFor(() => expect(saveMetadata).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(context).toHaveValue('C'));
    expect(useAppStore.getState().snapshot?.project.collections[0]?.overallContext).toBe('C');
  });

  it('routes a remapped fit shortcut to the canvas without redispatching keydown', async () => {
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            shortcuts: { bindings: { 'canvas.fit': 'Ctrl+9' } },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
    });
    const canvasProps = annotationCanvasSpy.mock.calls.at(-1)?.[0] as {
      stageRef: { current: { container(): HTMLElement } | null };
    };
    const container = document.createElement('div');
    canvasProps.stageRef.current = { container: () => container };
    const commands: CanvasCommand[] = [];
    container.addEventListener(CANVAS_COMMAND_EVENT, (event) => {
      commands.push((event as CustomEvent<CanvasCommand>).detail);
    });
    const keydowns = vi.fn();
    window.addEventListener('keydown', keydowns);
    fireEvent.keyDown(window, { key: '9', code: 'Digit9', ctrlKey: true });
    window.removeEventListener('keydown', keydowns);
    expect(commands).toEqual(['fit']);
    expect(keydowns).toHaveBeenCalledOnce();
  });

  it('undoes a nudge burst in one step, separates other edits, and resets grouping after Undo', async () => {
    await renderEditingProject();
    const canvas = () => annotationCanvasSpy.mock.calls.at(-1)![0] as AnnotationCanvasProps;
    const rectangle = {
      id: 'nudged',
      kind: 'rectangle' as const,
      x: 10,
      y: 20,
      width: 30,
      height: 40,
      zIndex: 0,
    };
    act(() => canvas().onChange([rectangle]));
    act(() => canvas().onChange([{ ...rectangle, x: 11 }], { coalesce: 'nudge:1' }));
    act(() => canvas().onChange([{ ...rectangle, x: 12 }], { coalesce: 'nudge:1' }));
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(canvas().annotations).toEqual([rectangle]);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(canvas().annotations).toEqual([{ ...rectangle, x: 12 }]);
    // Undo/Redo ends the burst even if a later change carries the old key.
    act(() => canvas().onChange([{ ...rectangle, x: 13 }], { coalesce: 'nudge:1' }));
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(canvas().annotations).toEqual([{ ...rectangle, x: 12 }]);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(canvas().annotations).toEqual([rectangle]);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(canvas().annotations).toEqual([]);
  });

  it('moves through the navigation history with the Back and Forward shortcuts', async () => {
    renderApp();
    await screen.findByTestId('library-full-search');
    // Nothing to go back to yet: the shortcut is as inert as the disabled button.
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    expect(useAppStore.getState().view).toBe('projects');

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute('title', 'Back (Alt + ArrowLeft)');

    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    await screen.findByRole('heading', { name: 'Projects' });
    expect(screen.getByRole('button', { name: 'Forward' })).toHaveAttribute(
      'title',
      'Forward (Alt + ArrowRight)',
    );
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    await screen.findByTestId('settings-view');

    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(useAppStore.getState().view).toBe('settings');
  });

  it('runs the More tools, zoom, duplicate and Settings shortcuts', async () => {
    const duplicateScreenshot = vi.fn<ImnotaBridge['duplicateScreenshot']>(async () => snapshot);
    await renderEditingProject({ duplicateScreenshot });
    for (const [key, tool] of [
      ['m', 'blur'],
      ['c', 'crop'],
      ['p', 'pen'],
      ['o', 'ellipse'],
    ] as const) {
      fireEvent.keyDown(window, { key });
      await waitFor(() => expect(annotationCanvasSpy.mock.calls.at(-1)?.[0]).toMatchObject({ tool }));
    }

    const canvasProps = annotationCanvasSpy.mock.calls.at(-1)?.[0] as {
      stageRef: { current: { container(): HTMLElement } | null };
    };
    const container = document.createElement('div');
    canvasProps.stageRef.current = { container: () => container };
    const commands: CanvasCommand[] = [];
    container.addEventListener(CANVAS_COMMAND_EVENT, (event) => {
      commands.push((event as CustomEvent<CanvasCommand>).detail);
    });
    fireEvent.keyDown(window, { key: '=' });
    fireEvent.keyDown(window, { key: '-' });
    expect(commands).toEqual(['zoom-in', 'zoom-out']);
    expect(screen.getByRole('button', { name: 'Zoom in (=)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zoom out (-)' })).toBeInTheDocument();

    // Typing in a field never triggers the single-key tools or item actions.
    const note = screen.getByRole('textbox', { name: /description/i });
    fireEvent.keyDown(note, { key: 'd', ctrlKey: true });
    expect(duplicateScreenshot).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
    await waitFor(() => expect(duplicateScreenshot).toHaveBeenCalledOnce());

    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    await screen.findByTestId('settings-view');
  });

  it('deletes the current screenshot from its shortcut through the confirmation dialog', async () => {
    useAppStore.setState((state) => ({ settings: { ...state.settings, confirmBeforeDeletion: true } }));
    const deleteScreenshot = vi.fn<ImnotaBridge['deleteScreenshot']>(async () => ({
      snapshot,
      undoToken: 'undo',
    }));
    await renderEditingProject({ deleteScreenshot });
    expect(screen.getByTestId('item-delete-shot')).toHaveAttribute('title', 'Delete (Ctrl + Delete)');

    fireEvent.keyDown(window, { key: 'Delete', ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'Delete this screenshot?' })).toBeInTheDocument();
    expect(deleteScreenshot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    await waitFor(() =>
      expect(deleteScreenshot).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        screenshotId: 'shot',
      }),
    );
  });

  it('keeps a stored custom binding when a newer default uses the same key', async () => {
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            // Saved before Redact claimed M by default.
            shortcuts: { bindings: { 'tool.text': 'M' } },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
    });
    fireEvent.keyDown(window, { key: 'm' });
    await waitFor(() => expect(annotationCanvasSpy.mock.calls.at(-1)?.[0]).toMatchObject({ tool: 'text' }));
  });

  it('downloads an available update from the app banner', async () => {
    const downloadUpdate = vi.fn(async () => {});
    renderApp({
      getUpdateStatus: async () => ({
        state: 'available',
        version: '0.3.0',
        message: 'Stable 0.3.0 is available. Nightly remains selected for future checks.',
      }),
      downloadUpdate,
    });
    const update = await screen.findByRole('button', { name: 'Download update' });
    fireEvent.click(update);
    fireEvent.focus(update);
    expect(screen.getByRole('dialog', { name: 'Update status' })).toHaveTextContent(
      'Stable 0.3.0 is available. Nightly remains selected',
    );
    await waitFor(() => expect(downloadUpdate).toHaveBeenCalledOnce());
  });

  it('does not restart for an update when the current editor state cannot be saved', async () => {
    let emitUpdate: (status: { state: 'downloaded'; version: string }) => void = () => {};
    const installUpdate = vi.fn(async () => {});
    const { save, note } = await renderEditingProject({
      onUpdateStatus: (handler) => {
        emitUpdate = handler;
        return () => {};
      },
      installUpdate,
    });
    fireEvent.change(note, { target: { value: 'Unsaved note' } });
    save.mockRejectedValueOnce(new Error('Workspace unavailable'));
    act(() => emitUpdate({ state: 'downloaded', version: '0.3.0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restart to update' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be saved|Workspace unavailable/i);
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it('restores guarded close handling when update installation rejects', async () => {
    let emitUpdate: Parameters<ImnotaBridge['onUpdateStatus']>[0] = () => {};
    const installUpdate = vi.fn(async () => {
      throw new Error('Installation could not start');
    });
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    const { save, note } = await renderEditingProject({
      onUpdateStatus: (handler) => {
        emitUpdate = handler;
        return () => {};
      },
      installUpdate,
    });

    act(() => emitUpdate({ state: 'downloaded', version: '0.3.0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restart to update' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Installation could not start');

    fireEvent.change(note, { target: { value: 'Edit after rejected install' } });
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(beforeUnload)).toBe(false);
    expect(beforeUnload.defaultPrevented).toBe(true);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          screenshot: expect.objectContaining({ description: 'Edit after rejected install' }),
        }),
      ),
    );
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    close.mockRestore();
  });

  it('restores guarded close handling when native installation rolls back after handoff', async () => {
    let emitUpdate: Parameters<ImnotaBridge['onUpdateStatus']>[0] = () => {};
    let finishInstall!: () => void;
    const installUpdate = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishInstall = resolve;
        }),
    );
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    const { save, note } = await renderEditingProject({
      onUpdateStatus: (handler) => {
        emitUpdate = handler;
        return () => {};
      },
      installUpdate,
    });

    act(() => emitUpdate({ state: 'downloaded', version: '0.3.0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(installUpdate).toHaveBeenCalledOnce());
    act(() =>
      emitUpdate({
        state: 'downloaded',
        version: '0.3.0',
        installing: false,
        message: 'Installation could not start. Your current app is unchanged.',
      }),
    );

    fireEvent.change(note, { target: { value: 'Edit after native rollback' } });
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(beforeUnload)).toBe(false);
    expect(beforeUnload.defaultPrevented).toBe(true);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          screenshot: expect.objectContaining({ description: 'Edit after native rollback' }),
        }),
      ),
    );
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    finishInstall();
    close.mockRestore();
  });

  it('restores guarded close handling when the native handoff resolves without closing', async () => {
    let emitUpdate: Parameters<ImnotaBridge['onUpdateStatus']>[0] = () => {};
    const installUpdate = vi.fn(async () => {});
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    const { save, note } = await renderEditingProject({
      onUpdateStatus: (handler) => {
        emitUpdate = handler;
        return () => {};
      },
      installUpdate,
    });

    act(() => emitUpdate({ state: 'downloaded', version: '0.3.0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(installUpdate).toHaveBeenCalledOnce());

    fireEvent.change(note, { target: { value: 'Edit after completed handoff' } });
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(beforeUnload)).toBe(false);
    expect(beforeUnload.defaultPrevented).toBe(true);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          screenshot: expect.objectContaining({ description: 'Edit after completed handoff' }),
        }),
      ),
    );
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    close.mockRestore();
  });

  it('allows the native close after a successful update handoff with no newer edits', async () => {
    let emitUpdate: Parameters<ImnotaBridge['onUpdateStatus']>[0] = () => {};
    const installUpdate = vi.fn(async () => {});
    const { save, note } = await renderEditingProject({
      onUpdateStatus: (handler) => {
        emitUpdate = handler;
        return () => {};
      },
      installUpdate,
    });

    fireEvent.change(note, { target: { value: 'Saved before successful handoff' } });
    act(() => emitUpdate({ state: 'downloaded', version: '0.3.0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(installUpdate).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        screenshot: expect.objectContaining({ description: 'Saved before successful handoff' }),
      }),
    );

    const beforeUnload = new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(beforeUnload)).toBe(true);
    expect(beforeUnload.defaultPrevented).toBe(false);
  });

  it('keeps the editor available when global search opens', async () => {
    const { note, editingSnapshot } = await renderEditingProject();
    fireEvent.click(screen.getByTestId('search-trigger'));
    await screen.findByTestId('global-search-dialog');
    expect(useAppStore.getState().snapshot).toBe(editingSnapshot);
    expect(note).toHaveValue('Original note');
  });

  it('ignores a delayed project-open result after newer navigation', async () => {
    let resolveOpen!: (value: ProjectSnapshot) => void;
    renderApp({
      openProjectDialog: vi.fn(
        () =>
          new Promise<ProjectSnapshot | null>((resolve) => {
            resolveOpen = resolve;
          }),
      ),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await waitFor(() => expect(window.imnota.openProjectDialog).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    await act(async () => resolveOpen(snapshot));
    expect(useAppStore.getState().view).toBe('settings');
    expect(useAppStore.getState().snapshot).toBeNull();
  });

  it('keeps nonfatal warnings without the stale delete-undo banner', async () => {
    const recovered = {
      ...snapshot,
      projectRevision: 'project-recovered',
      warnings: ['A screenshot transaction was recovered after an interrupted write.'],
      recoveredDeletes: [{ undoToken: 'undo-token', screenshotId: 'restored-shot' }],
    } as ProjectSnapshot;
    const restored = { ...snapshot, projectRevision: 'project-restored' } as ProjectSnapshot;
    const undoDeleteScreenshot = vi.fn(async () => restored);
    renderApp({ openProjectDialog: vi.fn(async () => recovered), undoDeleteScreenshot });
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByTestId('snapshot-notice')).toHaveTextContent(
      'A screenshot transaction was recovered',
    );
    expect(screen.queryByRole('button', { name: 'Undo delete' })).not.toBeInTheDocument();
    expect(screen.queryByText(/previously deleted/)).not.toBeInTheDocument();
    expect(undoDeleteScreenshot).not.toHaveBeenCalled();
  });

  it('does not create a notice from persisted delete grants alone when reopening a project', async () => {
    const recovered = {
      ...snapshot,
      recoveredDeletes: [{ undoToken: 'screenshot-token', screenshotId: 'shot' }],
      recoveredContentDeletes: [{ undoToken: 'content-token', itemId: 'text' }],
    };
    renderApp({ openProjectDialog: async () => recovered });
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await waitFor(() => expect(useAppStore.getState().snapshot).toEqual(recovered));
    expect(screen.queryByTestId('snapshot-notice')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo delete' })).not.toBeInTheDocument();
    expect(recovered.recoveredDeletes).toHaveLength(1);
    expect(recovered.recoveredContentDeletes).toHaveLength(1);
  });

  it('remembers the restored project as the most recently opened collection', async () => {
    const restored = {
      ...snapshot,
      projectPath: '/workspace/restored',
      project: { ...snapshot.project, id: 'restored-project', name: 'Restored project' },
    };
    const summary = {
      snapshotId: 'snapshot-20260913T120000000Z-00000001000040008000000000000000',
      sourceProjectId: snapshot.project.id,
      sourceProjectName: snapshot.project.name,
      createdAt: snapshot.project.createdAt,
      schemaVersion: 3,
      reason: 'manual' as const,
      fileCount: 1,
      totalSize: 100,
    };
    await renderEditingProject({
      listProjects: async () => [
        { ...snapshot.project, projectPath: snapshot.projectPath },
        { ...restored.project, projectPath: restored.projectPath },
      ],
      getBackupHistory: async () => ({
        location: '/workspace/.imnota-backups',
        snapshots: [summary],
        invalid: [],
      }),
      inspectBackupSnapshot: async () => ({
        summary,
        manifest: {
          version: 1,
          ...summary,
          files: [{ path: 'project.json', size: 100, sha256: 'a'.repeat(64) }],
        },
      }),
      restoreBackupSnapshot: async () => ({
        mode: 'new',
        projectPath: restored.projectPath,
        snapshot: restored,
      }),
    });
    act(() => useAppStore.getState().recordCollectionOpen());
    fireEvent.click(screen.getByTestId('settings-button'));
    fireEvent.click(await screen.findByRole('button', { name: 'Backups & history' }));
    fireEvent.click(await screen.findByRole('button', { name: /Project.*Manual/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore as new project' }));
    await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(restored.projectPath));
    expect(useAppStore.getState().recentCollections[0]).toMatchObject({
      projectPath: restored.projectPath,
      collectionId: restored.project.collections[0].id,
    });
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();
  });

  it('keeps Description Undo separate from canvas annotation history', async () => {
    const { note } = await renderEditingProject();
    fireEvent.change(note, { target: { value: 'Rewritten description' } });
    expect(note).toHaveValue('Rewritten description');
    fireEvent.click(screen.getByRole('button', { name: 'Undo description' }));
    expect(note).toHaveValue('Original note');
  });

  it('undoes a burst of description keystrokes in one step', async () => {
    const { note } = await renderEditingProject();
    for (const value of ['Original note.', 'Original note. M', 'Original note. Mo', 'Original note. More'])
      fireEvent.change(note, { target: { value } });
    const undo = screen.getByRole('button', { name: 'Undo description' });
    fireEvent.click(undo);
    expect(note).toHaveValue('Original note');
    expect(undo).toBeDisabled();
  });

  it('starts a new description undo step after selecting another item and returning', async () => {
    await renderEditingProject();
    fireEvent.change(screen.getByDisplayValue('Original note'), { target: { value: 'First burst' } });
    // Leave and return within the typing pause; the next edit must not join the first burst.
    act(() => useAppStore.getState().set({ activeScreenshotId: null }));
    act(() => useAppStore.getState().set({ activeScreenshotId: 'shot' }));
    const note = await screen.findByDisplayValue('First burst');
    fireEvent.change(note, { target: { value: 'First burst, second burst' } });
    fireEvent.click(screen.getByRole('button', { name: 'Undo description' }));
    expect(await screen.findByDisplayValue('First burst')).toBeInTheDocument();
  });

  it('shares the semantic text color and manual override between Select and Text creation', async () => {
    await renderEditingProject();
    await waitFor(() =>
      expect(annotationCanvasSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ annotationColor: '#ffffff', theme: 'dark', tool: 'select' }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use color #22c55e' }));
    await waitFor(() =>
      expect(annotationCanvasSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ annotationColor: '#22c55e', theme: 'dark', tool: 'select' }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Text/ }));
    await waitFor(() =>
      expect(annotationCanvasSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ annotationColor: '#22c55e', theme: 'dark', tool: 'text' }),
      ),
    );
  });

  it('appends pasted screenshots and activates the newest one', async () => {
    let persisted = snapshot;
    const { editingSnapshot } = await renderEditingProject({
      pasteImage: vi.fn(async () => {
        const original = editingSnapshot.project.screenshots[0];
        persisted = {
          ...editingSnapshot,
          project: {
            ...editingSnapshot.project,
            screenshots: [
              original,
              {
                ...original,
                id: 'pasted',
                storedFilename: '002-pasted.png',
                originalFilename: 'pasted.png',
                title: 'pasted.png',
                position: 1,
                annotationFile: 'collections/001-collection/annotations/002-pasted.png.json',
                descriptionFile: 'collections/001-collection/descriptions/002-pasted.png.md',
              },
            ],
          },
        };
        return persisted;
      }),
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted, projectRevision: 'project-paste-2' },
      }),
    });
    pasteFromAddMenu();
    await waitFor(() => expect(useAppStore.getState().activeScreenshotId).toBe('pasted'));
  });

  it('keeps the newest transient notification after an earlier notification deadline passes', async () => {
    const state: { editingSnapshot?: ProjectSnapshot } = {};
    const pasteImage = vi.fn(async () => state.editingSnapshot!);
    state.editingSnapshot = (await renderEditingProject({ pasteImage })).editingSnapshot;
    vi.useFakeTimers();
    try {
      pasteFromAddMenu();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(document.querySelector('.toast')).toHaveTextContent('Screenshot pasted');

      act(() => vi.advanceTimersByTime(TOAST_STATUS_MS));
      expect(document.querySelector('.toast')).toBeNull();
      pasteFromAddMenu();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      act(() => vi.advanceTimersByTime(TOAST_STATUS_MS - 1));
      expect(document.querySelector('.toast')).toHaveTextContent('Screenshot pasted');
      expect(pasteImage).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows clipboard failures as a compact notification without Electron IPC wrappers', async () => {
    await renderEditingProject({
      pasteImage: vi.fn(async () => {
        throw new Error(
          "Error invoking remote method 'screenshots:paste': Error. The clipboard does not contain an image. Copy a screenshot and try again.",
        );
      }),
    });

    pasteFromAddMenu();
    const notification = await screen.findByTestId('error-toast');
    expect(notification).toHaveAttribute('role', 'alert');
    expect(notification).toHaveClass('toast', 'error-toast');
    expect(notification).toHaveTextContent(
      'The clipboard does not contain an image. Copy a screenshot and try again.',
    );
    expect(notification).not.toHaveTextContent('Error invoking remote method');
    expect(document.querySelector('.error-banner')).toBeNull();
  });

  it('only removes a real Error prefix from renderer error messages', () => {
    expect(userFacingErrorMessage('Error. Clipboard unavailable')).toBe('Clipboard unavailable');
    expect(userFacingErrorMessage('Errorless settings name')).toBe('Errorless settings name');
  });

  it('offers capture on Windows even when an older profile saved it as off', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const startRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'capture-cancelled', message: 'Cancelled.' },
    }));
    // DEFAULT_PREFERENCE_SETTINGS stores experimentalRegionCapture: false, like an older profile.
    await renderEditingProject({ startRegionCapture: startRegionCapture as never });

    fireEvent.click(await screen.findByRole('button', { name: 'Add screenshot' }));
    await waitFor(() => expect(startRegionCapture).toHaveBeenCalledOnce());
    fireEvent.keyDown(document.body, { key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(startRegionCapture).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Screen capture is off/)).not.toBeInTheDocument();
  });

  it('admits one capture at a time and treats an overlay cancel as a quiet normal outcome', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    let resolveCapture!: (value: unknown) => void;
    const startRegionCapture = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveCapture = resolve;
        }),
    );
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture: startRegionCapture as never,
    });
    const capture = await screen.findByTestId('add-screenshot');
    fireEvent.click(capture);
    fireEvent.click(capture);
    fireEvent.keyDown(document.body, { key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(startRegionCapture).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Choose a display' })).not.toBeInTheDocument();
    expect(startRegionCapture).toHaveBeenCalledWith({
      projectPath: '/workspace/project',
      collectionId: '001-collection',
      overlayMode: 'region',
    });
    await act(async () =>
      resolveCapture({
        ok: false,
        error: { code: 'capture-cancelled', message: 'Screen capture cancelled.', retryable: false },
      }),
    );
    expect(screen.queryByText('Screen capture cancelled.')).not.toBeInTheDocument();
  });

  it('restores an annotation tool chosen with its keyboard shortcut after Annotate', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const capturedSnapshotRef: { current?: ProjectSnapshot } = {};
    const startRegionCapture = vi.fn(async () => ({
      ok: true as const,
      value: {
        snapshot: capturedSnapshotRef.current!,
        screenshotId: 'captured',
        overlayAction: 'annotate' as const,
      },
    }));
    const { editingSnapshot } = await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: capturedSnapshotRef.current!, projectRevision: 'project-2' },
      }),
      startRegionCapture,
    });
    capturedSnapshotRef.current = {
      ...editingSnapshot,
      project: {
        ...editingSnapshot.project,
        screenshots: [
          ...editingSnapshot.project.screenshots,
          { ...editingSnapshot.project.screenshots[0]!, id: 'captured', position: 1 },
        ],
      },
    };

    fireEvent.keyDown(window, { key: 'r', code: 'KeyR' });
    await waitFor(() =>
      expect(annotationCanvasSpy.mock.calls.at(-1)?.[0]).toMatchObject({ tool: 'rectangle' }),
    );
    fireEvent.keyDown(window, { key: 'v', code: 'KeyV' });
    await waitFor(() => expect(annotationCanvasSpy.mock.calls.at(-1)?.[0]).toMatchObject({ tool: 'select' }));

    fireEvent.click(screen.getByTestId('add-screenshot'));
    await waitFor(() => expect(startRegionCapture).toHaveBeenCalledOnce());
    await screen.findByText('Screen capture added — annotate');
    await waitFor(() =>
      expect(annotationCanvasSpy.mock.calls.at(-1)?.[0]).toMatchObject({ tool: 'rectangle' }),
    );
  });

  it('keeps capture disabled until the native snapshot and project refresh are accepted', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    let holdRefresh = false;
    let releaseProjects!: (projects: never[]) => void;
    const listProjects = vi.fn(() =>
      holdRefresh ? new Promise<never[]>((resolve) => (releaseProjects = resolve)) : Promise.resolve([]),
    );
    const repeatLastRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'capture-cancelled' as const, message: 'Screen capture cancelled.', retryable: false },
    }));
    let resolveCapture!: (value: unknown) => void;
    const startRegionCapture = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveCapture = resolve;
        }),
    );
    const { editingSnapshot } = await renderEditingProject({
      listProjects,
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture: startRegionCapture as never,
      repeatLastRegionCapture: repeatLastRegionCapture as never,
    });
    fireEvent.click(await screen.findByTestId('add-screenshot'));
    await waitFor(() => expect(startRegionCapture).toHaveBeenCalledOnce());
    const progress = screen.getByTestId('add-screenshot');
    expect(progress).toBeDisabled();
    expect(progress).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    expect(screen.getByRole('menuitemradio', { name: 'Capture after 3 seconds' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByTestId('add-item-trigger'));

    fireEvent.keyDown(document.body, { key: '6', code: 'Digit6', ctrlKey: true, shiftKey: true });
    expect(repeatLastRegionCapture).not.toHaveBeenCalled();

    holdRefresh = true;
    await act(async () =>
      resolveCapture({ ok: true, value: { snapshot: editingSnapshot, screenshotId: 'shot' } }),
    );
    await waitFor(() => expect(releaseProjects).toBeTypeOf('function'));
    expect(screen.getByTestId('add-screenshot')).toBeDisabled();
    await act(async () => releaseProjects([]));
    const ready = screen.getByTestId('add-screenshot');
    await waitFor(() => expect(ready).toBeEnabled());
    expect(ready).not.toHaveAttribute('aria-busy');
    fireEvent.keyDown(document.body, { key: '6', code: 'Digit6', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(repeatLastRegionCapture).toHaveBeenCalledOnce());
  });

  it.each([3, 5] as const)('starts a cancellable %ss capture delay from the Add menu', async (seconds) => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const startRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'capture-cancelled' as const, message: 'Screen capture cancelled.', retryable: false },
    }));
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture,
    });
    await screen.findByTestId('add-screenshot');
    takeDelayedScreenshot(seconds);
    await waitFor(() =>
      expect(startRegionCapture).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        collectionId: '001-collection',
        delaySeconds: seconds,
        overlayMode: 'region',
      }),
    );
    expect(screen.queryByText('Screen capture cancelled.')).not.toBeInTheDocument();
  });

  it('starts capture from the global hotkey IPC', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    let hotkey: (() => void) | undefined;
    const startRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'capture-cancelled' as const, message: 'Screen capture cancelled.', retryable: false },
    }));
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture,
      onRegionCaptureHotkey: (handler) => {
        hotkey = handler;
        return () => {
          hotkey = undefined;
        };
      },
      onCaptureTray: () => () => {},
    });
    expect(hotkey).toEqual(expect.any(Function));
    act(() => hotkey?.());
    await waitFor(() =>
      expect(startRegionCapture).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        collectionId: '001-collection',
        overlayMode: 'region',
      }),
    );
  });

  it('acknowledges the renderer after subscribing and preserves the tray capture mode', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    let trayCapture: ((mode: 'region' | 'window' | 'display') => void) | undefined;
    const captureRendererReady = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const startRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'capture-cancelled' as const, message: 'Screen capture cancelled.', retryable: false },
    }));
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture,
      onCaptureTray: (handler) => {
        trayCapture = handler;
        return () => {
          trayCapture = undefined;
        };
      },
      captureRendererReady,
    });
    expect(trayCapture).toEqual(expect.any(Function));
    expect(captureRendererReady).toHaveBeenCalledOnce();
    act(() => trayCapture?.('display'));
    await waitFor(() =>
      expect(startRegionCapture).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        collectionId: '001-collection',
        overlayMode: 'display',
      }),
    );
  });

  it('does not acknowledge tray capture until deferred startup has restored state', async () => {
    let resolveSettings!: (settings: Awaited<ReturnType<ImnotaBridge['getSettings']>>) => void;
    const captureRendererReady = vi.fn(async () => ({ ok: true as const, value: undefined }));
    renderApp({
      getSettings: () =>
        new Promise<Awaited<ReturnType<ImnotaBridge['getSettings']>>>((resolve) => {
          resolveSettings = resolve;
        }),
      captureRendererReady,
    });
    expect(await screen.findByText('Preparing your workspace…')).toBeInTheDocument();
    expect(captureRendererReady).not.toHaveBeenCalled();
    await act(async () =>
      resolveSettings({
        ...useAppStore.getState().settings,
        workspacePath: null,
      }),
    );
    await waitFor(() => expect(captureRendererReady).toHaveBeenCalledOnce());
  });

  it('starts Windows capture directly from the toolbar and shortcut without a display chooser', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const startRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'capture-cancelled' as const, message: 'Screen capture cancelled.', retryable: false },
    }));
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: { ...DEFAULT_PREFERENCE_SETTINGS, capture: { experimentalRegionCapture: true } },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture,
    });
    fireEvent.click(await screen.findByTestId('add-screenshot'));
    await waitFor(() =>
      expect(startRegionCapture).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        collectionId: '001-collection',
        overlayMode: 'region',
      }),
    );
    expect(screen.queryByRole('dialog', { name: 'Choose a display' })).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(startRegionCapture).toHaveBeenCalledTimes(2));
  });

  it('repairs the macOS Screen Recording permission and restarts from the error', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    const repairCapturePermission = vi.fn(async () => ({ ok: true as const, value: { reset: true } }));
    const relaunchForCapturePermission = vi.fn(async () => ({ ok: true as const, value: undefined }));
    await renderEditingProject({
      startRegionCapture: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'capture-permission-denied' as const,
          message: 'Imnota is not allowed to record the screen.',
          retryable: false,
        },
      })) as never,
      repairCapturePermission,
      relaunchForCapturePermission,
    });
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    fireEvent.click(screen.getByTestId('add-item-capture'));
    const fix = await screen.findByRole('button', { name: 'Fix permission' });
    fireEvent.click(fix);
    await waitFor(() => expect(repairCapturePermission).toHaveBeenCalledOnce());
    expect(await screen.findByTestId('error-toast')).toHaveTextContent('then restart Imnota');
    fireEvent.click(screen.getByRole('button', { name: 'Restart Imnota' }));
    await waitFor(() => expect(relaunchForCapturePermission).toHaveBeenCalledOnce());
  });

  it('offers no permission repair for other capture errors', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    await renderEditingProject({
      startRegionCapture: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'capture-failed' as const, message: 'The selection window stopped.', retryable: true },
      })) as never,
    });
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    fireEvent.click(screen.getByTestId('add-item-capture'));
    expect(await screen.findByTestId('error-toast')).toHaveTextContent('The selection window stopped.');
    expect(screen.queryByRole('button', { name: 'Fix permission' })).not.toBeInTheDocument();
  });

  it('starts capture from the primary Add screenshot action', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const startRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'capture-cancelled' as const, message: 'Screen capture cancelled.', retryable: false },
    }));
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture: startRegionCapture as never,
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Add screenshot' }));
    await waitFor(() =>
      expect(startRegionCapture).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        collectionId: '001-collection',
        overlayMode: 'region',
      }),
    );
  });

  it('starts capture from the empty canvas Add screenshot action', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const startRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'capture-cancelled' as const, message: 'Screen capture cancelled.', retryable: false },
    }));
    renderApp({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture,
    });
    await screen.findByTestId('library-full-search');
    act(() => useAppStore.getState().setProject(snapshot));

    fireEvent.click(await screen.findByTestId('empty-add-screenshot'));
    await waitFor(() =>
      expect(startRegionCapture).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        collectionId: '001-collection',
        overlayMode: 'region',
      }),
    );
  });

  it('rechecks the initiating target after a delayed flush before starting capture', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    let resolveSave!: (value: unknown) => void;
    const saveScreenshotContent = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );
    const startRegionCapture = vi.fn();
    const { note, editingSnapshot } = await renderEditingProject({
      saveScreenshotContent: saveScreenshotContent as never,
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture: startRegionCapture as never,
    });
    fireEvent.change(note, { target: { value: 'Needs flushing' } });
    fireEvent.click(await screen.findByTestId('add-screenshot'));
    await waitFor(() => expect(saveScreenshotContent).toHaveBeenCalledTimes(1));
    act(() => useAppStore.getState().set({ activeCollectionId: 'changed-during-flush' }));
    await act(async () =>
      resolveSave({
        project: editingSnapshot.project,
        savedScreenshotId: 'shot',
        conflictCreated: false,
        contentRevision: 'b'.repeat(64),
        projectRevision: 'project-content-2',
      }),
    );
    await waitFor(() => expect(startRegionCapture).not.toHaveBeenCalled());
  });

  it('repeats the last region without a display chooser and explains when this session has none', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const startRegionCapture = vi.fn();
    const repeatLastRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: {
        code: 'capture-unavailable' as const,
        message: 'Capture an area first. Repeat last area uses the last successful area from this session.',
        retryable: false,
      },
    }));
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture: startRegionCapture as never,
      repeatLastRegionCapture: repeatLastRegionCapture as never,
    });

    fireEvent.keyDown(document.body, { key: '6', code: 'Digit6', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(repeatLastRegionCapture).toHaveBeenCalledTimes(1));
    expect(repeatLastRegionCapture).toHaveBeenCalledWith({
      projectPath: '/workspace/project',
      collectionId: '001-collection',
    });
    expect(screen.queryByRole('dialog', { name: 'Choose a display' })).not.toBeInTheDocument();
    expect(startRegionCapture).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        'Capture an area first. Repeat last area uses the last successful area from this session.',
      ),
    ).toBeInTheDocument();
  });

  it('explains Linux capture unavailability from the shortcut', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64', configurable: true });
    const startRegionCapture = vi.fn();
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture: startRegionCapture as never,
    });
    fireEvent.keyDown(document.body, { key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Screen capture is unavailable on Linux — use Import or Paste',
    );
    expect(startRegionCapture).not.toHaveBeenCalled();
  });

  it('keeps a macOS permission-denied capture error visible', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    const startRegionCapture = vi.fn(async () => ({
      ok: false as const,
      error: {
        code: 'capture-permission-denied' as const,
        message:
          'Allow Screen Recording for Imnota in macOS System Settings, then try again. You can also use Import or Paste.',
        retryable: false,
      },
    }));
    await renderEditingProject({
      getPreferenceSettings: async () => ({
        ok: true,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            capture: { experimentalRegionCapture: true },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      startRegionCapture,
    });
    fireEvent.keyDown(document.body, { key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow Screen Recording');
  });

  it('buffers a capture without a current collection and restores the last-used collection', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const startRegionCapture = vi.fn(async () => ({
      ok: true as const,
      value: { buffered: true as const, overlayAction: 'save' as const },
    }));
    const loadProject = vi.fn(async () => snapshot);
    const commitBufferedCapture = vi.fn(async () => ({
      ok: true as const,
      value: { snapshot, screenshotId: 'captured' },
    }));
    const discardBufferedCapture = vi.fn(async () => ({ ok: true as const, value: undefined }));
    useAppStore.setState({
      recentCollections: [
        {
          projectPath: snapshot.projectPath,
          collectionId: '001-collection',
          openedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    await act(async () => {
      renderApp({
        getPreferenceSettings: async () => ({
          ok: true,
          value: {
            settings: {
              ...DEFAULT_PREFERENCE_SETTINGS,
              capture: { experimentalRegionCapture: true },
            },
            profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
          },
        }),
        listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
        loadProject,
        startRegionCapture,
        commitBufferedCapture,
        discardBufferedCapture,
      });
    });
    await screen.findByTestId('library-full-search');
    fireEvent.keyDown(document.body, { key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(startRegionCapture).toHaveBeenCalledWith({ overlayMode: 'region' }));
    await waitFor(() =>
      expect(commitBufferedCapture).toHaveBeenCalledWith({
        projectPath: snapshot.projectPath,
        collectionId: '001-collection',
      }),
    );
    expect(loadProject).toHaveBeenCalledWith(snapshot.projectPath);
    expect(discardBufferedCapture).not.toHaveBeenCalled();
  });

  it('discards a buffered capture when the destination prompt is cancelled', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const archived = {
      id: 'archived',
      name: 'Old',
      archived: true,
      createdAt: snapshot.project.createdAt,
      updatedAt: snapshot.project.updatedAt,
      overallContext: '',
    };
    const editingSnapshot: ProjectSnapshot = {
      ...snapshot,
      project: { ...snapshot.project, collections: [archived, snapshot.project.collections[0]!] },
    };
    const startRegionCapture = vi.fn(async () => ({
      ok: true as const,
      value: { buffered: true as const, overlayAction: 'save' as const },
    }));
    const commitBufferedCapture = vi.fn();
    const discardBufferedCapture = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const raiseMainWindow = vi.fn(async () => ({ ok: true as const, value: undefined }));
    await act(async () => {
      renderApp({
        getPreferenceSettings: async () => ({
          ok: true,
          value: {
            settings: {
              ...DEFAULT_PREFERENCE_SETTINGS,
              capture: { experimentalRegionCapture: true },
            },
            profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
          },
        }),
        startRegionCapture,
        commitBufferedCapture,
        discardBufferedCapture,
        raiseMainWindow,
      });
    });
    await screen.findByTestId('library-full-search');
    act(() => {
      useAppStore.getState().setProject(editingSnapshot);
      useAppStore.getState().set({ activeCollectionId: 'missing' });
    });
    fireEvent.keyDown(document.body, { key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Choose a collection' })).toBeInTheDocument();
    expect(raiseMainWindow).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(discardBufferedCapture).toHaveBeenCalledOnce());
    expect(commitBufferedCapture).not.toHaveBeenCalled();
  });

  it('keeps a buffered capture when inserting it fails', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    const startRegionCapture = vi.fn(async () => ({
      ok: true as const,
      value: { buffered: true as const, overlayAction: 'save' as const },
    }));
    const commitBufferedCapture = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'io-failure' as const, message: 'Disk full', retryable: true },
    }));
    const discardBufferedCapture = vi.fn(async () => ({ ok: true as const, value: undefined }));
    useAppStore.setState({
      recentCollections: [
        {
          projectPath: snapshot.projectPath,
          collectionId: '001-collection',
          openedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    await act(async () => {
      renderApp({
        getPreferenceSettings: async () => ({
          ok: true,
          value: {
            settings: {
              ...DEFAULT_PREFERENCE_SETTINGS,
              capture: { experimentalRegionCapture: true },
            },
            profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
          },
        }),
        listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
        loadProject: async () => snapshot,
        startRegionCapture,
        commitBufferedCapture,
        discardBufferedCapture,
      });
    });
    await screen.findByTestId('library-full-search');
    fireEvent.keyDown(document.body, { key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('Disk full');
    expect(commitBufferedCapture).toHaveBeenCalled();
    expect(discardBufferedCapture).not.toHaveBeenCalled();
  });

  it('preserves picker order and activates the last imported screenshot', async () => {
    const snapshotRef: { current?: ProjectSnapshot } = {};
    let persisted = snapshot;
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(async (input) => {
      const editingSnapshot = snapshotRef.current!;
      const original = editingSnapshot.project.screenshots[0];
      const added = input.paths.map((file, index) => ({
        ...original,
        id: `import-${index}`,
        storedFilename: `00${index + 2}-${file}`,
        originalFilename: file,
        title: file,
        position: index + 1,
        annotationFile: `collections/001-collection/annotations/00${index + 2}-${file}.json`,
        descriptionFile: `collections/001-collection/descriptions/00${index + 2}-${file}.md`,
      }));
      persisted = {
        ...editingSnapshot,
        project: { ...editingSnapshot.project, screenshots: [original, ...added] },
      };
      return persisted;
    });
    const { editingSnapshot } = await renderEditingProject({
      importImageFiles,
      getDroppedFilePath: (file) => file.name,
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted, projectRevision: 'project-import-2' },
      }),
    });
    snapshotRef.current = editingSnapshot;
    const first = new File(['first'], 'first.png', { type: 'image/png' });
    const second = new File(['second'], 'second.png', { type: 'image/png' });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [first, second] } });
    await waitFor(() => expect(importImageFiles).toHaveBeenCalled());
    expect(importImageFiles.mock.calls[0][0].paths).toEqual(['first.png', 'second.png']);
    await waitFor(() => expect(useAppStore.getState().activeScreenshotId).toBe('import-1'));
  });

  it('shows a partial import error while adopting committed items and restoring their collection', async () => {
    let persisted: ProjectSnapshot | undefined;
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(async () => {
      const original = persisted!.project.screenshots[0]!;
      persisted = {
        ...persisted!,
        project: {
          ...persisted!.project,
          collections: persisted!.project.collections.map((collection) => ({
            ...collection,
            archived: false,
          })),
          screenshots: [
            ...persisted!.project.screenshots,
            { ...original, id: 'partial-import', title: 'First image', position: 1 },
          ],
        },
      };
      throw new Error('Second image failed');
    });
    const loadProject = vi.fn(async () => persisted!);
    const { editingSnapshot } = await renderEditingProject({
      importImageFiles,
      loadProject,
      getDroppedFilePath: (file) => file.name,
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted!, projectRevision: 'project-partial-2' },
      }),
    });
    persisted = {
      ...editingSnapshot,
      project: {
        ...editingSnapshot.project,
        collections: editingSnapshot.project.collections.map((collection) => ({
          ...collection,
          archived: true,
        })),
      },
    };
    act(() => useAppStore.getState().setProject(persisted!));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['first'], 'first.png'), new File(['second'], 'second.png')] },
    });
    await waitFor(() => expect(importImageFiles).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Second image failed'));
    expect(screen.getByRole('alert')).toHaveTextContent('Some screenshots were added');
    expect(loadProject).toHaveBeenCalledWith(editingSnapshot.projectPath);
    expect(useAppStore.getState().snapshot?.project.screenshots.map((shot) => shot.id)).toContain(
      'partial-import',
    );
    expect(useAppStore.getState().snapshot?.project.collections[0]?.archived).toBe(false);
  });

  it('keeps the original import failure when the partial-result reload fails', async () => {
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(async () => {
      throw new Error('Image import failed');
    });
    const loadProject = vi.fn(async () => {
      throw new Error('Project reload failed');
    });
    const { editingSnapshot } = await renderEditingProject({
      importImageFiles,
      loadProject,
      getDroppedFilePath: (file) => file.name,
    });
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['first'], 'first.png')] },
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Image import failed'));
    expect(screen.getByRole('alert')).not.toHaveTextContent('Project reload failed');
    expect(useAppStore.getState().snapshot?.project.screenshots).toEqual(editingSnapshot.project.screenshots);
  });

  it('keeps the original import failure and open snapshot when watched recovery fails', async () => {
    const persisted: { current?: ProjectSnapshot } = {};
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(async () => {
      throw new Error('Second image failed');
    });
    const loadProject = vi.fn(async () => persisted.current!);
    const { editingSnapshot } = await renderEditingProject({
      importImageFiles,
      loadProject,
      getDroppedFilePath: (file) => file.name,
      reloadWatchedProject: async () => ({
        ok: false,
        error: { code: 'io-failure', message: 'Watch reload failed', retryable: true },
      }),
    });
    persisted.current = {
      ...editingSnapshot,
      project: {
        ...editingSnapshot.project,
        screenshots: [
          ...editingSnapshot.project.screenshots,
          { ...editingSnapshot.project.screenshots[0]!, id: 'partial-import', position: 1 },
        ],
      },
    };
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['first'], 'first.png'), new File(['second'], 'second.png')] },
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Second image failed'));
    expect(screen.getByRole('alert')).not.toHaveTextContent('Some screenshots were added');
    expect(useAppStore.getState().snapshot?.project.screenshots).toEqual(editingSnapshot.project.screenshots);
  });

  it('does not adopt partial imports from a project replaced at the same path', async () => {
    let rejectImport!: (reason: Error) => void;
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(
      () => new Promise<ProjectSnapshot>((_resolve, reject) => (rejectImport = reject)),
    );
    const loadProject = vi.fn(async () => snapshot);
    const { editingSnapshot } = await renderEditingProject({
      importImageFiles,
      loadProject,
      getDroppedFilePath: (file) => file.name,
    });
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['first'], 'first.png')] },
    });
    await waitFor(() => expect(importImageFiles).toHaveBeenCalledOnce());
    const replacement: ProjectSnapshot = {
      ...editingSnapshot,
      project: { ...editingSnapshot.project, id: 'replacement-project' },
    };
    act(() => useAppStore.getState().setProject(replacement));
    await act(async () => rejectImport(new Error('Original import failed')));
    expect(loadProject).not.toHaveBeenCalled();
    expect(useAppStore.getState().snapshot?.project.id).toBe('replacement-project');
  });

  it('does not adopt a failed import over a newly selected collection', async () => {
    let rejectImport!: (reason: Error) => void;
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(
      () => new Promise<ProjectSnapshot>((_resolve, reject) => (rejectImport = reject)),
    );
    const loadProject = vi.fn(async () => snapshot);
    await renderEditingProject({ importImageFiles, loadProject, getDroppedFilePath: (file) => file.name });
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['first'], 'first.png')] },
    });
    await waitFor(() => expect(importImageFiles).toHaveBeenCalledOnce());
    act(() => useAppStore.getState().set({ activeCollectionId: 'another-collection' }));
    await act(async () => rejectImport(new Error('Original import failed')));
    expect(loadProject).not.toHaveBeenCalled();
    expect(useAppStore.getState().activeCollectionId).toBe('another-collection');
  });

  it('does not report an unrelated collection addition as a partial import', async () => {
    const persisted: { current?: ProjectSnapshot } = {};
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(async () => {
      throw new Error('Image import failed');
    });
    const loadProject = vi.fn(async () => persisted.current!);
    const { editingSnapshot } = await renderEditingProject({
      importImageFiles,
      loadProject,
      getDroppedFilePath: (file) => file.name,
    });
    persisted.current = {
      ...editingSnapshot,
      project: {
        ...editingSnapshot.project,
        collections: [
          ...editingSnapshot.project.collections,
          { ...editingSnapshot.project.collections[0]!, id: 'other-collection', name: 'Other' },
        ],
        screenshots: [
          ...editingSnapshot.project.screenshots,
          {
            ...editingSnapshot.project.screenshots[0]!,
            id: 'unrelated-shot',
            collectionId: 'other-collection',
          },
        ],
      },
    };
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['first'], 'first.png')] },
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Image import failed'));
    expect(screen.getByRole('alert')).not.toHaveTextContent('Some screenshots were added');
    expect(loadProject).toHaveBeenCalledWith(editingSnapshot.projectPath);
    expect(useAppStore.getState().snapshot?.project.screenshots).toEqual(editingSnapshot.project.screenshots);
  });

  it('does not misreport a library refresh failure as a partial image import', async () => {
    const persisted: { current?: ProjectSnapshot } = {};
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(async () => persisted.current!);
    const loadProject = vi.fn(async () => persisted.current!);
    const listProjects = vi
      .fn<ImnotaBridge['listProjects']>()
      .mockResolvedValueOnce([])
      .mockRejectedValue(new Error('Project list unavailable'));
    const { editingSnapshot } = await renderEditingProject({
      importImageFiles,
      loadProject,
      listProjects,
      getDroppedFilePath: (file) => file.name,
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: persisted.current!, projectRevision: 'project-import-2' },
      }),
    });
    persisted.current = {
      ...editingSnapshot,
      project: {
        ...editingSnapshot.project,
        screenshots: [
          ...editingSnapshot.project.screenshots,
          { ...editingSnapshot.project.screenshots[0]!, id: 'imported', position: 1 },
        ],
      },
    };
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['first'], 'first.png')] },
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Project list unavailable'));
    expect(screen.getByRole('alert')).not.toHaveTextContent('Some screenshots were added');
    expect(loadProject).not.toHaveBeenCalled();
    expect(useAppStore.getState().snapshot?.project.screenshots.map((shot) => shot.id)).toContain('imported');
  });

  it('defers context autosave during a slow import and rebases it onto the import revision', async () => {
    let resolveImport!: (value: ProjectSnapshot) => void;
    const importedRef: { current?: ProjectSnapshot } = {};
    const importImageFiles = vi.fn<ImnotaBridge['importImageFiles']>(
      () =>
        new Promise<ProjectSnapshot>((resolve) => {
          resolveImport = resolve;
        }),
    );
    const saveMetadata = vi.fn(async ({ project }: { project: ProjectSnapshot['project'] }) => ({
      ok: true as const,
      value: {
        snapshot: { ...importedRef.current!, project, projectRevision: 'project-context-3' },
        projectRevision: 'project-context-3',
      },
    }));
    const { editingSnapshot } = await renderEditingProject({
      importImageFiles,
      getDroppedFilePath: (file) => file.name,
      reloadWatchedProject: async () => ({
        ok: true,
        value: { snapshot: importedRef.current!, projectRevision: 'project-import-2' },
      }),
      saveProjectCompareAndSwap: saveMetadata,
    });
    const file = new File(['slow'], 'slow.png', { type: 'image/png' });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await waitFor(() => expect(importImageFiles).toHaveBeenCalledOnce());
    vi.useFakeTimers();
    try {
      fireEvent.change(screen.getByRole('textbox', { name: 'Overall context' }), {
        target: { value: 'Typed during slow import' },
      });
      // Run past the 700 ms metadata autosave debounce without waiting in real time.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      expect(saveMetadata).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }

    const original = editingSnapshot.project.screenshots[0]!;
    importedRef.current = {
      ...editingSnapshot,
      projectRevision: 'project-import-2',
      project: {
        ...editingSnapshot.project,
        screenshots: [
          original,
          {
            ...original,
            id: 'slow-import',
            originalFilename: 'slow.png',
            storedFilename: '002-slow.png',
            title: 'slow.png',
            position: 1,
          },
        ],
      },
    };
    await act(async () => resolveImport(importedRef.current!));
    await waitFor(() => expect(saveMetadata).toHaveBeenCalledOnce());
    expect(saveMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 'project-import-2',
        project: expect.objectContaining({
          collections: [expect.objectContaining({ overallContext: 'Typed during slow import' })],
          screenshots: expect.arrayContaining([expect.objectContaining({ id: 'slow-import' })]),
        }),
      }),
    );
    await waitFor(() =>
      expect(useAppStore.getState().snapshot?.project.collections[0]?.overallContext).toBe(
        'Typed during slow import',
      ),
    );
  });

  it('restores the selected settings category through Back and Forward navigation', async () => {
    renderApp();
    await screen.findByTestId('library-full-search');

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Shortcuts' }));
    expect(screen.getByRole('button', { name: 'Shortcuts' })).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    await screen.findByRole('heading', { name: 'Projects' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByTestId('settings-view');
    expect(screen.getByRole('button', { name: 'Shortcuts' })).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    await screen.findByRole('heading', { name: 'Projects' });
    expect(useAppStore.getState().view).toBe('projects');
  });

  it('returns from Settings to the selected workspace and restores its page on Forward', async () => {
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath, icon: 'target' }],
      loadProject: async () => snapshot,
    });
    await screen.findByTestId('library-full-search');
    fireEvent.click(document.querySelector<HTMLButtonElement>('.project-row-main')!);
    await waitFor(() => expect(useAppStore.getState().view).toBe('workspace'));

    fireEvent.click(screen.getByTestId('settings-button'));
    await screen.findByTestId('settings-view');
    expect(screen.getByRole('button', { name: 'Back to workspace' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Shortcuts' }));
    document.querySelector<HTMLElement>('.settings-view > .settings-grid')!.scrollTop = 137;

    fireEvent.click(screen.getByRole('button', { name: 'Back to workspace' }));
    await waitFor(() => expect(useAppStore.getState().view).toBe('workspace'));
    expect(useAppStore.getState().snapshot?.projectPath).toBe(snapshot.projectPath);
    expect(useAppStore.getState().activeCollectionId).toBe('001-collection');
    expect(screen.getByTestId('settings-button')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    await screen.findByTestId('settings-view');
    expect(screen.getByRole('button', { name: 'Shortcuts' })).toHaveAttribute('aria-current', 'page');
    await waitFor(() =>
      expect(document.querySelector<HTMLElement>('.settings-view > .settings-grid')?.scrollTop).toBe(137),
    );
    expect(screen.getByRole('button', { name: 'Back to workspace' })).toHaveFocus();
  });

  it('restores a history project from disk when it is absent from the cached project list', async () => {
    let listed = [{ ...snapshot.project, projectPath: snapshot.projectPath, icon: 'target' as const }];
    const listProjects = vi.fn(async () => listed);
    const loadProject = vi.fn(async () => ({ ...snapshot, projectRevision: 'project-1' }));
    renderApp({ listProjects, loadProject });
    await screen.findByTestId('library-full-search');
    fireEvent.click(document.querySelector<HTMLButtonElement>('.project-row-main')!);
    await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(snapshot.projectPath));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');

    listed = [];
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    await screen.findByRole('heading', { name: 'Projects' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByTestId('settings-view');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(snapshot.projectPath));

    expect(useAppStore.getState().view).toBe('workspace');
    expect(loadProject).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: 'a project freshly reported as archived',
      restore: async () => ({
        ...snapshot,
        projectRevision: 'project-2',
        project: { ...snapshot.project, status: 'archived' as const },
      }),
    },
    {
      name: 'a project folder reported as unavailable',
      restore: async () => {
        throw new Error('The selected project folder is unavailable.');
      },
    },
  ])('prunes $name when Back has no valid project destination', async ({ restore }) => {
    localStorage.setItem(
      'imnota:last-session',
      JSON.stringify({
        workspacePath: '/workspace',
        view: 'workspace',
        projectPath: snapshot.projectPath,
        collectionId: '001-collection',
        itemId: null,
        search: '',
        savedAt: new Date().toISOString(),
      }),
    );
    const loadProject = vi
      .fn<ImnotaBridge['loadProject']>()
      .mockResolvedValueOnce({ ...snapshot, projectRevision: 'project-1' })
      .mockImplementationOnce(restore);
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
      loadProject,
    });
    await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(snapshot.projectPath));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    await screen.findByRole('heading', { name: 'Projects' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByTestId('settings-view');

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(loadProject).toHaveBeenCalledTimes(2));
    expect(useAppStore.getState().view).toBe('settings');
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Forward' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    await screen.findByRole('heading', { name: 'Projects' });
  });

  it('keeps the new project confirmation after adopting its snapshot', async () => {
    const created = { ...snapshot, projectPath: '/workspace/new-project', projectRevision: 'created' };
    renderApp({ createProject: vi.fn(async () => created) });
    await screen.findByTestId('library-full-search');
    fireEvent.click(document.querySelector<HTMLButtonElement>('.side-nav-new-project')!);
    fireEvent.change(await screen.findByTestId('project-name-input'), { target: { value: 'New project' } });
    fireEvent.click(screen.getByTestId('create-project-submit'));
    await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(created.projectPath));
    expect(screen.getByText('Project created')).toBeVisible();
  });

  it('does not adopt a delayed project creation after newer navigation', async () => {
    let resolveCreate!: (value: ProjectSnapshot) => void;
    const createProject = vi.fn(
      () =>
        new Promise<ProjectSnapshot>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    renderApp({ createProject });
    await screen.findByTestId('library-full-search');
    fireEvent.click(document.querySelector<HTMLButtonElement>('.side-nav-new-project')!);
    fireEvent.change(await screen.findByTestId('project-name-input'), { target: { value: 'Created later' } });
    fireEvent.click(screen.getByTestId('create-project-submit'));
    await waitFor(() => expect(createProject).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    await act(async () =>
      resolveCreate({
        ...snapshot,
        projectPath: '/workspace/created-later',
        projectRevision: 'created-1',
      }),
    );

    expect(useAppStore.getState().view).toBe('settings');
    expect(useAppStore.getState().snapshot).toBeNull();
  });

  it('does not open a delayed edit dialog after newer navigation', async () => {
    let resolveLoad!: (value: ProjectSnapshot) => void;
    const loadProject = vi.fn(
      () =>
        new Promise<ProjectSnapshot>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
      loadProject,
    });
    fireEvent.click(await screen.findByTestId('project-edit-project-id'));
    await waitFor(() => expect(loadProject).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    await act(async () => resolveLoad({ ...snapshot, projectRevision: 'project-1' }));

    expect(useAppStore.getState().view).toBe('settings');
    expect(screen.queryByRole('dialog', { name: 'Edit project' })).not.toBeInTheDocument();
  });

  it('does not archive after navigation wins a delayed revision load', async () => {
    let resolveLoad!: (value: ProjectSnapshot) => void;
    const loadProject = vi.fn(
      () =>
        new Promise<ProjectSnapshot>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const setProjectArchived = vi.fn();
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
      loadProject,
      setProjectArchived,
    });
    fireEvent.click(await screen.findByTestId('project-archive-project-id'));
    await waitFor(() => expect(loadProject).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    await act(async () => resolveLoad({ ...snapshot, projectRevision: 'project-1' }));

    expect(useAppStore.getState().view).toBe('settings');
    expect(setProjectArchived).not.toHaveBeenCalled();
  });

  it('deletes a project from the library row after confirmation', async () => {
    const deleteProject = vi.fn(async () => {});
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
      deleteProject,
    });
    const deleteButton = await screen.findByTestId('project-delete-project-id');
    expect(deleteButton).toHaveAccessibleName(`Delete ${snapshot.project.name}`);
    expect(deleteButton).toHaveTextContent('');
    expect(screen.getByTestId('project-edit-project-id')).toHaveTextContent('');
    expect(screen.getByTestId('project-archive-project-id')).toHaveTextContent('');
    expect(screen.queryByRole('button', { name: 'Project actions' })).toBeNull();

    fireEvent.click(deleteButton);
    const dialog = await screen.findByRole('dialog', { name: `Delete ${snapshot.project.name}?` });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep project' }));
    expect(deleteProject).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByTestId('project-delete-project-id'));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
    await waitFor(() => expect(deleteProject).toHaveBeenCalledExactlyOnceWith(snapshot.projectPath));
    expect(await screen.findByText('Project moved to the system trash')).toBeInTheDocument();
  });

  describe('project duplication', () => {
    const source = { ...snapshot.project, projectPath: snapshot.projectPath };
    const copy: ProjectSnapshot = {
      ...snapshot,
      projectPath: '/workspace/project-copy',
      projectRevision: 'copy-1',
      project: { ...snapshot.project, id: 'project-copy-id', name: 'Project copy' },
    };

    it('duplicates an active project from its row and opens the copy', async () => {
      let copied = false;
      const listProjects = vi.fn(async () =>
        copied ? [source, { ...copy.project, projectPath: copy.projectPath }] : [source],
      );
      const duplicateProject = vi.fn<ImnotaBridge['duplicateProject']>(async () => {
        copied = true;
        return copy;
      });
      renderApp({ listProjects, duplicateProject });
      const duplicate = await screen.findByTestId('project-duplicate-project-id');
      expect(duplicate).toHaveAccessibleName('Duplicate Project');
      expect(duplicate).toHaveTextContent('');

      fireEvent.click(duplicate);
      await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(copy.projectPath));
      expect(duplicateProject).toHaveBeenCalledExactlyOnceWith(snapshot.projectPath);
      expect(useAppStore.getState().snapshot?.project.id).toBe('project-copy-id');
      expect(useAppStore.getState().projects.map((project) => project.id)).toEqual([
        'project-id',
        'project-copy-id',
      ]);
      expect(await screen.findByText('Project duplicated')).toBeVisible();
    });

    it('shows the backend failure, including a retained folder, without claiming success', async () => {
      const retained =
        'Duplicate failed; incomplete files were retained at /workspace/Project copy for manual inspection: Duplicate cleanup path changed.';
      renderApp({
        listProjects: async () => [source],
        duplicateProject: async () => {
          throw new Error(`Error invoking remote method 'projects:duplicate': Error: ${retained}`);
        },
      });
      fireEvent.click(await screen.findByTestId('project-duplicate-project-id'));

      expect(await screen.findByText(retained)).toBeVisible();
      expect(screen.queryByText('Project duplicated')).toBeNull();
      expect(useAppStore.getState().snapshot).toBeNull();
      expect(screen.getByTestId('project-duplicate-project-id')).toBeEnabled();
    });

    it('disables Duplicate on every row while one duplicate is in progress', async () => {
      let rejectDuplicate!: (reason: Error) => void;
      const duplicateProject = vi.fn(
        () =>
          new Promise<ProjectSnapshot>((_resolve, reject) => {
            rejectDuplicate = reject;
          }),
      );
      renderApp({
        listProjects: async () => [
          source,
          { ...source, id: 'other-id', projectPath: '/workspace/other', name: 'Other' },
        ],
        duplicateProject,
      });
      const first = await screen.findByTestId('project-duplicate-project-id');
      fireEvent.click(first);
      await waitFor(() => expect(first).toBeDisabled());
      expect(first).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByTestId('project-duplicate-other-id')).toBeDisabled();
      fireEvent.click(first);
      fireEvent.click(screen.getByTestId('project-duplicate-other-id'));
      expect(duplicateProject).toHaveBeenCalledOnce();

      await act(async () => rejectDuplicate(new Error('Disk full.')));
      expect(await screen.findByText('Disk full.')).toBeVisible();
      expect(first).toBeEnabled();
      expect(first).not.toHaveAttribute('aria-busy');
    });

    it('still reports a retained-folder failure after the user navigates away', async () => {
      const retained =
        'Duplicate failed; incomplete files were retained at /workspace/Project copy for manual inspection: Copy interrupted.';
      let rejectDuplicate!: (reason: Error) => void;
      renderApp({
        listProjects: async () => [source],
        duplicateProject: () =>
          new Promise<ProjectSnapshot>((_resolve, reject) => {
            rejectDuplicate = reject;
          }),
      });
      const duplicate = await screen.findByTestId('project-duplicate-project-id');
      fireEvent.click(duplicate);
      await waitFor(() => expect(duplicate).toBeDisabled());
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      await waitFor(() => expect(useAppStore.getState().view).toBe('settings'));

      await act(async () => rejectDuplicate(new Error(retained)));
      expect(await screen.findByText(retained)).toBeVisible();
      expect(screen.queryByText('Project duplicated')).toBeNull();
    });

    it('records the opened copy in history before refreshing the list', async () => {
      let copied = false;
      let releaseRefresh!: () => void;
      const listProjects = vi.fn(async () => {
        if (!copied) return [source];
        await new Promise<void>((resolve) => {
          releaseRefresh = resolve;
        });
        return [source, { ...copy.project, projectPath: copy.projectPath }];
      });
      const loadProject = vi.fn<ImnotaBridge['loadProject']>(async (projectPath) =>
        projectPath === copy.projectPath ? copy : snapshot,
      );
      renderApp({
        listProjects,
        loadProject,
        duplicateProject: async () => {
          copied = true;
          return copy;
        },
      });
      fireEvent.click(await screen.findByTestId('project-duplicate-project-id'));
      await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(copy.projectPath));
      await waitFor(() => expect(releaseRefresh).toBeTypeOf('function'));
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      await waitFor(() => expect(useAppStore.getState().view).toBe('settings'));
      await act(async () => releaseRefresh());
      expect(await screen.findByText('Project duplicated')).toBeVisible();

      // Back returns to the opened copy, not to the Library the duplicate started from.
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      await waitFor(() => expect(useAppStore.getState().view).toBe('workspace'));
      expect(useAppStore.getState().snapshot?.projectPath).toBe(copy.projectPath);
    });

    it('does not offer Duplicate for archived projects', async () => {
      renderApp({ listProjects: async () => [{ ...source, status: 'archived' as const }] });
      fireEvent.click(
        within(await screen.findByRole('group', { name: 'Show projects' })).getByRole('button', {
          name: 'Archived',
        }),
      );
      expect(await screen.findByTestId('project-restore-project-id')).toBeInTheDocument();
      expect(screen.queryByTestId('project-duplicate-project-id')).toBeNull();
    });
  });

  it('keeps a newer project open when deletion of the previous project finishes later', async () => {
    let resolveDelete!: () => void;
    let deleted = false;
    const deleteProject = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = () => {
            deleted = true;
            resolve();
          };
        }),
    );
    const nextSnapshot = {
      ...snapshot,
      projectPath: '/workspace/next-project',
      projectRevision: 'next-1',
      project: { ...snapshot.project, id: 'next-project', name: 'Next project' },
    };
    renderApp({
      listProjects: async () => (deleted ? [] : [{ ...snapshot.project, projectPath: snapshot.projectPath }]),
      deleteProject,
      openProjectDialog: async () => nextSnapshot,
    });
    fireEvent.click(await screen.findByTestId('project-delete-project-id'));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
    await waitFor(() => expect(deleteProject).toHaveBeenCalledExactlyOnceWith(snapshot.projectPath));
    fireEvent.keyDown(window, { key: 'o', code: 'KeyO', ctrlKey: true });
    await waitFor(() => expect(useAppStore.getState().snapshot?.projectPath).toBe(nextSnapshot.projectPath));
    await act(async () => resolveDelete());

    expect(useAppStore.getState().snapshot?.projectPath).toBe(nextSnapshot.projectPath);
    expect(screen.queryByRole('dialog', { name: `Delete ${snapshot.project.name}?` })).toBeNull();
    expect(useAppStore.getState().projects).toEqual([]);
    expect(deleteProject).toHaveBeenCalledTimes(1);
  });

  it('lets screenshot selection supersede an older delayed project open', async () => {
    let resolveOpen!: (value: ProjectSnapshot) => void;
    const openProjectDialog = vi.fn(
      () =>
        new Promise<ProjectSnapshot>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    const { editingSnapshot } = await renderEditingProject({ openProjectDialog });
    const second = {
      ...editingSnapshot.project.screenshots[0]!,
      id: 'second-shot',
      title: 'Second screen',
      position: 1,
    };
    act(() =>
      useAppStore.setState((state) => ({
        snapshot: {
          ...state.snapshot!,
          project: {
            ...state.snapshot!.project,
            screenshots: [...state.snapshot!.project.screenshots, second],
          },
        },
      })),
    );

    fireEvent.keyDown(window, { key: 'o', code: 'KeyO', ctrlKey: true });
    await waitFor(() => expect(openProjectDialog).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByTestId('screenshot-second-shot'));
    await waitFor(() => expect(useAppStore.getState().activeScreenshotId).toBe('second-shot'));
    await act(async () =>
      resolveOpen({
        ...snapshot,
        projectPath: '/workspace/older-open',
        projectRevision: 'older-1',
      }),
    );

    expect(useAppStore.getState().snapshot?.projectPath).toBe(editingSnapshot.projectPath);
    expect(useAppStore.getState().activeScreenshotId).toBe('second-shot');
  });

  it('surfaces a project edit load failure without opening the dialog', async () => {
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath }],
      loadProject: async () => {
        throw new Error('Project metadata is unavailable');
      },
    });
    fireEvent.click(await screen.findByTestId('project-edit-project-id'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Project metadata is unavailable');
    expect(screen.queryByRole('dialog', { name: 'Edit project' })).not.toBeInTheDocument();
  });

  it('unpins a project that is not open through a revision-checked metadata update', async () => {
    let favourite = true;
    const updateProjectMetadata = vi.fn<ImnotaBridge['updateProjectMetadata']>(async (input) => {
      favourite = input.patch.favourite ?? favourite;
      return { ...snapshot, projectRevision: 'project-2', project: { ...snapshot.project, favourite } };
    });
    renderApp({
      listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath, favourite }],
      loadProject: async () => ({ ...snapshot, projectRevision: 'project-1' }),
      updateProjectMetadata,
    });
    const unpin = await screen.findByRole('button', { name: `Unpin ${snapshot.project.name}` });
    const pinned = within(document.getElementById('pinned-projects')!);
    expect(pinned.getByRole('button', { name: `Unpin ${snapshot.project.name}` })).toBe(unpin);
    fireEvent.click(unpin);

    expect(await pinned.findByText(/Pin a project from Recent/)).toBeInTheDocument();
    expect(updateProjectMetadata).toHaveBeenCalledExactlyOnceWith({
      projectPath: snapshot.projectPath,
      expectedRevision: 'project-1',
      patch: { favourite: false },
    });
    expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument();
  });
  describe.each([true, false])('safe closed-project pin errors (initially pinned: %s)', (favourite) => {
    const privatePath = 'C:\\Users\\PrivateName\\PrivateWorkspace\\project\\project.json';
    it.each<[string, string, string, string?]>([
      [
        'EACCES',
        `EACCES: permission denied, open '${privatePath}'`,
        "The project folder can't be written. Check its permissions.",
      ],
      [
        'EPERM',
        `EPERM: operation not permitted, open '${privatePath}'`,
        "The project folder can't be written. Check its permissions.",
      ],
      [
        'EROFS',
        `EROFS: read-only file system, open '${privatePath}'`,
        "The project folder can't be written. Check its permissions.",
      ],
      [
        'revision conflict',
        'The project changed before this update. Reload it and try again.',
        'The project changed. Try again.',
      ],
      [
        'ENOSPC',
        `ENOSPC: no space left on device, write '${privatePath}'`,
        'The disk is full. Free up space and try again.',
      ],
      [
        'ENOSPC with EACCES in the path',
        `ENOSPC: no space left on device, write '${privatePath}\\EACCES\\project.json'`,
        'The disk is full. Free up space and try again.',
      ],
      [
        'EACCES with ENOSPC in the path',
        `EACCES: permission denied, open '${privatePath}\\ENOSPC\\project.json'`,
        "The project folder can't be written. Check its permissions.",
      ],
      [
        'EACCES with ENOENT in the path',
        `EACCES: permission denied, open '${privatePath}\\ENOENT\\project.json'`,
        "The project folder can't be written. Check its permissions.",
      ],
      [
        'structured ENOSPC with EACCES in the path',
        `Storage failure at '${privatePath}\\EACCES\\project.json'`,
        'The disk is full. Free up space and try again.',
        'ENOSPC',
      ],
      [
        'structured EACCES with ENOSPC in the path',
        `Storage failure at '${privatePath}\\ENOSPC\\project.json'`,
        "The project folder can't be written. Check its permissions.",
        'EACCES',
      ],
      [
        'ENOENT',
        `ENOENT: no such file or directory, open '${privatePath}'`,
        'The project is no longer available.',
      ],
      ['project gone', 'The selected project folder is unavailable.', 'The project is no longer available.'],
      [
        'unknown',
        `Unexpected storage failure at '${privatePath}'`,
        `The project could not be ${favourite ? 'unpinned' : 'pinned'}. Try again.`,
      ],
      ...[
        'EACCES',
        'ENOENT',
        'not found',
        'missing',
        'no such file',
        'revision-conflict',
        'The project changed before this update',
        'The project changed while the save was prepared',
        'The selected project folder is unavailable',
      ].map<[string, string, string]>((pathToken) => [
        `unknown with ${pathToken} only in the path`,
        `Unexpected storage failure at '${privatePath}\\${pathToken}\\project.json'`,
        `The project could not be ${favourite ? 'unpinned' : 'pinned'}. Try again.`,
      ]),
    ])('shows safe, actionable feedback for %s', async (_kind, detail, expectedMessage, code) => {
      const updateProjectMetadata = vi.fn<ImnotaBridge['updateProjectMetadata']>(async () => {
        throw Object.assign(
          new Error(`Error invoking remote method 'project:update-metadata': Error: ${detail}`),
          code ? { code } : {},
        );
      });
      if (!favourite)
        useAppStore.setState({
          recentCollections: [
            { projectPath: snapshot.projectPath, collectionId: '001-collection', openedAt: '2026-01-01' },
          ],
        });
      renderApp({
        listProjects: async () => [{ ...snapshot.project, projectPath: snapshot.projectPath, favourite }],
        loadProject: async () => ({ ...snapshot, projectRevision: 'project-1' }),
        updateProjectMetadata,
      });
      fireEvent.click(
        await screen.findByRole('button', {
          name: `${favourite ? 'Unpin' : 'Pin'} ${snapshot.project.name}`,
        }),
      );

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(expectedMessage);
      expect(alert).not.toHaveTextContent(
        /PrivateName|PrivateWorkspace|project\.json|[A-Z]:\\|EACCES|EPERM|EROFS|ENOSPC|ENOENT/,
      );
      expect(document.body).not.toHaveTextContent(detail);
      expect(updateProjectMetadata).toHaveBeenCalledExactlyOnceWith({
        projectPath: snapshot.projectPath,
        expectedRevision: 'project-1',
        patch: { favourite: !favourite },
      });
    });
  });

  it.each(['failure', 'success'] as const)(
    'reports a closed-project unpin outcome after opening it mid-request (%s)',
    async (outcome) => {
      let disk = {
        ...snapshot,
        projectRevision: 'project-1',
        project: { ...snapshot.project, favourite: true },
      };
      let resolveUpdate!: (value: ProjectSnapshot) => void;
      let rejectUpdate!: (reason: Error) => void;
      const updateProjectMetadata = vi.fn<ImnotaBridge['updateProjectMetadata']>(
        () =>
          new Promise((resolve, reject) => {
            resolveUpdate = resolve;
            rejectUpdate = reject;
          }),
      );
      const listProjects = vi.fn(async () => [{ ...disk.project, projectPath: disk.projectPath }]);
      renderApp({
        listProjects,
        loadProject: async () => disk,
        updateProjectMetadata,
        reloadWatchedProject: async () => ({
          ok: true,
          value: { snapshot: disk, projectRevision: disk.projectRevision },
        }),
      });
      fireEvent.click(await screen.findByRole('button', { name: `Unpin ${snapshot.project.name}` }));
      await waitFor(() => expect(updateProjectMetadata).toHaveBeenCalledOnce());
      const pinned = within(document.getElementById('pinned-projects')!);
      fireEvent.click(pinned.getByRole('button', { name: `${snapshot.project.name} 1 collection` }));
      await screen.findByRole('textbox', { name: 'Overall context' });
      expect(useAppStore.getState().snapshot?.project.favourite).toBe(true);
      const listCallsBeforeCompletion = listProjects.mock.calls.length;

      await act(async () => {
        if (outcome === 'failure')
          rejectUpdate(
            new Error(
              "Error invoking remote method 'project:update-metadata': Error: Project metadata is unavailable.",
            ),
          );
        else {
          disk = {
            ...disk,
            projectRevision: 'project-2',
            project: { ...disk.project, favourite: false },
          };
          resolveUpdate(disk);
        }
      });

      if (outcome === 'failure') {
        expect(await screen.findByRole('alert')).toHaveTextContent(
          'The project could not be unpinned. Try again.',
        );
        expect(pinned.getByRole('button', { name: `Unpin ${snapshot.project.name}` })).toBeInTheDocument();
      } else {
        expect(await pinned.findByText(/Pin a project from Recent/)).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      }
      await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(listCallsBeforeCompletion + 1));
      expect(useAppStore.getState().snapshot?.projectPath).toBe(snapshot.projectPath);
      expect(useAppStore.getState().snapshot?.project.favourite).toBe(disk.project.favourite);
      expect(screen.getByRole('textbox', { name: 'Overall context' })).toBeInTheDocument();
    },
  );

  it('finishes an in-flight editor save before starting a closed-project pin mutation', async () => {
    const closed = {
      ...snapshot,
      projectPath: '/workspace/closed',
      projectRevision: 'closed-1',
      project: { ...snapshot.project, id: 'closed', name: 'Closed project', favourite: true },
    };
    let resolveSave!: (value: Awaited<ReturnType<ImnotaBridge['saveProjectCompareAndSwap']>>) => void;
    const saveMetadata = vi.fn<ImnotaBridge['saveProjectCompareAndSwap']>(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );
    const loadProject = vi.fn(async () => closed);
    const updateProjectMetadata = vi.fn(async () => ({
      ...closed,
      projectRevision: 'closed-2',
      project: { ...closed.project, favourite: false },
    }));
    const { editingSnapshot } = await renderEditingProject({
      listProjects: async () => [{ ...closed.project, projectPath: closed.projectPath }],
      loadProject,
      updateProjectMetadata,
      saveProjectCompareAndSwap: saveMetadata,
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Overall context' }), {
      target: { value: 'Already saving' },
    });
    fireEvent.keyDown(window, { key: 's', code: 'KeyS', ctrlKey: true });
    await waitFor(() => expect(saveMetadata).toHaveBeenCalledOnce());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Unpin Closed project' })));
    expect(loadProject).not.toHaveBeenCalled();
    expect(updateProjectMetadata).not.toHaveBeenCalled();
    await act(async () =>
      resolveSave({
        ok: true,
        value: {
          snapshot: { ...editingSnapshot, project: saveMetadata.mock.calls[0]![0].project },
          projectRevision: 'project-saved',
        },
      }),
    );
    await waitFor(() => expect(updateProjectMetadata).toHaveBeenCalledOnce());
    expect(useAppStore.getState().snapshot?.projectPath).toBe(editingSnapshot.projectPath);
    expect(useAppStore.getState().snapshot?.project.collections[0]?.overallContext).toBe('Already saving');
  });

  it.each(['before', 'after', 'toolbar repin', 'sidebar unpin', 'navigation during reload'] as const)(
    'reconciles a closed-project unpin with an open editor (%s)',
    async (editTiming) => {
      const pinnedSnapshot = {
        ...snapshot,
        projectRevision: 'project-1',
        project: { ...snapshot.project, favourite: true },
      };
      let disk = {
        ...pinnedSnapshot,
        projectRevision: 'project-2',
        project: { ...snapshot.project, favourite: false },
      };
      let resolveUpdate!: (value: ProjectSnapshot) => void;
      const updateProjectMetadata = vi.fn<ImnotaBridge['updateProjectMetadata']>(
        () =>
          new Promise((resolve) => {
            resolveUpdate = resolve;
          }),
      );
      const saveMetadata = vi.fn<ImnotaBridge['saveProjectCompareAndSwap']>(async (input) => {
        expect(input.expectedRevision).toBe(disk.projectRevision);
        disk = { ...disk, project: input.project, projectRevision: 'project-3' };
        return { ok: true, value: { snapshot: disk, projectRevision: disk.projectRevision } };
      });
      let resolveReload!: (value: Awaited<ReturnType<WorkflowBridge['reloadWatchedProject']>>) => void;
      const reloadWatchedProject = vi.fn<WorkflowBridge['reloadWatchedProject']>(async () => {
        if (editTiming === 'navigation during reload')
          return new Promise((resolve) => {
            resolveReload = resolve;
          });
        return { ok: true, value: { snapshot: disk, projectRevision: disk.projectRevision } };
      });
      renderApp({
        listProjects: async () => [{ ...pinnedSnapshot.project, projectPath: snapshot.projectPath }],
        loadProject: async () => pinnedSnapshot,
        updateProjectMetadata,
        startProjectWatch: async ({ projectPath }) => ({
          ok: true,
          value: { watchId: 'watch', projectPath, projectRevision: 'project-2' },
        }),
        reloadWatchedProject,
        openProjectDialog: async () => disk,
        saveProjectCompareAndSwap: saveMetadata,
      });
      fireEvent.click(await screen.findByRole('button', { name: `Unpin ${snapshot.project.name}` }));
      await waitFor(() => expect(updateProjectMetadata).toHaveBeenCalledOnce());
      fireEvent.click(
        within(document.getElementById('pinned-projects')!).getByRole('button', {
          name: `${snapshot.project.name} 1 collection`,
        }),
      );
      let context = await screen.findByRole('textbox', { name: 'Overall context' });
      if (editTiming === 'before') fireEvent.change(context, { target: { value: 'Context during unpin' } });
      if (editTiming === 'toolbar repin')
        fireEvent.click(screen.getByRole('button', { name: 'Remove from favourites' }));
      if (editTiming === 'sidebar unpin')
        fireEvent.click(
          within(document.getElementById('pinned-projects')!).getByRole('button', {
            name: `Unpin ${snapshot.project.name}`,
          }),
        );
      await act(async () => resolveUpdate(disk));
      if (editTiming === 'navigation during reload') {
        await waitFor(() => expect(reloadWatchedProject).toHaveBeenCalledOnce());
        fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
        await screen.findByTestId('settings-view');
        await act(async () =>
          resolveReload({ ok: true, value: { snapshot: disk, projectRevision: disk.projectRevision } }),
        );
        expect(useAppStore.getState().view).toBe('settings');
        expect(useAppStore.getState().snapshot).toBeNull();
        fireEvent.keyDown(window, { key: 'o', code: 'KeyO', ctrlKey: true });
        context = await screen.findByRole('textbox', { name: 'Overall context' });
      }
      if (editTiming !== 'before') fireEvent.change(context, { target: { value: 'Context during unpin' } });
      fireEvent.keyDown(window, { key: 's', code: 'KeyS', ctrlKey: true });
      await waitFor(() => expect(saveMetadata).toHaveBeenCalledOnce());
      expect(saveMetadata.mock.calls[0]![0].project.favourite).toBe(editTiming === 'toolbar repin');
      expect(disk.project.favourite).toBe(editTiming === 'toolbar repin');
      expect(disk.project.collections[0]?.overallContext).toBe('Context during unpin');
      expect(useAppStore.getState().snapshot?.project.favourite).toBe(editTiming === 'toolbar repin');
      expect(updateProjectMetadata).toHaveBeenCalledOnce();
    },
  );

  it.each(['success', 'error', 'navigation during load', 'navigation during update'] as const)(
    'releases the closed-project pin mutation so later editor saves can complete (%s)',
    async (outcome) => {
      const pinnedSnapshot = {
        ...snapshot,
        projectRevision: 'project-1',
        project: { ...snapshot.project, favourite: true },
      };
      let resolveLoad!: (value: ProjectSnapshot) => void;
      const loadProject = vi.fn<ImnotaBridge['loadProject']>(
        () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          }),
      );
      let resolveUpdate!: (value: ProjectSnapshot) => void;
      let rejectUpdate!: (reason: Error) => void;
      const updateProjectMetadata = vi.fn<ImnotaBridge['updateProjectMetadata']>(
        () =>
          new Promise((resolve, reject) => {
            resolveUpdate = resolve;
            rejectUpdate = reject;
          }),
      );
      const saveMetadata = vi.fn<ImnotaBridge['saveProjectCompareAndSwap']>(async ({ project }) => ({
        ok: true,
        value: { snapshot: { ...pinnedSnapshot, project }, projectRevision: 'project-saved' },
      }));
      const listProjects = vi.fn(async () => [
        { ...pinnedSnapshot.project, projectPath: snapshot.projectPath },
      ]);
      renderApp({
        listProjects,
        loadProject,
        updateProjectMetadata,
        saveProjectCompareAndSwap: saveMetadata,
        openProjectDialog: async () => pinnedSnapshot,
      });
      fireEvent.click(await screen.findByRole('button', { name: `Unpin ${snapshot.project.name}` }));
      await waitFor(() => expect(loadProject).toHaveBeenCalledOnce());
      if (outcome === 'navigation during load') {
        fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
        await screen.findByTestId('settings-view');
      }
      await act(async () => resolveLoad(pinnedSnapshot));
      if (outcome === 'navigation during load') {
        expect(updateProjectMetadata).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(updateProjectMetadata).toHaveBeenCalledOnce());
        if (outcome === 'navigation during update') {
          fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
          await screen.findByTestId('settings-view');
        }
        await act(async () => {
          if (outcome === 'error') rejectUpdate(new Error('Pin update failed'));
          else
            resolveUpdate({
              ...pinnedSnapshot,
              projectRevision: 'project-2',
              project: { ...pinnedSnapshot.project, favourite: false },
            });
        });
      }
      if (outcome.startsWith('navigation')) {
        expect(useAppStore.getState().view).toBe('settings');
        expect(useAppStore.getState().snapshot).toBeNull();
      }
      if (outcome === 'error')
        expect(await screen.findByRole('alert')).toHaveTextContent(
          'The project could not be unpinned. Try again.',
        );
      if (outcome === 'success') expect(listProjects).toHaveBeenCalledTimes(2);
      fireEvent.keyDown(window, { key: 'o', code: 'KeyO', ctrlKey: true });
      const context = await screen.findByRole('textbox', { name: 'Overall context' });
      fireEvent.change(context, { target: { value: 'Save after pin operation' } });
      fireEvent.keyDown(window, { key: 's', code: 'KeyS', ctrlKey: true });
      await waitFor(() => expect(saveMetadata).toHaveBeenCalledOnce());
      expect(saveMetadata.mock.calls[0]![0].project.collections[0]?.overallContext).toBe(
        'Save after pin operation',
      );
    },
  );

  it('archives a project and restores it from the Undo action with the returned revision', async () => {
    let archived = false;
    const listProjects = vi.fn(async () => [
      {
        ...snapshot.project,
        projectPath: snapshot.projectPath,
        status: archived ? ('archived' as const) : ('active' as const),
        icon: 'target' as const,
      },
    ]);
    const setProjectArchived = vi.fn<ImnotaBridge['setProjectArchived']>(async (input) => {
      archived = input.archived;
      return {
        ...snapshot,
        projectRevision: input.archived ? 'project-2' : 'project-3',
        project: { ...snapshot.project, status: input.archived ? 'archived' : 'active' },
      };
    });
    renderApp({
      listProjects,
      loadProject: async () => ({ ...snapshot, projectRevision: 'project-1' }),
      setProjectArchived,
    });
    expect((await screen.findAllByTestId('project-icon-target')).length).toBeGreaterThan(0);
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByTestId('project-archive-project-id'));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const undo = screen.getByRole('button', { name: 'Undo' });
      act(() => vi.advanceTimersByTime(TOAST_STATUS_MS + 1));
      expect(undo).toBeInTheDocument();
      fireEvent.click(undo);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    } finally {
      vi.useRealTimers();
    }

    expect(setProjectArchived).toHaveBeenCalledTimes(2);
    expect(setProjectArchived.mock.calls[0]?.[0]).toEqual({
      projectPath: snapshot.projectPath,
      expectedRevision: 'project-1',
      archived: true,
    });
    expect(setProjectArchived.mock.calls[1]?.[0]).toEqual({
      projectPath: snapshot.projectPath,
      expectedRevision: 'project-2',
      archived: false,
    });
    expect(await screen.findByTestId('project-archive-project-id')).toBeInTheDocument();

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByTestId('project-archive-project-id'));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(TOAST_ACTION_MS));
      expect(document.querySelector('.toast')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an archive without an Undo action when the backend returns no revision', async () => {
    const listProjects = vi.fn(async () => [
      {
        ...snapshot.project,
        projectPath: snapshot.projectPath,
        status: 'active' as const,
        icon: 'target' as const,
      },
    ]);
    renderApp({
      listProjects,
      loadProject: async () => ({ ...snapshot, projectRevision: 'project-1' }),
      setProjectArchived: async () => ({
        ...snapshot,
        project: { ...snapshot.project, status: 'archived' },
      }),
    });
    expect((await screen.findAllByTestId('project-icon-target')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('project-archive-project-id'));
    expect(await screen.findByRole('status')).toHaveTextContent('Project archived');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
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

  it('reveals the annotation selected from full-content library search', async () => {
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
    renderApp({
      listProjects: async () => [
        { ...snapshot.project, projectPath: snapshot.projectPath },
        { ...secondSnapshot.project, projectPath: secondSnapshot.projectPath },
      ],
      searchProjects,
      loadProject: async (projectPath) =>
        projectPath === secondSnapshot.projectPath ? secondSnapshot : editingSnapshot,
      loadScreenshotContent: async () => ({
        image: { filename: 'screen.png', dataUrl: '', width: 100, height: 100 },
        annotations: [],
        description: '',
        contentRevision: 'content-1',
      }),
    });
    const searchButton = await screen.findByTestId('library-full-search');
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

    await waitFor(() =>
      expect(annotationCanvasSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          selectedId: 'annotation-id',
          revealAnnotationId: 'annotation-id',
        }),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /^Projects/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Second project/ }));
    await waitFor(() =>
      expect(useAppStore.getState().snapshot?.projectPath).toBe(secondSnapshot.projectPath),
    );
    await waitFor(() =>
      expect(annotationCanvasSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ selectedId: null, revealAnnotationId: null }),
      ),
    );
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

  it('rejects a changed project identity or missing item without applying a search selection', async () => {
    const found: ContentSearchResult = {
      projectPath: snapshot.projectPath,
      projectId: 'original-id',
      projectName: 'Old project',
      collectionId: '001-collection',
      itemId: 'removed',
      kind: 'text',
      label: 'Old item',
      matchSource: 'markdown',
    };
    renderApp({
      searchContent: async () => ({ results: [found], warnings: [], totalMatches: 1 }),
      loadProject: async () => snapshot,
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
  });

  it('creates an automatically named empty collection and activates it', async () => {
    let finishCreate!: (result: ProjectSnapshot) => void;
    const editCollection = vi.fn(
      () =>
        new Promise<ProjectSnapshot>((resolve) => {
          finishCreate = resolve;
        }),
    );
    window.imnota = { editCollection } as unknown as ImnotaBridge;
    useAppStore.setState({ snapshot, activeCollectionId: '001-collection' });
    render(<CollectionControls onFlush={vi.fn(async () => {})} />);

    fireEvent.click(screen.getByRole('button', { name: 'New collection' }));

    await waitFor(() =>
      expect(editCollection).toHaveBeenCalledWith({
        projectPath: '/workspace/project',
        collectionId: '001-collection',
        action: 'create',
        name: undefined,
      }),
    );
    const created: ProjectSnapshot = {
      ...snapshot,
      project: {
        ...snapshot.project,
        collections: [
          { ...snapshot.project.collections[0], archived: true },
          {
            id: '002-collection',
            name: 'workspace / Collection 02',
            archived: false,
            createdAt: '2026-01-02',
            updatedAt: '2026-01-02',
            overallContext: '',
          },
        ],
      },
    };
    await act(async () => finishCreate(created));
    expect(useAppStore.getState().activeCollectionId).toBe('002-collection');
    expect(useAppStore.getState().activeScreenshotId).toBeNull();
  });

  it('keeps appearance out of workspace settings and reports preference failures', async () => {
    const setSettings = vi.fn(async () => ({ ...useAppStore.getState().settings }));
    window.imnota = {
      setSettings,
      onUpdateStatus: () => () => {},
      getUpdateStatus: async () => ({ state: 'idle' as const }),
    } as unknown as ImnotaBridge;
    render(<SettingsView />);

    expect(screen.getByRole('button', { name: 'Appearance' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('heading', { name: 'Privacy' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Workspace' }));
    expect(screen.queryByRole('heading', { name: 'Privacy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Dark' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    await act(async () => undefined);
    expect(setSettings).not.toHaveBeenCalled();

    setSettings.mockRejectedValueOnce(new Error('unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Shortcuts' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Interface scale' }), { target: { value: '1.1' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('This preference could not be saved');
  });

  it('shows eligible release guidance once and leaves Later available when acknowledgement persistence fails', async () => {
    const preferences = {
      ...DEFAULT_PREFERENCE_SETTINGS,
      updates: { whatsNewAcknowledgedVersion: undefined },
    };
    const savePreferences = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'io-failure' as const, message: 'disk unavailable', retryable: true },
    }));
    renderApp({
      getUpdateStatus: async () => ({ state: 'idle', currentVersion: '0.2.8', channel: 'stable' }),
      getPreferenceSettings: async () => ({
        ok: true as const,
        value: {
          settings: preferences,
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      setPreferenceSettings: savePreferences,
    });

    expect(await screen.findByTestId('whats-new-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(savePreferences).toHaveBeenCalledWith({ updates: { whatsNewAcknowledgedVersion: '0.2.8' } }),
    );
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
  });

  it('does not reopen acknowledged guidance on a repeat launch', async () => {
    renderApp({
      getUpdateStatus: async () => ({ state: 'idle', currentVersion: '0.2.8', channel: 'stable' }),
      getPreferenceSettings: async () => ({
        ok: true as const,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            updates: { whatsNewAcknowledgedVersion: '0.2.8' },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
    });
    await screen.findByTestId('app-shell');
    await screen.findByRole('heading', { name: 'Projects' });
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
  });

  it('replays what’s new from Settings after the version has been acknowledged', async () => {
    renderApp({
      getUpdateStatus: async () => ({ state: 'idle', currentVersion: '0.2.8', channel: 'stable' }),
      getPreferenceSettings: async () => ({
        ok: true as const,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            updates: { whatsNewAcknowledgedVersion: '0.2.8' },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
    });
    await screen.findByTestId('app-shell');
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    fireEvent.click(screen.getByRole('button', { name: 'What’s new' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replay what’s new' }));
    expect(await screen.findByTestId('whats-new-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
  });
});
