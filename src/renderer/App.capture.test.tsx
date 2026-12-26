import {
  snapshot,
  takeDelayedScreenshot,
  pasteFromAddMenu,
  renderApp,
  renderEditingProject,
} from './__tests__/app-fixtures';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge, ProjectSnapshot } from '../shared/types';
import { DEFAULT_PREFERENCE_SETTINGS } from '../shared/preferences';
import { useAppStore } from './store';

describe('feedback controls', () => {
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
});
