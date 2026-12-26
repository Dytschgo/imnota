import {
  annotationCanvasSpy,
  snapshot,
  changeViewport,
  renderApp,
  renderEditingProject,
} from './__tests__/app-fixtures';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge, ProjectSnapshot } from '../shared/types';
import { DEFAULT_PREFERENCE_SETTINGS } from '../shared/preferences';
import { CANVAS_COMMAND_EVENT, type CanvasCommand } from './canvas/commands';
import { useAppStore } from './store';

describe('feedback controls', () => {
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
    const description = screen.getByRole('textbox', { name: /description/i });
    description.focus();
    act(() => changeViewport(false));
    expect(screen.queryByRole('dialog', { name: 'Inspector' })).not.toBeInTheDocument();
    expect(description).toHaveFocus();
    act(() => changeViewport(true));
    fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
    expect(screen.getByRole('button', { name: 'Expand inspector' })).toHaveFocus();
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

  it('restores the selected settings category through Back and Forward navigation', async () => {
    renderApp();
    await screen.findByTestId('library-full-search');

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Shortcuts' }));
    expect(screen.getByRole('button', { name: 'Shortcuts' })).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    await screen.findByRole('heading', { name: 'Projects' });
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Appearance' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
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
});

it('omits unset navigation and search shortcut hints', async () => {
  renderApp({
    getPreferenceSettings: async () => ({
      ok: true,
      value: {
        settings: {
          ...DEFAULT_PREFERENCE_SETTINGS,
          shortcuts: {
            bindings: {
              'navigation.projects': null,
              'navigation.recent': null,
              'navigation.favourites': null,
              'project.search': null,
            },
          },
        },
        profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
      },
    }),
  });
  await screen.findByTestId('library-full-search');
  await waitFor(() => expect(screen.getByTestId('search-trigger')).toHaveAccessibleName('Search'));
  expect(screen.getByTestId('search-trigger').querySelector('kbd')).toBeNull();
  expect(screen.getByRole('button', { name: 'Projects' })).toHaveAttribute('title', 'Projects');
  expect(screen.getByRole('button', { name: 'View all recent' })).toHaveAttribute('title', 'Recent');
});

it.each([false, true])(
  'restores the Archived checkpoint and search with projects=%s',
  async (hasProjects) => {
    localStorage.setItem(
      'imnota:last-session',
      JSON.stringify({
        workspacePath: '/workspace',
        view: 'archived',
        projectPath: null,
        collectionId: '001-collection',
        itemId: null,
        search: 'archived phrase',
        savedAt: new Date().toISOString(),
      }),
    );
    const loadProject = vi.fn(async () => snapshot);
    renderApp({
      listProjects: async () =>
        hasProjects ? [{ ...snapshot.project, projectPath: snapshot.projectPath }] : [],
      loadProject,
    });
    await screen.findByRole('heading', { name: 'Archived', level: 1 });
    expect(useAppStore.getState().view).toBe('archived');
    expect(useAppStore.getState().search).toBe('archived phrase');
    expect(loadProject).not.toHaveBeenCalled();
    expect(localStorage.getItem('imnota:last-session')).toBeNull();
  },
);
