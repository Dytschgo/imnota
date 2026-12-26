import { snapshot, renderApp, renderEditingProject } from './__tests__/app-fixtures';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge, ProjectSnapshot } from '../shared/types';
import type { WorkflowBridge } from '../shared/workflow-bridge';
import { useAppStore } from './store';
import { CollectionControls } from './collection/CollectionRail';
import { TOAST_ACTION_MS, TOAST_STATUS_MS } from './app/useToast';

describe('feedback controls', () => {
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
    expect(screen.getByTestId('new-project-button')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Open' })).toBeEnabled();
    expect(screen.queryByText('No description yet')).not.toBeInTheDocument();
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
});

it.each([false, true])(
  'normalizes archived collection labels while preserving collisions (%s)',
  async (collision) => {
    const current = structuredClone(snapshot);
    current.projectPath = '/Work/Imnota/project';
    current.project.collections[0].name = 'Imnota / Collection 01';
    current.project.collections[0].archived = true;
    if (collision)
      current.project.collections.push({
        ...current.project.collections[0],
        id: 'other',
        name: 'Collection 01',
        archived: false,
      });
    renderApp({ listProjects: async () => [{ ...current.project, projectPath: current.projectPath }] });
    const filter = within(await screen.findByRole('group', { name: 'Show projects' }));
    fireEvent.click(filter.getByRole('button', { name: 'Archived' }));
    const row = await screen.findByTestId('archived-collection-project-id-001-collection');
    expect(row.querySelector('strong')).toHaveTextContent(
      collision ? 'Imnota / Collection 01' : /^Collection 01$/,
    );
    expect(current.project.collections[0].name).toBe('Imnota / Collection 01');
  },
);
