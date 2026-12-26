import { useEffect } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation, ProjectData, ProjectSnapshot, ScreenshotRecord } from '../../shared/types';
import type { WorkflowBridge } from '../../shared/workflow-bridge';
import { useProjectPersistence } from './useProjectPersistence';
import { COMMITTED_WRITE_WARNING } from '../../shared/write-outcome';

function shot(id: string, description = 'Original'): ScreenshotRecord {
  return {
    id,
    collectionId: 'collection',
    originalFilename: `${id}.png`,
    storedFilename: `${id}.png`,
    title: id,
    description,
    position: 0,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    priority: 'medium',
    annotationFile: `${id}.json`,
    descriptionFile: `${id}.md`,
    originalWidth: 100,
    originalHeight: 100,
    includeInExport: true,
  };
}

function project(screenshots = [shot('one')]): ProjectData {
  return {
    schemaVersion: 3,
    id: 'project',
    name: 'Project',
    description: '',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    status: 'active',
    favourite: false,
    collections: [
      {
        id: 'collection',
        name: 'Collection',
        archived: false,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
        overallContext: '',
      },
    ],
    screenshots,
    exportPreferences: {
      includeOriginalScreenshots: false,
      includeAnnotationMetadata: true,
      template: 'default',
    },
  };
}

function snapshot(screenshots = [shot('one')]): ProjectSnapshot {
  return {
    projectPath: '/workspace/project',
    project: project(screenshots),
    thumbnails: {},
    recoveryFound: false,
  };
}

function ok<T>(value: T) {
  return { ok: true as const, value };
}

function bridge(overrides: Record<string, unknown> = {}) {
  let watchHandler: Parameters<WorkflowBridge['onProjectWatchEvent']>[0] = () => undefined;
  const value = {
    loadScreenshotContent: vi.fn(async ({ screenshot }: { screenshot: ScreenshotRecord }) => ({
      image: {
        filename: screenshot.originalFilename,
        dataUrl: `data:image/png;base64,${screenshot.id}`,
        width: 100,
        height: 100,
      },
      annotations: [],
      description: screenshot.description,
      contentRevision: `content-${screenshot.id}`,
    })),
    startProjectWatch: vi.fn(async () =>
      ok({ watchId: 'watch', projectPath: '/workspace/project', projectRevision: 'project-1' }),
    ),
    stopProjectWatch: vi.fn(async () => ok(undefined)),
    onProjectWatchEvent: vi.fn((handler) => {
      watchHandler = handler;
      return () => undefined;
    }),
    reloadWatchedProject: vi.fn<WorkflowBridge['reloadWatchedProject']>(async () =>
      ok({ snapshot: snapshot(), projectRevision: 'project-reload' }),
    ),
    saveProjectCompareAndSwap: vi.fn(async ({ project: next }: { project: ProjectData }) =>
      ok({ snapshot: { ...snapshot(next.screenshots), project: next }, projectRevision: 'project-2' }),
    ),
    saveScreenshotContent: vi.fn(async ({ screenshot }: { screenshot: ScreenshotRecord }) => ({
      project: project([screenshot]),
      savedScreenshotId: screenshot.id,
      conflictCreated: false,
      contentRevision: 'content-next',
      projectRevision: 'project-next',
    })),
    ...overrides,
  };
  return { value, emit: (event: Parameters<typeof watchHandler>[0]) => watchHandler(event) };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('useProjectPersistence', () => {
  it('checkpoints continuous screenshot edits and saves the next quiet edit on the normal delay', async () => {
    const source = snapshot();
    const { value } = bridge();
    window.imnota = value as never;
    const hook = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(hook.result.current.loadedScreenshotId).toBe('one'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const edit = (description: string) =>
        act(() =>
          hook.result.current.markScreenshotDirty({ ...source.project.screenshots[0]!, description }),
        );
      for (let n = 1; n <= 4; n += 1) {
        edit('Edit ' + n);
        await act(async () => vi.advanceTimersByTimeAsync(300));
      }
      expect(value.saveScreenshotContent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ screenshot: expect.objectContaining({ description: 'Edit 4' }) }),
      );
      edit('Final edit');
      await act(async () => vi.advanceTimersByTimeAsync(649));
      expect(value.saveScreenshotContent).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(value.saveScreenshotContent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          screenshot: expect.objectContaining({ description: 'Final edit' }),
          contentRevision: 'content-next',
        }),
      );
      expect(hook.result.current.hasUnsavedChanges).toBe(false);
    } finally {
      hook.unmount();
      vi.useRealTimers();
    }
  });

  it('keeps a failed screenshot save retryable after a snapshot refresh', async () => {
    const source = snapshot();
    const { value } = bridge();
    value.saveScreenshotContent.mockRejectedValueOnce(new Error('Disk full'));
    window.imnota = value as never;
    const hook = renderHook(
      ({ current }: { current: ProjectSnapshot }) =>
        useProjectPersistence({
          snapshot: current,
          activeScreenshot: current.project.screenshots[0]!,
          onProject: vi.fn(),
          onSnapshot: vi.fn(),
          onSelectScreenshot: vi.fn(),
        }),
      { initialProps: { current: source } },
    );
    await waitFor(() => expect(hook.result.current.loadedScreenshotId).toBe('one'));

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      act(() =>
        hook.result.current.markScreenshotDirty({
          ...source.project.screenshots[0]!,
          description: 'Keep this draft',
        }),
      );
      await act(async () => vi.advanceTimersByTimeAsync(650));
      expect(hook.result.current.saveState).toBe('error');

      hook.rerender({ current: { ...source } });
      expect(hook.result.current.saveState).toBe('error');
      expect(hook.result.current.hasUnsavedChanges).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(value.saveScreenshotContent).toHaveBeenCalledOnce();

      await act(async () => expect(await hook.result.current.flush()).toBe(true));
      expect(value.saveScreenshotContent).toHaveBeenCalledTimes(2);
      expect(value.saveScreenshotContent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          screenshot: expect.objectContaining({ description: 'Keep this draft' }),
          contentRevision: 'content-one',
        }),
      );
      expect(hook.result.current.saveState).toBe('saved');
    } finally {
      hook.unmount();
      vi.useRealTimers();
    }
  });

  it.each([
    { description: 'Early edit' },
    { description: 'Original' },
    { priority: 'high' as const },
    { includeInExport: false },
    { source: undefined },
  ])('saves a pending inspector patch %j over loaded content', async (patch) => {
    const source = snapshot();
    source.project.screenshots[0]!.source = {
      via: 'import',
      capturedAt: '2026-01-01',
    };
    let resolve!: (value: Awaited<ReturnType<typeof originalLoad>>) => void;
    const mock = bridge();
    const originalLoad = mock.value.loadScreenshotContent;
    const loaded = await originalLoad({
      screenshot: { ...source.project.screenshots[0]!, description: 'On disk' },
    });
    mock.value.loadScreenshotContent = vi.fn(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    window.imnota = mock.value as never;
    const hook = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    if ('description' in patch) {
      act(() =>
        hook.result.current.markScreenshotDirty({
          ...source.project.screenshots[0]!,
          description: 'First edit',
        }),
      );
    }
    act(() => hook.result.current.markScreenshotDirty({ ...source.project.screenshots[0]!, ...patch }));
    expect(hook.result.current.hasUnsavedChanges).toBe(true);
    expect(hook.result.current.saveState).toBe('saving');
    await act(async () => expect(await hook.result.current.flush()).toBe(false));
    await act(async () => resolve(loaded));
    await act(async () => expect(await hook.result.current.flush()).toBe(true));
    expect(mock.value.saveScreenshotContent).toHaveBeenCalledWith(
      expect.objectContaining({
        screenshot: expect.objectContaining({ description: 'On disk', ...patch }),
      }),
    );
    expect(hook.result.current.hasUnsavedChanges).toBe(false);
  });

  it('never announces the previous project’s same-ID draft as loaded in the destination', async () => {
    const source = snapshot();
    const destination = { ...snapshot(), projectPath: '/workspace/other' };
    const { value } = bridge();
    window.imnota = value as never;
    const loaded = vi.fn();
    const hook = renderHook(
      (current) => {
        const { loadedScreenshotId } = useProjectPersistence({
          snapshot: current,
          activeScreenshot: current.project.screenshots[0]!,
          onProject: vi.fn(),
          onSnapshot: vi.fn(),
          onSelectScreenshot: vi.fn(),
        });
        useEffect(() => {
          if (loadedScreenshotId) loaded(current.projectPath, loadedScreenshotId);
        }, [current.projectPath, loadedScreenshotId]);
      },
      { initialProps: source },
    );
    await waitFor(() => expect(loaded).toHaveBeenCalledWith(source.projectPath, 'one'));
    value.loadScreenshotContent.mockImplementationOnce(() => new Promise(() => {}));
    hook.rerender(destination);
    expect(value.loadScreenshotContent).toHaveBeenCalledTimes(2);
    expect(loaded).not.toHaveBeenCalledWith(destination.projectPath, 'one');
  });

  it('keeps pending edits across selection changes and ignores the abandoned load', async () => {
    const source = snapshot([shot('one'), shot('two')]);
    const mock = bridge();
    const load = mock.value.loadScreenshotContent;
    const resolvers: Array<() => Promise<void>> = [];
    mock.value.loadScreenshotContent = vi.fn(
      ({ screenshot }) =>
        new Promise((resolve) => {
          resolvers.push(async () => resolve(await load({ screenshot })));
        }),
    );
    window.imnota = mock.value as never;
    const hook = renderHook(
      ({ index }) =>
        useProjectPersistence({
          snapshot: source,
          activeScreenshot: source.project.screenshots[index]!,
          onProject: vi.fn(),
          onSnapshot: vi.fn(),
          onSelectScreenshot: vi.fn(),
        }),
      { initialProps: { index: 0 } },
    );
    act(() =>
      hook.result.current.markScreenshotDirty({ ...source.project.screenshots[0]!, description: 'Retained' }),
    );
    hook.rerender({ index: 1 });
    await act(async () => resolvers[0]!());
    expect(hook.result.current.loadedScreenshotId).toBe(null);
    expect(hook.result.current.hasUnsavedChanges).toBe(true);
    hook.rerender({ index: 0 });
    await act(async () => resolvers[2]!());
    await act(async () => expect(await hook.result.current.flushProjectDrafts()).toBe(true));
    expect(mock.value.saveScreenshotContent).toHaveBeenCalledWith(
      expect.objectContaining({
        screenshot: expect.objectContaining({ id: 'one', description: 'Retained' }),
      }),
    );
  });

  it('retains edits after a rejected load and saves them after retry', async () => {
    const source = snapshot();
    const mock = bridge();
    const load = mock.value.loadScreenshotContent;
    mock.value.loadScreenshotContent = vi
      .fn()
      .mockRejectedValueOnce(new Error('Image unreadable'))
      .mockImplementation(load);
    window.imnota = mock.value as never;
    const hook = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(hook.result.current.imageLoadFailed).toBe(true));
    act(() =>
      hook.result.current.markScreenshotDirty({ ...source.project.screenshots[0]!, description: 'Keep me' }),
    );
    expect(hook.result.current.hasUnsavedChanges).toBe(true);
    expect(hook.result.current.saveState).toBe('error');
    await act(async () => expect(await hook.result.current.flushProjectDrafts()).toBe(false));
    act(() => hook.result.current.retryImageLoad());
    await waitFor(() => expect(hook.result.current.loadedScreenshotId).toBe('one'));
    await act(async () => expect(await hook.result.current.flush()).toBe(true));
    expect(mock.value.saveScreenshotContent).toHaveBeenCalledWith(
      expect.objectContaining({
        screenshot: expect.objectContaining({ description: 'Keep me' }),
      }),
    );
  });

  it('keeps unsaved edits and the accepted baseline when Quick Add asks the open project to reload', async () => {
    const source = snapshot();
    const mock = bridge();
    window.imnota = mock.value as never;
    const onSnapshot = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    act(() => result.current.queueProjectMetadata({ ...source.project, name: 'Unsaved local name' }));
    act(() =>
      mock.emit({
        watchId: 'watch',
        projectPath: source.projectPath,
        kind: 'external-change',
        projectRevision: 'capture-added',
        changedPaths: ['project.json'],
        message: 'A pending capture was added to this project.',
      }),
    );
    expect(result.current.externalChange?.message).toContain('A pending capture was added');
    expect(result.current.externalChange?.message).toContain('Your unsaved work is preserved');
    expect(result.current.hasUnsavedChanges).toBe(true);
    expect(result.current.projectRevision).toBe('project-1');
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(mock.value.reloadWatchedProject).not.toHaveBeenCalled();
  });

  it.each([
    ['screenshot description', ['collections/001/descriptions/one.md'], true],
    ['drawing source', ['collections/001/drawings/one.json'], true],
    ['Markdown source', ['collections/001/text/one.md'], true],
    ['mixed metadata and member', ['project.json', 'collections/001/text/one.md'], true],
    ['unknown changed paths', [], true],
    ['confirmed metadata only', ['project.json'], false],
  ] as const)(
    'handles %s changes at the accepted metadata revision without losing queued work',
    async (_label, changedPaths, external) => {
      const source = snapshot();
      const mock = bridge();
      window.imnota = mock.value as never;
      const hook = renderHook(() =>
        useProjectPersistence({
          snapshot: source,
          activeScreenshot: null,
          onProject: vi.fn(),
          onSnapshot: vi.fn(),
          onSelectScreenshot: vi.fn(),
        }),
      );
      await waitFor(() => expect(hook.result.current.projectRevision).toBe('project-1'));
      act(() =>
        mock.emit({
          watchId: 'watch',
          projectPath: source.projectPath,
          kind: 'external-change',
          projectRevision: 'project-1',
          changedPaths,
        }),
      );
      expect(Boolean(hook.result.current.externalChange)).toBe(external);
      await act(async () =>
        expect(
          await hook.result.current.saveProjectMetadata({ ...source.project, name: 'Pending name' }),
        ).toBe(!external),
      );
      expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledTimes(external ? 0 : 1);
      expect(hook.result.current.hasPendingProjectMetadata()).toBe(external);
    },
  );

  it.each(
    (['mutation', 'reload', 'reopen'] as const).flatMap((operation) =>
      (['project', 'session'] as const).flatMap((switchKind) =>
        [false, true].map((fails) => ({ operation, switchKind, fails })),
      ),
    ),
  )(
    'ignores stale $operation readback after a $switchKind switch (failure=$fails)',
    async ({ operation, switchKind, fails }) => {
      const source = snapshot();
      const destination = switchKind === 'project' ? { ...source, projectPath: '/workspace/other' } : source;
      let settle!: (value: Awaited<ReturnType<WorkflowBridge['reloadWatchedProject']>>) => void;
      const readback = new Promise<Awaited<ReturnType<WorkflowBridge['reloadWatchedProject']>>>((resolve) => {
        settle = resolve;
      });
      const mock = bridge({ reloadWatchedProject: vi.fn(() => readback) });
      window.imnota = mock.value as never;
      const onSnapshot = vi.fn();
      const selected = vi.fn();
      const hook = renderHook(
        ({ current, generation }) =>
          useProjectPersistence({
            snapshot: current,
            sessionGeneration: generation,
            activeScreenshot: null,
            onProject: vi.fn(),
            onSnapshot,
            onSelectScreenshot: selected,
          }),
        { initialProps: { current: source, generation: 0 } },
      );
      await waitFor(() => expect(hook.result.current.projectRevision).toBe('project-1'));
      let accepting!: Promise<boolean>;
      act(() => {
        if (operation === 'mutation') {
          accepting = hook.result.current.acceptMutationSnapshot(
            { ...source, warnings: [COMMITTED_WRITE_WARNING] },
            'one',
            hook.result.current.beginNativeMutation(),
            undefined,
            'restored',
          );
        } else if (operation === 'reload') accepting = hook.result.current.reloadExternal();
        else accepting = hook.result.current.adoptAuthoritativeSnapshot(source);
      });
      await waitFor(() => expect(mock.value.reloadWatchedProject).toHaveBeenCalledOnce());
      mock.value.startProjectWatch.mockResolvedValueOnce(
        ok({
          watchId: 'destination-watch',
          projectPath: destination.projectPath,
          projectRevision: 'destination-revision',
        }),
      );
      hook.rerender({ current: destination, generation: switchKind === 'session' ? 1 : 0 });
      await waitFor(() => expect(hook.result.current.projectRevision).toBe('destination-revision'));
      await act(async () => {
        settle(
          fails
            ? {
                ok: false,
                error: { code: 'io-failure', message: 'Old readback failed', retryable: false },
              }
            : ok({ snapshot: source, projectRevision: 'restored' }),
        );
        expect(await accepting).toBe(false);
      });
      expect(hook.result.current.projectRevision).toBe('destination-revision');
      expect(hook.result.current.externalChange).toBeNull();
      expect(hook.result.current.error).toBe('');
      expect(onSnapshot).not.toHaveBeenCalled();
      expect(selected).not.toHaveBeenCalled();
      // The old mutation must release its suspension without saving queued metadata
      // into the new session. A later explicit save in that session can still run.
      await act(async () =>
        expect(await hook.result.current.saveProjectMetadata(destination.project)).toBe(true),
      );
      expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledOnce();
      act(() =>
        mock.emit({
          watchId: 'destination-watch',
          projectPath: destination.projectPath,
          kind: 'external-change',
          projectRevision: 'foreign',
          changedPaths: ['project.json'],
        }),
      );
      expect(hook.result.current.externalChange?.message).toContain('This project changed outside Imnota.');
      expect(hook.result.current.externalChange?.message).not.toContain(COMMITTED_WRITE_WARNING);
      expect(hook.result.current.externalChange?.message).not.toContain('Old readback failed');
      hook.unmount();
    },
  );

  it('ignores a stale watcher startup failure after switching projects', async () => {
    const source = snapshot();
    let reject!: (reason: Error) => void;
    const startup = new Promise<never>((_resolve, fail) => {
      reject = fail;
    });
    const mock = bridge();
    mock.value.startProjectWatch.mockReturnValueOnce(startup);
    window.imnota = mock.value as never;
    const hook = renderHook(
      ({ current }) =>
        useProjectPersistence({
          snapshot: current,
          activeScreenshot: null,
          onProject: vi.fn(),
          onSnapshot: vi.fn(),
          onSelectScreenshot: vi.fn(),
        }),
      { initialProps: { current: source } },
    );
    hook.rerender({ current: { ...source, projectPath: '/workspace/other' } });
    await waitFor(() => expect(hook.result.current.projectRevision).toBe('project-1'));
    await act(async () => {
      reject(new Error('Old watcher failed'));
      await startup.catch(() => undefined);
    });
    expect(hook.result.current.externalChange).toBeNull();
    hook.unmount();
  });

  it('retains Restore warnings and flush guidance when an edit made during Restore cannot save', async () => {
    const source = snapshot();
    const mock = bridge({
      saveScreenshotContent: vi.fn().mockRejectedValue(new Error('Screenshot save failed')),
    });
    window.imnota = mock.value as never;
    const onSnapshot = vi.fn();
    const hook = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0],
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(hook.result.current.loadedScreenshotId).toBe('one'));
    await waitFor(() => expect(hook.result.current.projectRevision).toBe('project-1'));
    const token = hook.result.current.beginNativeMutation();
    act(() =>
      hook.result.current.markScreenshotDirty({
        ...source.project.screenshots[0],
        description: 'Edited during Restore',
      }),
    );
    await act(async () =>
      expect(
        await hook.result.current.acceptMutationSnapshot(
          { ...source, warnings: [COMMITTED_WRITE_WARNING] },
          'one',
          token,
          undefined,
          'restored',
        ),
      ).toBe(false),
    );
    expect(hook.result.current.externalChange?.message).toContain(COMMITTED_WRITE_WARNING);
    expect(hook.result.current.externalChange?.message).toContain('could not be saved');
    expect(hook.result.current.externalChange?.message).toContain('reload');
    expect(hook.result.current.error).toContain('Screenshot save failed');
    expect(hook.result.current.hasUnsavedChanges).toBe(true);
    expect(hook.result.current.projectRevision).toBe('project-1');
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(mock.value.reloadWatchedProject).not.toHaveBeenCalled();
    act(() => hook.result.current.dismissExternalChange());
    act(() =>
      mock.emit({
        watchId: 'watch',
        projectPath: source.projectPath,
        kind: 'external-change',
        projectRevision: 'foreign',
        changedPaths: ['project.json'],
      }),
    );
    expect(hook.result.current.externalChange?.message).toContain(COMMITTED_WRITE_WARNING);
    expect(hook.result.current.externalChange?.message).toContain('could not be saved');
    hook.unmount();
  });

  it('retains individual Restore warning sentences once across dismissed readback failures X and Y', async () => {
    const source = snapshot();
    const mock = bridge();
    window.imnota = mock.value as never;
    const hook = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: null,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(hook.result.current.projectRevision).toBe('project-1'));
    for (const message of [
      'Readback error X. Reload and compare.',
      'Readback error Y. Reload and compare.',
    ]) {
      act(() => hook.result.current.dismissExternalChange());
      mock.value.reloadWatchedProject.mockResolvedValueOnce({
        ok: false,
        error: { code: 'io-failure', message, retryable: false },
      });
      await act(async () =>
        expect(
          await hook.result.current.acceptMutationSnapshot({
            ...source,
            warnings: [COMMITTED_WRITE_WARNING, 'Additional Restore warning.'],
          }),
        ).toBe(false),
      );
    }
    const message = hook.result.current.externalChange!.message;
    expect(message.split(COMMITTED_WRITE_WARNING)).toHaveLength(2);
    expect(message.split('Additional Restore warning.')).toHaveLength(2);
    expect(message).toContain('Readback error X.');
    expect(message).toContain('Readback error Y.');
    act(() => hook.result.current.dismissExternalChange());
    expect(hook.result.current.externalChange).toBeNull();
    act(() => hook.result.current.revealExternalChange());
    expect(hook.result.current.externalChange?.message).toBe(message);
    expect(hook.result.current.hasUnresolvedExternalChange()).toBe(true);
    act(() =>
      mock.emit({
        watchId: 'watch',
        projectPath: source.projectPath,
        kind: 'external-change',
        projectRevision: 'foreign',
        changedPaths: ['project.json'],
      }),
    );
    expect(hook.result.current.externalChange!.message.split(COMMITTED_WRITE_WARNING)).toHaveLength(2);
    expect(hook.result.current.externalChange?.message).toContain('Readback error X.');
    expect(hook.result.current.externalChange?.message).toContain('Readback error Y.');
    hook.unmount();
  });

  it('retains the durability sentence once across dismissed Restore cancellations X and Y', async () => {
    const source = snapshot();
    const mock = bridge();
    window.imnota = mock.value as never;
    const hook = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: null,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(hook.result.current.projectRevision).toBe('project-1'));
    for (const code of ['X', 'Y']) {
      act(() => hook.result.current.dismissExternalChange());
      expect(hook.result.current.externalChange).toBeNull();
      await act(async () => {
        const token = hook.result.current.beginNativeMutation();
        await hook.result.current.cancelNativeMutation(
          token,
          `${COMMITTED_WRITE_WARNING} Restore could not be confirmed: Error ${code}. Reload and compare.`,
        );
      });
    }
    const message = hook.result.current.externalChange!.message;
    expect(message.split(COMMITTED_WRITE_WARNING)).toHaveLength(2);
    expect(message).toContain('Error X.');
    expect(message).toContain('Error Y.');
    act(() =>
      mock.emit({
        watchId: 'watch',
        projectPath: source.projectPath,
        kind: 'external-change',
        projectRevision: 'foreign',
        changedPaths: ['project.json'],
      }),
    );
    expect(hook.result.current.externalChange!.message.split(COMMITTED_WRITE_WARNING)).toHaveLength(2);
    expect(hook.result.current.externalChange?.message).toContain('Error X.');
    expect(hook.result.current.externalChange?.message).toContain('Error Y.');
    expect(hook.result.current.projectRevision).toBeNull();
    expect(mock.value.saveProjectCompareAndSwap).not.toHaveBeenCalled();
    hook.unmount();
  });

  it.each(['project', 'session'] as const)(
    'clears a retained warning after resolved mutation conflict on a %s switch',
    async (switchKind) => {
      const source = snapshot();
      const mock = bridge();
      window.imnota = mock.value as never;
      const hook = renderHook(
        ({ current, generation }) =>
          useProjectPersistence({
            snapshot: current,
            sessionGeneration: generation,
            activeScreenshot: null,
            onProject: vi.fn(),
            onSnapshot: vi.fn(),
            onSelectScreenshot: vi.fn(),
          }),
        { initialProps: { current: source, generation: 0 } },
      );
      await waitFor(() => expect(hook.result.current.projectRevision).toBe('project-1'));
      await act(async () => {
        const token = hook.result.current.beginNativeMutation();
        await hook.result.current.cancelNativeMutation(
          token,
          `${COMMITTED_WRITE_WARNING} Restore confirmation unavailable. Reload and compare.`,
        );
        expect(await hook.result.current.acceptMutationSnapshot(source)).toBe(true);
      });
      expect(hook.result.current.externalChange?.message).toContain(COMMITTED_WRITE_WARNING);
      const destination = switchKind === 'project' ? { ...source, projectPath: '/workspace/other' } : source;
      hook.rerender({
        current: destination,
        generation: switchKind === 'session' ? 1 : 0,
      });
      await waitFor(() => expect(hook.result.current.projectRevision).toBe('project-1'));
      expect(hook.result.current.externalChange).toBeNull();
      act(() =>
        mock.emit({
          watchId: 'watch',
          projectPath: destination.projectPath,
          kind: 'external-change',
          projectRevision: 'foreign',
          changedPaths: ['project.json'],
        }),
      );
      expect(hook.result.current.externalChange?.message).toContain('This project changed outside Imnota.');
      expect(hook.result.current.externalChange?.message).not.toContain(COMMITTED_WRITE_WARNING);
      hook.unmount();
    },
  );

  it.each([false, true])(
    'recovers metadata after unmount without accepting a changed CAS baseline (%s)',
    async (externalEdit) => {
      const source = snapshot();
      const mock = bridge({
        startProjectWatch: vi.fn(async () =>
          ok({
            watchId: 'watch',
            projectPath: source.projectPath,
            projectRevision: externalEdit ? 'external' : 'project-1',
          }),
        ),
        saveProjectCompareAndSwap: vi.fn(async ({ expectedRevision, project: next }) => {
          expect(expectedRevision).toBe(externalEdit ? 'external' : 'project-1');
          if (externalEdit)
            return {
              ok: false,
              error: { code: 'project-changed', message: 'Changed again after unmount', retryable: false },
            };
          return ok({ snapshot: { ...source, project: next }, projectRevision: 'saved' });
        }),
      });
      window.imnota = mock.value as never;
      const hook = renderHook(() =>
        useProjectPersistence({
          snapshot: source,
          activeScreenshot: null,
          onProject: vi.fn(),
          onSnapshot: vi.fn(),
          onSelectScreenshot: vi.fn(),
        }),
      );
      await waitFor(() => expect(hook.result.current.projectRevision).not.toBeNull());
      act(() =>
        hook.result.current.queueProjectMetadata({ ...source.project, description: 'Pending details' }),
      );
      const controller = hook.result.current;
      hook.unmount();
      mock.value.startProjectWatch.mockResolvedValue(
        ok({
          watchId: 'new-watch',
          projectPath: source.projectPath,
          projectRevision: 'different-grant-must-not-be-accepted',
        }),
      );
      expect(await controller.withReloadWatch(controller.flushProjectMetadata)).toBe(!externalEdit);
      expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledWith(
        expect.objectContaining({
          watchId: 'new-watch',
          expectedRevision: externalEdit ? 'external' : 'project-1',
          project: expect.objectContaining({ description: 'Pending details' }),
        }),
      );
      expect(mock.value.stopProjectWatch).toHaveBeenLastCalledWith({ watchId: 'new-watch' });
    },
  );

  it.each(['before swap', 'after recovered rollback'])(
    'saves through a fresh watch when restore fails %s',
    async () => {
      const source = snapshot();
      const startProjectWatch = vi
        .fn()
        .mockResolvedValueOnce(
          ok({
            watchId: 'closed-by-restore',
            projectPath: source.projectPath,
            projectRevision: 'original-bytes',
          }),
        )
        .mockResolvedValueOnce(
          ok({
            watchId: 'replacement-watch',
            projectPath: source.projectPath,
            projectRevision: 'original-bytes',
          }),
        );
      const saveProjectCompareAndSwap = vi.fn(
        async (input: { watchId: string; expectedRevision: string; project: ProjectData }) => {
          if (input.watchId !== 'replacement-watch')
            throw new Error('Project watch was not found or is closed.');
          expect(input.expectedRevision).toBe('original-bytes');
          return ok({
            snapshot: { ...source, project: input.project },
            projectRevision: 'edited-after-failure',
          });
        },
      );
      const mock = bridge({ startProjectWatch, saveProjectCompareAndSwap });
      window.imnota = mock.value as never;
      const { result, rerender } = renderHook(
        ({ generation }) =>
          useProjectPersistence({
            snapshot: source,
            activeScreenshot: source.project.screenshots[0],
            sessionGeneration: generation,
            onProject: vi.fn(),
            onSnapshot: vi.fn(),
            onSelectScreenshot: vi.fn(),
          }),
        { initialProps: { generation: 0 } },
      );
      await waitFor(() => expect(result.current.projectRevision).toBe('original-bytes'));
      rerender({ generation: 1 });
      await waitFor(() => expect(startProjectWatch).toHaveBeenCalledTimes(2));
      await act(async () => {
        expect(
          await result.current.saveProjectMetadata({
            ...source.project,
            description: 'Edited after failure',
          }),
        ).toBe(true);
      });
      expect(saveProjectCompareAndSwap).toHaveBeenCalledWith(
        expect.objectContaining({
          watchId: 'replacement-watch',
          project: expect.objectContaining({ description: 'Edited after failure' }),
        }),
      );
      expect(mock.value.stopProjectWatch).toHaveBeenCalledWith({ watchId: 'closed-by-restore' });
    },
  );

  it('does not publish an older navigation after a delayed same-project reload', async () => {
    let finishReload!: (value: unknown) => void;
    const reloadWatchedProject = vi.fn(
      () =>
        new Promise((resolve) => {
          finishReload = resolve;
        }),
    );
    const mock = bridge({ reloadWatchedProject });
    window.imnota = mock.value as never;
    const source = snapshot();
    const onSnapshot = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0],
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    let current = true;
    const token = result.current.beginNativeMutation();
    let adoption!: Promise<boolean>;
    act(() => {
      adoption = result.current.adoptAuthoritativeSnapshot(source, token, () => current);
    });
    await waitFor(() => expect(reloadWatchedProject).toHaveBeenCalledOnce());
    current = false;
    await act(async () => finishReload(ok({ snapshot: source, projectRevision: 'late-revision' })));
    expect(await adoption).toBe(false);
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(result.current.loadedScreenshotId).toBe('one');
  });

  it('serializes a deferred save, preserves newer description text, and rebases the second write', async () => {
    let resolveFirst!: (value: unknown) => void;
    const first = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    const save = vi
      .fn()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(async ({ screenshot: saved }: { screenshot: ScreenshotRecord }) => ({
        project: project([saved]),
        savedScreenshotId: saved.id,
        conflictCreated: false,
        contentRevision: 'content-3',
        projectRevision: 'project-3',
      }));
    const mock = bridge({ saveScreenshotContent: save });
    window.imnota = mock.value as never;
    const onProject = vi.fn();
    const source = snapshot();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject,
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    act(() => result.current.markScreenshotDirty(shot('one', 'A')));
    let flushed!: Promise<boolean>;
    act(() => {
      flushed = result.current.flush();
    });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    act(() => result.current.markScreenshotDirty(shot('one', 'B')));
    await act(async () =>
      resolveFirst({
        project: project([shot('one', 'A')]),
        savedScreenshotId: 'one',
        conflictCreated: false,
        contentRevision: 'content-2',
        projectRevision: 'project-2',
      }),
    );
    await expect(flushed).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![0].contentRevision).toBe('content-2');
    expect(save.mock.calls[1]![0].screenshot.description).toBe('B');
    expect(onProject.mock.calls.at(-1)?.[0].screenshots[0].description).toBe('B');
    expect(save.mock.results.every((entry) => entry.type === 'return')).toBe(true);
  });

  it('rebases newer edits onto the native Copy conflict identity and exclusion flags', async () => {
    let resolveFirst!: (value: unknown) => void;
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(async ({ screenshot: saved }: { screenshot: ScreenshotRecord }) => ({
        project: project([shot('one'), saved]),
        savedScreenshotId: saved.id,
        conflictCreated: false,
        contentRevision: 'copy-content-2',
        projectRevision: 'project-copy-2',
      }));
    const mock = bridge({ saveScreenshotContent: save });
    window.imnota = mock.value as never;
    const source = snapshot();
    const onSnapshot = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    act(() => result.current.markScreenshotDirty({ ...shot('one', 'A'), updatedAt: '2026-01-02' }));
    let flushing!: Promise<boolean>;
    act(() => {
      flushing = result.current.flush();
    });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const newerAnnotation: Annotation = {
      id: 'newer',
      kind: 'arrow',
      x: 1,
      y: 1,
      points: [0, 0, 10, 10],
      zIndex: 0,
    };
    act(() => {
      result.current.markScreenshotDirty({ ...shot('one', 'B'), updatedAt: '2026-01-03' });
      result.current.changeAnnotations([newerAnnotation]);
    });
    const conflictRecord: ScreenshotRecord = {
      ...shot('copy', 'A'),
      storedFilename: 'copy-conflict.png',
      annotationFile: 'copy-conflict.json',
      descriptionFile: 'copy-conflict.md',
      title: 'one Copy conflict',
      includeInExport: false,
      conflict: true,
    };
    await act(async () =>
      resolveFirst({
        project: project([{ ...shot('one'), title: 'External title' }, conflictRecord]),
        savedScreenshotId: 'copy',
        conflictCreated: true,
        contentRevision: 'copy-content-1',
        projectRevision: 'project-copy-1',
      }),
    );
    await expect(flushing).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![0].screenshot).toMatchObject({
      id: 'copy',
      storedFilename: 'copy-conflict.png',
      annotationFile: 'copy-conflict.json',
      descriptionFile: 'copy-conflict.md',
      title: 'one Copy conflict',
      description: 'B',
      includeInExport: false,
      conflict: true,
    });
    expect(save.mock.calls[1]![0].annotations).toEqual([newerAnnotation]);
    expect(
      onSnapshot.mock.calls
        .flatMap(([saved]) => saved.project.screenshots)
        .find((saved) => saved.id === 'one')?.title,
    ).toBe('External title');
  });

  it('does not let pre-flush metadata overwrite a newer deferred description save', async () => {
    let resolveFirst!: (value: unknown) => void;
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(async ({ screenshot: saved }: { screenshot: ScreenshotRecord }) => ({
        project: project([saved]),
        savedScreenshotId: saved.id,
        conflictCreated: false,
        contentRevision: 'content-B',
        projectRevision: 'project-B',
      }));
    const mock = bridge({ saveScreenshotContent: save });
    window.imnota = mock.value as never;
    const source = snapshot();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    const versionA = { ...source.project, favourite: true, screenshots: [shot('one', 'A')] };
    act(() => result.current.markScreenshotDirty(versionA.screenshots[0]!));
    let metadataSave!: Promise<boolean>;
    act(() => {
      metadataSave = result.current.saveProjectMetadata(versionA);
    });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    act(() => result.current.markScreenshotDirty(shot('one', 'B')));
    await act(async () =>
      resolveFirst({
        project: project([shot('one', 'A')]),
        savedScreenshotId: 'one',
        conflictCreated: false,
        contentRevision: 'content-A',
        projectRevision: 'project-A',
      }),
    );
    await expect(metadataSave).resolves.toBe(true);
    expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledWith(
      expect.objectContaining({
        project: expect.objectContaining({
          favourite: true,
          screenshots: [expect.objectContaining({ description: 'B' })],
        }),
      }),
    );
  });

  it('blocks metadata CAS when an external event is pending instead of accepting its revision', async () => {
    const mock = bridge();
    window.imnota = mock.value as never;
    const source = snapshot();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    act(() =>
      mock.emit({
        watchId: 'watch',
        projectPath: source.projectPath,
        kind: 'external-change',
        projectRevision: 'unreviewed',
        changedPaths: ['project.json'],
      }),
    );
    let saved = true;
    await act(async () => {
      saved = await result.current.saveProjectMetadata({ ...source.project, name: 'Local name' });
    });
    expect(saved).toBe(false);
    expect(mock.value.saveProjectCompareAndSwap).not.toHaveBeenCalled();
    expect(result.current.projectRevision).toBe('project-1');
  });

  it('waits for watcher initialization and never falls back to an unguarded metadata save', async () => {
    let resolveWatch!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      resolveWatch = resolve;
    });
    const mock = bridge({ startProjectWatch: vi.fn(() => pending), saveProject: vi.fn() });
    window.imnota = mock.value as never;
    const source = snapshot();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    let saving!: Promise<boolean>;
    act(() => {
      saving = result.current.saveProjectMetadata({ ...source.project, name: 'Waiting' });
    });
    await Promise.resolve();
    expect(mock.value.saveProjectCompareAndSwap).not.toHaveBeenCalled();
    await act(async () =>
      resolveWatch(
        ok({ watchId: 'watch', projectPath: source.projectPath, projectRevision: 'ready-revision' }),
      ),
    );
    await expect(saving).resolves.toBe(true);
    expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRevision: 'ready-revision' }),
    );
    expect(
      (mock.value as unknown as { saveProject: ReturnType<typeof vi.fn> }).saveProject,
    ).not.toHaveBeenCalled();
  });

  it('refreshes the accepted watcher revision after a native snapshot mutation', async () => {
    const added = shot('two');
    const mutation = snapshot([shot('one'), added]);
    const mock = bridge({
      reloadWatchedProject: vi.fn(async () =>
        ok({ snapshot: mutation, projectRevision: 'project-after-import' }),
      ),
    });
    window.imnota = mock.value as never;
    const source = snapshot();
    const onSnapshot = vi.fn();
    const onSelectScreenshot = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot,
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    await act(async () => {
      await result.current.acceptMutationSnapshot(mutation, added.id);
    });
    await act(async () => {
      await result.current.saveProjectMetadata({ ...mutation.project, name: 'After import' });
    });
    expect(onSnapshot).toHaveBeenCalledWith(mutation, 'two');
    expect(onSelectScreenshot).toHaveBeenCalledWith('two');
    expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRevision: 'project-after-import' }),
    );
  });

  it('reloads after a revision-bearing native mutation so a later local save cannot be overwritten', async () => {
    const mock = bridge();
    window.imnota = mock.value as never;
    const source = snapshot();
    const mutation = { ...snapshot([shot('one'), shot('two')]), projectRevision: 'project-native-2' };
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    await act(async () => {
      await result.current.acceptMutationSnapshot(mutation);
    });
    expect(result.current.projectRevision).toBe('project-reload');
    expect(mock.value.reloadWatchedProject).toHaveBeenCalledWith({ watchId: 'watch' });
  });

  it('serializes delayed metadata B then C without publishing B over the newer edit', async () => {
    let resolveB!: (value: unknown) => void;
    const saveMetadata = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveB = resolve;
          }),
      )
      .mockImplementationOnce(async ({ project: next }: { project: ProjectData }) =>
        ok({ snapshot: { ...snapshot(), project: next }, projectRevision: 'project-C' }),
      );
    const mock = bridge({ saveProjectCompareAndSwap: saveMetadata });
    window.imnota = mock.value as never;
    const source = snapshot();
    const onSnapshot = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    const versionB = { ...source.project, description: 'B' };
    const versionC = { ...source.project, description: 'C' };
    act(() => result.current.queueProjectMetadata(versionB));
    let saving!: Promise<boolean>;
    act(() => {
      saving = result.current.flushProjectMetadata();
    });
    await waitFor(() => expect(saveMetadata).toHaveBeenCalledTimes(1));
    act(() => result.current.queueProjectMetadata(versionC));
    await act(async () =>
      resolveB(ok({ snapshot: { ...snapshot(), project: versionB }, projectRevision: 'project-B' })),
    );
    await expect(saving).resolves.toBe(true);
    expect(saveMetadata).toHaveBeenCalledTimes(2);
    expect(saveMetadata.mock.calls[1]![0].project.description).toBe('C');
    expect(onSnapshot.mock.calls.at(-1)?.[0].project.description).toBe('C');
    expect(onSnapshot.mock.calls.some(([published]) => published.project.description === 'B')).toBe(false);
  });

  it('surfaces divergent external metadata from a screenshot save without accepting its revision', async () => {
    const externalProject = project();
    externalProject.collections[0] = {
      ...externalProject.collections[0]!,
      overallContext: 'External context',
    };
    const mock = bridge({
      saveScreenshotContent: vi.fn(async ({ screenshot: saved }: { screenshot: ScreenshotRecord }) => ({
        project: { ...externalProject, screenshots: [saved] },
        savedScreenshotId: saved.id,
        conflictCreated: false,
        contentRevision: 'content-external',
        projectRevision: 'project-external',
      })),
    });
    window.imnota = mock.value as never;
    const source = snapshot();
    const onProject = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject,
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    const localProject = structuredClone(source.project);
    localProject.collections[0]!.overallContext = 'Local context';
    act(() => {
      result.current.queueProjectMetadata(localProject);
      result.current.markScreenshotDirty(shot('one', 'Edited'));
    });
    await act(async () => {
      await result.current.flush();
    });
    expect(result.current.projectRevision).toBeNull();
    expect(result.current.externalChange?.kind).toBe('metadata-conflict');
    expect(onProject.mock.calls.at(-1)?.[0].collections[0].overallContext).toBe('Local context');
    expect(mock.value.saveProjectCompareAndSwap).not.toHaveBeenCalled();
  });

  it('preserves metadata typed while a native action is in flight before adopting its latest snapshot', async () => {
    const mutationProject = project([shot('one'), shot('two')]);
    const mutation = { ...snapshot(mutationProject.screenshots), project: mutationProject };
    const mock = bridge({
      reloadWatchedProject: vi.fn(async () =>
        ok({ snapshot: mutation, projectRevision: 'project-after-native' }),
      ),
    });
    window.imnota = mock.value as never;
    const source = snapshot();
    const onSnapshot = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    const typed = structuredClone(source.project);
    typed.collections[0]!.overallContext = 'Typed while importing';
    act(() => result.current.queueProjectMetadata(typed));
    await act(async () => {
      await result.current.acceptMutationSnapshot(mutation, 'two');
    });
    expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 'project-after-native',
        project: expect.objectContaining({
          collections: [expect.objectContaining({ overallContext: 'Typed while importing' })],
          screenshots: expect.arrayContaining([expect.objectContaining({ id: 'two' })]),
        }),
      }),
    );
    expect(onSnapshot.mock.calls.at(-1)?.[0].project.collections[0].overallContext).toBe(
      'Typed while importing',
    );
  });

  it('blocks prompt export while an external watcher event is unresolved', async () => {
    const mock = bridge();
    window.imnota = mock.value as never;
    const source = snapshot();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    act(() =>
      mock.emit({
        watchId: 'watch',
        projectPath: source.projectPath,
        kind: 'external-change',
        projectRevision: 'project-external',
        changedPaths: ['project.json'],
      }),
    );
    act(() => result.current.dismissExternalChange());
    expect(result.current.externalChange).toBeNull();
    await expect(result.current.getSavedContext('collection')).rejects.toThrow(/reload and review/i);
    expect(mock.value.saveProjectCompareAndSwap).not.toHaveBeenCalled();
  });

  it('exports a recovered same-path snapshot after explicit authoritative adoption', async () => {
    const source = snapshot();
    const recoveredProject = {
      ...source.project,
      description: 'Recovered S2',
      updatedAt: '2026-01-02',
    };
    const recovered = {
      ...source,
      project: recoveredProject,
      recoveryFound: true,
      projectRevision: 'project-recovered-S2',
    };
    const mock = bridge({
      reloadWatchedProject: vi.fn(async () =>
        ok({ snapshot: recovered, projectRevision: 'project-recovered-S2' }),
      ),
    });
    window.imnota = mock.value as never;
    const onSnapshot = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    const token = result.current.beginNativeMutation();
    const typedWhileReopening = structuredClone(source.project);
    typedWhileReopening.collections[0]!.overallContext = 'Keep this local context';
    act(() => result.current.queueProjectMetadata(typedWhileReopening));
    await act(async () => {
      expect(await result.current.adoptAuthoritativeSnapshot(recovered, token)).toBe(true);
    });
    const exported = await result.current.getSavedContext('collection');
    expect(exported.snapshot.project.description).toBe('Recovered S2');
    expect(exported.snapshot.project.collections[0]!.overallContext).toBe('Keep this local context');
    expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 'project-recovered-S2',
        project: expect.objectContaining({ description: 'Recovered S2' }),
      }),
    );
    expect(onSnapshot.mock.calls.at(-1)?.[0].project.description).toBe('Recovered S2');
  });

  it.each(['success', 'failure'])(
    'ignores a stale save %s after same-ID restore and persists edits from restored bytes',
    async (outcome) => {
      const source = snapshot();
      const restored = {
        ...source,
        project: { ...source.project, updatedAt: '2026-01-03' },
        projectRevision: 'project-restored',
      };
      const oldAnnotation: Annotation = {
        id: 'old',
        kind: 'arrow',
        x: 1,
        y: 1,
        points: [0, 0, 5, 5],
        zIndex: 0,
      };
      const restoredAnnotation: Annotation = { ...oldAnnotation, id: 'restored', x: 8 };
      const nextAnnotation: Annotation = { ...oldAnnotation, id: 'next', x: 12 };
      const loadScreenshotContent = vi
        .fn()
        .mockResolvedValueOnce({
          image: { filename: 'one.png', dataUrl: 'data:image/png;base64,old', width: 100, height: 100 },
          annotations: [oldAnnotation],
          description: 'Before restore',
          contentRevision: 'content-before-restore',
        })
        .mockResolvedValueOnce({
          image: { filename: 'one.png', dataUrl: 'data:image/png;base64,restored', width: 100, height: 100 },
          annotations: [restoredAnnotation],
          description: 'Restored description',
          contentRevision: 'content-restored',
        });
      const saveScreenshotContent = vi.fn(async ({ screenshot }: { screenshot: ScreenshotRecord }) => ({
        project: project([{ ...screenshot, description: 'Restored description' }]),
        savedScreenshotId: screenshot.id,
        conflictCreated: false,
        contentRevision: 'content-after-edit',
        projectRevision: 'project-after-edit',
      }));
      let rejectBeforeRestore!: (reason: Error) => void;
      type Saved = Awaited<ReturnType<typeof saveScreenshotContent>>;
      let resolveBeforeRestore!: (result: Saved) => void;
      const beforeRestore = new Promise<Saved>((resolve, reject) => {
        resolveBeforeRestore = resolve;
        rejectBeforeRestore = reject;
      });
      let releaseRestoredSave!: () => void;
      const restoredSaveGate = new Promise<void>((resolve) => {
        releaseRestoredSave = resolve;
      });
      const saveRestored = saveScreenshotContent.getMockImplementation()!;
      saveScreenshotContent.mockReturnValueOnce(beforeRestore).mockImplementationOnce(async (input) => {
        await restoredSaveGate;
        return saveRestored(input);
      });
      const mock = bridge({ loadScreenshotContent, saveScreenshotContent });
      window.imnota = mock.value as never;
      const onSnapshot = vi.fn();
      const { result, rerender } = renderHook(
        ({ current, generation }: { current: ProjectSnapshot; generation: number }) =>
          useProjectPersistence({
            snapshot: current,
            activeScreenshot: current.project.screenshots[0]!,
            sessionGeneration: generation,
            onProject: vi.fn(),
            onSnapshot,
            onSelectScreenshot: vi.fn(),
          }),
        { initialProps: { current: source, generation: 0 } },
      );
      await waitFor(() => expect(result.current.annotations).toEqual([oldAnnotation]));
      act(() => result.current.changeAnnotations([nextAnnotation]));
      let staleSave!: Promise<boolean>;
      act(() => {
        staleSave = result.current.flush();
      });
      expect(saveScreenshotContent).toHaveBeenCalledOnce();

      act(() => result.current.discardRestoredProject(source.projectPath));
      rerender({ current: restored, generation: 1 });
      await waitFor(() => expect(result.current.annotations).toEqual([restoredAnnotation]));
      expect(result.current.image?.dataUrl).toBe('data:image/png;base64,restored');
      expect(loadScreenshotContent).toHaveBeenCalledTimes(2);

      act(() => result.current.changeAnnotations([nextAnnotation]));
      let restoredSave!: Promise<boolean>;
      act(() => {
        restoredSave = result.current.flush();
      });
      expect(saveScreenshotContent).toHaveBeenCalledTimes(2);
      await act(async () => {
        if (outcome === 'failure') rejectBeforeRestore(new Error('The old screenshot failed to save'));
        else
          resolveBeforeRestore({
            project: source.project,
            savedScreenshotId: 'one',
            conflictCreated: false,
            contentRevision: 'stale-content',
            projectRevision: 'stale-project',
          });
        expect(await staleSave).toBe(false);
      });
      expect(result.current.saveState).toBe('saving');
      expect(result.current.error).toBe('');
      await act(async () => {
        releaseRestoredSave();
        expect(await restoredSave).toBe(true);
      });
      expect(result.current.saveState).toBe('saved');
      await act(async () => expect(await result.current.flushProjectDrafts()).toBe(true));
      expect(saveScreenshotContent).toHaveBeenCalledTimes(2);
      expect(saveScreenshotContent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          contentRevision: 'content-restored',
          annotations: [nextAnnotation],
        }),
      );
    },
  );

  it('reloads S3 after adoption saves a screenshot draft instead of trusting revision-bearing S2', async () => {
    const source = snapshot();
    const staleOpen = { ...source, projectRevision: 'project-S2' };
    const edited = {
      ...source.project.screenshots[0]!,
      title: 'Saved during open',
      priority: 'high' as const,
    };
    const latest = {
      ...source,
      project: { ...source.project, screenshots: [edited] },
      projectRevision: 'project-S3',
    };
    let didSave = false;
    const mock = bridge({
      saveScreenshotContent: vi.fn(async () => {
        didSave = true;
        return {
          project: latest.project,
          savedScreenshotId: edited.id,
          conflictCreated: false,
          contentRevision: 'content-S3',
          projectRevision: 'project-S3',
        };
      }),
      reloadWatchedProject: vi.fn(async () => {
        expect(didSave).toBe(true);
        return ok({ snapshot: latest, projectRevision: 'project-S3' });
      }),
    });
    window.imnota = mock.value as never;
    const onSnapshot = vi.fn();
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot,
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    const token = result.current.beginNativeMutation();
    act(() => result.current.markScreenshotDirty(edited));
    await act(async () =>
      expect(await result.current.adoptAuthoritativeSnapshot(staleOpen, token)).toBe(true),
    );
    expect(result.current.projectRevision).toBe('project-S3');
    expect(onSnapshot.mock.calls.at(-1)?.[0].project.screenshots[0]).toMatchObject({
      title: 'Saved during open',
      priority: 'high',
    });
    const exported = await result.current.getSavedContext('collection');
    expect(exported.snapshot.project.screenshots[0]).toMatchObject({
      title: 'Saved during open',
      priority: 'high',
    });
    expect(mock.value.reloadWatchedProject).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    'rebases queued drawing descriptions after native mutations (conflict: %s)',
    async (conflicting) => {
      const source = snapshot();
      source.project.schemaVersion = 4;
      source.project.contentItems = [
        {
          id: 'drawing',
          collectionId: source.project.collections[0]!.id,
          kind: 'drawing',
          title: 'Queue',
          description: 'Saved description',
          position: 1,
          includeInExport: true,
          createdAt: source.project.createdAt,
          updatedAt: source.project.updatedAt,
          sourceFilename: 'drawing.json',
          imageFilename: 'drawing.png',
          originalWidth: 160,
          originalHeight: 120,
        },
      ];
      const imported = snapshot([shot('one'), shot('two')]);
      imported.project.schemaVersion = 4;
      imported.project.contentItems = structuredClone(source.project.contentItems);
      if (conflicting) {
        const externalDrawing = imported.project.contentItems[0]!;
        if (externalDrawing.kind !== 'drawing') throw new Error('Expected a drawing fixture.');
        externalDrawing.description = 'Competing external description';
      }
      const saveMetadata = vi.fn(async ({ project: next }: { project: ProjectData }) =>
        ok({ snapshot: { ...imported, project: next }, projectRevision: 'project-after-context' }),
      );
      const mock = bridge({
        reloadWatchedProject: vi.fn(async () =>
          ok({ snapshot: imported, projectRevision: 'project-after-import' }),
        ),
        saveProjectCompareAndSwap: saveMetadata,
      });
      window.imnota = mock.value as never;
      const onSnapshot = vi.fn();
      const { result } = renderHook(() =>
        useProjectPersistence({
          snapshot: source,
          activeScreenshot: source.project.screenshots[0]!,
          onProject: vi.fn(),
          onSnapshot,
          onSelectScreenshot: vi.fn(),
        }),
      );
      await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
      const token = result.current.beginNativeMutation();
      const typed = structuredClone(source.project);
      typed.collections[0]!.overallContext = 'Typed during slow import';
      const drawing = typed.contentItems![0]!;
      if (drawing.kind !== 'drawing') throw new Error('Expected a drawing fixture.');
      drawing.description = 'Drawing description typed during slow import';
      act(() => result.current.queueProjectMetadata(typed));
      const deferredSave = result.current.flushProjectMetadata();
      await Promise.resolve();
      expect(saveMetadata).not.toHaveBeenCalled();
      await act(async () => {
        await result.current.acceptMutationSnapshot(imported, 'two', token);
      });
      if (conflicting) {
        await expect(deferredSave).resolves.toBe(false);
        expect(result.current.externalChange?.kind).toBe('metadata-conflict');
        expect(saveMetadata).not.toHaveBeenCalled();
        expect(onSnapshot.mock.calls.at(-1)?.[0].project.contentItems[0].description).toBe(
          'Drawing description typed during slow import',
        );
        return;
      }
      await expect(deferredSave).resolves.toBe(true);
      expect(saveMetadata).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedRevision: 'project-after-import',
          project: expect.objectContaining({
            collections: [expect.objectContaining({ overallContext: 'Typed during slow import' })],
            screenshots: expect.arrayContaining([expect.objectContaining({ id: 'two' })]),
            contentItems: [
              expect.objectContaining({ description: 'Drawing description typed during slow import' }),
            ],
          }),
        }),
      );
    },
  );

  it('rebases a stale metadata CAS when an unsuspended native collection mutation is adopted', async () => {
    const source = snapshot();
    const renamed = structuredClone(source);
    renamed.project.collections[0]!.name = 'Renamed natively';
    const saveMetadata = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: {
          code: 'project-changed',
          message: 'The native collection mutation advanced project.json.',
          retryable: true,
        },
      })
      .mockImplementationOnce(async ({ project: next }: { project: ProjectData }) =>
        ok({ snapshot: { ...renamed, project: next }, projectRevision: 'project-rebased' }),
      );
    const mock = bridge({
      reloadWatchedProject: vi.fn(async () =>
        ok({ snapshot: renamed, projectRevision: 'project-after-rename' }),
      ),
      saveProjectCompareAndSwap: saveMetadata,
    });
    window.imnota = mock.value as never;
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.projectRevision).toBe('project-1'));
    const typed = structuredClone(source.project);
    typed.collections[0]!.overallContext = 'Context typed during rename';
    await act(async () => {
      expect(await result.current.saveProjectMetadata(typed)).toBe(false);
    });
    expect(result.current.externalChange?.kind).toBe('metadata-conflict');
    await act(async () => {
      expect(await result.current.acceptMutationSnapshot(renamed)).toBe(true);
    });
    expect(saveMetadata).toHaveBeenCalledTimes(2);
    expect(saveMetadata.mock.calls[1]![0]).toEqual(
      expect.objectContaining({
        expectedRevision: 'project-after-rename',
        project: expect.objectContaining({
          collections: [
            expect.objectContaining({
              name: 'Renamed natively',
              overallContext: 'Context typed during rename',
            }),
          ],
        }),
      }),
    );
    expect(result.current.externalChange).toBeNull();
  });

  it('waits for a delayed watcher before accepting a native mutation baseline', async () => {
    let resolveWatch!: (value: unknown) => void;
    const mock = bridge({
      startProjectWatch: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveWatch = resolve;
          }),
      ),
    });
    window.imnota = mock.value as never;
    const source = snapshot();
    const mutation = snapshot([shot('one'), shot('two')]);
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    );
    let accepting!: Promise<boolean>;
    act(() => {
      accepting = result.current.acceptMutationSnapshot(mutation);
    });
    expect(mock.value.reloadWatchedProject).not.toHaveBeenCalled();
    await act(async () =>
      resolveWatch(
        ok({ watchId: 'watch', projectPath: source.projectPath, projectRevision: 'stale-before-mutation' }),
      ),
    );
    await expect(accepting).resolves.toBe(true);
    expect(mock.value.reloadWatchedProject).toHaveBeenCalledWith({ watchId: 'watch' });
    expect(result.current.projectRevision).toBe('project-reload');
  });

  it('evicts old clean image drafts while retaining the active two-entry working set', async () => {
    const screenshots = [shot('one'), shot('two'), shot('three')];
    const source = snapshot(screenshots);
    const mock = bridge();
    window.imnota = mock.value as never;
    const callbacks = { onProject: vi.fn(), onSnapshot: vi.fn(), onSelectScreenshot: vi.fn() };
    const { result, rerender } = renderHook(
      ({ active }) => useProjectPersistence({ snapshot: source, activeScreenshot: active, ...callbacks }),
      { initialProps: { active: screenshots[0]! } },
    );
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    rerender({ active: screenshots[1]! });
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('two'));
    rerender({ active: screenshots[2]! });
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('three'));
    rerender({ active: screenshots[0]! });
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    expect(mock.value.loadScreenshotContent).toHaveBeenCalledTimes(4);
  });

  it('invalidates cached clean sidecars after an accepted external reload', async () => {
    const screenshots = [shot('one'), shot('two')];
    const source = snapshot(screenshots);
    let externalSidecar = false;
    const changedAnnotation: Annotation = {
      id: 'external',
      kind: 'rectangle',
      x: 2,
      y: 2,
      width: 20,
      height: 20,
      zIndex: 0,
    };
    const load = vi.fn(async ({ screenshot }: { screenshot: ScreenshotRecord }) => ({
      image: {
        filename: screenshot.originalFilename,
        dataUrl: `data:image/png;base64,${screenshot.id}-${externalSidecar}`,
        width: 100,
        height: 100,
      },
      annotations: externalSidecar && screenshot.id === 'one' ? [changedAnnotation] : [],
      description: screenshot.description,
      contentRevision: externalSidecar ? 'external-content' : `content-${screenshot.id}`,
    }));
    const reloaded = { ...source, projectRevision: 'project-external' } as ProjectSnapshot;
    const mock = bridge({
      loadScreenshotContent: load,
      reloadWatchedProject: vi.fn(async () =>
        ok({ snapshot: reloaded, projectRevision: 'project-external' }),
      ),
    });
    window.imnota = mock.value as never;
    const callbacks = { onProject: vi.fn(), onSnapshot: vi.fn(), onSelectScreenshot: vi.fn() };
    const { result, rerender } = renderHook(
      ({ currentSnapshot, active }) =>
        useProjectPersistence({ snapshot: currentSnapshot, activeScreenshot: active, ...callbacks }),
      { initialProps: { currentSnapshot: source, active: screenshots[0]! } },
    );
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    rerender({ currentSnapshot: source, active: screenshots[1]! });
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('two'));
    rerender({ currentSnapshot: source, active: screenshots[0]! });
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    externalSidecar = true;
    await act(async () => {
      await result.current.reloadExternal();
    });
    rerender({ currentSnapshot: reloaded, active: reloaded.project.screenshots[0]! });
    await waitFor(() => expect(result.current.annotations).toEqual([changedAnnotation]));
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('reports a failed screenshot load and loads it again on retry', async () => {
    const mock = bridge();
    mock.value.loadScreenshotContent.mockRejectedValueOnce(new Error('File is locked'));
    window.imnota = mock.value as never;
    const source = snapshot();
    const callbacks = { onProject: vi.fn(), onSnapshot: vi.fn(), onSelectScreenshot: vi.fn() };
    const { result } = renderHook(() =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: source.project.screenshots[0]!,
        ...callbacks,
      }),
    );
    expect(result.current.imageLoadFailed).toBe(false);
    await waitFor(() => expect(result.current.imageLoadFailed).toBe(true));
    expect(result.current.error).toBe('File is locked');
    expect(result.current.image).toBeNull();
    act(() => result.current.retryImageLoad());
    expect(result.current.imageLoadFailed).toBe(false);
    expect(result.current.error).toBe('');
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
    expect(result.current.imageLoadFailed).toBe(false);
    expect(mock.value.loadScreenshotContent).toHaveBeenCalledTimes(2);
  });

  it('ignores a load failure for a screenshot the user already left', async () => {
    let failFirst!: (reason: Error) => void;
    const mock = bridge();
    mock.value.loadScreenshotContent.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failFirst = reject;
        }),
    );
    window.imnota = mock.value as never;
    const screenshots = [shot('one'), shot('two')];
    const source = snapshot(screenshots);
    const callbacks = { onProject: vi.fn(), onSnapshot: vi.fn(), onSelectScreenshot: vi.fn() };
    const { result, rerender } = renderHook(
      ({ active }) => useProjectPersistence({ snapshot: source, activeScreenshot: active, ...callbacks }),
      { initialProps: { active: screenshots[0]! } },
    );
    await waitFor(() => expect(mock.value.loadScreenshotContent).toHaveBeenCalledTimes(1));
    rerender({ active: screenshots[1]! });
    await waitFor(() => expect(result.current.loadedScreenshotId).toBe('two'));
    await act(async () => {
      failFirst(new Error('Stale failure'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.error).toBe('');
    expect(result.current.imageLoadFailed).toBe(false);
    expect(result.current.loadedScreenshotId).toBe('two');
  });
  it.each([false, true])(
    'preserves comparison edits across native metadata and blocks divergent external pairs (conflict=%s)',
    async (conflict) => {
      const source = snapshot([shot('one'), shot('two')]);
      const local = structuredClone(source.project);
      local.collections[0].comparison = { kind: 'current-expected', leftId: 'one', rightId: 'two' };
      const external = structuredClone(source.project);
      if (conflict)
        external.collections[0].comparison = { kind: 'before-after', leftId: 'one', rightId: 'two' };
      const mock = bridge({
        saveScreenshotContent: vi.fn(async ({ screenshot: saved }: { screenshot: ScreenshotRecord }) => ({
          project: { ...external, screenshots: [saved, shot('two')] },
          savedScreenshotId: saved.id,
          conflictCreated: false,
          contentRevision: 'external-content',
          projectRevision: 'external-revision',
        })),
      });
      window.imnota = mock.value as never;
      const onProject = vi.fn();
      const { result } = renderHook(() =>
        useProjectPersistence({
          snapshot: source,
          activeScreenshot: source.project.screenshots[0],
          onProject,
          onSnapshot: vi.fn(),
          onSelectScreenshot: vi.fn(),
        }),
      );
      await waitFor(() => expect(result.current.loadedScreenshotId).toBe('one'));
      act(() => {
        result.current.queueProjectMetadata(local);
        result.current.markScreenshotDirty(shot('one', 'Edited'));
      });
      await act(async () => {
        await result.current.flush();
      });
      expect(onProject.mock.calls.at(-1)?.[0].collections[0].comparison).toEqual(
        local.collections[0].comparison,
      );
      if (conflict) {
        expect(result.current.externalChange?.kind).toBe('metadata-conflict');
        expect(mock.value.saveProjectCompareAndSwap).not.toHaveBeenCalled();
      } else {
        await act(async () => {
          await result.current.flushProjectMetadata();
        });
        expect(mock.value.saveProjectCompareAndSwap).toHaveBeenCalledWith(
          expect.objectContaining({
            project: expect.objectContaining({
              collections: expect.arrayContaining([
                expect.objectContaining({ comparison: local.collections[0].comparison }),
              ]),
            }),
          }),
        );
      }
    },
  );
});

it('clears a screenshot load error after leaving for non-screenshot content without drafts', async () => {
  const mock = bridge();
  mock.value.loadScreenshotContent.mockRejectedValueOnce(new Error('File is locked'));
  window.imnota = mock.value as never;
  const source = snapshot();
  const hook = renderHook(
    ({ active }: { active: ScreenshotRecord | null }) =>
      useProjectPersistence({
        snapshot: source,
        activeScreenshot: active,
        onProject: vi.fn(),
        onSnapshot: vi.fn(),
        onSelectScreenshot: vi.fn(),
      }),
    { initialProps: { active: source.project.screenshots[0] as ScreenshotRecord | null } },
  );
  await waitFor(() => expect(hook.result.current.imageLoadFailed).toBe(true));
  expect(hook.result.current.saveState).toBe('error');
  expect(await hook.result.current.flushProjectDrafts()).toBe(true);
  hook.rerender({ active: null });
  await waitFor(() => expect(hook.result.current.saveState).toBe('saved'));
  expect(hook.result.current.hasUnsavedChanges).toBe(false);
  expect(hook.result.current.imageLoadFailed).toBe(false);
  hook.unmount();
});
