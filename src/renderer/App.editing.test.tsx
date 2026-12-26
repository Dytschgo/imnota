import { annotationCanvasSpy, pasteFromAddMenu, renderEditingProject } from './__tests__/app-fixtures';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge, ProjectSnapshot } from '../shared/types';
import { DEFAULT_PREFERENCE_SETTINGS } from '../shared/preferences';
import { CANVAS_COMMAND_EVENT, type CanvasCommand } from './canvas/commands';
import type { AnnotationCanvasProps } from './components/AnnotationCanvas';
import { useAppStore } from './store';
import { userFacingErrorMessage } from './user-facing-error';
import { TOAST_STATUS_MS } from './app/useToast';

describe('feedback controls', () => {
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
});
