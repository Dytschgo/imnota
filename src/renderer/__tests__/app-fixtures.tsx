import { setReloadProtection } from '../app/reload-guard';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { Profiler, type ProfilerOnRenderCallback } from 'react';
import type { ImnotaBridge, ProjectSnapshot, ScreenshotRecord } from '../../shared/types';
import type { WorkflowBridge } from '../../shared/workflow-bridge';
import { DEFAULT_PREFERENCE_SETTINGS } from '../../shared/preferences';
import { useAppStore } from '../store';
import App from '../App';
import { CANVAS_COMMAND_EVENT, type CanvasCommand } from '../canvas/commands';

// Import these fixtures before App in feature tests so Vitest registers the canvas mock first.
const annotationCanvasSpy = vi.hoisted(() => vi.fn());
export { annotationCanvasSpy };

const navigatorPlatformDescriptor = Object.getOwnPropertyDescriptor(navigator, 'platform');

vi.mock('../components/AnnotationCanvas', () => ({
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
    settings: { ...useAppStore.getState().settings, confirmBeforeDeletion: true },
  });
  if (navigatorPlatformDescriptor) Object.defineProperty(navigator, 'platform', navigatorPlatformDescriptor);
  else Reflect.deleteProperty(navigator, 'platform');
});

export const snapshot: ProjectSnapshot = {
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

export function takeDelayedScreenshot(seconds: 3 | 5): void {
  fireEvent.click(screen.getByTestId('add-item-trigger'));
  fireEvent.click(screen.getByRole('menuitemradio', { name: `Capture after ${seconds} seconds` }));
  fireEvent.click(screen.getByTestId('add-item-capture'));
}

export function pasteFromAddMenu(): void {
  fireEvent.click(screen.getByTestId('add-item-trigger'));
  fireEvent.click(screen.getByRole('menuitem', { name: /^Paste from clipboard/ }));
}

export function flushMicrotasks() {
  return act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

export function captureCanvasCommands(): CanvasCommand[] {
  const canvasProps = annotationCanvasSpy.mock.calls.at(-1)?.[0] as {
    stageRef: { current: { container(): HTMLElement } | null };
  };
  const container = document.createElement('div');
  canvasProps.stageRef.current = { container: () => container };
  const commands: CanvasCommand[] = [];
  container.addEventListener(CANVAS_COMMAND_EVENT, (event) => {
    commands.push((event as CustomEvent<CanvasCommand>).detail);
  });
  return commands;
}

export const screenshotContent: ImnotaBridge['loadScreenshotContent'] = async () => ({
  image: { filename: 'screen.png', dataUrl: '', width: 100, height: 100 },
  annotations: [],
  description: 'Original note',
  contentRevision: 'a'.repeat(64),
});

export let changeViewport: (narrow: boolean) => void;

export function renderApp(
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

export const screenshot: ScreenshotRecord = {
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
};

export async function renderEditingProject(
  overrides: Partial<ImnotaBridge & WorkflowBridge> = {},
  narrowViewport = false,
) {
  const editingSnapshot: ProjectSnapshot = {
    ...snapshot,
    project: {
      ...snapshot.project,
      screenshots: [{ ...screenshot }],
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
      loadScreenshotContent: screenshotContent,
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
