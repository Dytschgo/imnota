import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge, ProjectSnapshot, ScreenshotRecord } from '../../shared/types';
import { useAppStore } from '../store';
import { CollectionRail, type CollectionRailProps } from './CollectionRail';

function screenshot(
  id: string,
  collectionId: string,
  position: number,
  includeInExport = true,
): ScreenshotRecord {
  return {
    id,
    collectionId,
    originalFilename: `${id}.png`,
    storedFilename: `${id}.png`,
    title: `${id} title`,
    description: '',
    position,
    createdAt: `2026-01-0${position + 1}T00:00:00.000Z`,
    updatedAt: `2026-01-0${position + 1}T00:00:00.000Z`,
    priority: 'medium',
    annotationFile: `collections/${collectionId}/annotations/${id}.png.json`,
    descriptionFile: `collections/${collectionId}/descriptions/${id}.png.md`,
    originalWidth: 1280,
    originalHeight: 720,
    includeInExport,
  };
}

function projectSnapshot(): ProjectSnapshot {
  return {
    projectPath: '/workspace/project',
    thumbnails: {},
    recoveryFound: false,
    projectRevision: 'project-1',
    project: {
      schemaVersion: 3,
      id: 'project-id',
      name: 'Collection verification',
      description: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      status: 'active',
      favourite: false,
      collections: [
        {
          id: 'collection-a',
          name: 'Collection A',
          archived: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          overallContext: '',
        },
        {
          id: 'collection-b',
          name: 'Collection B',
          archived: false,
          createdAt: '2026-01-02T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
          overallContext: '',
        },
      ],
      screenshots: [
        screenshot('alpha', 'collection-a', 0),
        screenshot('beta', 'collection-a', 1, false),
        screenshot('gamma', 'collection-a', 2),
        screenshot('outside', 'collection-b', 7),
      ],
      exportPreferences: {
        includeOriginalScreenshots: true,
        includeAnnotationMetadata: true,
        template: 'default',
      },
    },
  };
}

function props(overrides: Partial<CollectionRailProps> = {}): CollectionRailProps {
  return {
    onFlush: vi.fn(async () => true),
    onSaveProject: vi.fn(async () => true),
    onUpdateProject: vi.fn(),
    onSelectScreenshot: vi.fn(),
    onSelectCollection: vi.fn(),
    onImport: vi.fn(),
    onPaste: vi.fn(),
    onMessage: vi.fn(),
    onSnapshot: vi.fn((snapshot, selectedId) => {
      useAppStore.getState().setProject(snapshot);
      if (selectedId) useAppStore.getState().set({ activeScreenshotId: selectedId });
    }),
    ...overrides,
  };
}

function row(id: string): HTMLElement {
  const item = screen.getByTestId(`screenshot-${id}`).closest('.shot-item');
  if (!item) throw new Error(`Screenshot row ${id} was not rendered.`);
  return item as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  const snapshot = projectSnapshot();
  useAppStore.setState({
    snapshot,
    activeCollectionId: 'collection-a',
    activeScreenshotId: 'alpha',
    leftPanelOpen: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAppStore.setState({
    snapshot: null,
    activeCollectionId: '001-collection',
    activeScreenshotId: null,
    leftPanelOpen: true,
  });
});

describe('CollectionRail', () => {
  it('routes row trash to that item without selecting it and keeps the eye as inclusion state', () => {
    const onDeleteItem = vi.fn();
    const onSelectScreenshot = vi.fn();
    render(<CollectionRail {...props({ onDeleteItem, onSelectScreenshot })} />);
    fireEvent.click(screen.getByTestId('item-delete-beta'));
    expect(onDeleteItem).toHaveBeenCalledWith('beta', 'screenshot');
    expect(onSelectScreenshot).not.toHaveBeenCalled();
    expect(screen.getByTestId('screenshot-export-toggle-beta')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('Evidence collection')).not.toBeInTheDocument();
    expect(screen.queryByText('Excluded')).not.toBeInTheDocument();
  });

  it('admits one collection operation while its preflight save is pending', async () => {
    let finishFlush!: (saved: boolean) => void;
    const onFlush = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishFlush = resolve;
        }),
    );
    const editCollection = vi.fn(async () => projectSnapshot());
    window.imnota = { editCollection } as unknown as ImnotaBridge;
    render(<CollectionRail {...props({ onFlush })} />);
    const create = screen.getByRole('button', { name: 'New collection' });
    fireEvent.click(create);
    fireEvent.click(create);
    expect(onFlush).toHaveBeenCalledOnce();
    expect(editCollection).not.toHaveBeenCalled();
    expect(create).toBeDisabled();
    await act(async () => finishFlush(true));
    await waitFor(() => expect(editCollection).toHaveBeenCalledOnce());
    expect(create).toBeEnabled();
  });

  it.each(['blocked', 'rejected'])('allows retry after a %s preflight save', async (failure) => {
    const onFlush = vi.fn(async () => true);
    if (failure === 'blocked') onFlush.mockResolvedValueOnce(false);
    else onFlush.mockRejectedValueOnce(new Error('Save unavailable'));
    const editCollection = vi.fn(async () => projectSnapshot());
    window.imnota = { editCollection } as unknown as ImnotaBridge;
    render(<CollectionRail {...props({ onFlush })} />);
    const create = screen.getByRole('button', { name: 'New collection' });
    fireEvent.click(create);
    await waitFor(() => expect(create).toBeEnabled());
    expect(editCollection).not.toHaveBeenCalled();
    if (failure === 'rejected') expect(screen.getByRole('alert')).toHaveTextContent('Save unavailable');
    fireEvent.click(create);
    await waitFor(() => expect(editCollection).toHaveBeenCalledOnce());
    expect(onFlush).toHaveBeenCalledTimes(2);
  });

  it('applies visibility to the selected conflict copy after flushing', async () => {
    const current = projectSnapshot();
    const text = {
      id: 'text',
      kind: 'text' as const,
      collectionId: 'collection-a',
      position: 4,
      includeInExport: true,
      createdAt: 'now',
      updatedAt: 'now',
      markdownFilename: 'text.md',
    };
    current.project.contentItems = [text];
    useAppStore.setState({ snapshot: current, activeScreenshotId: text.id });
    const onFlush = vi.fn(async () => {
      useAppStore.setState({
        snapshot: {
          ...current,
          project: {
            ...current.project,
            contentItems: [
              text,
              {
                ...text,
                id: 'conflict',
                position: 5,
                markdownFilename: 'conflict.md',
                includeInExport: false,
              },
            ],
          },
        },
        activeScreenshotId: 'conflict',
      });
      return true;
    });
    const onSaveProject = vi.fn(async () => true);
    render(<CollectionRail {...props({ onFlush, onSaveProject })} />);
    fireEvent.click(screen.getByTestId('screenshot-export-toggle-text'));
    await waitFor(() => expect(onSaveProject).toHaveBeenCalledOnce());
    const saved = useAppStore.getState().snapshot!.project.contentItems!;
    expect(saved.find((item) => item.id === 'text')?.includeInExport).toBe(true);
    expect(saved.find((item) => item.id === 'conflict')?.includeInExport).toBe(true);
  });
  it('orders text and drawings with screenshots and reorders them by keyboard', async () => {
    const current = projectSnapshot();
    current.project.contentItems = [
      {
        id: 'text',
        kind: 'text',
        collectionId: 'collection-a',
        position: 0.5,
        includeInExport: true,
        createdAt: 'now',
        updatedAt: 'now',
        markdownFilename: 'text.md',
        preview: '# Architecture overview',
      },
      {
        id: 'drawing',
        kind: 'drawing',
        collectionId: 'collection-a',
        position: 1.5,
        includeInExport: true,
        createdAt: 'now',
        updatedAt: 'now',
        title: 'Services',
        sourceFilename: 'drawing.json',
        imageFilename: 'drawing.png',
        originalWidth: 100,
        originalHeight: 100,
      },
    ];
    useAppStore.setState({ snapshot: current });
    const onSaveProject = vi.fn(async () => true);
    render(<CollectionRail {...props({ onSaveProject, onAddContent: vi.fn() })} />);
    const ids = () =>
      [...screen.getByLabelText('Content sequence').querySelectorAll('.shot-select')].map((element) =>
        element.getAttribute('data-testid'),
      );
    expect(ids()).toEqual([
      'screenshot-alpha',
      'screenshot-text',
      'screenshot-beta',
      'screenshot-drawing',
      'screenshot-gamma',
    ]);
    // The stored preview is raw Markdown; the rail names the block without its heading marker.
    expect(screen.getByTestId('screenshot-text')).toHaveTextContent(/^\d+Architecture overviewMarkdown$/);
    expect(screen.getByRole('button', { name: 'Exclude Architecture overview from prompt' })).toBeVisible();
    // The tooltip names the whole item, which the rail may clamp, before the reorder keys.
    expect(screen.getByTestId('screenshot-text')).toHaveAttribute(
      'title',
      'Architecture overview\nAlt + ArrowUp / Alt + ArrowDown to reorder',
    );
    fireEvent.keyDown(screen.getByTestId('screenshot-text'), { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(onSaveProject).toHaveBeenCalledOnce());
    expect(ids()[0]).toBe('screenshot-text');
    expect(
      useAppStore.getState().snapshot?.project.contentItems?.find((item) => item.id === 'text')?.position,
    ).toBe(0);
    expect(screen.getByRole('button', { name: 'Add screenshot' })).toBeVisible();
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    expect(screen.getByRole('menu', { name: 'Add item' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: /Drawing/ })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: /Text block/ })).toBeVisible();
  });

  it('reorders with rebound keys, shows them in the tooltip, and ignores the old default', async () => {
    const onSaveProject = vi.fn(async () => true);
    render(
      <CollectionRail
        {...props({
          onSaveProject,
          onDeleteItem: vi.fn(),
          deleteShortcut: 'Ctrl + Delete',
          reorderBindings: { up: null, down: 'Ctrl+Shift+ArrowDown' },
        })}
      />,
    );
    const alpha = screen.getByTestId('screenshot-alpha');
    expect(alpha.title).toMatch(/\nCtrl \+ Shift \+ ArrowDown to reorder$/);
    // Only the current item's delete button advertises the shortcut that acts on the current item.
    expect(screen.getByTestId('item-delete-alpha')).toHaveAttribute('title', 'Delete (Ctrl + Delete)');
    expect(screen.getByTestId('item-delete-beta').title).toMatch(/^Delete screenshot: /);

    const unhandled = fireEvent.keyDown(alpha, { key: 'ArrowDown', altKey: true });
    expect(unhandled).toBe(true);
    expect(onSaveProject).not.toHaveBeenCalled();

    fireEvent.keyDown(alpha, { key: 'ArrowDown', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(onSaveProject).toHaveBeenCalledOnce());
    expect(
      [...screen.getByLabelText('Content sequence').querySelectorAll('.shot-select')][1]?.getAttribute(
        'data-testid',
      ),
    ).toBe('screenshot-alpha');
  });

  it('makes Add screenshot the primary action and can restore the combined Add item button', () => {
    const onImport = vi.fn();
    const onCapture = vi.fn();
    render(
      <CollectionRail
        {...props({
          onImport,
          onCapture,
          capturePrimary: true,
          captureEnabled: true,
          onAddContent: vi.fn(),
        })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add screenshot' }));
    expect(onCapture).toHaveBeenCalledOnce();
    expect(onImport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Import screenshot/ }));
    expect(onImport).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Add item' })).toBeNull();
  });

  it('keeps import as the primary screenshot action outside Windows', () => {
    const onImport = vi.fn();
    const onCapture = vi.fn();
    render(<CollectionRail {...props({ onImport, onCapture, captureEnabled: true })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add screenshot' }));
    expect(onImport).toHaveBeenCalledOnce();
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('disables the Windows capture primary action while a capture is in progress', () => {
    const onCapture = vi.fn();
    render(
      <CollectionRail
        {...props({ onCapture, capturePrimary: true, captureEnabled: true, captureInProgress: true })}
      />,
    );
    const addScreenshot = screen.getByRole('button', { name: 'Add screenshot' });
    expect(addScreenshot).toBeDisabled();
    expect(addScreenshot).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(addScreenshot);
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('falls back to an enabled import primary action when Windows capture is unavailable', () => {
    const onImport = vi.fn();
    render(
      <CollectionRail
        {...props({
          onImport,
          capturePrimary: true,
          captureEnabled: false,
        })}
      />,
    );
    const addScreenshot = screen.getByRole('button', { name: 'Add screenshot' });
    expect(addScreenshot).toBeEnabled();
    fireEvent.click(addScreenshot);
    expect(onImport).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    expect(screen.queryByTestId('add-item-capture')).not.toBeInTheDocument();
  });

  it('offers immediate and delayed capture plus paste in the Add menu', async () => {
    const onCapture = vi.fn();
    const onPaste = vi.fn();
    const { rerender } = render(
      <CollectionRail
        {...props({
          onAddContent: vi.fn(),
          onCapture,
          onPaste,
          captureEnabled: true,
          captureShortcut: 'Ctrl+Shift+5',
        })}
      />,
    );
    expect(document.querySelector('.add-item-menu')).toHaveAttribute('data-capture-state', 'ready');
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    const capture = await screen.findByTestId('add-item-capture');
    expect(capture).toHaveTextContent('Capture a screen area (Ctrl+Shift+5)');
    fireEvent.click(capture);
    expect(onCapture).toHaveBeenCalledOnce();
    expect(onCapture).toHaveBeenCalledWith();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.queryByTestId('add-item-capture-3')).not.toBeInTheDocument();
    for (const delay of [3, 5]) {
      fireEvent.click(screen.getByTestId('add-item-trigger'));
      fireEvent.click(await screen.findByTestId(`add-item-capture-delay-${delay}`));
      // Choosing a delay keeps the menu open and relabels Take screenshot.
      expect(screen.getByTestId(`add-item-capture-delay-${delay}`)).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('add-item-capture')).toHaveTextContent(`Captures after ${delay} seconds`);
      fireEvent.click(screen.getByTestId('add-item-capture'));
      expect(onCapture).toHaveBeenLastCalledWith(delay);
    }
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    fireEvent.click(screen.getByTestId('add-item-capture-delay-0'));
    fireEvent.click(screen.getByTestId('add-item-capture'));
    expect(onCapture).toHaveBeenLastCalledWith();
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    fireEvent.click(await screen.findByTestId('add-item-paste'));
    expect(onPaste).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /Paste from clipboard/ })).not.toBeInTheDocument();

    rerender(
      <CollectionRail
        {...props({
          onAddContent: vi.fn(),
          onCapture,
          captureEnabled: false,
          captureDisabledLabel: 'Choose a current collection before capturing',
        })}
      />,
    );
    fireEvent.click(screen.getByTestId('add-item-trigger'));
    expect(document.querySelector('.add-item-menu')).toHaveAttribute('data-capture-state', 'unavailable');
    const disabledCapture = await screen.findByTestId('add-item-capture');
    expect(disabledCapture).toHaveAttribute('aria-disabled', 'true');
    expect(disabledCapture).toHaveTextContent('Choose a current collection before capturing');
    fireEvent.click(disabledCapture);
    expect(onCapture).toHaveBeenCalledTimes(4);
    expect(screen.getByRole('menu')).toBeVisible();

    rerender(<CollectionRail {...props({ onAddContent: vi.fn() })} />);
    expect(screen.queryByTestId('add-item-capture')).not.toBeInTheDocument();
  });

  it('keeps the Add item menu keyboard navigable and restores focus after dismissal', async () => {
    const onImport = vi.fn();
    const onAddContent = vi.fn();
    render(<CollectionRail {...props({ onImport, onAddContent })} />);

    const trigger = screen.getByTestId('add-item-trigger');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const screenshot = await screen.findByTestId('add-item-screenshot');
    await waitFor(() => expect(screenshot).toHaveFocus());

    fireEvent.keyDown(screenshot, { key: 'End' });
    const text = screen.getByTestId('add-item-text');
    await waitFor(() => expect(text).toHaveFocus());
    fireEvent.keyDown(text, { key: 'Home' });
    await waitFor(() => expect(screenshot).toHaveFocus());
    fireEvent.keyDown(screenshot, { key: 'ArrowUp' });
    await waitFor(() => expect(text).toHaveFocus());
    fireEvent.keyDown(text, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    await waitFor(() => expect(screen.getByTestId('add-item-text')).toHaveFocus());
    fireEvent.click(screen.getByTestId('add-item-drawing'));
    expect(onAddContent).toHaveBeenCalledWith('drawing');
    expect(onImport).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it.each([false, true])(
    'closes both popovers after focus leaves with Tab (reverse=%s)',
    async (shiftKey) => {
      render(<CollectionRail {...props()} />);
      const destination = screen.getByRole('button', { name: 'Add screenshot' });
      for (const [trigger, name] of [
        [screen.getByRole('button', { name: 'Collection' }), 'Collections'],
        [screen.getByTestId('add-item-trigger'), 'Add item'],
      ] as const) {
        fireEvent.keyDown(trigger, { key: 'ArrowDown' });
        const popup = await screen.findByRole('menu', { name });
        await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));
        fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey });
        // jsdom does not perform browser Tab traversal: model the resulting focus move.
        act(() => destination.focus());
        expect(screen.queryByRole('menu', { name })).not.toBeInTheDocument();
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        expect(destination).toHaveFocus();
      }
    },
  );

  it('opens collection keyboard endpoints at the requested option', async () => {
    render(<CollectionRail {...props()} />);
    const trigger = screen.getByRole('button', { name: 'Collection' });
    for (const [key, name] of [
      ['End', 'Collection B'],
      ['Home', 'Collection A'],
      ['ArrowUp', 'Collection B'],
    ] as const) {
      fireEvent.keyDown(trigger, { key });
      await waitFor(() => expect(screen.getByRole('menuitemradio', { name })).toHaveFocus());
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(trigger).toHaveFocus());
    }
  });

  it('excludes a text block without altering screenshots', async () => {
    const current = projectSnapshot();
    current.project.contentItems = [
      {
        id: 'text',
        kind: 'text',
        collectionId: 'collection-a',
        position: 4,
        includeInExport: true,
        createdAt: 'now',
        updatedAt: 'now',
        markdownFilename: 'text.md',
      },
    ];
    useAppStore.setState({ snapshot: current });
    const onSaveProject = vi.fn(async () => true);
    render(<CollectionRail {...props({ onSaveProject })} />);
    fireEvent.click(screen.getByTestId('screenshot-export-toggle-text'));
    await waitFor(() => expect(onSaveProject).toHaveBeenCalledOnce());
    expect(useAppStore.getState().snapshot?.project.contentItems?.[0].includeInExport).toBe(false);
    expect(useAppStore.getState().snapshot?.project.screenshots).toEqual(current.project.screenshots);
  });
  it('keeps collection picker actions distinct when a shortened name would collide', async () => {
    const snapshot = projectSnapshot();
    snapshot.projectPath = '/work/project/feedback';
    snapshot.project.collections[0]!.name = 'project / Collection 01';
    snapshot.project.collections[1]!.name = 'Collection 01';
    useAppStore.setState({ snapshot });
    render(<CollectionRail {...props()} />);

    fireEvent.click(screen.getByTestId('collection-picker'));
    const menu = screen.getByRole('menu', { name: 'Collections' });
    expect(within(menu).getByRole('menuitemradio', { name: 'project / Collection 01' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitemradio', { name: 'Collection 01' })).toBeInTheDocument();
    expect(
      within(menu).getByRole('menuitem', { name: 'Rename project / Collection 01' }),
    ).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Rename Collection 01' })).toBeInTheDocument();
  });

  it('archives and restores the current collection through snapshot adoption', async () => {
    const editCollection = vi.fn<ImnotaBridge['editCollection']>(async (input) => {
      const current = useAppStore.getState().snapshot!;
      return {
        ...current,
        projectRevision: input.action === 'archive' ? 'project-2' : 'project-3',
        project: {
          ...current.project,
          collections: current.project.collections.map((collection) =>
            collection.id === input.collectionId
              ? { ...collection, archived: input.action === 'archive' }
              : collection,
          ),
        },
      };
    });
    window.imnota = { editCollection } as unknown as ImnotaBridge;
    const onSnapshot = vi.fn<CollectionRailProps['onSnapshot']>((snapshot, selectedId) => {
      useAppStore.getState().setProject(snapshot);
      if (selectedId) useAppStore.getState().set({ activeScreenshotId: selectedId });
    });
    const railProps = props({ onSnapshot });
    render(<CollectionRail {...railProps} />);

    expect(screen.queryByRole('button', { name: /^Archive / })).toBeNull();
    const trigger = screen.getByTestId('collection-picker');
    expect(trigger).toHaveAttribute('aria-description', 'Current collection is active');
    expect(trigger.querySelectorAll('svg')).toHaveLength(1);
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = await screen.findByRole('menu', { name: 'Collections' });
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2);
    const collectionOption = within(menu).getByRole('menuitemradio', { name: 'Collection A' });
    expect(collectionOption).toHaveAttribute('aria-description', 'Active');
    expect(collectionOption.querySelector('svg')).toBeNull();
    await waitFor(() => expect(collectionOption).toHaveFocus());
    fireEvent.keyDown(collectionOption, { key: 'ArrowDown' });
    const rename = within(menu).getByRole('menuitem', { name: 'Rename Collection A' });
    await waitFor(() => expect(rename).toHaveFocus());
    fireEvent.keyDown(rename, { key: 'ArrowDown' });
    const archive = within(menu).getByRole('menuitem', { name: 'Archive Collection A' });
    await waitFor(() => expect(archive).toHaveFocus());
    fireEvent.keyDown(archive, { key: 'Enter' });

    await within(menu).findByRole('menuitem', { name: 'Restore Collection A' });
    expect(trigger).toHaveAttribute('aria-description', 'Current collection is archived');
    expect(within(menu).getByRole('menuitem', { name: 'Archive Collection B' })).toBeInTheDocument();
    expect(editCollection).toHaveBeenNthCalledWith(1, {
      projectPath: '/workspace/project',
      collectionId: 'collection-a',
      action: 'archive',
      name: undefined,
    });
    expect(onSnapshot).toHaveBeenNthCalledWith(1, expect.any(Object), 'alpha');
    expect(useAppStore.getState().snapshot?.project.collections[0].archived).toBe(true);
    expect(screen.getByRole('button', { name: 'Add screenshot' })).toBeEnabled();
    expect(screen.getByTestId('add-item-trigger')).toBeEnabled();

    const restore = within(menu).getByRole('menuitem', { name: 'Restore Collection A' });
    restore.focus();
    fireEvent.keyDown(restore, { key: ' ' });

    await waitFor(() =>
      expect(within(menu).getByRole('menuitem', { name: 'Archive Collection A' })).toBeEnabled(),
    );
    expect(trigger).toHaveAttribute('aria-description', 'Current collection is active');
    expect(editCollection).toHaveBeenNthCalledWith(2, {
      projectPath: '/workspace/project',
      collectionId: 'collection-a',
      action: 'restore',
      name: undefined,
    });
    expect(onSnapshot).toHaveBeenNthCalledWith(2, expect.any(Object), 'alpha');
    const restored = useAppStore.getState().snapshot!.project;
    expect(restored.collections[0].archived).toBe(false);
    expect(restored.collections.map((collection) => collection.id)).toEqual(['collection-a', 'collection-b']);
    expect(restored.screenshots.map((item) => item.id)).toEqual(['alpha', 'beta', 'gamma', 'outside']);
  });

  it('renames any collection from its picker row without changing the selection', async () => {
    const editCollection = vi.fn<ImnotaBridge['editCollection']>(async (input) => {
      const current = useAppStore.getState().snapshot!;
      return {
        ...current,
        projectRevision: 'project-2',
        project: {
          ...current.project,
          collections: current.project.collections.map((collection) =>
            collection.id === input.collectionId
              ? { ...collection, name: input.name ?? collection.name }
              : collection,
          ),
        },
      };
    });
    window.imnota = { editCollection } as unknown as ImnotaBridge;
    const onSelectCollection = vi.fn();
    render(<CollectionRail {...props({ onSelectCollection })} />);

    const trigger = screen.getByTestId('collection-picker');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'End' });
    const option = await screen.findByRole('menuitemradio', { name: 'Collection B' });
    await waitFor(() => expect(option).toHaveFocus());
    fireEvent.keyDown(option, { key: 'ArrowDown' });
    const rename = screen.getByRole('menuitem', { name: 'Rename Collection B' });
    await waitFor(() => expect(rename).toHaveFocus());
    fireEvent.keyDown(rename, { key: 'Enter' });
    const dialog = await screen.findByRole('dialog', { name: 'Rename collection' });
    expect(screen.queryByRole('menu', { name: 'Collections' })).toBeNull();
    const input = within(dialog).getByLabelText('Collection name');
    expect(input).toHaveValue('Collection B');
    fireEvent.change(input, { target: { value: 'Review round' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename collection' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rename collection' })).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(editCollection).toHaveBeenCalledExactlyOnceWith({
      projectPath: '/workspace/project',
      collectionId: 'collection-b',
      action: 'rename',
      name: 'Review round',
    });
    expect(onSelectCollection).not.toHaveBeenCalled();
    expect(screen.getByTestId('collection-picker')).toHaveTextContent('Collection A');
    expect(useAppStore.getState().snapshot?.project.collections[1].name).toBe('Review round');
  });

  it('returns focus to the picker after cancelling a keyboard-initiated rename', async () => {
    render(<CollectionRail {...props()} />);

    const trigger = screen.getByTestId('collection-picker');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'End' });
    const option = await screen.findByRole('menuitemradio', { name: 'Collection B' });
    await waitFor(() => expect(option).toHaveFocus());
    fireEvent.keyDown(option, { key: 'ArrowDown' });
    const rename = screen.getByRole('menuitem', { name: 'Rename Collection B' });
    await waitFor(() => expect(rename).toHaveFocus());
    fireEvent.keyDown(rename, { key: ' ' });

    const dialog = await screen.findByRole('dialog', { name: 'Rename collection' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rename collection' })).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('skips disabled picker actions while an archive operation is pending', async () => {
    let finishFlush: ((value: boolean) => void) | undefined;
    const onFlush = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishFlush = resolve;
        }),
    );
    window.imnota = {
      editCollection: vi.fn(async () => useAppStore.getState().snapshot!),
    } as unknown as ImnotaBridge;
    render(<CollectionRail {...props({ onFlush })} />);

    const trigger = screen.getByTestId('collection-picker');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const collectionA = await screen.findByRole('menuitemradio', { name: 'Collection A' });
    fireEvent.keyDown(collectionA, { key: 'ArrowDown' });
    const rename = screen.getByRole('menuitem', { name: 'Rename Collection A' });
    await waitFor(() => expect(rename).toHaveFocus());
    fireEvent.keyDown(rename, { key: 'ArrowDown' });
    const archive = screen.getByRole('menuitem', { name: 'Archive Collection A' });
    await waitFor(() => expect(archive).toHaveFocus());
    fireEvent.keyDown(archive, { key: 'Enter' });

    await waitFor(() => expect(archive).toBeDisabled());
    await waitFor(() => expect(collectionA).toHaveFocus());
    fireEvent.keyDown(collectionA, { key: 'ArrowDown' });
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: 'Collection B' })).toHaveFocus());

    finishFlush?.(true);
    await waitFor(() => expect(archive).toBeEnabled());
  });

  it('keeps the selected collection focused through complete picker keyboard navigation', async () => {
    const snapshot = projectSnapshot();
    snapshot.project.collections = Array.from({ length: 14 }, (_, index) => ({
      id: `collection-${index}`,
      name: `Collection ${index + 1}`,
      archived: index > 8,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: `2026-01-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
      overallContext: '',
    }));
    useAppStore.setState({ snapshot, activeCollectionId: 'collection-0' });
    const onSelectCollection = vi.fn();
    render(<CollectionRail {...props({ onSelectCollection })} />);

    const trigger = screen.getByTestId('collection-picker');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const options = await screen.findAllByRole('menuitemradio');
    await waitFor(() => expect(options[0]).toHaveFocus());

    fireEvent.keyDown(options[0], { key: 'ArrowDown' });
    const rename = screen.getByRole('menuitem', { name: 'Rename Collection 1' });
    await waitFor(() => expect(rename).toHaveFocus());
    fireEvent.keyDown(rename, { key: 'ArrowDown' });
    const archive = screen.getByRole('menuitem', { name: 'Archive Collection 1' });
    await waitFor(() => expect(archive).toHaveFocus());
    fireEvent.keyDown(archive, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const reopenedOptions = await screen.findAllByRole('menuitemradio');
    await waitFor(() => expect(reopenedOptions[0]).toHaveFocus());
    fireEvent.keyDown(reopenedOptions[0], { key: 'Home' });
    await waitFor(() => expect(reopenedOptions[0]).toHaveFocus());
    fireEvent.keyDown(reopenedOptions[0], { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());

    fireEvent.keyDown(trigger, { key: 'End' });
    const endpointOptions = await screen.findAllByRole('menuitemradio');
    await waitFor(() => expect(endpointOptions.at(-1)).toHaveFocus());
    fireEvent.keyDown(endpointOptions.at(-1)!, { key: ' ' });

    expect(onSelectCollection).toHaveBeenCalledWith('collection-13');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.keyDown(trigger, { key: 'Enter' });
    await screen.findAllByRole('menuitemradio');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('reorders screenshots through drag and drop while preserving IDs and normalized positions', async () => {
    const onSaveProject = vi.fn<CollectionRailProps['onSaveProject']>(async () => true);
    render(<CollectionRail {...props({ onSaveProject })} />);

    fireEvent.dragStart(row('alpha'));
    fireEvent.dragOver(row('gamma'));
    fireEvent.drop(row('gamma'));

    await waitFor(() => expect(onSaveProject).toHaveBeenCalledOnce());
    const saved = onSaveProject.mock.calls[0][0];
    expect(new Set(saved.screenshots.map((item) => item.id))).toEqual(
      new Set(['alpha', 'beta', 'gamma', 'outside']),
    );
    expect(
      saved.screenshots
        .filter((item) => item.collectionId === 'collection-a')
        .sort((left, right) => left.position - right.position)
        .map((item) => [item.id, item.position]),
    ).toEqual([
      ['beta', 0],
      ['gamma', 1],
      ['alpha', 2],
    ]);
    expect(saved.screenshots.find((item) => item.id === 'outside')?.position).toBe(7);
    expect(useAppStore.getState().snapshot?.project).toBe(saved);
    expect(screen.getByTestId('screenshot-beta')).toHaveTextContent('01');
    expect(screen.getByTestId('screenshot-gamma')).toHaveTextContent('02');
    expect(screen.getByTestId('screenshot-alpha')).toHaveTextContent('03');
  });

  it('keeps an excluded row selectable and toggles its prompt inclusion in both directions', async () => {
    const onSelectScreenshot = vi.fn();
    const onSaveProject = vi.fn<CollectionRailProps['onSaveProject']>(async () => true);
    render(<CollectionRail {...props({ onSelectScreenshot, onSaveProject })} />);

    expect(screen.getByTestId('screenshot-export-toggle-beta')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByTestId('screenshot-beta'));
    expect(onSelectScreenshot).toHaveBeenCalledWith('beta');

    fireEvent.click(screen.getByRole('button', { name: 'Include beta title in prompt' }));
    await waitFor(() => expect(onSaveProject).toHaveBeenCalledTimes(1));
    expect(
      useAppStore.getState().snapshot?.project.screenshots.find((item) => item.id === 'beta'),
    ).toMatchObject({ id: 'beta', includeInExport: true, position: 1 });
    expect(screen.getByTestId('screenshot-export-toggle-beta')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('screenshot-export-toggle-beta')).toHaveAccessibleName(
      'Exclude beta title from prompt',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Exclude beta title from prompt' }));
    await waitFor(() => expect(onSaveProject).toHaveBeenCalledTimes(2));
    expect(
      useAppStore.getState().snapshot?.project.screenshots.find((item) => item.id === 'beta'),
    ).toMatchObject({ id: 'beta', includeInExport: false, position: 1 });
    expect(screen.getByTestId('screenshot-export-toggle-beta')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('screenshot-export-toggle-beta')).toHaveAccessibleName(
      'Include beta title in prompt',
    );
  });
});

it('keeps rename failures visible in the open dialog', async () => {
  window.imnota = {
    editCollection: vi.fn(async () => {
      throw new Error('Rename unavailable');
    }),
  } as unknown as ImnotaBridge;
  render(<CollectionRail {...props()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Collection' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Rename Collection A' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Rename collection' }));
  fireEvent.change(dialog.getByRole('textbox', { name: 'Collection name' }), {
    target: { value: 'New label' },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Rename collection' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Rename unavailable');
  expect(dialog.getByRole('textbox', { name: 'Collection name' })).toHaveValue('New label');
});

it.each(['archive', 'restore', 'rename'] as const)(
  'preserves selection changed while %s is pending',
  async (action) => {
    const source = projectSnapshot();
    if (action === 'restore') source.project.collections[0].archived = true;
    useAppStore.setState({ snapshot: source });
    let finish!: (value: ProjectSnapshot) => void;
    const editCollection = vi.fn(
      () =>
        new Promise<ProjectSnapshot>((resolve) => {
          finish = resolve;
        }),
    );
    window.imnota = { editCollection } as unknown as ImnotaBridge;
    const onSnapshot = vi.fn((next: ProjectSnapshot, selectedId?: string) =>
      useAppStore.getState().setProject(next, selectedId),
    );
    render(<CollectionRail {...props({ onSnapshot })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Collection' }));
    fireEvent.click(
      screen.getByRole('menuitem', {
        name: `${action === 'archive' ? 'Archive' : action === 'restore' ? 'Restore' : 'Rename'} Collection A`,
      }),
    );
    if (action === 'rename')
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Rename collection' })).getByRole('button', {
          name: 'Rename collection',
        }),
      );
    await waitFor(() => expect(editCollection).toHaveBeenCalledOnce());
    act(() => useAppStore.getState().setActiveCollection('collection-b'));
    await act(async () => finish(source));
    expect(onSnapshot).toHaveBeenCalledWith(source, 'outside');
    expect(useAppStore.getState().activeCollectionId).toBe('collection-b');
    expect(useAppStore.getState().activeScreenshotId).toBe('outside');
  },
);

it('preserves the conflict-copy selection created by a collection preflight flush', async () => {
  const source = projectSnapshot();
  const copy = { ...source.project.screenshots[0], id: 'conflict-copy', position: 3 };
  const next = {
    ...source,
    project: { ...source.project, screenshots: [...source.project.screenshots, copy] },
  };
  window.imnota = { editCollection: vi.fn(async () => next) } as unknown as ImnotaBridge;
  const onSnapshot = vi.fn((value: ProjectSnapshot, selectedId?: string) =>
    useAppStore.getState().setProject(value, selectedId),
  );
  render(
    <CollectionRail
      {...props({
        onSnapshot,
        onFlush: async () => {
          useAppStore.getState().setProject(next, copy.id);
          return true;
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Collection' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Archive Collection A' }));
  await waitFor(() => expect(onSnapshot).toHaveBeenCalled());
  expect(useAppStore.getState().activeScreenshotId).toBe(copy.id);
});

it('lets external file drops on a rail row reach the app import handler', () => {
  const onDrop = vi.fn();
  const onSaveProject = vi.fn(async () => true);
  render(
    <div onDrop={onDrop}>
      <CollectionRail {...props({ onSaveProject })} />
    </div>,
  );
  const file = new File(['image'], 'capture.png', { type: 'image/png' });
  fireEvent.drop(row('alpha'), { dataTransfer: { files: [file], types: ['Files'] } });
  expect(onDrop).toHaveBeenCalledOnce();
  expect(onSaveProject).not.toHaveBeenCalled();
});
